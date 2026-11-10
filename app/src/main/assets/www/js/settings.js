/* Settings: provider presets, keys, model, face, voice options. */
(function () {
  "use strict";
  var J = window.J;
  var KEY = "jarvis.settings.v1";

  var PRESETS = {
    openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
    groq:       { label: "Groq", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
    openai:     { label: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    gemini:     { label: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash" },
    custom:     { label: "Custom (अपना base URL)", base: "", model: "" },
  };

  var DEFAULTS = {
    provider: "openrouter",
    providers: {},            // per provider: {base, key, model}
    face: "board",
    sttLang: "hi-IN",
    ttsEn: "en-GB",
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

  J.settings = {
    PRESETS: PRESETS,
    get: function () { if (!cur) load(); return cur; },
    save: function (patch) {
      if (!cur) load();
      Object.assign(cur, patch);
      J.ls.set(KEY, cur);
      J.emit("settings", cur);
    },
    // the provider config actually used for requests
    active: function () {
      var s = J.settings.get();
      var p = s.provider;
      var pr = PRESETS[p] || PRESETS.custom;
      var u = s.providers[p] || {};
      return {
        provider: p,
        base: (u.base || pr.base || "").replace(/\/+$/, ""),
        key: u.key || builtinKey(p),
        model: u.model || pr.model || "",
        builtinKey: !u.key && !!builtinKey(p),
      };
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
