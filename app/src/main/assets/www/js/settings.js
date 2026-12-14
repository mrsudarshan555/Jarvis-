/* Settings: provider presets, keys, model, face, voice options. */
(function () {
  "use strict";
  var J = window.J;
  var KEY = "jarvis.settings.v1";

  var PRESETS = {
    openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
    groq:       { label: "Groq", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
    openai:     { label: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    gemini:     { label: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash" },
    local:      { label: "Local model", base: "http://127.0.0.1:8080/v1", model: "local" },
    custom:     { label: "Custom", base: "", model: "" },
  };

  var DEFAULTS = {
    provider: "custom",
    providers: {},            // per provider: {base, key, model}
    face: "board",
    lang: "en",               // app language: English by default
    sttLang: "hi-IN",
    ttsEn: "en-GB",
    voiceEngine: "gemini",    // gemini | android
    gemVoice: "Charon",       // a male Gemini voice by default
    gemKey: "",
    gemModel: "gemini-3.8-flash-tts",   // old per-sentence TTS model (only used by the legacy engine)
    liveModel: "gemini-3.8-live",        // Gemini Live model; the other Live model is the automatic fallback
    phone: true,              // let the model control the phone
    confirmSms: true,         // ask on screen before an SMS goes out
    builder: true,            // websites / apps / documents tools
    codeOverlay: true,        // green live-code overlay switches on by itself while code is written
    coderCheck: true,         // after a website is built, look at the real page and fix what is visibly broken
    ghToken: "",              // GitHub token for APK builds / publishing
    ghPrivate: true,          // new GitHub repositories are private
    screen: true,             // screen tools (needs the accessibility service switched on in Android)
    visionModel: "",          // optional model that can look at pictures, for look_at_screen (default: the brain model)
    countryCode: "91",        // added to local numbers when opening WhatsApp chats
    tgToken: "",              // Telegram bot token, for telegram_send_message
    tgChat: "",               // Telegram chat id
    voiceFallback: false,     // when Gemini voice fails: stay quiet and show the error (true = phone voice)
    speak: true,
    welcome: true,
    lite: true,               // performance mode only: fewer pixels, never a stretched half-size canvas
    faceSound: true,          // ai-visualizer thinking sound inside the face
    faceFps: false,           // little FPS readout on the face (diagnostics)
    faceSize: "fit",          // fit | large | small — how big the character sits on screen
    layout: "tv",             // "tv" = wide board (default), "phone" = portrait chat
    phoneTheme: "auto",       // phone layout: auto | dark | light
    phoneSpeak: false,        // phone layout: also read typed replies aloud
    autoLearn: true,          // save lasting facts from the chat by itself
    vertical: false,          // retired portrait home; the circuit board is the home again
    verticalPicked: true,     // old installs are migrated off the portrait home once
    wake: false,              // keep listening for "Hey StonicX" / "Hey Roamies" while the app is open
    wakeWords: "stonicx,stonic,stonix,stonique,hey stonicx,ok stonicx,are you there,roamies,hey roamies,ok roamies",
    temperature: 0.7,
    name: "STONICX",
  };

  var cur = null;
  function load() {
    var s = J.ls.get(KEY, null) || {};
    cur = Object.assign({}, DEFAULTS, s);
    cur.providers = Object.assign({}, s.providers || {});
    // The assistant was renamed to StonicX; carry old installs over once.
    var renamed = false;
    if (cur.name === "JARVIS" || cur.name === "Jarvis") { cur.name = DEFAULTS.name; renamed = true; }
    if (cur.wakeWords === "jarvis,jarvis,hey jarvis,ok jarvis,are you there") { cur.wakeWords = DEFAULTS.wakeWords; renamed = true; }
    // v1.18 adds the Roamies wake word to existing installs once.
    if (!s.roamiesWake) {
      cur.wakeWords = String(cur.wakeWords || DEFAULTS.wakeWords) + ",roamies,hey roamies,ok roamies";
      cur.roamiesWake = true;
      renamed = true;
    }
    // Older installs defaulted to OpenRouter even with no key. Do not make it look
    // like a key/provider was preloaded: start at Custom until the user picks one.
    if (!s.providerPicked && cur.provider === "openrouter" && !cleanKey(((s.providers || {}).openrouter || {}).key)) {
      cur.provider = "custom";
      renamed = true;
    }
    // The portrait home was removed; move old installs back to the board once.
    if (cur.vertical !== false || s.verticalPicked !== true) {
      cur.vertical = false;
      cur.verticalPicked = true;
      renamed = true;
    }
    // v1.19b: Android 9 lagged badly. Back to the circuit-board home, in the light (fewer pixels) mode, once.
    if (!s.perfV2) {
      cur.face = "board"; cur.lite = true; cur.perfV2 = true; cur.liteFixed = true;
      renamed = true;
    }
    if (renamed) { try { J.ls.set(KEY, cur); } catch (e) {} }
    // v1.7 and older had a "Lite" mode that rendered at half size and stretched
    // it 2x — that is exactly the blur the user saw. Reset it once.
    if (s.lite && !s.liteFixed && s.perfV2) {
      cur.lite = false;
      cur.liteFixed = true;
      try { J.ls.set(KEY, cur); } catch (e) {}
    }
  }
  // keys pasted from a phone often carry spaces, line breaks, quotes or "Bearer "
  function cleanKey(k) {
    return String(k || "").replace(/^\s*bearer\s+/i, "").replace(/[\s"'`]+/g, "");
  }
  var OLD_MODELS = { "gemini-2.0-flash": 1, "gemini-2.0-flash-001": 1, "gemini-1.5-flash": 1, "gemini-2.5-flash-preview-tts": 1 };

  J.settings = {
    cleanKey: cleanKey,
    PRESETS: PRESETS,
    get: function () { if (!cur) load(); return cur; },
    save: function (patch) {
      if (!cur) load();
      Object.assign(cur, patch);
      J.ls.set(KEY, cur);
      J.emit("settings", cur);
    },
    // voice uses the Brain key when the Brain provider is Gemini; older installs may still
    // have a Google key saved under the Gemini provider or in the legacy gemKey field.
    gemKey: function () {
      var s = J.settings.get(), a = J.settings.active();
      if (a.provider === "gemini" && a.key) return a.key;
      var k = cleanKey((s.providers.gemini && s.providers.gemini.key) || s.gemKey || "");
      if (!k) Object.keys(s.providers || {}).forEach(function (p) {
        var v = cleanKey((s.providers[p] || {}).key);
        if (!k && /^AIza/.test(v)) k = v;
      });
      return k;
    },
    // the provider config actually used for requests
    active: function () {
      var s = J.settings.get();
      var p = s.provider;
      var pr = PRESETS[p] || PRESETS.custom;
      var u = s.providers[p] || {};
      var key = cleanKey(u.key);
      if (!key && p === "gemini") key = cleanKey(s.gemKey);
      if (!key && p === "local") key = "local";    // local OpenAI-compatible servers ignore the key
      var model = u.model || pr.model || "";
      if (p === "gemini" && OLD_MODELS[model]) model = pr.model;   // retired model saved earlier
      return {
        provider: p,
        base: (u.base || pr.base || "").replace(/\/+$/, ""),
        key: key,
        model: model,
      };
    },
    // the coding engine always uses exactly the Brain provider/model/key
    coder: function () {
      var b = J.settings.active();
      return { provider: b.provider, base: b.base, keys: b.key ? [b.key] : [], model: b.model, separate: false };
    },
    saveProvider: function (patch) {
      var s = J.settings.get();
      var p = s.provider;
      var u = Object.assign({}, s.providers[p] || {}, patch);
      var providers = Object.assign({}, s.providers);
      providers[p] = u;
      J.settings.save({ providers: providers });
    },
  };
})();
