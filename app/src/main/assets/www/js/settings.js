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
    custom:     { label: "Custom", base: "", model: "" },
  };

  var DEFAULTS = {
    provider: "openrouter",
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
    coderModel: "",           // optional separate model for the coding engine (default: the brain model)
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
    lite: false,
    temperature: 0.7,
    name: "JARVIS",
  };

  var cur = null;
  function load() {
    var s = J.ls.get(KEY, null) || {};
    cur = Object.assign({}, DEFAULTS, s);
    cur.providers = Object.assign({}, s.providers || {});
  }
  function builtinKey(provider) {
    var L = window.JARVIS_LOCAL || {};
    return provider === "openrouter" ? (L.openrouterKey || "") : "";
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
    // key for Gemini voice: its own key, else the one saved for the Gemini brain provider
    gemKey: function () {
      var s = J.settings.get();
      var k = cleanKey(s.gemKey || (s.providers.gemini && s.providers.gemini.key) || "");
      if (!k) Object.keys(s.providers || {}).forEach(function (p) {     // an AIza... key saved under any provider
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
      var key = cleanKey(u.key) || builtinKey(p);
      // the Gemini brain can use the voice key and the other way round
      if (!key && p === "gemini") key = cleanKey(s.gemKey);
      var model = u.model || pr.model || "";
      if (p === "gemini" && OLD_MODELS[model]) model = pr.model;   // retired model saved earlier
      return {
        provider: p,
        base: (u.base || pr.base || "").replace(/\/+$/, ""),
        key: key,
        model: model,
        builtinKey: !cleanKey(u.key) && !!builtinKey(p),
      };
    },
    saveProvider: function (patch) {
      var s = J.settings.get();
      var p = s.provider;
      var u = Object.assign({}, s.providers[p] || {}, patch);
      var providers = Object.assign({}, s.providers);
      providers[p] = u;
      var extra = {};
      var nk = patch.key != null ? cleanKey(patch.key) : "";
      if (/^AIza/.test(nk)) extra.gemKey = nk;        // a Google key typed anywhere also becomes the voice key
      J.settings.save(Object.assign({ providers: providers }, extra));
    },
  };
})();
