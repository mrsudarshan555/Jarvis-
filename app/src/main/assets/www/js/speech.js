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
  function changed() { J.emit("speakchange", countPending() > 0); }

  /* ------------------------------ Gemini voice ------------------------------ */
  var G = { ctx: null, chain: Promise.resolve(), gen: 0, ctl: new AbortController(), src: null, apiIdx: 0, coolUntil: 0 };

  function gemWanted() { return !!J.settings.gemKey(); }   // the phone / browser voice is gone: Gemini or silence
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
    var list = attempts(), lastErr, limited = {};
    for (var k = 0; k < list.length; k++) {
      var i = (G.apiIdx + k) % list.length;
      if (limited[list[i].model]) continue;       // that model's quota is gone: another request shape will not help
      try {
        var b = await callGemini(list[i], text, voice, signal);
        G.apiIdx = i;
        return b;
      } catch (e) {
        if (e && e.name === "AbortError") throw e;
        lastErr = e;
        // a quota limit belongs to one voice model: the other voice model has its own quota, so try that one
        if (e && e.status === 429) { limited[list[i].model] = true; continue; }
        // a bad key: nothing else will fix that
        if (e && (e.status === 401 || e.status === 403 || /api key/i.test(e.message))) throw e;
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
  // "Please retry in 1h15m57s" -> milliseconds
  function retryMs(msg) {
    var m = /retry in\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:([\d.]+)s)?/i.exec(String(msg || ""));
    if (!m || (!m[1] && !m[2] && !m[3])) return 0;
    return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
  }
  function hhmm(ms) { var d = new Date(ms); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function gemFailed(e) {
    var msg = (e && e.message) || String(e);
    var quota = !!(e && (e.status === 429 || /quota|rate limit|RESOURCE_EXHAUSTED/i.test(msg)));
    var wait = retryMs(msg) || (quota ? 30 * 60000 : 20000);
    var wasQuiet = Date.now() < G.coolUntil;
    G.coolUntil = Date.now() + wait;
    if (wasQuiet) return;                          // already told the user, do not repeat
    var text = quota ? J.t("gemQuota", { time: hhmm(G.coolUntil) }) : J.t("gemFail", { msg: msg.slice(0, 160) });
    J.addLog("sys", quota ? text + "  [" + msg.slice(0, 200) + "]" : text);
    if (J.ui && J.ui.toast) J.ui.toast(text);
  }
  // one request per reply (the free voice quota is tiny): the sentences of a reply are joined, long ones cut at a sentence end
  function splitText(t, max) {
    var out = [];
    while (t.length > max) {
      var cut = Math.max(t.lastIndexOf(". ", max), t.lastIndexOf("? ", max), t.lastIndexOf("! ", max), t.lastIndexOf("। ", max));
      if (cut < max * 0.4) cut = t.lastIndexOf(" ", max);
      if (cut < 1) cut = max;
      out.push(t.slice(0, cut + 1).trim());
      t = t.slice(cut + 1).trim();
    }
    if (t) out.push(t);
    return out;
  }
  function gemQueue(t, id) {
    var gen = G.gen, p = fetchAudio(t, curVoice(), G.ctl.signal);
    p.catch(function () {});
    G.chain = G.chain.then(async function () {
      if (gen !== G.gen) return;
      try {
        var buf = await p;
        if (gen !== G.gen) return;
        await playBuffer(buf);
      } catch (e) {
        if (gen !== G.gen || (e && e.name === "AbortError")) { return; }
        gemFailed(e);                              // text stays on screen; no other voice takes over
      }
      if (gen === G.gen) { delete pending[id]; changed(); }
    }).catch(function () {});
  }
  var Q = { buf: "", id: null, timer: null };
  function sendBuf() {
    clearTimeout(Q.timer); Q.timer = null;
    var t = Q.buf, id = Q.id; Q.buf = ""; Q.id = null;
    if (!t || !id) return;
    var parts = splitText(t, 700);
    delete pending[id];
    parts.forEach(function (p) { var pid = String(++seq); pending[pid] = true; gemQueue(p, pid); });
    changed();
  }

  var S = J.speech = {
    GEMINI_VOICES: GEMINI_VOICES,
    clean: clean,
    speaking: function () { return countPending() > 0; },
    // opts.hold: more sentences of the same reply may follow, collect them (call flush() at the end of the reply)
    speak: function (text, opts) {
      var t = clean(text);
      if (!t) return;
      if (!gemWanted()) {
        if (!G.hinted) { G.hinted = true; J.addLog("sys", J.t("voiceOff")); if (J.ui && J.ui.toast) J.ui.toast(J.t("voiceOff")); }
        return;
      }
      if (Date.now() < G.coolUntil) return;        // out of quota or failing: text only, no new request
      Q.buf += (Q.buf ? " " : "") + t;
      if (!Q.id) { Q.id = String(++seq); pending[Q.id] = true; changed(); }
      clearTimeout(Q.timer);
      if (!(opts && opts.hold) || Q.buf.length >= 450) { sendBuf(); return; }
      Q.timer = setTimeout(sendBuf, 8000);         // safety net in case the reply never says it is finished
    },
    flush: function () { sendBuf(); },
    stop: function () {
      G.gen++;
      try { G.ctl.abort(); } catch (e) {}
      G.ctl = new AbortController();
      if (G.src) { try { G.src.onended = null; G.src.stop(); } catch (e) {} G.src = null; }
      G.chain = Promise.resolve();
      clearTimeout(Q.timer); Q.timer = null; Q.buf = ""; Q.id = null;
      nativeWait = {};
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
