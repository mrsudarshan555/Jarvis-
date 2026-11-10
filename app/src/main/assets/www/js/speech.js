/* Speech: Android text-to-speech and speech recognition through the native bridge,
 * with browser fallbacks so the same code runs in a desktop test. */
(function () {
  "use strict";
  var J = window.J;
  var seq = 0, pending = {}, listener = null;

  function clean(t) {
    return String(t)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[*_#`>~|]+/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
      .replace(/\s+/g, " ").trim();
  }
  function ttsLang(text) {
    var s = J.settings.get();
    return J.devanagari(text) ? "hi-IN" : s.ttsEn;
  }
  function countPending() { return Object.keys(pending).length; }
  function changed() { J.emit("speakchange", countPending() > 0); }

  var S = J.speech = {
    clean: clean,
    speaking: function () { return countPending() > 0; },
    speak: function (text) {
      var t = clean(text);
      if (!t) return;
      var id = String(++seq), lang = ttsLang(t), n = J.native();
      pending[id] = true; changed();
      if (n) { n.speak(t, lang, id); return; }
      if ("speechSynthesis" in window) {
        var u = new SpeechSynthesisUtterance(t); u.lang = lang;
        u.onend = u.onerror = function () { delete pending[id]; changed(); };
        speechSynthesis.speak(u);
        // some browsers never fire events; never leave the face stuck "speaking"
        setTimeout(function () { if (pending[id]) { delete pending[id]; changed(); } }, 4000 + t.length * 120);
      } else { setTimeout(function () { delete pending[id]; changed(); }, 400); }
    },
    stop: function () {
      var n = J.native();
      if (n) n.stopSpeaking(); else if ("speechSynthesis" in window) speechSynthesis.cancel();
      pending = {}; changed();
    },
    canListen: function () {
      return !!J.native() || !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    },
    // resolves with the recognised text ("" when nothing was heard)
    listen: function () {
      return new Promise(function (resolve, reject) {
        var lang = J.settings.get().sttLang, n = J.native();
        listener = { resolve: resolve, reject: reject };
        J.emit("listening", true);
        if (n) { n.startListening(lang); return; }
        var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { S._done(null, "unsupported"); return; }
        var r = new SR(); r.lang = lang; r.interimResults = true; r.maxAlternatives = 1;
        var last = "";
        r.onresult = function (e) {
          var s = ""; for (var i = 0; i < e.results.length; i++) s += e.results[i][0].transcript;
          last = s; J.emit("partial", s);
        };
        r.onerror = function (e) { S._done(null, e.error || "error"); };
        r.onend = function () { S._done(last, null); };
        S._browserRec = r; r.start();
      });
    },
    cancelListen: function () {
      var n = J.native();
      if (n) n.stopListening(); else if (S._browserRec) { try { S._browserRec.stop(); } catch (e) {} }
    },
    _done: function (text, err) {
      var l = listener; listener = null;
      J.emit("listening", false);
      if (!l) return;
      if (err && err !== "no_match" && err !== "timeout" && err !== "no-speech" && err !== "aborted") {
        var e = new Error(err); e.code = err; l.reject(e);
      } else l.resolve(text || "");
    },
  };

  // callbacks the Android side calls
  window.__native = {
    onTtsStart: function () { changed(); },
    onTtsDone: function (id) { delete pending[id]; changed(); },
    onTtsError: function (id) { delete pending[id]; changed(); },
    onSttPartial: function (t) { J.emit("partial", t); },
    onSttFinal: function (t) { S._done(t, null); },
    onSttError: function (code) { S._done(null, code); },
    onSttRms: function (v) { window.JBus.micLevel = Math.max(0, Math.min(1, v)); },
  };
})();
