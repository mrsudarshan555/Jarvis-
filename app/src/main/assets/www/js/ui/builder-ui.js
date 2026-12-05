/* Builder UI: the green live-code overlay (+ corner icon to switch it off/on), spoken "it's ready" notices,
 * and the Build tab (GitHub token, coding model, projects). */
(function () {
  "use strict";
  var J = window.J;
  function $(id) { return document.getElementById(id); }
  function t(k, v) { return J.t(k, v); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  /* ------------------------------ green code overlay ------------------------------ */
  var buf = "", pending = false, shown = false, userHidden = false, hideT = null;
  var curFile = "", lastLoggedFile = "", running = false, overlay, textEl, titleEl, stateEl, btn;

  function mount() {
    overlay = document.createElement("div");
    overlay.id = "cv";
    overlay.innerHTML = '<div id="cvHead"><span id="cvTitle"></span><span id="cvState"></span></div>' +
      '<div id="cvCode"><pre id="cvText"></pre></div>';
    document.body.appendChild(overlay);
    btn = document.createElement("button");
    btn.id = "cvBtn"; btn.hidden = true; btn.setAttribute("aria-label", "code overlay");
    btn.innerHTML = "&lt;/&gt;";
    btn.addEventListener("click", toggle);
    document.body.appendChild(btn);
    textEl = $("cvText"); titleEl = $("cvTitle"); stateEl = $("cvState");
    btn.title = t("cvToggle");
  }
  function paint() {
    pending = false;
    if (buf.length > 5000) buf = buf.slice(-4000);
    textEl.textContent = buf;
  }
  function schedule() { if (!pending) { pending = true; requestAnimationFrame(paint); } }
  function show() { shown = true; overlay.classList.add("on"); btn.classList.add("lit"); clearTimeout(hideT); schedule(); }
  function hide() { shown = false; overlay.classList.remove("on"); btn.classList.remove("lit"); }
  // the corner icon: the user switches the overlay off or on whenever they like
  function toggle() {
    if (shown) { userHidden = true; hide(); }
    else { userHidden = false; show(); }
  }
  function autoOn() { return J.settings.get().codeOverlay !== false; }

  J.codeview = {
    start: function (j) {
      buf = ""; curFile = ""; lastLoggedFile = ""; running = true; userHidden = false;
      clearTimeout(hideT);
      titleEl.textContent = String(j.name || "").toUpperCase();
      stateEl.textContent = t("cvThinking");
      btn.hidden = false;
      if (autoOn() && !userHidden) show(); else schedule();
      J.addLog("sys", "🛠 Coding live: " + (j.name || j.slug || "project") + " — watch the green code overlay or Build terminal.");
    },
    // a file starts streaming: the overlay switches itself on with the first code
    begin: function (path, mode) {
      curFile = path;
      buf += (buf ? "\n\n" : "") + "// ─── " + (mode === "edit" ? "edit " : "") + path + " ───\n";
      stateEl.textContent = t("cvWriting", { file: path });
      if (mode !== "edit" && path !== lastLoggedFile) {
        lastLoggedFile = path;
        J.addLog("sys", "✍️ Writing " + path);
      }
      if (autoOn() && !userHidden && !shown) show(); else schedule();
    },
    feed: function (text) { buf += text; schedule(); },
    end: function () {},
    done: function (path) { buf += "\n// ✓ " + path + "\n"; schedule(); },
    stop: function (j) {
      running = false;
      stateEl.textContent = t("cvEnd_" + j.status) === "cvEnd_" + j.status ? j.status : t("cvEnd_" + j.status);
      buf += "\n// ■ " + (j.status === "done" ? t("cvDone") : j.status) + "\n";
      J.addLog("sys", "■ Coding " + j.status + ": " + (j.name || j.slug || "project") + (j.question ? " — " + j.question : ""));
      schedule();
      clearTimeout(hideT);
      hideT = setTimeout(function () { if (!running) hide(); }, j.status === "done" ? 7000 : 12000);
    },
    toggle: toggle,
    isShown: function () { return shown; },
  };
  J.on("coding", function (j) {
    if (!running || !stateEl) return;
    if (j.waiting) stateEl.textContent = t("cvWait", { s: j.waiting });
    else if (!curFile) stateEl.textContent = t("cvStep", { n: j.turns });
  });

  /* ------------------------------ spoken notices ------------------------------ */
  async function announce(text) {
    var w = 0;
    while (J.app && (J.app.busy() || J.speech.speaking()) && w < 90000) { await J.sleep(600); w += 600; }
    try { J.brain.history().push({ role: "assistant", content: text }); } catch (e) {}
    if (J.app) J.app.sayDirect(text);
  }
  J.on("coding:end", function (j) {
    if (j.mode === "fix" && J.gh && J.gh.busy()) return;       // the APK build reports for its own auto-fix
    if (j.status === "done") announce(t("codingDone", { name: j.name }));
    else if (j.status === "asked") announce(t("codingAsked", { name: j.name, q: j.question }));
    else if (j.status === "failed") announce(t("codingFailed", { name: j.name }));
    else if (j.status === "cancelled") J.ui.toast(t("codingCancelled"));
  });
  var announced = "";
  J.on("apk", function (b) {
    if (b.status !== "done" && b.status !== "failed") return;
    var key = b.startedAt + b.status;
    if (key === announced) return;
    announced = key;
    announce(b.status === "done" ? t("apkDone", { name: b.name }) : t("apkFailed", { name: b.name }));
  });
  J.on("document", function (title) { J.ui.toast(t("docSaved", { title: title })); });

  /* ------------------------------ Build ------------------------------ */
  var armed = {};
  function twoTap(key, btnEl, label, action) {
    btnEl.addEventListener("click", function () {
      if (armed[key]) { clearTimeout(armed[key]); delete armed[key]; action(); return; }
      var old = btnEl.textContent;
      btnEl.textContent = label;
      armed[key] = setTimeout(function () { delete armed[key]; btnEl.textContent = old; }, 3000);
    });
  }
  function ago(ms) {
    if (!ms) return "";
    var m = Math.round((Date.now() - ms) / 60000);
    return m < 2 ? t("justNow") : m < 120 ? m + " min" : Math.round(m / 60) + " h";
  }

  async function tabBuild(body) {
    var s = J.settings.get(), a = J.settings.active(), job = J.builder.job(), apk = J.gh.build();
    var list = await J.builder.projects();
    var jobTxt = job ? J.builder.status() : t("bNoJob");
    var apkTxt = apk ? J.gh.status() : "";
    var running = J.builder.running();
    var brain = J.settings.active();

    var rows = list.map(function (p, i) {
      var m = p.meta;
      return '<div class="prow"><div class="pinfo"><b>' + esc(m.name || p.slug) + '</b><small>' + esc(m.kind === "code" ? t("bKindCode") : t("bKindWeb")) +
        ' · ' + p.files + ' ' + esc(t("bFiles")) + (m.updated ? ' · ' + esc(ago(m.updated)) : '') + (m.apkReady ? ' · APK ✓' : '') + '</small></div>' +
        '<div class="pbtns">' +
        '<button class="btn" data-a="open" data-i="' + i + '">' + esc(t("bOpen")) + '</button>' +
        '<button class="btn" data-a="apk" data-i="' + i + '">APK</button>' +
        (m.apkReady ? '<button class="btn alt" data-a="install" data-i="' + i + '">' + esc(t("bInstall")) + '</button>' : '') +
        '<button class="btn alt" data-a="share" data-i="' + i + '">' + esc(t("bShare")) + '</button>' +
        '<button class="btn alt" data-a="fix" data-i="' + i + '">OpenCode</button>' +
        '<button class="btn warn" data-a="del" data-i="' + i + '">✕</button></div></div>';
    }).join("") || '<div class="hint">' + esc(t("bNoProjects")) + '</div>';

    body.innerHTML =
      '<div class="hint">' + t("bHint") + '</div>' +
      '<label class="switch"><input type="checkbox" id="bdOn"' + (s.builder !== false ? " checked" : "") + '> ' + esc(t("bOn")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="bdOv"' + (s.codeOverlay !== false ? " checked" : "") + '> ' + esc(t("bOverlay")) + '</label>' +
      '<div class="hint"><b>' + esc(t("bCoder")) + '</b>: ' + esc((brain.provider || "custom") + " · " + (brain.model || "—")) + '. ' + esc(t("bCoderHint")) + '</div>' +
      '<label class="switch"><input type="checkbox" id="bdChk"' + (s.coderCheck !== false ? " checked" : "") + '> ' + esc(t("bCheck")) + '</label>' +
      '<div class="row"><label>' + esc(t("bGhToken")) + '</label><div class="grow"><input id="bdTok" type="password" placeholder="' + esc(s.ghToken ? t("keySaved") : "ghp_…") + '" autocomplete="off"></div></div>' +
      '<div class="row"><button class="btn" id="bdGhConnect">Connect GitHub</button><button class="btn alt" id="bdGhPage">Create token</button><button class="btn warn" id="bdGhForget">Remove token</button></div>' +
      '<div class="hint" id="bdGhState">' + (s.ghToken ? 'GitHub token saved. Tap Connect GitHub to verify.' : 'GitHub is not connected. Paste a token or create one; it is used for repos, Pages and APK builds.') + '</div>' +
      '<label class="switch"><input type="checkbox" id="bdPriv"' + (s.ghPrivate !== false ? " checked" : "") + '> ' + esc(t("bPrivate")) + '</label>' +
      '<div class="hint">' + t("bGhHint") + '</div>' +
      '<div class="row"><button class="btn" id="bdSave">' + esc(t("save")) + '</button><button class="btn alt" id="bdTest">' + esc(t("test")) + '</button></div>' +
      '<pre class="res" id="bdRes" hidden></pre>' +
      '<div class="hint"><b>' + esc(t("bJob")) + '</b></div><pre class="res" id="bdJob">' + esc(jobTxt) + (apkTxt ? "\n\n" + esc(apkTxt) : "") + '</pre>' +
      '<div class="row">' +
      (running ? '<button class="btn warn" id="bdCancel">' + esc(t("bCancel")) + '</button>' : (job && (job.status === "failed" || job.status === "cancelled" || job.status === "interrupted") ? '<button class="btn" id="bdResume">' + esc(t("bResume")) + '</button>' : "")) +
      (job && J.code && (job.status === "failed" || job.status === "cancelled" || job.status === "interrupted" || job.status === "asked") ? '<button class="btn" id="bdAgent">Fix with OpenCode</button>' : "") +
      '<button class="btn alt" id="bdCode">' + esc(t("bShowCode")) + '</button>' +
      '<button class="btn alt" id="bdRefresh">' + esc(t("bRefresh")) + '</button></div>' +
      '<div class="hint"><b>' + esc(t("bProjects")) + '</b></div><div class="plist">' + rows + '</div>';

    function save() {
      var patch = { builder: $("bdOn").checked, codeOverlay: $("bdOv").checked, ghPrivate: $("bdPriv").checked,
        coderCheck: $("bdChk").checked };
      var tk = $("bdTok").value.trim();
      if (tk) patch.ghToken = tk;
      J.settings.save(patch);
      $("bdTok").value = "";
    }
    $("bdSave").addEventListener("click", function () { save(); J.ui.toast(t("saved")); tabBuild(body); });
    $("bdTest").addEventListener("click", async function () {
      save();
      var r = $("bdRes"); r.hidden = false; r.textContent = t("testing");
      try { r.textContent = "✓ GitHub: " + await J.gh.test(); }
      catch (e) { r.textContent = "✗ " + (e.message || e); }
    });
    var gc = $("bdGhConnect");
    if (gc) gc.addEventListener("click", async function () {
      save();
      var state = $("bdGhState"), r = $("bdRes"); r.hidden = false; r.textContent = "Checking GitHub…";
      try {
        var u = await J.gh.whoami();
        state.textContent = "Connected as @" + u + ". GitHub repos, Pages and APK builds are ready.";
        r.textContent = "✓ Connected as @" + u + ".";
        J.ui.toast("GitHub connected as @" + u);
      } catch (e) {
        state.textContent = "Not connected: " + (e.message || e);
        r.textContent = "✗ " + (e.message || e);
      }
    });
    var gpage = $("bdGhPage");
    if (gpage) gpage.addEventListener("click", function () {
      var n = J.native();
      var u = "https://github.com/settings/tokens/new?scopes=repo,workflow&description=StonicX";
      if (n && n.openExternal) n.openExternal(u);
      else J.ui.toast("Open: " + u);
    });
    var gforget = $("bdGhForget");
    if (gforget) gforget.addEventListener("click", function () {
      J.settings.save({ ghToken: "" });
      J.ui.toast("GitHub token removed.");
      tabBuild(body);
    });
    $("bdRefresh").addEventListener("click", function () { tabBuild(body); });
    $("bdCode").addEventListener("click", function () { J.codeview.toggle(); });
    var c = $("bdCancel"); if (c) c.addEventListener("click", function () { J.builder.cancel(); setTimeout(function () { tabBuild(body); }, 600); });
    var rs = $("bdResume"); if (rs) rs.addEventListener("click", async function () { J.ui.toast(await J.builder.run("resume_coding", {})); tabBuild(body); });
    var ag = $("bdAgent");
    if (ag) ag.addEventListener("click", async function () {
      if (!job) return;
      try {
        await J.code.handoff(job.slug, job.name);
        J.ui.toast("OpenCode is finishing this project in the Code tab.");
      } catch (e) {
        J.ui.toast(String(e.message || e).slice(0, 180));
      }
    });

    Array.prototype.forEach.call(body.querySelectorAll(".prow .btn"), function (b) {
      var p = list[parseInt(b.getAttribute("data-i"), 10)], act = b.getAttribute("data-a"), name = p.meta.name || p.slug;
      var run = async function (tool, args) { var r = await J.builder.run(tool, args); J.ui.toast(String(r).replace(/^(OK|ERROR|STARTED)[:.]?\s*/, "").slice(0, 120)); tabBuild(body); };
      if (act === "del") twoTap("del" + p.slug, b, t("bSure"), function () { run("delete_website", { name: name, confirm: true }); });
      else if (act === "fix") b.addEventListener("click", async function () {
        try { if (!J.code || !J.code.handoff) throw new Error("Code engine is not loaded."); await J.code.handoff(p.slug, name); J.ui.toast("OpenCode is finishing this project."); }
        catch (e) { J.ui.toast(String(e.message || e).slice(0, 160)); }
      });
      else b.addEventListener("click", function () {
        if (act === "open") run("open_website", { name: name });
        else if (act === "apk") run("build_apk", { name: name });
        else if (act === "install") run("install_apk", { name: name });
        else if (act === "share") run("export_project_files", { name: name });
      });
    });
  }
  J.builderUI = { tab: tabBuild };

  mount();
})();
