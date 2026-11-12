/* Jarvis phone app: tiny shared helpers. Everything hangs off window.J. */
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
  J.log = [];          // transcript: {role: user|jarvis|sys, text, t}
  J.addLog = function (role, text) {
    J.log.push({ role: role, text: String(text), t: Date.now() });
    if (J.log.length > 300) J.log.shift();
    J.emit("log", J.log[J.log.length - 1]);
  };
})();
