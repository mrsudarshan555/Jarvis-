/*
 * StonicX phone shim. Loaded by each face BEFORE core.js.
 *
 * The original ai-visualizer polls a Python server (/state, /config). On the
 * phone there is no server: the parent page (js/core/bus.js) owns the voice state,
 * and this shim answers those two requests from it. core.js and the faces are
 * otherwise untouched, so the look is exactly the original.
 *
 * It also replaces the face's own microphone request with a synthetic stream
 * driven by the recognizer's loudness, so the faces never fight the speech
 * recognizer for the real microphone.
 */
(function () {
  "use strict";
  var bus = null;
  try { if (window.parent && window.parent !== window) bus = window.parent.JBus || null; }
  catch (e) { bus = null; }
  if (!bus) return;                       // opened standalone: original behaviour

  var realFetch = window.fetch.bind(window);
  function json(obj) {
    return new Response(JSON.stringify(obj),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var path = "";
    try { path = new URL(url, location.href).pathname; } catch (e) {}
    if (path === "/state") return Promise.resolve(json(bus.snapshot()));
    if (path === "/config") return Promise.resolve(json(bus.config()));
    return realFetch(input, init);
  };

  // synthetic microphone: an oscillator whose loudness follows bus.micLevel
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = function () {
      return new Promise(function (resolve, reject) {
        try {
          var Ctx = window.AudioContext || window.webkitAudioContext;
          var ctx = new Ctx();
          var osc = ctx.createOscillator();
          var gain = ctx.createGain();
          var dest = ctx.createMediaStreamDestination();
          osc.frequency.value = 180;
          gain.gain.value = 0;
          osc.connect(gain); gain.connect(dest);
          osc.start();
          setInterval(function () {
            try { gain.gain.value = Math.min(1, bus.micLevel || 0) * 0.5; } catch (e) {}
          }, 40);
          resolve(dest.stream);
        } catch (e) { reject(e); }
      });
    };
  }
})();
