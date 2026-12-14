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
    var raw = String((J.settings.get().wakeWords || "") + ",stonicx,stonic,stonix,stonique,roamies,hey roamies,ok roamies,jarvis,jervis,jarvish,स्टोनिक्स,रोमीज़,रोमीज,जार्विस,जरविस,जर्विस,हे जार्विस,ओ जार्विस,अरे जार्विस,हे स्टोनिक्स,हे स्टोनिक,स्टोनिक,स्टोनिक एक्स,हे स्टोनिक एक्स,स्टोनिक जार्विस,स्टोनिक्स जार्विस,हे स्टोनिक जार्विस,जारविस,ज़ार्विस,जार्विश,हे जारविस,हे जर्विस,हेलो जार्विस,hey stonic,hey stonix,ok stonic,stonic jarvis,stonicx jarvis,hey stonic jarvis,hey stonicx jarvis,stonic x,hey stonic x,ok stonic x,hey jarvis,ok jarvis,hay jarvis,he jarvis,hello jarvis,jarvis stonicx");
    var out = [], seen = {};
    raw.split(",").forEach(function (p) {
      p = p.trim();
      var k = p.toLowerCase();
      if (p && !seen[k]) { seen[k] = 1; out.push(p); }
    });
    out.sort(function (a, b) { return b.length - a.length; });   // longest phrase wins
    return out;
  }

  // --- sound-alike matching -------------------------------------------------------------
  // A recogniser rarely writes the name the way we typed it ("stoniks", "स्टोनिक एक्स", "jarvish", "ज़ार्विस").
  // So every word is reduced to a consonant skeleton (Latin and Devanagari map to the same letters) and compared
  // with the skeleton of each wake name, allowing one letter of slack.
  var DEV = { "क":"k","ख":"k","ग":"g","घ":"g","च":"c","छ":"c","ज":"j","झ":"j","ट":"t","ठ":"t","ड":"d","ढ":"d","ण":"n","त":"t","थ":"t","द":"d","ध":"d","न":"n","प":"p","फ":"f","ब":"b","भ":"b","म":"m","य":"y","र":"r","ल":"l","व":"v","श":"s","ष":"s","स":"s","ह":"h","ज़":"j","फ़":"f","ड़":"r","ढ़":"r","क़":"k","ख़":"k","ग़":"g" };
  function skel(w) {
    w = String(w || "").toLowerCase().replace(/़/g, "");
    var o = "", i, c;
    for (i = 0; i < w.length; i++) {
      c = w[i];
      if (DEV[c]) o += DEV[c];
      else if (/[a-z]/.test(c)) o += c;
    }
    o = o.replace(/x/g, "ks").replace(/q/g, "k").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/z/g, "s").replace(/w/g, "v").replace(/ph/g, "f")
      .replace(/[aeiouy]/g, "").replace(/h/g, "").replace(/g(?=[eiy])/g, "j");
    return o.replace(/(.)\1+/g, "$1");
  }
  function lev(a, b) {
    var m = a.length, n = b.length, d = [], i, j;
    for (i = 0; i <= m; i++) d[i] = [i];
    for (j = 1; j <= n; j++) d[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  // names that get sound-alike matching (Roamies stays exact: its skeleton is too short and would false-wake)
  var BASE_NAMES = ["jarvis", "stonicx", "stonic", "stonix", "stonique", "स्टोनिक्स", "जार्विस"];
  function fuzzyNames() {
    var out = BASE_NAMES.slice(), cust = String((J.settings.get() || {}).wakeName || "").trim();
    if (cust) out.push(cust);
    var seen = {}, keys = [];
    out.forEach(function (n) { var k = skel(n); if (k.length >= 4 && !seen[k]) { seen[k] = 1; keys.push(k); } });
    return keys;
  }
  var GREET = /^(hey|hay|hi|ok|okay|o|oh|he|हे|हेय|हैलो|ओ|अरे|ओके|ऐ|सुन|सुनो)$/;
  function fuzzy(text) {
    var toks = normalize(text).trim().split(" ").filter(Boolean), keys = fuzzyNames(), i, n, k, j, joined;
    for (i = 0; i < toks.length; i++) {
      for (n = 1; n <= 3 && i + n <= toks.length; n++) {
        joined = toks.slice(i, i + n).join("");
        var sk = skel(joined);
        if (sk.length < 4) continue;
        for (k = 0; k < keys.length; k++) {
          var tol = keys[k].length >= 5 && sk.length >= 5 ? 1 : 0;
          if (lev(sk, keys[k]) <= tol) {
            j = i + n;
            var from = i; while (from > 0 && GREET.test(toks[from - 1])) from--;
            return { phrase: toks.slice(from, j).join(" "), after: toks.slice(j).join(" ") };
          }
        }
      }
    }
    return null;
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
    return fuzzy(text);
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
