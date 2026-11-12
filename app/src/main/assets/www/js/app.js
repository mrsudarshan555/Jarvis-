/* App: the voice-turn loop. idle -> listening -> thinking -> speaking -> idle. */
(function () {
  "use strict";
  var J = window.J;
  var busy = false, listening = false, abort = null;

  function refresh() {
    var st = listening ? "listening"
      : J.speech.speaking() ? "speaking"
      : busy ? "thinking" : "idle";
    window.JBus.setState(st);
  }
  J.on("speakchange", refresh);
  J.on("listening", function (on) { listening = !!on; if (!on) window.JBus.micLevel = 0; refresh(); });

  function errText(e) {
    if (e && e.friendly) return e.message;
    if (e && e.code === "permission") return J.t("errMic");
    if (e && e.code === "unsupported") return J.t("errUnsupported");
    if (e && e.code === "network") return J.t("errNetwork");
    return J.t("errGeneric", { msg: (e && (e.message || e.code) || e) });
  }

  var App = J.app = {
    busy: function () { return busy; },
    start: function () {
      var s = J.settings.get();
      J.ui.loadFace(s.face);
      var a = J.settings.active();
      if (!a.key) J.ui.caption(J.t("noKey"), 8000);
      else if (s.welcome && s.speak) {
        setTimeout(function () { App.sayDirect(J.t("welcome")); }, 1800);
      }
    },
    // speak a fixed line without calling the model
    sayDirect: function (text) {
      J.addLog("jarvis", text);
      J.ui.caption(text, 5000);
      if (J.settings.get().speak) J.speech.speak(text);
    },
    interrupt: function () {
      if (abort) { try { abort.abort(); } catch (e) {} }
      J.speech.stop();
      J.phone.cancel();
      if (listening) J.speech.cancelListen();
    },
    // the user's message (typed or spoken)
    handleText: async function (text) {
      text = String(text || "").trim();
      if (!text) return;
      App.interrupt();
      J.addLog("user", text);
      busy = true; refresh();
      abort = new AbortController();
      var spoke = false, shown = "";
      try {
        var reply = await J.brain.ask(text, {
          signal: abort.signal,
          onSentence: function (s) {
            shown += (shown ? " " : "") + s;
            J.ui.caption(shown, 0);
            if (J.settings.get().speak) { J.speech.speak(s, { hold: true }); spoke = true; }
          },
        });
        J.speech.flush();    // the whole reply goes to the voice as one request
        J.addLog("jarvis", reply);
        J.ui.caption(shown || reply, 7000);
        await J.phone.flush();   // calls / app launches start only after Jarvis has finished speaking
      } catch (e) {
        if (e && e.name === "AbortError") { J.addLog("sys", J.t("stopped")); }
        else {
          var msg = errText(e);
          J.addLog("sys", msg + (e && e.detail ? "  [" + e.detail + "]" : ""));
          J.ui.caption(msg, 8000);      // errors are shown, never spoken (every spoken line costs voice quota)
          J.speech.flush();
        }
      } finally {
        busy = false; abort = null; refresh();
      }
    },
    // mic button
    tapMic: async function () {
      if (listening) { J.speech.cancelListen(); return; }
      var wasActive = busy || J.speech.speaking();
      if (wasActive) App.interrupt();
      try {
        J.ui.caption(J.t("listening"), 0);
        var text = await J.speech.listen();
        if (!text) { J.ui.caption(J.t("heardNothing"), 2500); return; }
        await App.handleText(text);
      } catch (e) {
        var msg = errText(e);
        J.addLog("sys", msg); J.ui.caption(msg, 8000);
      }
    },
  };
  J.on("partial", function (t) { if (listening) J.ui.caption(t || J.t("listening"), 0); });
  J.on("phone", function (txt) { J.ui.toast(String(txt).replace(/^(OK|ERROR): /, "")); });
  J.on("note", function (kind, path) { J.ui.toast(J.t("toastMemory", { path: path })); });
})();
