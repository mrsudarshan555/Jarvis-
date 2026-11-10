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
    if (e && e.code === "permission") return "Mic की permission चाहिए। Android settings में Jarvis को mic की इजाज़त दे दो।";
    if (e && e.code === "unsupported") return "इस फोन पर आवाज़ पहचानने की सुविधा नहीं मिली। नीचे के keyboard से लिखकर बात करो।";
    if (e && e.code === "network") return "आवाज़ पहचानने के लिए नेट चाहिए।";
    return "कुछ गड़बड़ हो गई: " + (e && (e.message || e.code) || e);
  }

  var App = J.app = {
    busy: function () { return busy; },
    start: function () {
      var s = J.settings.get();
      J.ui.loadFace(s.face);
      var a = J.settings.active();
      if (!a.key) J.ui.caption("पहले Settings (⚙) → Brain में API key डालो।", 8000);
      else if (s.welcome && s.speak) {
        setTimeout(function () { App.sayDirect("All systems online, sir. What are we working on today?"); }, 1800);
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
            if (J.settings.get().speak) { J.speech.speak(s); spoke = true; }
          },
        });
        J.addLog("jarvis", reply);
        J.ui.caption(shown || reply, 7000);
      } catch (e) {
        if (e && e.name === "AbortError") { J.addLog("sys", "(रोक दिया)"); }
        else {
          var msg = errText(e);
          J.addLog("sys", msg + (e && e.detail ? "  [" + e.detail + "]" : ""));
          J.ui.caption(msg, 8000);
          if (J.settings.get().speak) J.speech.speak(msg);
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
        J.ui.caption("सुन रहा हूँ…", 0);
        var text = await J.speech.listen();
        if (!text) { J.ui.caption("कुछ सुनाई नहीं दिया।", 2500); return; }
        await App.handleText(text);
      } catch (e) {
        var msg = errText(e);
        J.addLog("sys", msg); J.ui.caption(msg, 8000);
      }
    },
  };
  J.on("partial", function (t) { if (listening) J.ui.caption(t || "सुन रहा हूँ…", 0); });
  J.on("note", function (kind, path) { J.ui.toast("memory: " + path); });
})();
