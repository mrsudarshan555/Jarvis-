/* Speech: Gemini voice (default) or Android text-to-speech, plus speech recognition through the native bridge,
 * with browser fallbacks so the same code runs in a desktop test. */
(function () {
  "use strict";
  var J = window.J;
  var seq = 0, pending = {}, nativeWait = {}, listener = null;

  // Gemini prebuilt voices, by character. Male first: the default is Charon.
  var GEMINI_VOICES = {
    male: [["Charon", "Informative"], ["Orus", "Firm"], ["Iapetus", "Clear"], ["Alnilam", "Firm"], ["Schedar", "Even"],
      ["Achird", "Friendly"], ["Sadaltager", "Knowledgeable"], ["Rasalgethi", "Informative"], ["Algieba", "Smooth"],
      ["Algenib", "Gravelly"], ["Umbriel", "Easy-going"], ["Puck", "Upbeat"], ["Fenrir", "Excitable"],
      ["Enceladus", "Breathy"], ["Zubenelgenubi", "Casual"], ["Sadachbia", "Lively"]],
    female: [["Zephyr", "Bright"], ["Kore", "Firm"], ["Leda", "Youthful"], ["Aoede", "Breezy"], ["Callirrhoe", "Easy-going"],
      ["Autonoe", "Bright"], ["Despina", "Smooth"], ["Erinome", "Clear"], ["Laomedeia", "Upbeat"], ["Achernar", "Soft"],
      ["Gacrux", "Mature"], ["Pulcherrima", "Forward"], ["Vindemiatrix", "Gentle"], ["Sulafat", "Warm"]],
  };
  var DEFAULT_GEM_MODEL = "gemini-3.8-flash-tts";
  var LEGACY_GEM_MODEL = "gemini-2.5-flash-preview-tts";
  var GEM_BASE = "https://generativelanguage.googleapis.com/v1beta";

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
  // music ducks while a sentence or the Live voice is playing (desktop backtalk parity)
  var duckOn = false, duckOffT = 0;
  function syncDuck() {
    var n = J.native && J.native();
    if (!n || typeof n.duck !== "function") return;
    var want = countPending() > 0 || !!(J.live && J.live.speaking && J.live.speaking());
    clearTimeout(duckOffT);
    if (want) {
      if (!duckOn) { duckOn = true; try { n.duck(true); } catch (e) {} }
      return;
    }
    duckOffT = setTimeout(function () {
      if (countPending() > 0 || !!(J.live && J.live.speaking && J.live.speaking())) return;
      if (duckOn) { duckOn = false; try { n.duck(false); } catch (e) {} }
    }, 1400);
  }
  function changed() { J.emit("speakchange", countPending() > 0); syncDuck(); }

  /* ------------------------------ Gemini voice ------------------------------ */
  var G = { ctx: null, chain: Promise.resolve(), gen: 0, ctl: new AbortController(), src: null, apiIdx: 0, coolUntil: 0 };

  function gemWanted() { return J.settings.get().voiceEngine === "gemini" && !!J.settings.gemKey(); }
  function curVoice() { return J.settings.get().gemVoice || "Charon"; }
  function audioCtx() {
    if (!G.ctx) G.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (G.ctx.state === "suspended") { try { G.ctx.resume(); } catch (e) {} }
    return G.ctx;
  }
  function b64ToBytes(b64) {
    var bin = atob(b64), n = bin.length, u = new Uint8Array(n);
    for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  // raw 16-bit little-endian mono PCM -> AudioBuffer
  function pcmToBuffer(bytes, rate) {
    var c = audioCtx(), n = bytes.length >> 1;
    var buf = c.createBuffer(1, n, rate || 24000), ch = buf.getChannelData(0);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    for (var i = 0; i < n; i++) ch[i] = dv.getInt16(i * 2, true) / 32768;
    return buf;
  }
  // Gemini answers with WAV or raw PCM depending on the endpoint; handle both
  async function toBuffer(b64, mime) {
    var bytes = b64ToBytes(b64);
    if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return await audioCtx().decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
    var m = /rate=(\d+)/i.exec(mime || "");
    return pcmToBuffer(bytes, m ? parseInt(m[1], 10) : 24000);
  }
  function errMsg(body) {
    try { var j = JSON.parse(body); return String((j.error && (j.error.message || j.error)) || body).slice(0, 160); }
    catch (e) { return String(body).slice(0, 160); }
  }
  // Ways to ask for speech, tried in order until one works (the winner is remembered):
  // the newer Interactions API, the classic generateContent, then the older preview model.
  function attempts() {
    var m = J.settings.get().gemModel || DEFAULT_GEM_MODEL;
    return [{ api: "interactions", model: m }, { api: "generate", model: m }, { api: "generate", model: LEGACY_GEM_MODEL }];
  }
  async function callGemini(att, text, voice, signal) {
    var url, body;
    if (att.api === "interactions") {
      url = GEM_BASE + "/interactions";
      body = {
        model: att.model,
        input: [{ type: "user_input", content: [{ type: "text", text: text }] }],
        response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
        generation_config: { speech_config: [{ voice: voice }] },
      };
    } else {
      url = GEM_BASE + "/models/" + encodeURIComponent(att.model) + ":generateContent";
      body = {
        contents: [{ parts: [{ text: text }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      };
    }
    var res = await fetch(url, {
      method: "POST", signal: signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": J.settings.gemKey() },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      var e = new Error("HTTP " + res.status + " " + errMsg(await res.text()));
      e.status = res.status; throw e;
    }
    var j = await res.json(), b64 = null, mime = "";
    if (att.api === "interactions") {
      (j.steps || []).forEach(function (st) {
        if (st.type === "model_output") (st.content || []).forEach(function (c) {
          if (c.type === "audio" && c.data) { b64 = c.data; mime = c.mime_type || ""; }
        });
      });
    } else {
      var parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
      parts.forEach(function (p) { if (p.inlineData && p.inlineData.data) { b64 = p.inlineData.data; mime = p.inlineData.mimeType || ""; } });
    }
    if (!b64) throw new Error("no audio in the response");
    return toBuffer(b64, mime);
  }
  async function fetchAudio(text, voice, signal) {
    var list = attempts(), lastErr;
    for (var k = 0; k < list.length; k++) {
      var i = (G.apiIdx + k) % list.length;
      try {
        var b;
        try { b = await callGemini(list[i], text, voice, signal); }
        catch (e1) {
          // one quick retry for a dropped connection, a server hiccup or a per-minute limit
          if (e1 && e1.name === "AbortError") throw e1;
          if (e1 && (!e1.status || e1.status >= 500 || e1.status === 429)) {
            await new Promise(function (r) { setTimeout(r, e1.status === 429 ? 2500 : 700); });
            if (signal && signal.aborted) throw e1;
            b = await callGemini(list[i], text, voice, signal);
          } else throw e1;
        }
        G.apiIdx = i;
        return b;
      } catch (e) {
        if (e && e.name === "AbortError") throw e;
        lastErr = e;
        // a bad key, a quota limit: another request shape will not fix those
        if (e && (e.status === 401 || e.status === 403 || e.status === 429 || /api key/i.test(e.message))) throw e;
      }
    }
    throw lastErr;
  }
  function playBuffer(buf) {
    return new Promise(function (resolve) {
      var c = audioCtx(), s = c.createBufferSource();
      s.buffer = buf; s.connect(c.destination);
      G.src = s;
      s.onended = function () { if (G.src === s) G.src = null; resolve(); };
      s.start();
    });
  }
  function gemFailed(e) {
    var fb = !!J.settings.get().voiceFallback;
    if (fb) G.coolUntil = Date.now() + 20000;   // phone voice for a short while instead of failing every sentence
    var msg = J.t(fb ? "gemFail" : "gemFailQuiet", { msg: (e && e.message) || e });
    J.addLog("sys", msg);
    if (J.ui && J.ui.toast && Date.now() - (G.lastToast || 0) > 8000) { G.lastToast = Date.now(); J.ui.toast(msg); }
  }
  // sentences are fetched in parallel (so the next one is ready) but played strictly in order
  function gemQueue(t, id, lang) {
    var gen = G.gen, p = fetchAudio(t, curVoice(), G.ctl.signal);
    p.catch(function () {});
    G.chain = G.chain.then(async function () {
      if (gen !== G.gen) return;
      try {
        var buf = await p;
        if (gen !== G.gen) return;
        await playBuffer(buf);
      } catch (e) {
        if (gen !== G.gen || (e && e.name === "AbortError")) return;
        gemFailed(e);
        if (J.settings.get().voiceFallback) { await playNative(t, lang, id); return; }
        delete pending[id]; changed();
        return;
      }
      if (gen === G.gen) { delete pending[id]; changed(); }
    }).catch(function () {});
  }

  /* ------------------------------ phone / browser voice ------------------------------ */
  // resolves when the sentence has been spoken
  function playNative(t, lang, id) {
    return new Promise(function (resolve) {
      var n = J.native();
      function fin() { delete pending[id]; delete nativeWait[id]; changed(); resolve(); }
      if (n) { nativeWait[id] = fin; n.speak(t, lang, id); return; }
      if ("speechSynthesis" in window) {
        var u = new SpeechSynthesisUtterance(t); u.lang = lang;
        u.onend = u.onerror = fin;
        speechSynthesis.speak(u);
        // some browsers never fire events; never leave the face stuck "speaking"
        setTimeout(function () { if (pending[id]) fin(); }, 4000 + t.length * 120);
      } else { setTimeout(fin, 400); }
    });
  }

  var S = J.speech = {
    GEMINI_VOICES: GEMINI_VOICES,
    clean: clean,
    // first-run intro: always an Indian voice for Hinglish, and tell when sound has really begun
    introSay: function (t) {
      var id = String(++seq); pending[id] = true; changed();
      if (gemWanted()) gemQueue(t, id, "hi-IN"); else playNative(t, "hi-IN", id);
    },
    introStarted: function () { return !gemWanted() || !!G.src; },
    speaking: function () { return countPending() > 0 || !!(J.live && J.live.speaking()); },
    syncDuck: syncDuck,
    // wake the audio engine from a tap, so later speech is allowed to play
    unlock: function () { try { audioCtx(); } catch (e) {} },
    // The first sentence goes out at once; the ones that follow within a moment are joined into a single
    // request, so a long answer costs a few Gemini calls instead of one per sentence (free quota is small).
    speak: function (text) {
      // Gemini Live engine: Gemini talks by itself in real time; no per-sentence TTS and no phone voice
      if (J.live && J.live.wanted()) return;
      var t = clean(text);
      if (!t) return;
      if (!gemWanted()) { S._speakNow(t); return; }
      if (countPending() === 0 && !S._buf) { S._speakNow(t); return; }
      S._buf = S._buf ? S._buf + " " + t : t;
      clearTimeout(S._timer);
      if (S._buf.length > 220) S._flush();
      else S._timer = setTimeout(S._flush, 900);
    },
    _flush: function () {
      clearTimeout(S._timer);
      var b = S._buf; S._buf = "";
      if (b) S._speakNow(b);
    },
    _speakNow: function (t) {
      var id = String(++seq), lang = ttsLang(t);
      pending[id] = true; changed();
      if (!gemWanted()) {
        if (J.settings.get().voiceEngine === "gemini" && !S._warnedKey && J.ui && J.ui.toast) { S._warnedKey = true; J.ui.toast(J.t("gemNoKey")); }
        playNative(t, lang, id); return;
      }
      if (Date.now() < G.coolUntil) { G.chain = G.chain.then(function () { return playNative(t, lang, id); }).catch(function () {}); return; }
      gemQueue(t, id, lang);
    },
    stop: function () {
      clearTimeout(S._timer); S._buf = "";
      G.gen++;
      try { G.ctl.abort(); } catch (e) {}
      G.ctl = new AbortController();
      if (G.src) { try { G.src.onended = null; G.src.stop(); } catch (e) {} G.src = null; }
      G.chain = Promise.resolve();
      nativeWait = {};
      var n = J.native();
      if (n) n.stopSpeaking(); else if ("speechSynthesis" in window) speechSynthesis.cancel();
      pending = {}; changed();
    },
    // Settings "Test voice": throws with a readable reason when Gemini does not work
    gemTest: async function () {
      if (!J.settings.gemKey()) throw new Error(J.t("gemNoKey"));
      G.coolUntil = 0;
      var buf = await fetchAudio(J.t("testLine"), curVoice(), null);
      await playBuffer(buf);
    },
    canListen: function () {
      return !!J.native() || !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    },
    // resolves with the recognised text ("" when nothing was heard)
    listen: function () { return S._listen(false); },
    // quiet microphone pass for the wake word: no "listening" UI, no state change
    wakeListen: function () { return S._listen(true); },
    _listen: function (quiet) {
      return new Promise(function (resolve, reject) {
        var lang = J.settings.get().sttLang, n = J.native();
        listener = { resolve: resolve, reject: reject, quiet: !!quiet };
        if (!quiet) J.emit("listening", true);
        if (n) { n.startListening(lang); return; }
        var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { S._done(null, "unsupported"); return; }
        var r = new SR(); r.lang = lang; r.interimResults = !quiet; r.maxAlternatives = 1;
        var last = "";
        r.onresult = function (e) {
          var s = ""; for (var i = 0; i < e.results.length; i++) s += e.results[i][0].transcript;
          last = s; if (!quiet) J.emit("partial", s);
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
      if (l && !l.quiet) J.emit("listening", false);
      if (!l) return;
      if (err && err !== "no_match" && err !== "timeout" && err !== "no-speech" && err !== "aborted") {
        var e = new Error(err); e.code = err; l.reject(e);
      } else l.resolve(text || "");
    },
  };

  // callbacks the Android side calls
  function ttsEnded(id) {
    var w = nativeWait[id];
    if (w) w(); else { delete pending[id]; changed(); }
  }
  window.__native = {
    onTtsStart: function () { changed(); },
    onTtsDone: ttsEnded,
    onTtsError: ttsEnded,
    onSttPartial: function (t) { J.emit("partial", t); },
    onSttFinal: function (t) { S._done(t, null); },
    onSttError: function (code) { S._done(null, code); },
    onSttRms: function (v) { window.JBus.micLevel = Math.max(0, Math.min(1, v)); },
  };
})();
