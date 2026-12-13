/* Code Agent: OpenCode/terminal inside Termux, driven from the phone.
 * The UI tab, the AI tools, setup, skills, MCPs and preview all live here. */
(function () {
  "use strict";
  var J = window.J;
  var BASE = "http://127.0.0.1:47821";
  var TOKEN = "stonicx-local-7f3c9b1e6a2d";
  var STORE = "stonicx.code.v1";
  var SKILL_FOLDERS = [
    "/storage/emulated/0/.aaaaa StonicX /skil",
    "/storage/emulated/0/. A Server LearnVault/. Skil"
  ];
  var state = {
    health: null, termux: null, job: null, log: "", busy: false, draft: "", agent: "build",
    projects: [], builderProjects: [], skills: [], mcps: [], models: [], status: "",
    skillSync: false, skillSynced: false
  };
  var waiters = {}, permWait = null, pollTimer = null, activeJob = "", offset = 0;
  var saveTimer = null, restored = null;
  try { restored = J.ls.get(STORE, null); } catch (e) { restored = null; }
  if (restored && typeof restored === "object") {
    state.log = String(restored.log || "").slice(-120000);
    state.busy = !!restored.busy;
    state.draft = String(restored.draft || "");
    state.agent = String(restored.agent || "build");
    state.job = restored.jobInfo || null;
    activeJob = String(restored.job || "");
    offset = Math.max(0, parseInt(restored.offset, 10) || 0);
  }
  function saveCodeNow() {
    try {
      J.ls.set(STORE, {
        log: state.log.slice(-120000), job: activeJob, offset: offset, busy: state.busy,
        draft: state.draft, agent: state.agent, jobInfo: state.job || null, at: Date.now()
      });
    } catch (e) {}
  }
  function saveCode() { clearTimeout(saveTimer); saveTimer = setTimeout(saveCodeNow, 250); }
  window.addEventListener("pagehide", saveCodeNow);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") saveCodeNow();
  });

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function t(k, v) { return J.t(k, v); }
  function n() { return J.native(); }

  async function api(path, opt) {
    opt = opt || {};
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, opt.timeout || 20000);
    try {
      var headers = { "X-StonicX-Token": TOKEN };
      if (opt.body != null) headers["Content-Type"] = "application/json";
      var res = await fetch(BASE + path, {
        method: opt.method || "GET",
        headers: headers,
        body: opt.body != null ? JSON.stringify(opt.body) : undefined,
        signal: ctl.signal
      });
      var text = await res.text();
      var data = {};
      try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { text: text }; }
      if (!res.ok) throw new Error(data.error || data.message || ("HTTP " + res.status));
      return data;
    } finally { clearTimeout(timer); }
  }

  async function health() {
    try { return await api("/health", { timeout: 2500 }); } catch (e) { return null; }
  }

  function termuxState() {
    try {
      var b = n();
      if (!b || !b.termuxStatus) return { installed: false, permission: false, noBridge: true };
      return JSON.parse(b.termuxStatus());
    } catch (e) { return { installed: false, permission: false, error: String(e.message || e) }; }
  }

  function waitTermux(id, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; delete waiters[id]; reject(new Error("Termux did not answer")); } }, ms || 90000);
      waiters[id] = function (obj) { if (done) return; done = true; clearTimeout(timer); delete waiters[id]; resolve(obj); };
    });
  }

  window.__native = window.__native || {};
  window.__native.onTermuxResult = function (id, json) {
    var obj = {};
    try { obj = JSON.parse(json); } catch (e) { obj = { errmsg: String(json) }; }
    state.status = termuxText(obj).slice(-1200);
    var w = waiters[id];
    if (w) w(obj);
    paint();
  };
  window.__native.onTermuxPermission = function (ok) {
    if (permWait) { var w = permWait; permWait = null; w(!!ok); }
    if (J.ui) J.ui.toast(ok ? "Termux RUN_COMMAND allowed" : "Termux RUN_COMMAND permission denied");
  };

  function termuxText(r) {
    if (!r) return "";
    var out = [];
    if (r.stdout) out.push(String(r.stdout));
    if (r.stderr) out.push(String(r.stderr));
    if (r.errmsg) out.push(String(r.errmsg));
    if (r.err && !r.errmsg) out.push(String(r.err));
    return out.join("\n").trim();
  }

  function requestPermission() {
    if (state.termux && state.termux.permission) return Promise.resolve(true);
    var b = n();
    if (!b || !b.termuxRequestPermission) return Promise.reject(new Error("This build has no Termux bridge."));
    return new Promise(function (resolve, reject) {
      permWait = resolve;
      try { b.termuxRequestPermission(); } catch (e) { permWait = null; reject(e); }
      setTimeout(function () {
        if (permWait) { permWait = null; reject(new Error("Permission dialog did not answer.")); }
      }, 90000);
    });
  }

  async function pressLog(text) {
    state.log += (state.log && !/\n$/.test(state.log) ? "\n" : "") + text + "\n";
    if (state.log.length > 120000) state.log = state.log.slice(-100000);
    saveCode();
    paint();
  }

  async function deploy() {
    var b = n();
    if (!b || !b.termuxDeployServer) throw new Error("The Termux bridge is missing in this build.");
    var st = termuxState();
    state.termux = st;
    if (!st.installed) throw new Error("Termux is not installed. Install Termux (F-Droid), open it once, then tap Setup again.");
    if (!st.permission) {
      await pressLog("Termux RUN_COMMAND permission is needed. Allow it in the Android dialog…");
      await requestPermission();
      state.termux = termuxState();
      if (!state.termux.permission) throw new Error("Termux permission was not granted.");
    }
    await pressLog("Deploying the StonicX Code Engine into Termux…");
    var r = await fetch(new URL("../termux/code_server.py", location.href).href);
    if (!r.ok) throw new Error("Could not read the bundled code engine (" + r.status + ").");
    var source = await r.text();
    if (source.length < 1000) throw new Error("The bundled code engine is empty.");
    var b64 = btoa(unescape(encodeURIComponent(source)));
    var id = "deploy-" + Date.now().toString(36);
    var resultP = waitTermux(id, 90000).catch(function () { return null; });
    try { b.termuxDeployServer(b64, id); } catch (e) { throw new Error("Termux service did not start: " + (e.message || e)); }
    for (var i = 0; i < 60; i++) {
      var h = await health();
      if (h && h.ok) {
        state.health = h;
        await pressLog("Code engine is up: " + (h.opencodeVersion ? "OpenCode " + h.opencodeVersion : "server ready") + " · " + h.workspace);
        return h;
      }
      await J.sleep(1000);
    }
    var res = await resultP;
    var extra = termuxText(res);
    throw new Error("Code engine did not start." + (extra ? "\n" + extra.slice(-1000) : "") +
      "\n\nIn Termux run:\necho 'allow-external-apps = true' >> ~/.termux/termux.properties\ntermux-reload-settings");
  }

  function setupInstructions() {
    return "Termux Code Setup\n" +
      "1. Install Termux from F-Droid and open it once.\n" +
      "2. In Termux run: pkg update -y && pkg install -y python nodejs git openssh\n" +
      "3. Run: mkdir -p ~/.termux && echo 'allow-external-apps = true' >> ~/.termux/termux.properties && termux-reload-settings\n" +
      "4. In StonicX open Build → Code Setup and allow the Termux RUN_COMMAND permission.\n" +
      "The app copies its own engine into Termux; you do not need to download it.";
  }

  async function syncBundledSkills(force) {
    var key = "stonicx.skills.bundled.v3";
    if (!force && (state.skillSynced || J.ls.get(key, 0) === 3)) { state.skillSynced = true; return { skipped: true }; }
    if (state.skillSync) return { busy: true };
    state.skillSync = true;
    try {
      var r = await fetch(new URL("../skills/imported.zip", location.href).href);
      if (!r.ok) throw new Error("Could not read bundled skills (" + r.status + ")");
      var blob = await r.blob();
      var data = await new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(String(fr.result || "")); };
        fr.onerror = function () { reject(new Error("Could not read bundled skills")); };
        fr.readAsDataURL(blob);
      });
      var out = await api("/skills/upload", { method: "POST", body: { filename: "stonicx-bundled-skills.zip", data: data }, timeout: 300000 });
      state.skillSynced = true;
      J.ls.set(key, 3);
      await pressLog("Bundled skills synced: " + ((out.installed || []).length) + " available to OpenCode.");
      return out;
    } catch (e) {
      await pressLog("Bundled skill sync warning: " + (e.message || e));
      return null;
    } finally { state.skillSync = false; }
  }

  async function ensureServer() {
    var h = await health();
    if (h && h.ok) {
      state.health = h;
      try { await syncBundledSkills(); } catch (e) {}
      return h;
    }
    h = await deploy();
    try { await syncBundledSkills(); } catch (e) {}
    return h;
  }

  function coderConfig() {
    var c = J.settings.coder();
    return {
      provider: c.provider || "", base: c.base || "",
      model: c.model || "", keys: (c.keys || []).slice(0, 3)
    };
  }

  async function setup(force) {
    if (state.busy) return "Already busy with a job.";
    state.busy = true;
    state.log = "";
    saveCode();
    try {
      if (force) state.health = null;
      await ensureServer();
      var gh = J.settings.get().ghToken || "";
      await pressLog("Installing/updating packages and OpenCode…");
      var r = await api("/setup", { method: "POST", body: { githubToken: gh, coder: coderConfig() } });
      await pressLog("Setup job: " + (r.id || "") + (r.config ? "\nConfig: " + r.config : "") +
        (r.model ? "\nCoder model: " + r.model : ""));
      if (r.id) watchJob(r.id, 0);
      if (J.ui && J.ui.openTab) J.ui.openTab("code");
      try {
        await pressLog("Importing skills from the StonicX skil folder…");
        var imp = await api("/skills/import", { method: "POST", body: { paths: SKILL_FOLDERS }, timeout: 240000 });
        await pressLog("Skills imported: " + ((imp.installed || []).join(", ") || "none"));
      } catch (e) { await pressLog("Skill import warning: " + (e.message || e)); }
      await refreshMeta();
      if (!r.id) state.busy = false;
      return r;
    } catch (e) {
      state.busy = false;
      await pressLog("SETUP ERROR: " + (e.message || e));
      throw e;
    }
  }

  function watchJob(id, from) {
    clearTimeout(pollTimer);
    activeJob = id || "";
    offset = from || 0;
    state.job = null;
    saveCode();
    async function tick() {
      if (!activeJob) return;
      try {
        var j = await api("/job/" + encodeURIComponent(activeJob) + "?offset=" + offset);
        if (j.reset) { offset = j.offset; }
        if (j.text) { state.log += j.text; if (state.log.length > 160000) state.log = state.log.slice(-120000); offset = j.offset; }
        state.job = j;
        saveCode();
        paint();
        if (j.status === "running") {
          pollTimer = setTimeout(tick, 900);
        } else {
          state.busy = false;
          activeJob = "";
          offset = 0;
          saveCode();
          await refreshMeta();
          paint();
        }
      } catch (e) {
        await pressLog("Job poll error: " + (e.message || e));
        state.busy = false;
        state.job = state.job || { status: "unreachable" };
        saveCode();
        paint();
      }
    }
    tick();
  }

  async function startAgent(prompt, opts) {
    opts = opts || {};
    prompt = String(prompt || "").trim();
    if (!prompt) throw new Error("Type a task first.");
    if (state.busy && activeJob) throw new Error("A job is already running. Stop it first.");
    await ensureServer();
    state.log = "";
    state.draft = prompt;
    offset = 0;
    saveCode();
    await pressLog("Starting OpenCode in " + (state.health ? state.health.workspace : "~/stonicx-code") + "…");
    var body = { prompt: prompt, auto: true, coder: coderConfig() };
    if (opts.agent) body.agent = opts.agent;
    if (opts.cwd) body.cwd = opts.cwd;
    var j = await api("/agent", { method: "POST", body: body, timeout: 30000 });
    state.job = j;
    state.busy = true;
    saveCode();
    if (j.id) watchJob(j.id, 0);
    if (J.ui && J.ui.openTab) J.ui.openTab("code");
    return j;
  }

  async function resume() {
    if (!activeJob) return "There is no saved Code job to resume.";
    var h = await health();
    if (!h || !h.ok) throw new Error("The Code engine is stopped. Open Code Setup first.");
    state.busy = true;
    saveCode();
    await pressLog("[Resuming saved job " + activeJob + " — the live terminal is back]");
    watchJob(activeJob, offset);
    if (J.ui && J.ui.openTab) J.ui.openTab("code");
    return "Resumed job " + activeJob + ".";
  }

  async function stop() {
    if (!activeJob) return "No job is running.";
    try { await api("/job/" + encodeURIComponent(activeJob) + "/stop", { method: "POST", body: {} }); }
    catch (e) { return "Stop failed: " + (e.message || e); }
    return "Stopped.";
  }

  async function termuxExec(cmd, cwd) {
    var b = n();
    if (!b || !b.termuxRun) throw new Error("This build has no Termux bridge.");
    var st = termuxState();
    if (!st.installed) throw new Error("Termux is not installed.");
    if (!st.permission) throw new Error("Termux RUN_COMMAND permission is not granted. Tap Grant Termux.");
    var id = "term-" + Date.now().toString(36);
    var p = waitTermux(id, 120000);
    b.termuxRun(JSON.stringify({
      path: "/data/data/com.termux/files/usr/bin/bash",
      args: ["-lc", String(cmd || "")],
      cwd: cwd || "/data/data/com.termux/files/home",
      callback: id
    }));
    return p;
  }

  async function shell(cmd, label) {
    cmd = String(cmd || "").trim();
    if (!cmd) throw new Error("Type a command.");
    await ensureServer();
    state.log = "";
    offset = 0;
    saveCode();
    await pressLog("$ " + cmd);
    var j = await api("/run", { method: "POST", body: { cmd: cmd, label: label || cmd.slice(0, 80) } });
    state.job = j;
    state.busy = true;
    saveCode();
    if (j.id) watchJob(j.id, 0);
    if (J.ui && J.ui.openTab) J.ui.openTab("code");
    return j;
  }

  async function refreshMeta() {
    state.termux = termuxState();
    var h = await health();
    state.health = h;
    if (h) {
      try { var p = await api("/projects"); state.projects = p.projects || []; } catch (e) {}
      try { var s = await api("/skills"); state.skills = s.skills || []; } catch (e) {}
      try { var m = await api("/mcp"); state.mcps = Object.keys(m.mcp || {}); } catch (e) {}
    }
    try {
      if (J.builder && J.builder.projects) state.builderProjects = await J.builder.projects();
    } catch (e) { state.builderProjects = []; }
  }

  function statusHtml() {
    var st = state.termux || {};
    var h = state.health;
    var bits = [];
    bits.push("Termux: " + (st.installed ? "OK" : "missing"));
    bits.push("permission: " + (st.permission ? "OK" : "needs grant"));
    bits.push("engine: " + (h && h.ok ? "running" : "stopped"));
    if (h && h.opencodeVersion) bits.push("OpenCode " + h.opencodeVersion);
    if (h && h.skills != null) bits.push(h.skills + " skills");
    return bits.join(" · ");
  }

  function paint() {
    var el = $("cdStatus");
    if (el) el.innerHTML = esc(statusHtml());
    var log = $("cdLog");
    if (log) { log.textContent = state.log.slice(-60000); log.scrollTop = log.scrollHeight; }
    var stateEl = $("cdState");
    if (stateEl) stateEl.textContent = state.busy ? (activeJob ? "working…" : "busy") : (activeJob ? "saved — tap Resume" : (state.job ? state.job.status : "idle"));
    var run = $("cdRun"), stop = $("cdStop");
    if (run) run.disabled = !!state.busy;
    if (stop) stop.disabled = !state.busy;
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text); return true; }
    } catch (e) {}
    try {
      var ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta);
      ta.select(); document.execCommand("copy"); ta.remove(); return true;
    } catch (e) { return false; }
  }

  async function handoff(project, name) {
    await ensureServer();
    state.log = "";
    offset = 0;
    saveCode();
    await pressLog("Importing builder project '" + (name || project) + "' into the Code workspace…");
    var files = await J.proj.list(project);
    var count = 0, chars = 0;
    for (var i = 0; i < files.length && i < 80; i++) {
      var p = files[i];
      if (!J.proj.isText(p)) continue;
      var rel = p.indexOf(project + "/") === 0 ? p.slice(project.length + 1) : p;
      var content = await J.proj.read(p);
      if (content == null || content.length > 180000) continue;
      await api("/file", { method: "POST", body: { path: project + "/" + rel, content: String(content) } });
      count++; chars += String(content).length;
    }
    await pressLog("Imported " + count + " text files (" + chars + " chars).");
    return startAgent("Continue and finish this existing project: " + (name || project) +
      ". It was created by the in-app builder and may be incomplete or have errors. " +
      "Inspect every file, fix the build/runtime problems, complete missing pages/assets, test the entry page, " +
      "and save the finished project in the workspace folder '" + project + "'. " +
      "Use a relevant installed skill before coding. Do not ask for the files again.", {});
  }

  async function openPreview(project) {
    var url = BASE + "/p/" + encodeURIComponent(project) + "/index.html";
    var box = $("codePreview"), frame = $("codePreviewFrame");
    if (box && frame) { frame.src = url; box.hidden = false; return true; }
    return false;
  }

  function mcpDefault() {
    return JSON.stringify({ type: "local", enabled: true, command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/storage/emulated/0", "/data/data/com.termux/files/home/stonicx-code"] }, null, 2);
  }

  function render(body) {
    var old = $("cdPrompt");
    if (old) { state.draft = old.value; saveCode(); }
    var oldAgent = $("cdAgent");
    if (oldAgent) { state.agent = oldAgent.value; saveCode(); }
    var h = state.health;
    var brain = J.settings.active();
    var projects = state.projects.map(function (p) {
      return '<div class="prow"><div class="pinfo"><b>' + esc(p.name) + '</b><small>' + p.files + ' files</small></div>' +
        '<div class="pbtns"><button class="btn" data-prev="' + esc(p.name) + '">Preview</button></div></div>';
    }).join("") || '<div class="hint">No Code projects yet.</div>';
    var skills = state.skills.map(function (s) {
      return '<div class="prow"><div class="pinfo"><b>' + esc(s.name) + '</b><small>' + esc(String(s.description || "").slice(0, 140)) + '</small></div></div>';
    }).join("") || '<div class="hint">No imported skills. Tap Import skills after Setup.</div>';
    var mcps = state.mcps.map(function (name) {
      return '<div class="prow"><div class="pinfo"><b>' + esc(name) + '</b></div><div class="pbtns"><button class="btn warn" data-mcpdel="' + esc(name) + '">Remove</button></div></div>';
    }).join("") || '<div class="hint">No MCP servers configured.</div>';

    body.innerHTML =
      '<div class="codeTop"><div><b class="ok">STONICX BUILD</b><div class="hint" style="margin:2px 0" id="cdStatus">' + esc(statusHtml()) + '</div></div>' +
      '<div class="codeBtns"><button class="btn" id="cdSetup">Code Setup</button><button class="btn alt" id="cdRestart">Restart engine</button><button class="btn alt" id="cdRefresh">↻</button></div></div>' +
      '<div class="hint">' + t("buildUnifiedHint") + '</div>' +
      '<div class="hint"><b>' + esc(t("bCoder")) + '</b>: ' + esc((brain.provider || "custom") + " · " + (brain.model || "—")) + '. ' + esc(t("bCoderHint")) + '</div>' +
      '<textarea id="cdPrompt" class="codePrompt" rows="3" placeholder="' + esc(t("codePromptPh")) + '">' + esc(state.draft) + '</textarea>' +
      '<div class="row"><select id="cdAgent" title="OpenCode agent"><option value="build"' + (state.agent === "build" ? " selected" : "") + '>build · full coding</option><option value="plan"' + (state.agent === "plan" ? " selected" : "") + '>plan · read-only plan</option><option value="general"' + (state.agent === "general" ? " selected" : "") + '>general · subagent</option><option value="explore"' + (state.agent === "explore" ? " selected" : "") + '>explore · search</option></select><button class="btn" id="cdRun">' + esc(t("codeRun")) + '</button><button class="btn warn" id="cdStop" disabled>' + esc(t("codeStop")) + '</button>' + (activeJob && !state.busy ? '<button class="btn alt" id="cdResume">Resume saved job</button>' : '') + '<span class="hint" id="cdState">idle</span></div>' +
      '<div class="row"><button class="btn alt" id="cdTermux">' + esc(t("codeOpenTermux")) + '</button><button class="btn alt" id="cdCopySteps">' + esc(t("codeCopySteps")) + '</button></div>' +
      '<pre class="codeLog" id="cdLog">' + esc(state.log.slice(-60000)) + '</pre>' +
      '<div class="row"><input id="cdCmd" type="text" placeholder="' + esc(t("codeCmdPh")) + '" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn alt" id="cdSend">' + esc(t("codeSend")) + '</button></div>' +
      '<div class="hint"><b>Code projects</b></div><div class="plist">' + projects + '</div>' +
      '<div id="cdBuilder"></div>' +
      '<div class="hint"><b>Skills</b> (' + state.skills.length + ') · <button class="btn alt" id="cdImportSkills">Import both folders</button> <button class="btn alt" id="cdSyncSkills">Sync</button> <button class="btn alt" id="cdBundledSkills">Sync all bundled</button></div>' +
      '<div class="row"><input id="cdSkillPath" type="text" placeholder="/storage/emulated/0/…/skil folder" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn alt" id="cdSkillFolder">Import folder</button></div>' +
      '<div class="row"><input id="cdSkillUrl" type="text" placeholder="GitHub repo or direct .zip / .md URL" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn alt" id="cdSkillAdd">Install URL</button><button class="btn alt" id="cdSkillFileBtn">Choose file</button><input type="file" id="cdSkillFile" accept=".zip,.md,application/zip,text/markdown" hidden></div>' +
      '<div class="plist skillList">' + skills + '</div>' +
      '<div class="hint"><b>MCP servers</b> · <button class="btn alt" id="cdMcpRefresh">Refresh</button> <button class="btn alt" id="cdDrive">Connect Google Drive</button></div>' +
      '<div class="plist">' + mcps + '</div>' +
      '<div class="row"><input id="cdMcpName" type="text" placeholder="mcp-name" autocapitalize="off" autocorrect="off"><button class="btn alt" id="cdMcpAdd">Add MCP</button></div>' +
      '<textarea id="cdMcpCfg" rows="4" class="codePrompt">' + esc(mcpDefault()) + '</textarea>' +
      '<div class="hint">Google Drive needs a Google OAuth “Desktop app” key JSON. The app asks for its path and the credentials path; the MCP package is <b>@modelcontextprotocol/server-gdrive</b>. GitHub uses the token from Build; Code Setup writes it into the MCP and git credentials.</div>';

    $("cdSetup").addEventListener("click", async function () { try { await setup(false); } catch (e) { J.ui.toast(String(e.message || e).slice(0, 160)); } });
    $("cdRestart").addEventListener("click", async function () {
      try { state.busy = true; state.log = ""; state.health = null; await deploy(); await pressLog("Engine restarted."); state.busy = false; await refreshMeta(); render(body); }
      catch (e) { state.busy = false; await pressLog("RESTART ERROR: " + (e.message || e)); }
    });
    $("cdRefresh").addEventListener("click", async function () { await refreshMeta(); render(body); });
    $("cdRun").addEventListener("click", async function () {
      state.agent = $("cdAgent") ? $("cdAgent").value : "build"; saveCode();
      try { await startAgent($("cdPrompt").value, { agent: state.agent }); }
      catch (e) { J.ui.toast(String(e.message || e).slice(0, 180)); await pressLog("ERROR: " + (e.message || e)); }
    });
    $("cdStop").addEventListener("click", async function () { J.ui.toast(await stop()); });
    var rj = $("cdResume");
    if (rj) rj.addEventListener("click", async function () {
      try { J.ui.toast(await resume()); }
      catch (e) { J.ui.toast(String(e.message || e).slice(0, 180)); await pressLog("RESUME ERROR: " + (e.message || e)); }
    });
    $("cdTermux").addEventListener("click", function () { var b = n(); if (b && b.termuxOpen) b.termuxOpen(); else J.ui.toast("Termux is not installed."); });
    $("cdCopySteps").addEventListener("click", function () { J.ui.toast(copyText(setupInstructions()) ? t("codeCopied") : "Copy failed"); });
    $("cdSend").addEventListener("click", async function () { try { await shell($("cdCmd").value); $("cdCmd").value = ""; } catch (e) { await pressLog("ERROR: " + (e.message || e)); } });
    $("cdCmd").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("cdSend").click(); } });
    $("cdImportSkills").addEventListener("click", async function () {
      try { await ensureServer(); var r = await api("/skills/import", { method: "POST", body: { paths: SKILL_FOLDERS }, timeout: 240000 }); await pressLog("Skills: " + ((r.installed || []).join(", ") || "none")); await refreshMeta(); render(body); }
      catch (e) { await pressLog("Skill import error: " + (e.message || e)); }
    });
    var cbs = $("cdBundledSkills");
    if (cbs) cbs.addEventListener("click", async function () {
      try { await ensureServer(); var r = await syncBundledSkills(true); await pressLog("Bundled sync: " + (((r && r.installed) || []).length) + " skills"); await refreshMeta(); render(body); }
      catch (e) { await pressLog("Bundled sync error: " + (e.message || e)); }
    });
    $("cdSyncSkills").addEventListener("click", async function () { try { await ensureServer(); var r = await api("/skills/sync", { method: "POST", body: { paths: SKILL_FOLDERS }, timeout: 240000 }); await pressLog("Skills synced: " + (r.installed || []).join(", ")); await refreshMeta(); render(body); } catch (e) { await pressLog("Skill sync error: " + (e.message || e)); } });
    $("cdSkillFolder").addEventListener("click", async function () {
      var path = $("cdSkillPath").value.trim(); if (!path) return;
      try { await ensureServer(); var r = await api("/skills/import", { method: "POST", body: { paths: [path] }, timeout: 240000 }); await pressLog("Imported from folder: " + ((r.installed || []).join(", ") || "none")); await refreshMeta(); render(body); }
      catch (e) { await pressLog("Folder import error: " + (e.message || e)); }
    });
    $("cdSkillAdd").addEventListener("click", async function () {
      var url = $("cdSkillUrl").value.trim(); if (!url) return;
      try { await ensureServer(); var r = await api("/skills/install", { method: "POST", body: { url: url }, timeout: 240000 }); await pressLog("Installed skill: " + ((r.installed || []).join(", ") || "none")); $("cdSkillUrl").value = ""; await refreshMeta(); render(body); } catch (e) { await pressLog("Skill install error: " + (e.message || e)); }
    });
    $("cdSkillFileBtn").addEventListener("click", function () { $("cdSkillFile").click(); });
    $("cdSkillFile").addEventListener("change", async function () {
      var f = this.files && this.files[0]; if (!f) return;
      try {
        await pressLog("Uploading skill file " + f.name + "…");
        var data = await new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () { resolve(String(fr.result || "")); };
          fr.onerror = function () { reject(new Error("Could not read the file")); };
          fr.readAsDataURL(f);
        });
        await ensureServer();
        var r = await api("/skills/upload", { method: "POST", body: { filename: f.name, data: data }, timeout: 240000 });
        await pressLog("Installed skill file: " + ((r.installed || []).join(", ") || "none"));
        await refreshMeta(); render(body);
      } catch (e) { await pressLog("File skill install error: " + (e.message || e)); }
      this.value = "";
    });
    $("cdMcpRefresh").addEventListener("click", async function () { await refreshMeta(); render(body); });
    $("cdMcpAdd").addEventListener("click", async function () {
      var name = $("cdMcpName").value.trim(), cfg;
      if (!name) return;
      try { cfg = JSON.parse($("cdMcpCfg").value); } catch (e) { J.ui.toast("MCP config is not valid JSON"); return; }
      try { await api("/mcp", { method: "POST", body: { name: name, config: cfg } }); await refreshMeta(); render(body); } catch (e) { J.ui.toast(String(e.message || e).slice(0, 160)); }
    });
    $("cdDrive").addEventListener("click", async function () {
      var oauth = window.prompt("Google OAuth keys JSON path", "/storage/emulated/0/Download/gcp-oauth.keys.json");
      if (!oauth) return;
      var cred = window.prompt("Google Drive credentials output path", "/data/data/com.termux/files/home/.stonicx-code/gdrive-credentials.json");
      if (!cred) return;
      var cfg = { type: "local", enabled: true, command: ["npx", "-y", "@modelcontextprotocol/server-gdrive"], environment: { GDRIVE_OAUTH_PATH: oauth, GDRIVE_CREDENTIALS_PATH: cred } };
      try { await api("/mcp", { method: "POST", body: { name: "gdrive", config: cfg } }); await pressLog("Google Drive MCP added. Finish the one-time OAuth login in the terminal:\nGDRIVE_OAUTH_PATH='" + oauth + "' GDRIVE_CREDENTIALS_PATH='" + cred + "' npx -y @modelcontextprotocol/server-gdrive auth"); await refreshMeta(); render(body); }
      catch (e) { J.ui.toast(String(e.message || e).slice(0, 160)); }
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-mcpdel]"), function (b) {
      b.addEventListener("click", async function () { try { await api("/mcp?name=" + encodeURIComponent(b.getAttribute("data-mcpdel")), { method: "DELETE" }); await refreshMeta(); render(body); } catch (e) { J.ui.toast(String(e.message || e)); } });
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-prev]"), function (b) {
      b.addEventListener("click", function () { openPreview(b.getAttribute("data-prev")); });
    });
    if (J.builderUI && J.builderUI.tab && $("cdBuilder")) {
      try { J.builderUI.tab($("cdBuilder")); } catch (e) { $("cdBuilder").innerHTML = '<div class="hint bad">' + esc(e.message || e) + '</div>'; }
    }
    paint();
  }

  async function tab(body) {
    render(body);
    await refreshMeta();
    if (body && body.querySelector("#cdPrompt")) render(body);
  }

  J.code = {
    BASE: BASE,
    state: state,
    setup: setup,
    resume: resume,
    deploy: deploy,
    ensureServer: ensureServer,
    agent: startAgent,
    stop: stop,
    shell: shell,
    status: async function () { await refreshMeta(); return { termux: state.termux, health: state.health, job: state.job }; },
    termuxState: termuxState,
    termuxRun: termuxExec,
    termuxRequestPermission: requestPermission,
    projects: async function () { var r = await api("/projects"); return r.projects || []; },
    files: async function (dir) { return api("/fs?dir=" + encodeURIComponent(dir || "")); },
    read: async function (p) { return api("/file?path=" + encodeURIComponent(p)); },
    write: async function (p, content) { return api("/file", { method: "POST", body: { path: p, content: content } }); },
    preview: openPreview,
    skills: async function () { var r = await api("/skills"); return r.skills || []; },
    importSkills: async function (paths) { await ensureServer(); return api("/skills/import", { method: "POST", body: { paths: paths || SKILL_FOLDERS }, timeout: 240000 }); },
    syncBundledSkills: function (force) { return ensureServer().then(function () { return syncBundledSkills(force); }); },
    uploadSkill: async function (filename, data, name) { await ensureServer(); return api("/skills/upload", { method: "POST", body: { filename: filename, data: data, name: name || "" }, timeout: 240000 }); },
    installSkill: async function (url, name) { await ensureServer(); return api("/skills/install", { method: "POST", body: { url: url, name: name || "" }, timeout: 240000 }); },
    mcp: async function () { return api("/mcp"); },
    addMcp: async function (name, cfg) { return api("/mcp", { method: "POST", body: { name: name, config: cfg } }); },
    removeMcp: async function (name) { return api("/mcp?name=" + encodeURIComponent(name), { method: "DELETE" }); },
    handoff: handoff,
    instructions: setupInstructions,
    copyInstructions: function () { return copyText(setupInstructions()); }
  };
  J.codeUI = { tab: tab };

  // A WebView reload / app kill must not erase a running OpenCode job. Reattach to the
  // saved job id and offset as soon as the local engine answers.
  setTimeout(async function () {
    if (!activeJob || !state.busy) return;
    var h = await health();
    if (!h || !h.ok) {
      J.addLog("sys", "Code terminal restored. The engine is stopped; open Build and tap Resume after setup.");
      return;
    }
    try {
      await pressLog("[Resumed saved job " + activeJob + " — the live terminal is back]");
      watchJob(activeJob, offset);
      if (J.ui && J.ui.openTab) J.ui.openTab("code");
      J.addLog("sys", "Resumed OpenCode job " + activeJob + " — its terminal output is live again in Build.");
    } catch (e) {
      J.addLog("sys", "Could not resume the saved Code job: " + (e.message || e));
    }
  }, 1400);

  (function initPreview() {
    var box = document.getElementById("codePreview"), close = document.getElementById("codePreviewClose");
    if (close) close.addEventListener("click", function () {
      if (box) box.hidden = true;
      var f = document.getElementById("codePreviewFrame"); if (f) f.src = "about:blank";
    });
  })();

  // ------------------------------- AI tools -------------------------------
  function str(d) { return { type: "string", description: d }; }
  var TOOL_SCHEMAS = [
    { type: "function", function: { name: "code_status",
      description: "Check the StonicX Code Engine in Termux: Termux installed, RUN_COMMAND permission, OpenCode version, server, workspace, projects and current job.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "code_setup",
      description: "One-click setup for the Termux/OpenCode coding agent: deploy the engine, request the Termux permission, install packages/OpenCode, import skills and configure MCPs. Use when coding tools report that the engine is missing.",
      parameters: { type: "object", properties: { restart: { type: "boolean", description: "Also restart the engine" } } } } },
    { type: "function", function: { name: "code_agent",
      description: "Start the full OpenCode coding agent in Termux for a website, app, script, bug fix or big project. This agent can edit files, run commands and use MCPs/skills. Use this for any non-trivial coding task, especially when the in-app builder fails.",
      parameters: { type: "object", properties: {
        prompt: str("The complete coding task. Include the goal, style, pages/features, and what to verify."),
        project: str("Optional workspace folder to work in; it is created if missing."),
        agent: str("Optional OpenCode agent name.")
      }, required: ["prompt"] } } },
    { type: "function", function: { name: "code_job",
      description: "Get the live output and status of the current or a specific OpenCode/Termux job.",
      parameters: { type: "object", properties: { id: str("Job id; empty = current job"), offset: { type: "integer", description: "Character offset for streaming" } } } } },
    { type: "function", function: { name: "code_stop",
      description: "Stop the current OpenCode/Termux job.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "code_shell",
      description: "Run a shell command in Termux and stream the output. Use code_agent for coding; use this for inspection or package commands.",
      parameters: { type: "object", properties: { command: str("Shell command"), cwd: str("Optional working directory") }, required: ["command"] } } },
    { type: "function", function: { name: "code_files",
      description: "List files in the Code workspace.",
      parameters: { type: "object", properties: { dir: str("Workspace-relative folder; empty = root") } } } },
    { type: "function", function: { name: "code_read",
      description: "Read a text file from the Code workspace.",
      parameters: { type: "object", properties: { path: str("Workspace-relative path") }, required: ["path"] } } },
    { type: "function", function: { name: "code_write",
      description: "Write a text file in the Code workspace (creates folders).",
      parameters: { type: "object", properties: { path: str("Workspace-relative path"), content: str("Full file content") }, required: ["path", "content"] } } },
    { type: "function", function: { name: "code_preview",
      description: "Open a Code project's website preview full screen in the app.",
      parameters: { type: "object", properties: { project: str("Project folder name") }, required: ["project"] } } },
    { type: "function", function: { name: "code_skills",
      description: "List installed OpenCode skills. Use a matching skill before coding when one applies.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "code_skill_install",
      description: "Install a skill into OpenCode from a zip URL, local path or GitHub repo zip; then use it before coding.",
      parameters: { type: "object", properties: { url: str("Zip URL or local path"), name: str("Optional skill name") }, required: ["url"] } } },
    { type: "function", function: { name: "code_mcp",
      description: "List configured MCP servers in OpenCode.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "code_mcp_add",
      description: "Add or replace an OpenCode MCP server. Config shape: {type:'local',command:[...],environment:{...},enabled:true}.",
      parameters: { type: "object", properties: { name: str("MCP name"), config: { type: "object", description: "MCP config" } }, required: ["name", "config"] } } },
    { type: "function", function: { name: "code_builder_fix",
      description: "Hand an in-app builder project to the OpenCode agent to fix or finish it. Use when the in-app builder failed, ran out of turns, or a large website/app is incomplete.",
      parameters: { type: "object", properties: { project: str("Builder project slug"), name: str("Project name") }, required: ["project"] } } }
  ];

  J.reg.add("code", TOOL_SCHEMAS, async function (name, a) {
    try {
      if (name === "code_status") {
        var st = await J.code.status();
        return JSON.stringify(st);
      }
      if (name === "code_setup") { var s = await setup(!!a.restart); return "SETUP STARTED: " + JSON.stringify({ id: s.id || null, config: s.config || null }); }
      if (name === "code_agent") {
        var j = await startAgent(a.prompt, { agent: a.agent, cwd: a.project });
        return "STARTED: job " + j.id + " · " + (j.cwd || "") + ". Use code_job to read output.";
      }
      if (name === "code_job") {
        var id = a.id || activeJob; if (!id) return "No job.";
        return JSON.stringify(await api("/job/" + encodeURIComponent(id) + "?offset=" + (a.offset || 0)));
      }
      if (name === "code_stop") return await stop();
      if (name === "code_shell") {
        var jj = await shell(a.command, a.cwd || a.command.slice(0, 80));
        return "STARTED: job " + jj.id + ". Use code_job for output.";
      }
      if (name === "code_files") return JSON.stringify(await J.code.files(a.dir || ""));
      if (name === "code_read") { var r = await J.code.read(a.path); return String(r.content || ""); }
      if (name === "code_write") { var w = await J.code.write(a.path, a.content); return "Wrote " + a.path + " (" + w.chars + " chars)"; }
      if (name === "code_preview") { return openPreview(a.project) ? "Preview opened for " + a.project : "Preview is unavailable in this build."; }
      if (name === "code_skills") return JSON.stringify(await J.code.skills());
      if (name === "code_skill_install") return JSON.stringify(await J.code.installSkill(a.url, a.name));
      if (name === "code_mcp") return JSON.stringify(await J.code.mcp());
      if (name === "code_mcp_add") return JSON.stringify(await J.code.addMcp(a.name, a.config));
      if (name === "code_builder_fix") { var h = await handoff(a.project, a.name); return "STARTED: job " + h.id + " on " + (h.cwd || a.project) + "."; }
      return "ERROR: unknown code tool " + name;
    } catch (e) { return "ERROR: " + (e.message || e); }
  }, { core: ["code_agent", "code_status", "code_stop", "code_setup"], enabled: function () { return true; } });
})();
