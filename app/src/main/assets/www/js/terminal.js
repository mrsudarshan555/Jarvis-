/* StonicX Terminal: a real command line inside the app.
 * Termux mode uses the installed Termux app (RUN_COMMAND permission); native mode
 * falls back to Android's own /system/bin/sh so basic commands work even without it. */
(function () {
  "use strict";
  var J = window.J;
  var STORE = "stonicx.terminal.v1";
  var state = { lines: [], draft: "", mode: "auto", cwd: "", hist: [], hi: -1, busy: false };
  var restored = null;
  try { restored = J.ls.get(STORE, null); } catch (e) { restored = null; }
  if (restored && typeof restored === "object") {
    state.lines = Array.isArray(restored.lines) ? restored.lines.slice(-400) : [];
    state.draft = String(restored.draft || "");
    state.mode = restored.mode || "auto";
    state.cwd = String(restored.cwd || "");
    state.hist = Array.isArray(restored.hist) ? restored.hist.slice(-100) : [];
  }
  var waiters = {};

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function t(k, v) { return J.t(k, v); }
  function n() { return J.native(); }
  function save() {
    try {
      J.ls.set(STORE, {
        lines: state.lines.slice(-400), draft: state.draft, mode: state.mode,
        cwd: state.cwd, hist: state.hist.slice(-100)
      });
    } catch (e) {}
  }
  function push(line) {
    state.lines.push(String(line == null ? "" : line));
    if (state.lines.length > 400) state.lines = state.lines.slice(-300);
    save();
  }
  function termuxInfo() {
    try { return (J.code && J.code.termuxState) ? J.code.termuxState() : { installed: false, permission: false }; }
    catch (e) { return { installed: false, permission: false, error: String(e.message || e) }; }
  }
  function statusText() {
    var st = termuxInfo();
    return "Termux " + (st.installed ? "installed" : "missing") + " · permission " +
      (st.permission ? "granted" : "not granted") + " · native shell ready" +
      (state.cwd ? " · " + state.cwd : "");
  }
  function wrap(cmd) {
    return String(cmd || "") + "\n__stonicx_rc=$?; printf '\\n__STONICX_CWD__%s\\n' \"$PWD\"; exit $__stonicx_rc";
  }
  function splitCwd(text) {
    text = String(text || "");
    var m = /\n?__STONICX_CWD__(.*)\s*$/.exec(text);
    var cwd = "";
    if (m) { cwd = m[1].trim(); text = text.slice(0, m.index); }
    return { text: text.replace(/\s+$/, ""), cwd: cwd };
  }

  function nativeRun(cmd, cwd, timeoutSec) {
    var b = n();
    if (!b || !b.nativeShell) return Promise.reject(new Error("Native shell bridge is missing in this build."));
    return new Promise(function (resolve, reject) {
      var id = "nat-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true; delete waiters[id];
        reject(new Error("Command timed out after " + ((timeoutSec || 120) + 10) + " seconds."));
      }, ((timeoutSec || 120) + 10) * 1000);
      waiters[id] = function (obj) {
        if (done) return;
        done = true; clearTimeout(timer); delete waiters[id];
        resolve(obj);
      };
      try { b.nativeShell(JSON.stringify({ cmd: wrap(cmd), cwd: cwd || "", timeout: timeoutSec || 120, callback: id })); }
      catch (e) { done = true; clearTimeout(timer); delete waiters[id]; reject(e); }
    });
  }

  async function termuxRun(cmd, cwd) {
    if (!J.code || !J.code.termuxRun) throw new Error("Termux bridge is not available.");
    var r = await J.code.termuxRun(wrap(cmd), cwd || "");
    var text = [];
    if (r && r.stdout) text.push(String(r.stdout));
    if (r && r.stderr) text.push(String(r.stderr));
    if (r && r.errmsg) text.push(String(r.errmsg));
    return { text: text.join("\n"), code: r && (r.exitCode != null ? r.exitCode : r.code), cwd: "" };
  }

  window.__native = window.__native || {};
  window.__native.onNativeShellResult = function (id, json) {
    var obj = {};
    try { obj = JSON.parse(json); } catch (e) { obj = { stdout: String(json), code: -1 }; }
    var w = waiters[id];
    if (w) w(obj);
  };

  async function run(cmd, opts) {
    opts = opts || {};
    cmd = String(cmd || "").trim();
    if (!cmd) throw new Error("Type a command first.");
    var mode = opts.mode || state.mode || "auto";
    var st = termuxInfo();
    var useTermux = mode === "termux" || (mode === "auto" && st.installed && st.permission);
    if (mode === "termux" && (!st.installed || !st.permission)) {
      throw new Error("Termux mode needs Termux installed and RUN_COMMAND granted. Tap Grant Termux.");
    }
    var r;
    var startDir = opts.cwd != null && opts.cwd !== "" ? opts.cwd : state.cwd;
    if (useTermux) r = await termuxRun(cmd, startDir || "/data/data/com.termux/files/home");
    else {
      r = await nativeRun(cmd, startDir || "", opts.timeout);
      // the Android side answers {stdout, code, cwd}; everything below reads .text (this used to leave the output empty)
      if (r && r.text == null) r = { text: String(r.stdout || ""), code: r.code, cwd: r.cwd };
    }
    var out = splitCwd(r.text);
    if (out.cwd) state.cwd = out.cwd;
    if (r.cwd && !state.cwd) state.cwd = r.cwd;
    return { text: out.text, code: r.code, cwd: state.cwd, mode: useTermux ? "termux" : "native" };
  }

  function render(body) {
    var inp = $("tmIn");
    if (inp) state.draft = inp.value;
    var st = termuxInfo();
    body.innerHTML =
      '<div class="termTop"><b class="ok">TERMINAL</b><span class="hint" id="tmStatus">' + esc(statusText()) + '</span></div>' +
      '<div class="hint">' + esc(t("termHint")) + '</div>' +
      '<div class="row"><select id="tmMode">' +
        '<option value="auto"' + (state.mode === "auto" ? " selected" : "") + '>Auto (Termux if allowed)</option>' +
        '<option value="termux"' + (state.mode === "termux" ? " selected" : "") + '>Termux</option>' +
        '<option value="native"' + (state.mode === "native" ? " selected" : "") + '>Native shell</option>' +
      '</select><button class="btn alt" id="tmGrant">Grant Termux</button><button class="btn alt" id="tmOpen">Open Termux</button><button class="btn alt" id="tmClear">Clear</button></div>' +
      '<pre class="codeLog termLog" id="tmOut"></pre>' +
      '<form class="termForm" id="tmForm"><span class="termPrompt">$</span><input id="tmIn" type="text" value="' + esc(state.draft) + '" placeholder="ls /sdcard" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn" id="tmGo" type="submit">Run</button></form>' +
      '<div class="hint">' + esc(st.permission ? "Termux is ready. Commands can use python, node, git and opencode." : "Native mode works now. For python/node/opencode, grant Termux access.") + '</div>';
    var out = $("tmOut");
    if (out) { out.textContent = state.lines.join("\n"); out.scrollTop = out.scrollHeight; }
    $("tmMode").addEventListener("change", function () {
      state.mode = $("tmMode").value; state.cwd = ""; save(); render(body);
    });
    $("tmGrant").addEventListener("click", async function () {
      try {
        await J.code.termuxRequestPermission();
        render(body);
        J.ui.toast(termuxInfo().permission ? "Termux permission granted" : "Termux permission not granted");
      } catch (e) { J.ui.toast(String(e.message || e).slice(0, 180)); }
    });
    $("tmOpen").addEventListener("click", function () {
      var b = n(); if (b && b.termuxOpen) b.termuxOpen(); else J.ui.toast("Termux is not installed.");
    });
    $("tmClear").addEventListener("click", function () { state.lines = []; state.cwd = ""; save(); render(body); });
    $("tmForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var cmd = $("tmIn").value.trim();
      if (!cmd || state.busy) return;
      state.busy = true; state.draft = "";
      state.hist.push(cmd); if (state.hist.length > 100) state.hist.shift(); state.hi = -1;
      push("$ " + cmd);
      render(body);
      try {
        var r = await run(cmd, {});
        if (r.text) push(r.text);
        if (r.code != null && r.code !== 0) push("[exit " + r.code + "]");
        if (r.cwd) push("[cwd " + r.cwd + "]");
      } catch (err) {
        push("ERROR: " + (err.message || err));
      }
      state.busy = false;
      render(body);
      var ni = $("tmIn"); if (ni) ni.focus();
    });
    $("tmIn").addEventListener("keydown", function (e) {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (!state.hist.length) return;
        state.hi = state.hi < 0 ? state.hist.length - 1 : Math.max(0, state.hi - 1);
        $("tmIn").value = state.hist[state.hi];
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (state.hi < 0) return;
        state.hi = Math.min(state.hist.length - 1, state.hi + 1);
        $("tmIn").value = state.hist[state.hi];
      }
    });
  }

  J.term = {
    run: run,
    status: function () { return { termux: termuxInfo(), native: true, cwd: state.cwd, mode: state.mode }; },
    clear: function () { state.lines = []; state.cwd = ""; save(); }
  };
  J.termUI = { tab: function (body) { render(body); } };

  function str(d) { return { type: "string", description: d }; }
  J.reg.add("terminal", [
    { type: "function", function: { name: "terminal_run",
      description: "Run a command in StonicX's own terminal. Auto uses Termux when its RUN_COMMAND permission is granted, otherwise the native Android shell. Use for ls, cat, grep, file inspection and real terminal work.",
      parameters: { type: "object", properties: {
        command: str("Shell command to run"),
        mode: { type: "string", enum: ["auto", "termux", "native"], description: "auto = Termux if allowed, otherwise native" },
        cwd: str("Optional working directory")
      }, required: ["command"] } } },
    { type: "function", function: { name: "terminal_status",
      description: "Check StonicX terminal mode, Termux permission and current working directory.",
      parameters: { type: "object", properties: {} } } }
  ], async function (name, a) {
    if (name === "terminal_status") return JSON.stringify(J.term.status());
    if (name === "terminal_run") {
      var old = state.cwd;
      if (a.cwd) state.cwd = String(a.cwd);
      try {
        var r = await run(a.command, { mode: a.mode || "auto" });
        return (r.text || "(no output)") + (r.code != null && r.code !== 0 ? "\n[exit " + r.code + "]" : "") + (r.cwd ? "\n[cwd " + r.cwd + "]" : "");
      } finally { if (!state.cwd) state.cwd = old; }
    }
    return "ERROR: unknown terminal tool " + name;
  }, { core: ["terminal_run"], enabled: function () { return true; } });
})();
