/* Self-test / doctor: one tap answers "why isn't it working?" before the user
 * has to guess. Checks the bridge, keys, voice, mic, camera, vault, network,
 * notifications and screen control, then writes a small diagnostic note. */
(function () {
  "use strict";
  var J = window.J;

  function ok(cond, name, detail, optional) {
    return { ok: !!cond, name: name, detail: detail || "", optional: !!optional };
  }
  function timeout(p, ms, fallback) {
    return Promise.race([p, new Promise(function (r) { setTimeout(function () { r(fallback); }, ms); })]);
  }

  async function run() {
    var s = J.settings.get(), act = J.settings.active();
    var n = J.native(), st = J.phone ? J.phone.status() : {};
    var out = [];

    out.push(ok(n, "Android bridge", n ? "connected" : "not connected — opened in a browser?"));
    out.push(ok(!!(act.key || J.settings.gemKey()), "Brain model", act.model + " · " + (act.key ? "key saved" : "no key — open Settings → Brain"), false));
    out.push(ok(s.voiceEngine === "android" || !!J.settings.gemKey(), "Voice", s.voiceEngine === "gemini" ? (J.settings.gemKey() ? "Gemini voice, key saved" : "Gemini voice chosen but no key — falls back to the phone voice") : "Android text-to-speech", true));
    out.push(ok(st.mic, "Microphone permission", st.mic ? "granted" : "denied — voice and wake word need it"));
    out.push(ok(st.camera, "Camera permission", st.camera ? "granted" : "denied — Barehands needs it", true));
    out.push(ok(st.notifications, "Notification access", st.notifications ? "on" : "off — Settings → Phone → notification access", true));
    out.push(ok(J.screen && J.screen.enabled(), "Screen control", (J.screen && J.screen.enabled()) ? "accessibility service on" : (J.screen && J.screen.available && J.screen.available()) ? "service available, switch it on in Tools" : "accessibility service not enabled", true));

    var vaultOk = false, vaultNote = "";
    try {
      var boot = await J.vault.read("CLAUDE.md");
      vaultOk = boot != null && boot.length > 20;
      vaultNote = vaultOk ? "CLAUDE.md readable" : "vault looks empty";
    } catch (e) { vaultNote = String(e.message || e); }
    out.push(ok(vaultOk, "Memory vault", vaultNote));

    var net = false, netNote = "offline";
    try {
      if (navigator.onLine !== false) {
        var ctl = new AbortController();
        var t = setTimeout(function () { ctl.abort(); }, 6000);
        var r = await fetch(act.base + "/models", { signal: ctl.signal, headers: act.key ? { Authorization: "Bearer " + act.key } : {} });
        clearTimeout(t);
        net = true; netNote = "model server answered (" + r.status + ")";
      }
    } catch (e) { netNote = "no answer from the model server — check internet / base URL"; }
    out.push(ok(net, "Internet / model server", netNote));

    var faces = { board: "Circuit Board", neural: "Neural Core", radial: "Radial", rain: "Face in the Code" };
    var faceEl = document.getElementById("face");
    out.push(ok(faceEl && !!faceEl.getAttribute("src"), "Face", faces[s.face] || s.face));

    out.push(ok(!J.brain || J.brain.history, "Chat history", J.brain ? J.brain.history().length + " saved messages" : "module missing"));

    var pass = out.filter(function (x) { return x.ok; }).length;
    var hardFail = out.filter(function (x) { return !x.ok && !x.optional; }).length;
    var lines = out.map(function (x) {
      return (x.ok ? "✓ " : x.optional ? "• " : "✗ ") + x.name + " — " + x.detail;
    });
    var head = (hardFail ? "NEEDS ATTENTION" : "ALL GOOD") + "  (" + pass + "/" + out.length + ")";
    var text = head + "\n\n" + lines.join("\n");

    try {
      var path = "00 - Inbox/StonicX self-test.md";
      await J.vault.write(path, "# StonicX self-test\n\n" + new Date().toString() + "\n\n```\n" + text + "\n```\n");
    } catch (e) {}

    return { ok: hardFail === 0, pass: pass, total: out.length, items: out, text: text };
  }

  J.selftest = { run: run };
})();
