/* Wake word: while the app is open and idle, listen quietly for "Hey StonicX".
 * Say just the name -> the conversation loop starts. Say the name + a command
 * ("StonicX, what's the weather?") -> the command goes straight to the brain.
 * It pauses itself whenever StonicX is talking, thinking, already listening,
 * the Live voice is on, the Hands camera is open, or the app is in the
 * background. Nothing is recorded or sent anywhere by this loop until a wake
 * word actually matches. */
(function () {
  "use strict";
  var J = window.J;
  var on = false, timer = null, gen = 0, errors = 0;

  function title(s) { return String(s || "").charAt(0).toUpperCase() + String(s || "").slice(1); }
  function toast(k) { if (J.ui && J.ui.toast) J.ui.toast(J.t(k)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function normalize(s) {
    return " " + String(s || "").toLowerCase()
      .replace(/[.,!?;:"'“”‘’()\[\]{}<>|/\\-]+/g, " ")
      .replace(/\s+/g, " ").trim() + " ";
  }

  function phrases() {
    var raw = String((J.settings.get().wakeWords || "") + ",stonicx,stonic,stonix,stonique,roamies,hey roamies,ok roamies,jarvis,jervis,jarvish,स्टोनिक्स,रोमीज़,रोमीज,जार्विस,जरविस,जर्विस,हे जार्विस,ओ जार्विस,अरे जार्विस");
    var out = [], seen = {};
    raw.split(",").forEach(function (p) {
      p = p.trim();
      var k = p.toLowerCase();
      if (p && !seen[k]) { seen[k] = 1; out.push(p); }
    });
    out.sort(function (a, b) { return b.length - a.length; });   // longest phrase wins
    return out;
  }

  // text -> {phrase, after} when a wake word is in it, otherwise null
  function match(text) {
    var t = normalize(text);
    var list = phrases();
    for (var i = 0; i < list.length; i++) {
      var p = " " + list[i].toLowerCase() + " ";
      var at = t.indexOf(p);
      if (at >= 0) {
        var after = t.slice(at + p.length).trim();
        return { phrase: list[i], after: after };
      }
    }
    return null;
  }

  function handsOpen() {
    var ov = document.getElementById("handsOv");
    return !!(ov && !ov.hidden);
  }
  function panelOpen() {
    var p = document.getElementById("panel");
    return !!(p && !p.hidden);
  }
  function paused() {
    if (!J.settings.get().wake) return true;
    if (document.hidden) return true;
    if (J.app && ((J.app.busy && J.app.busy()) || (J.app.convoActive && J.app.convoActive()))) return true;
    if (J.speech && J.speech.speaking && J.speech.speaking()) return true;
    if (J.live && J.live.wanted && J.live.wanted()) return true;
    if (J.attach && J.attach.busy && J.attach.busy()) return true;
    if (handsOpen() || panelOpen()) return true;
    try { var st = J.phone && J.phone.status ? J.phone.status() : null; if (st && st.mic === false) return true; } catch (e) {}
    return false;
  }

  async function tick(myGen) {
    if (!on || myGen !== gen) return;
    if (paused()) { timer = setTimeout(function () { tick(myGen); }, 1400); return; }

    var heard = "";
    try {
      var mic = J.speech.wakeListen();
      // never leave a dead recogniser behind: after 8s cancel and try again
      var timeout = sleep(8000).then(function () {
        try { J.speech.cancelListen(); } catch (e) {}
        return "";
      });
      heard = await Promise.race([mic, timeout]);
      errors = 0;
    } catch (e) {
      errors++;
      if (errors === 3) toast("wakeError");
      timer = setTimeout(function () { tick(myGen); }, Math.min(15000, 3000 * errors));
      return;
    }
    if (!on || myGen !== gen) return;

    var m = match(heard);
    if (m) {
      if (m.after && m.after.replace(/[^a-z0-9ऀ-ॿ]/gi, "").length > 1) {
        toast("wakeHeard");
        J.app.handleText(title(m.after));
      } else {
        toast("wakeHeard");
        if (J.app && J.app.convoActive && J.app.convoActive()) {
          // already in a conversation; just let the loop carry on
        } else if (J.app && J.app.tapMic) {
          J.app.tapMic();
        }
      }
      timer = setTimeout(function () { tick(myGen); }, 1400);
      return;
    }
    timer = setTimeout(function () { tick(myGen); }, 450);
  }

  var W = J.wake = {
    match: match,          // exposed for tests
    isOn: function () { return on; },
    sync: function () {
      var want = !!J.settings.get().wake && (!J.speech || !J.speech.canListen || J.speech.canListen());
      if (want && !on) {
        on = true; errors = 0; gen++;
        toast("wakeOn");
        // let the welcome line finish before the first quiet listen
        timer = setTimeout(function () { tick(gen); }, 3200);
      } else if (!want && on) {
        W.stop();
      }
    },
    stop: function () {
      on = false; gen++;
      if (timer) { clearTimeout(timer); timer = null; }
      try { if (J.speech && J.speech.cancelListen) J.speech.cancelListen(); } catch (e) {}
    },
  };

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && J.settings.get().wake) W.sync();
  });
  J.on("settings", function () { W.sync(); });
})();
