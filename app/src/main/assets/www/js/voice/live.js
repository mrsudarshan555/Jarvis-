/* Live voice: Gemini Live through the native bridge (LiveService.kt). The phone streams the microphone to
 * Gemini and plays its voice in real time; this file declares the StonicX tools to Gemini, runs the tool calls
 * through the existing executor (J.brain.runTool) and shows state, transcript and errors in the UI. */
(function () {
  "use strict";
  var J = window.J;
  var MODELS = ["gemini-3.8-live", "gemini-3.1-flash-live-preview"];
  var state = "idle", active = false, flushPending = false, flushTimer = null;
  var jsonProps = {};       // tool name -> top-level props that were sent to Gemini as JSON strings

  function native() { var n = J.native(); return n && n.liveStart ? n : null; }
  function micUi(on) { var b = document.getElementById("storyTap"); if (b) b.classList.toggle("convo", !!on); }
  function setState(s) {
    state = s;
    var map = { connecting: "thinking", listening: "listening", thinking: "thinking", speaking: "speaking", idle: "idle", error: "idle" };
    window.JBus.setState(map[s] || "idle");
    if (s === "idle" || s === "error") window.JBus.micLevel = 0;
    J.emit("livestate", s);
    if (J.speech && J.speech.syncDuck) J.speech.syncDuck();
  }
  function caption(text, ms) { if (J.ui && J.ui.caption) J.ui.caption(text, ms); }

  /* ---------- tool declarations: OpenAI-style schemas -> Gemini function declarations ---------- */
  function conv(sc, top, name, prop) {
    if (!sc || typeof sc !== "object") return { type: "STRING" };
    var t = String(sc.type || "string").toLowerCase(), o = {};
    if (t === "object") {
      var props = sc.properties || {}, keys = Object.keys(props);
      if (!keys.length) {                    // Gemini rejects an OBJECT without properties: pass it as a JSON string
        if (top && prop) (jsonProps[name] = jsonProps[name] || []).push(prop);
        return { type: "STRING", description: (sc.description ? sc.description + " " : "") + "(give this as a JSON string)" };
      }
      o.type = "OBJECT"; o.properties = {};
      keys.forEach(function (k) { o.properties[k] = conv(props[k], false, name, k); });
      if (sc.required && sc.required.length) o.required = sc.required.slice();
    } else if (t === "array") {
      o.type = "ARRAY"; o.items = conv(sc.items || { type: "string" }, false, name, null);
    } else {
      o.type = { string: "STRING", number: "NUMBER", integer: "INTEGER", boolean: "BOOLEAN" }[t] || "STRING";
      if (sc.enum && sc.enum.length) o.enum = sc.enum.map(String);
    }
    if (sc.description) o.description = String(sc.description);
    return o;
  }

  var ASK_BRAIN = {
    name: "ask_brain",
    description: "Send what the user said to the Brain, which does ALL the thinking and acting. Pass the user's words exactly as spoken. It returns the full reply; read that reply aloud to the user.",
    parameters: { type: "OBJECT", properties: { text: { type: "STRING", description: "The full question or task for the Brain" } }, required: ["text"] },
  };

  function declarations() {
    jsonProps = {};
    var seen = {}, out = [];
    J.brain.toolList().forEach(function (tl) {
      var f = tl.function; if (!f || seen[f.name]) return; seen[f.name] = 1;
      if (f.name === "run_tool") {
        out.push({ name: "run_tool", description: f.description + " Give the arguments as a JSON string in args_json.",
          parameters: { type: "OBJECT", properties: {
            name: { type: "STRING", description: "Tool name" },
            args_json: { type: "STRING", description: "Arguments as a JSON object string, e.g. {\"query\":\"cricket\"}" } }, required: ["name"] } });
        return;
      }
      var d = { name: f.name, description: String(f.description || f.name).slice(0, 1000) };
      var p = conv(f.parameters, true, f.name, null);
      if (p && p.properties && Object.keys(p.properties).length) d.parameters = p;
      out.push(d);
    });
    // Gemini only listens and speaks. With a Brain available it gets ONE tool, ask_brain; everything else
    // (answers, phone actions, search, notes, building) runs in the Brain through its own tools.
    if (brainReady()) return [ASK_BRAIN];
    return out;
  }
  function brainReady() { var a = J.settings.active(); return !!(a.key && a.base && a.model); }

  /* ---------- tool execution ---------- */
  function withTimeout(p, ms, msg) {
    return Promise.race([p, new Promise(function (res) { setTimeout(function () { res(msg); }, ms); })]);
  }
  async function askBrain(text) {
    if (!brainReady()) return "ERROR: " + J.t("liveBrainMissing");
    try {
      var r = await J.brain.ask(String(text || ""), {});
      return r || "(no reply)";
    } catch (e) { return "ERROR: " + ((e && e.message) || e) + (e && e.detail ? " [" + e.detail + "]" : ""); }
  }
  async function execTool(id, name, argsJson) {
    var args = {}, out;
    try { args = JSON.parse(argsJson || "{}") || {}; } catch (e) {}
    J.addLog("sys", "🎙 " + name + " " + String(argsJson || "").slice(0, 120));
    try {
      if (name === "ask_brain") out = await withTimeout(askBrain(args.text), 150000, "ERROR: " + J.t("liveBrainSlow"));
      else {
        if (name === "run_tool" && args.args_json != null) {
          try { args.args = JSON.parse(args.args_json); } catch (e) { args.args = {}; }
          delete args.args_json;
        }
        (jsonProps[name] || []).forEach(function (k) {
          if (typeof args[k] === "string") { try { args[k] = JSON.parse(args[k]); } catch (e) {} }
        });
        out = await J.brain.runTool(name, args);
        if (/^phone_/.test(name) || (name === "run_tool" && /^phone_/.test(String(args.name || "")))) scheduleFlush();
      }
    } catch (e) { out = "ERROR: " + ((e && e.message) || e); }
    out = String(out == null ? "" : out).slice(0, 12000);
    var res = /^ERROR/.test(out) ? { error: out } : { result: out };
    try { J.native().liveToolResult(id, name, JSON.stringify(res)); } catch (e) {}
  }
  // calls / app launches wait until StonicX has finished talking (phone.js holds them until flush)
  function scheduleFlush() {
    flushPending = true;
    clearTimeout(flushTimer);
    flushTimer = setTimeout(doFlush, 20000);
  }
  function doFlush() {
    clearTimeout(flushTimer);
    if (!flushPending) return;
    flushPending = false;
    try { J.phone.flush(); } catch (e) {}
  }

  /* ---------- errors ---------- */
  function onError(code, detail, fatal) {
    var msg = J.t("liveErr" + code, { detail: detail || "" });
    if (msg === "liveErr" + code) msg = J.t("liveErrSERVER", { detail: code + " " + (detail || "") });
    J.addLog("sys", msg);
    caption(msg, fatal ? 12000 : 5000);
    if (fatal && J.ui && J.ui.toast) J.ui.toast(msg);
    J.emit("liveerror", code, msg, !!fatal);
    if (fatal) { active = false; micUi(false); setState("idle"); }
  }

  /* ---------- events from the Android side ---------- */
  var N = window.__native = window.__native || {};
  N.onLiveState = function (s) {
    if (s === "idle") { active = false; micUi(false); }
    else if (s !== "error") { active = true; micUi(true); }
    if (s === "error") { active = false; micUi(false); }
    setState(s);
    if (s === "listening") caption(J.t("listening"), 0);
    else if (s === "connecting") caption(J.t("liveConnecting"), 0);
    if (s === "idle" && flushPending) doFlush();
  };
  N.onLiveTranscript = function (role, text, final) {
    if (role === "user") {
      if (!text) return;
      if (final) J.addLog("user", text); else caption(text, 0);
    } else {
      if (!final) { if (text) caption(text, 0); return; }
      if (text) { J.addLog("jarvis", text); caption(text, 7000); }
      else doFlush();                                      // empty final = the turn is over
    }
  };
  N.onLiveToolCall = function (id, name, argsJson) { execTool(id, name, argsJson); };
  N.onLiveError = onError;
  N.onLiveLevel = function (mic) { if (state === "listening") window.JBus.micLevel = Math.max(0, Math.min(1, mic)); };

  /* ---------- public API ---------- */
  var L = J.live = {
    MODELS: MODELS,
    wanted: function () { return J.settings.get().voiceEngine === "gemini" && !!J.settings.gemKey() && !!native(); },
    active: function () { return active; },
    speaking: function () { return state === "speaking"; },
    state: function () { return state; },
    start: async function () {
      var n = native();
      if (!n) { onError("NATIVE", "", true); return; }
      var key = J.settings.gemKey();
      if (!key) { onError("KEY_MISSING", "", true); return; }
      if (active) return;
      active = true; micUi(true); setState("connecting"); caption(J.t("liveConnecting"), 0);
      try { J.app.interrupt(); } catch (e) {}
      try {
        var s = J.settings.get();
        var pref = (s.liveModel || MODELS[0]).trim().replace(/^models\//, "");
        var models = [pref].concat(MODELS.filter(function (m) { return m !== pref; }));
        var decl = declarations();
        var prompt;
        if (brainReady()) prompt = J.t("liveRelay");           // voice-only role: the Brain does the thinking
        else prompt = (await J.persona.build()) + "\n\n=== " + J.t("liveNote");
        n.liveStart(JSON.stringify({ key: key, models: models, voice: s.gemVoice || "Charon", prompt: prompt, tools: decl }));
        J.ui.toast(J.t("liveOn"));
      } catch (e) { onError("CONNECT_FAILED", (e && e.message) || String(e), true); }
    },
    stop: function () {
      var n = native();
      if (n) { try { n.liveStop(); } catch (e) {} }
      active = false; micUi(false); setState("idle");
      doFlush();
      J.ui.toast(J.t("liveOff"));
    },
    // tap while StonicX talks: cut in (the session stays open). Tap otherwise: stop the conversation.
    tap: function () {
      J.speech.unlock();
      if (!active) { L.start(); return; }
      if (state === "speaking") { try { J.native().liveInterrupt(); } catch (e) {} return; }
      L.stop();
    },
    interrupt: function () { try { J.native().liveInterrupt(); } catch (e) {} },
    // speak a reply that the Brain wrote for a TYPED message while the voice session is open
    say: function (text) {
      var n = native();
      if (!active || !n || !n.liveSendText || !text) return false;
      try { n.liveSendText(J.t("liveSay") + "\n\n" + String(text).slice(0, 4000)); return true; } catch (e) { return false; }
    },
    // Settings "Test voice": open a real Live session, wait until Gemini accepts it, then close it again
    test: function () {
      return new Promise(function (resolve, reject) {
        if (!native()) { reject(new Error(J.t("liveErrNATIVE"))); return; }
        var done = false;
        function fin(err) {
          if (done) return; done = true; clearTimeout(tm);
          if (err) reject(err); else { L.stop(); resolve(); }
        }
        var tm = setTimeout(function () { fin(new Error(J.t("liveErrTIMEOUT"))); try { L.stop(); } catch (e) {} }, 15000);
        var off1 = function (s) { if (s === "listening") fin(null); };
        var off2 = function (code, msg, fatal) { if (fatal) fin(new Error(msg)); };
        J.on("livestate", off1); J.on("liveerror", off2);
        L.start();
      });
    },
  };

  // the page was reloaded while the service kept running: pick the session up again
  try {
    var n0 = native();
    if (n0 && n0.liveStatus) {
      var st = JSON.parse(n0.liveStatus());
      if (st.running) { active = true; micUi(true); setState(st.state || "listening"); }
    }
  } catch (e) {}
})();
