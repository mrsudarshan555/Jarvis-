/* StonicX phone app: tiny shared helpers. Everything hangs off window.J. */
(function () {
  "use strict";
  var J = window.J = window.J || {};
  var handlers = {};
  J.on = function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); };
  J.emit = function (ev, a, b) {
    (handlers[ev] || []).slice().forEach(function (fn) {
      try { fn(a, b); } catch (e) { console.error("[J." + ev + "]", e); }
    });
  };
  J.ls = {
    get: function (k, d) {
      try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
      catch (e) { return d; }
    },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };
  J.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  J.native = function () { return window.AndroidBridge || null; };
  J.devanagari = function (s) {
    var d = (String(s).match(/[ऀ-ॿ]/g) || []).length;
    var l = (String(s).match(/[A-Za-zऀ-ॿ]/g) || []).length;
    return l > 0 && d / l > 0.3;
  };
  // The visible transcript survives a WebView reload / app kill, so returning to the app
  // never looks like StonicX forgot the conversation.
  var LOGKEY = "stonicx.log.v1";
  J.log = (function () {
    var saved = J.ls.get(LOGKEY, []);
    if (!Array.isArray(saved)) return [];
    return saved.filter(function (m) {
      return m && (m.role === "user" || m.role === "jarvis" || m.role === "sys") && m.text != null;
    }).slice(-300);
  })();
  J.saveLog = function () {
    try {
      var total = 0, out = [];
      for (var i = J.log.length - 1; i >= 0 && out.length < 300; i--) {
        var m = J.log[i], text = String(m.text || "").slice(0, 6000);
        if (total + text.length > 240000) break;
        out.unshift({ role: m.role, text: text, t: m.t || Date.now() });
        total += text.length;
      }
      J.ls.set(LOGKEY, out);
    } catch (e) {}
  };
  J.clearLog = function () {
    J.log.length = 0;
    J.saveLog();
    J.emit("log:clear");
  };
  J.addLog = function (role, text) {
    J.log.push({ role: role, text: String(text), t: Date.now() });
    if (J.log.length > 300) J.log.shift();
    J.saveLog();
    J.emit("log", J.log[J.log.length - 1]);
  };

  // Never die silently: a broken face/module still leaves a visible trail.
  var lastErr = "", lastErrAt = 0;
  function softError(where, e) {
    var msg = (e && (e.message || e.reason && e.reason.message || e.reason)) || String(e);
    msg = String(msg).slice(0, 300);
    if (msg === lastErr && Date.now() - lastErrAt < 5000) return;   // don't storm the screen
    lastErr = msg; lastErrAt = Date.now();
    try { J.addLog("sys", where + ": " + msg); } catch (x) {}
    try { if (J.ui && J.ui.toast) J.ui.toast("\u26a0 " + msg); } catch (x) {}
    try { var n = J.native(); if (n && n.logError) n.logError(msg); } catch (x) {}
  }
  window.addEventListener("error", function (e) {
    if (e && e.target && e.target.tagName === "IFRAME") return;   // a face iframe reports its own page
    softError("Script error", e && (e.error || e.message));
  });
  window.addEventListener("unhandledrejection", function (e) { softError("Unhandled promise", e); });
})();
