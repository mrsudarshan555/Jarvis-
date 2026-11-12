/* i18n: tiny translation layer. Each language is one file in js/lang/ that calls J.i18n.add(code, name, dict).
 * English is the default and the fallback for any key a language does not define yet. */
(function () {
  "use strict";
  var J = window.J;
  var packs = {}, order = [];

  var I = J.i18n = {
    add: function (code, name, dict) {
      packs[code] = { name: name, dict: dict };
      if (order.indexOf(code) < 0) order.push(code);
    },
    list: function () { return order.map(function (c) { return [c, packs[c].name]; }); },
    // current language code (from Settings), English when unset or unknown
    code: function () {
      var c = null;
      try { c = J.settings && J.settings.get().lang; } catch (e) {}
      return packs[c] ? c : "en";
    },
  };

  // J.t("key", {name: "x"}) -> translated string, {name} placeholders filled in
  J.t = function (key, vars) {
    var p = packs[I.code()], s = p && p.dict[key];
    if (s == null && packs.en) s = packs.en.dict[key];
    if (s == null) return key;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] == null ? m : vars[k]; });
    return s;
  };

  // translate the static HTML (data-i18n = text, data-i18n-title = tooltip, data-i18n-ph = placeholder)
  J.applyLang = function () {
    document.documentElement.lang = I.code();
    Array.prototype.forEach.call(document.querySelectorAll("[data-i18n]"), function (el) {
      el.textContent = J.t(el.getAttribute("data-i18n"));
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-i18n-title]"), function (el) {
      var v = J.t(el.getAttribute("data-i18n-title"));
      el.title = v; el.setAttribute("aria-label", v);
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-i18n-ph]"), function (el) {
      el.placeholder = J.t(el.getAttribute("data-i18n-ph"));
    });
  };
})();
