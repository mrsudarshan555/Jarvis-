/* App: the voice-turn loop. idle -> listening -> thinking -> speaking -> idle. */
(function () {
  "use strict";
  var J = window.J;
  var busy = false, listening = false, abort = null, convo = false, ptt = false;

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
    convoActive: function () { return convo; },
    start: function () {
      var s = J.settings.get();
      J.ui.loadFace(s.face);
      if (!s.introDone && J.intro) { J.intro.run(); return; }
      var a = J.settings.active();
      if (!a.key && !J.settings.gemKey()) J.ui.caption(J.t("noKey"), 8000);
      else if (s.welcome && s.speak) {
        setTimeout(function () { App.sayDirect(J.t("welcome")); }, 1800);
      }
      if (J.wake) J.wake.sync();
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
    handleText: async function (text, atts, opts) {
      var silent = !!(opts && opts.silent);
      text = String(text || "").trim();
      if (!atts) atts = J.attach ? J.attach.take() : [];     // pictures / files waiting under the + button go with this message
      if (!text && !atts.length) return;
      if (!text) text = J.t("attachDefault");
      App.interrupt();
      J.addLog("user", text + (atts.length ? "  📎 " + atts.map(function (a) { return a.name; }).join(", ") : ""));
      busy = true; refresh();
      abort = new AbortController();
      var spoke = false, shown = "";
      try {
        var note = "";
        try { if (J.roamies) note = J.roamies.extraNote(); } catch (e) { console.error(e); }
        var reply = await J.brain.ask(text, {
          signal: abort.signal, atts: atts, extraNote: note || undefined,
          onSentence: function (s) {
            shown += (shown ? " " : "") + s;
            J.ui.caption(shown, 0);
            J.emit("chatStream", shown);
            if (J.settings.get().speak && !silent) { J.speech.speak(s); spoke = true; }
          },
        });
        J.addLog("jarvis", reply);
        J.ui.caption(shown || reply, 7000);
        await J.phone.flush();   // calls / app launches start only after StonicX has finished speaking
      } catch (e) {
        if (e && e.name === "AbortError") { J.addLog("sys", J.t("stopped")); }
        else {
          var msg = errText(e);
          J.addLog("sys", msg + (e && e.detail ? "  [" + e.detail + "]" : ""));
          J.ui.caption(msg, 8000);
          if (J.settings.get().speak && !silent) J.speech.speak(msg);
        }
      } finally {
        busy = false; abort = null; refresh();
      }
    },
    // mic button: starts a conversation (listen -> answer -> listen again) and stops it on the next tap
    tapMic: function () {
      if (J.live && J.live.wanted()) { J.live.tap(); return; }     // Gemini Live: continuous native voice
      J.speech.unlock();
      if (convo) {
        if (listening || !(busy || J.speech.speaking())) { App.stopConvo(); return; }
        App.interrupt();            // tap while StonicX talks: cut in, then keep listening
        return;
      }
      if (busy || J.speech.speaking()) App.interrupt();
      convo = true; setConvoUi(true);
      J.ui.toast(J.t("convoOn"));
      runConvo();
    },
    stopConvo: function () {
      var was = convo;
      convo = false; setConvoUi(false);
      if (listening) J.speech.cancelListen();
      if (was) J.ui.toast(J.t("convoOff"));
    },
    // hold the mic: one push-to-talk turn, released to send (desktop backtalk feel)
    pttStart: function () {
      if (ptt) return;
      if (J.live && J.live.wanted()) { J.live.tap(); return; }
      J.speech.unlock();
      if (convo) App.stopConvo();
      ptt = true;
      App.interrupt();
      J.speech.listen().then(function (text) {
        ptt = false;
        if (text) App.handleText(text);
      }).catch(function (e) {
        ptt = false;
        if (J.ui) J.ui.toast(errText(e));
      });
    },
    pttStop: function () {
      if (ptt) J.speech.cancelListen();
    },
  };
  function setConvoUi(on) {
    var b = document.getElementById("storyTap");
    if (b) b.classList.toggle("convo", !!on);
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function waitQuiet() {
    var t0 = Date.now();
    while (convo && (busy || J.speech.speaking()) && Date.now() - t0 < 90000) await sleep(150);
    if (convo) await sleep(450);    // let the speaker die down so StonicX does not hear himself
  }
  async function runConvo() {
    var empty = 0, errs = 0;
    while (convo) {
      await waitQuiet();
      if (!convo) break;
      try {
        J.ui.caption(J.t("listening"), 0);
        var text = await J.speech.listen();
        if (!convo) break;
        if (!text) {
          if (++empty >= 4) { J.ui.caption(J.t("convoIdle"), 4000); break; }
          J.ui.caption(J.t("heardNothing"), 1200);
          await sleep(250);
          continue;
        }
        empty = 0; errs = 0;
        await App.handleText(text);
      } catch (e) {
        var code = e && e.code;
        if (code === "busy") { await sleep(700); continue; }
        var msg = errText(e);
        J.addLog("sys", msg); J.ui.caption(msg, 8000);
        if (code === "permission" || code === "unsupported" || code === "network" || ++errs >= 3) break;
        await sleep(800);
      }
    }
    convo = false; setConvoUi(false);
    if (listening) J.speech.cancelListen();
  }
  J.on("partial", function (t) { if (listening) J.ui.caption(t || J.t("listening"), 0); });
  J.on("phone", function (txt) { J.ui.toast(String(txt).replace(/^(OK|ERROR): /, "")); });
  J.on("note", function (kind, path) { J.ui.toast(J.t("toastMemory", { path: path })); });
})();
