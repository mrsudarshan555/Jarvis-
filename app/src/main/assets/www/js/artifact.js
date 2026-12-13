/* Artifacts: publish a single self-contained HTML site/app and show it LIVE beside the chat.
 * All CSS and JS stay inside index.html. The preview uses the native, bridge-free preview origin. */
(function () {
  "use strict";
  var J = window.J, P = J.proj;
  var KEY = "stonicx.artifacts.v1";
  var pane = null, frame = null, titleEl = null, chatPage = null, armGithub = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function now() { return Date.now(); }
  function load() {
    var s = J.ls.get(KEY, null);
    if (!s || typeof s !== "object") s = {};
    if (!s.items || typeof s.items !== "object") s.items = {};
    if (typeof s.current !== "string") s.current = "";
    return s;
  }
  var store = load();
  function save() { try { J.ls.set(KEY, store); } catch (e) {} }
  function meta(id) { return id && store.items[id] ? store.items[id] : null; }
  function current() { return meta(store.current); }
  function list() {
    return Object.keys(store.items).map(function (id) { return store.items[id]; })
      .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
  }
  function url(id) {
    return "https://preview.jarvis.local/p/.artifacts/" + encodeURIComponent(id) + "/index.html";
  }
  function wrap(html, name) {
    html = String(html == null ? "" : html);
    if (/<(?:!doctype|html)[\s>]/i.test(html.slice(0, 600))) return html;
    return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>' + esc(name || "StonicX Artifact") + '</title>\n</head>\n<body>\n' +
      html + '\n</body>\n</html>';
  }
  function idFor(name, requested) {
    if (requested) return P.slug(requested);
    var base = P.slug(name || "artifact"), id = base, i = 2;
    while (store.items[id] && store.items[id].name !== name) id = base + "-" + (i++);
    return id;
  }
  async function write(id, name, html) {
    html = wrap(html, name);
    if (html.length < 40) throw new Error("The artifact HTML is empty.");
    await P.write(".artifacts/" + id + "/index.html", html);
    var prev = store.items[id] || {};
    store.items[id] = {
      id: id, name: String(name || id), created: prev.created || now(), updated: now(),
      ghRepo: prev.ghRepo || "", ghUrl: prev.ghUrl || ""
    };
    store.current = id;
    save();
    return store.items[id];
  }
  function mount() {
    chatPage = $("chatPage");
    if (!chatPage) return;
    pane = document.createElement("div");
    pane.id = "artifactPane";
    pane.hidden = true;
    pane.innerHTML = '<div id="artifactHead"><span id="artifactTitle"></span>' +
      '<button id="artifactGithub" title="Publish on GitHub Pages">GH</button>' +
      '<button id="artifactRefresh" title="Reload preview">↻</button>' +
      '<button id="artifactFull" title="Open full screen">⤢</button>' +
      '<button id="artifactClose" title="Close preview">✕</button></div>' +
      '<iframe id="artifactFrame" title="Artifact live preview" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"></iframe>';
    chatPage.appendChild(pane);
    frame = $("artifactFrame"); titleEl = $("artifactTitle");
    $("artifactClose").addEventListener("click", close);
    $("artifactRefresh").addEventListener("click", refresh);
    $("artifactFull").addEventListener("click", function () {
      var m = current();
      if (m && !P.openPreview(".artifacts/" + m.id, "index.html")) J.ui.toast("Full preview needs the Android app.");
    });
    $("artifactGithub").addEventListener("click", function () {
      var m = current();
      if (!m) { J.ui.toast("Publish an artifact first."); return; }
      if (!J.gh || !J.gh.token()) {
        J.ui.toast("Add a GitHub token in Settings → Builder.");
        if (J.ui && J.ui.openTab) J.ui.openTab("build");
        return;
      }
      if (armGithub !== m.id) {
        armGithub = m.id;
        J.ui.toast("This publishes the artifact publicly on GitHub Pages. Tap GH again to confirm.");
        setTimeout(function () { if (armGithub === m.id) armGithub = null; }, 5000);
        return;
      }
      armGithub = null;
      github(m.id).then(function (u) { J.ui.toast("GitHub Pages: " + u); })
        .catch(function (e) { J.ui.toast(String(e.message || e).slice(0, 180)); });
    });
    var btn = $("chatArtifactBtn");
    if (btn) btn.addEventListener("click", function () {
      if (!pane.hidden) { close(); return; }
      var m = current() || list()[0];
      if (m) open(m.id);
      else J.ui.toast("No artifact yet. Ask StonicX to publish one.");
    });
  }
  function open(id) {
    var m = meta(id);
    if (!m) throw new Error("Artifact not found: " + id);
    if (J.chat && !J.chat.isOpen()) J.chat.open();
    store.current = id; save();
    if (!pane) mount();
    if (!pane) throw new Error("The chat artifact pane is unavailable.");
    titleEl.textContent = m.name;
    pane.hidden = false;
    chatPage.classList.add("art");
    frame.src = url(id) + "?v=" + now();
  }
  function close() {
    if (!pane) return;
    pane.hidden = true;
    chatPage.classList.remove("art");
    frame.src = "about:blank";
  }
  function refresh() {
    var m = current();
    if (m && frame) frame.src = url(m.id) + "?v=" + now();
  }
  async function publish(name, html, id) {
    name = String(name || "Artifact").trim() || "Artifact";
    id = idFor(name, id);
    var m = await write(id, name, html);
    try { open(id); } catch (e) {}
    return m;
  }
  async function update(html, id) {
    id = id || store.current;
    var m = meta(id);
    if (!m) throw new Error("There is no current artifact. Use publish_artifact first.");
    m = await write(id, m.name, html);
    try { open(id); } catch (e) {}
    return m;
  }
  async function read(id) {
    id = id || store.current;
    var m = meta(id);
    if (!m) throw new Error("There is no current artifact.");
    var html = await P.read(".artifacts/" + id + "/index.html");
    if (html == null) throw new Error("The artifact file is missing.");
    return { meta: m, html: html };
  }
  function b64(t) { return btoa(unescape(encodeURIComponent(t))); }
  async function github(id) {
    if (!J.gh || !J.gh.token()) throw new Error("No GitHub token. Add one in Settings → Builder.");
    var m = meta(id || store.current);
    if (!m) throw new Error("Publish an artifact first.");
    var api = J.gh.api;
    var me = await api("GET", "/user"), owner = me.login;
    var repoName = "stonicx-artifact-" + P.ascii(m.id);
    var path = "/repos/" + owner + "/" + repoName, repo;
    try {
      repo = await api("GET", path);
      if (repo.private) await api("PATCH", path, { "private": false });
    } catch (e) {
      if (e.status !== 404) throw e;
      repo = await api("POST", "/user/repos", { name: repoName, "private": false, auto_init: true, description: "StonicX artifact: " + m.name });
    }
    var branch = repo.default_branch || "main";
    var ref = await api("GET", path + "/git/ref/heads/" + branch);
    var r = await read(m.id);
    var blob = await api("POST", path + "/git/blobs", { content: b64(r.html), encoding: "base64" });
    var tree = await api("POST", path + "/git/trees", { tree: [{ path: "index.html", mode: "100644", type: "blob", sha: blob.sha }] });
    var commit = await api("POST", path + "/git/commits", { message: "StonicX artifact: " + m.name, tree: tree.sha, parents: [ref.object.sha] });
    await api("PATCH", path + "/git/refs/heads/" + branch, { sha: commit.sha, force: true });
    try { await api("POST", path + "/pages", { source: { branch: branch, path: "/" } }); }
    catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
    var u = "https://" + owner.toLowerCase() + ".github.io/" + repoName + "/";
    m.ghRepo = owner + "/" + repoName;
    m.ghUrl = u;
    save();
    return u;
  }

  function str(d) { return { type: "string", description: d }; }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc, parameters: { type: "object", properties: props || {}, required: req || [] } } };
  }
  var TOOLS = [
    fn("publish_artifact",
      "Publish a website, web app, game, landing page or tool as ONE self-contained HTML file (all CSS and JS inline) and show it in a live preview beside the chat. If an artifact with this name already exists, edit that same artifact instead of creating a new one. Never just hand the user a download; publishing is required.",
      { name: str("Artifact name"), html: str("The complete HTML document with inline CSS and JS") }, ["name", "html"]),
    fn("update_artifact",
      "Edit the current or a named artifact with replacement HTML and republish it in the same live preview. Use this for every later change; do not create a new artifact unless the user explicitly asks.",
      { html: str("The complete new HTML document"), id: str("Artifact id (empty = current artifact)") }, ["html"]),
    fn("read_artifact", "Read the HTML of the current or a named artifact, so you can edit and republish exactly the same artifact.", { id: str("Artifact id (empty = current)") }, []),
    fn("open_artifact", "Open the current or a named artifact in the live preview beside the chat.", { id: str("Artifact id (empty = current)") }, []),
    fn("list_artifacts", "List published artifacts with their ids and update times.", {}, []),
    fn("publish_artifact_github", "Publish the current/named artifact publicly on GitHub Pages using the saved GitHub token. Ask the user before making it public, then call with confirm=true.", { id: str("Artifact id (empty = current)"), confirm: { type: "boolean", description: "true only after the user agreed to a public site" } }, [])
  ];
  J.reg.add("artifact", TOOLS, async function (name, a) {
    try {
      if (name === "publish_artifact") {
        var p = await publish(a.name, a.html);
        return "PUBLISHED: id=" + p.id + " · name=" + p.name + ". The live preview is open beside the chat. For later changes call update_artifact so this same artifact is edited.";
      }
      if (name === "update_artifact") {
        var u = await update(a.html, a.id);
        return "UPDATED AND REPUBLISHED: id=" + u.id + " · name=" + u.name + ". The same artifact is open in the live preview.";
      }
      if (name === "read_artifact") {
        var r = await read(a.id);
        return "ARTIFACT " + r.meta.id + " (" + r.meta.name + "):\n" + String(r.html).slice(0, 120000);
      }
      if (name === "open_artifact") {
        var o = meta(a.id || store.current);
        if (!o) return "ERROR: no artifact has been published yet.";
        open(o.id);
        return "OPEN: " + o.name + " is live beside the chat.";
      }
      if (name === "list_artifacts") {
        var ls = list();
        return ls.length ? ls.map(function (m) { return m.id + " — " + m.name + " (updated " + new Date(m.updated || 0).toLocaleString() + ")" + (m.ghUrl ? " · " + m.ghUrl : ""); }).join("\n") : "No artifacts published yet.";
      }
      if (name === "publish_artifact_github") {
        if (a.confirm !== true) return "NOT PUBLISHED. GitHub Pages makes the artifact public. Ask the user to agree, then call again with confirm=true.";
        var gu = await github(a.id || store.current);
        return "GITHUB PAGES: " + gu + " (live in about a minute).";
      }
      return "ERROR: unknown artifact tool " + name;
    } catch (e) { return "ERROR: " + (e.message || e); }
  }, { core: ["publish_artifact", "update_artifact", "read_artifact", "open_artifact", "list_artifacts"] });

  J.artifact = {
    publish: publish,
    update: update,
    read: read,
    open: open,
    close: close,
    refresh: refresh,
    list: list,
    current: current,
    github: github,
    url: url
  };
  mount();
})();
