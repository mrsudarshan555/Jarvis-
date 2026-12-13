/* Three round icons (top right): floating orb, screen share, live camera.
 *  - orb: StonicX floats above other apps (needs the "display over other apps" permission once).
 *  - screen / camera: StonicX gets live video frames inside the Gemini Live conversation, so it starts
 *    the live voice session first if it is not running. Long-press the camera icon to flip front/back. */
(function () {
  "use strict";
  var J = window.J;
  var N = window.__native = window.__native || {};
  var st = { screen: false, cam: false, orb: false, front: true };

  function $(id) { return document.getElementById(id); }
  function nat() { return J.native && J.native(); }
  function toast(t) { try { J.ui.toast(t); } catch (e) {} }

  function paint() {
    var m = { shareBtn: st.screen, camBtn: st.cam, orbBtn: st.orb };
    Object.keys(m).forEach(function (id) { var b = $(id); if (b) b.classList.toggle("on", !!m[id]); });
  }

  N.onShareState = function (kind, on) {
    if (kind === "screen") st.screen = !!on;
    if (kind === "cam") st.cam = !!on;
    paint();
    toast(kind === "screen" ? (on ? "Screen share ON" : "Screen share OFF") : (on ? "Live camera ON" : "Live camera OFF"));
  };

  // a video icon needs the live voice session: start it, then run cb once Gemini is connected
  function withLive(cb) {
    var n = nat();
    if (!n || !n.shareStart) { toast("Yeh sirf StonicX app me chalta hai"); return; }
    if (!J.settings.gemKey()) { toast("Pehle Settings me Gemini key daalo"); return; }
    if (!J.live.active()) J.live.start();
    var t0 = Date.now();
    (function wait() {
      var s = J.live.state();
      if (s === "listening" || s === "speaking") return cb(n);
      if (!J.live.active() || Date.now() - t0 > 20000) { toast("Live voice shuru nahi hua"); return; }
      setTimeout(wait, 300);
    })();
  }

  function onScreen() {
    var n = nat();
    if (st.screen) { if (n) n.shareStop(); return; }
    withLive(function (nn) { nn.shareStart(); });
  }

  function onCam(flip) {
    var n = nat();
    if (st.cam && !flip) { if (n) n.camStop(); return; }
    if (flip) st.front = !st.front;
    withLive(function (nn) { nn.camStart(st.front); });
  }

  function refreshOrb() {
    var n = nat();
    if (!n || !n.overlayStatus) return;
    try { st.orb = !!JSON.parse(n.overlayStatus()).running; } catch (e) {}
    paint();
  }

  function onOrb() {
    var n = nat();
    if (!n || !n.overlayStart) { toast("Yeh sirf StonicX app me chalta hai"); return; }
    var info = {};
    try { info = JSON.parse(n.overlayStatus()); } catch (e) {}
    if (info.running) { n.overlayStop(); st.orb = false; paint(); return; }
    if (!info.permission) {
      toast("'Display over other apps' ON karo, fir wapas aakar orb dabao");
      n.overlayStart();                      // opens the Android permission page
      return;
    }
    n.overlayStart();
    st.orb = true; paint();
    // step aside so the orb is seen floating over the home screen / other apps
    setTimeout(function () { try { n.hideApp(); } catch (e) {} }, 500);
  }

  function init() {
    var s = $("shareBtn"), c = $("camBtn"), o = $("orbBtn");
    if (s) s.addEventListener("click", onScreen);
    if (o) o.addEventListener("click", onOrb);
    if (c) {
      var timer = null, long = false;
      c.addEventListener("pointerdown", function () {
        long = false; clearTimeout(timer);
        timer = setTimeout(function () { long = true; onCam(true); }, 650);
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) { c.addEventListener(ev, function () { clearTimeout(timer); }); });
      c.addEventListener("click", function () { if (long) { long = false; return; } onCam(false); });
    }
    refreshOrb();
    var n = nat();
    if (n && n.shareStatus) { try { var x = JSON.parse(n.shareStatus()); st.screen = !!x.screen; st.cam = !!x.cam; paint(); } catch (e) {} }
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshOrb(); });
    window.addEventListener("focus", refreshOrb);
    // when the live conversation ends, the video it was feeding ends too
    J.on("livestate", function (s2) {
      if (s2 !== "idle" && s2 !== "error") return;
      var n2 = nat(); if (!n2) return;
      try { if (st.screen) n2.shareStop(); if (st.cam) n2.camStop(); } catch (e) {}
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
