/* Projects: the files of the websites, apps and documents StonicX builds.
 * Native folder on Android (separate from the notes vault), localStorage in a browser.
 * Also the async bridge to the native helpers (zip import, GitHub downloads). */
(function () {
  "use strict";
  var J = window.J;
  var LSKEY = "jarvis.projects.v1";
  var seq = 0, waiters = {};
  var TEXT_EXT = /\.(html?|css|js|mjs|jsx|ts|tsx|json|md|txt|xml|svg|yml|yaml|toml|kt|kts|java|py|rb|go|rs|c|h|cpp|hpp|cs|php|sh|gradle|properties|gitignore|csv|sql|ini|cfg|env|vue|svelte|bat|pro|webmanifest)$/i;

  function norm(p) {
    p = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    var parts = p.split("/").filter(function (x) { return x && x !== "."; });
    if (parts.some(function (x) { return x === ".."; })) throw new Error("bad path");
    return parts.join("/");
  }
  function mem() { return J.ls.get(LSKEY, {}); }
  function memSave(m) { J.ls.set(LSKEY, m); }
  function nat(method) { var n = J.native(); return n && n[method] ? n : null; }
  function b64enc(text) { return btoa(unescape(encodeURIComponent(text))); }

  var P = J.proj = {
    norm: norm,
    isText: function (path) { return TEXT_EXT.test(path) || !/\.[A-Za-z0-9]+$/.test(path); },
    slug: function (name) {
      var s = String(name || "").trim().toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      if (!s || s === "documents") s = s ? "documents-app" : "project";
      return s;
    },
    ascii: function (name) {
      var s = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      return s || ("app-" + Date.now().toString(36));
    },
    hasNative: function () { return !!nat("projRead"); },
    read: async function (p) {
      p = norm(p);
      var n = nat("projRead");
      if (n) { var r = n.projRead(p); return r == null ? null : String(r); }
      var m = mem(); return Object.prototype.hasOwnProperty.call(m, p) ? m[p] : null;
    },
    write: async function (p, content) {
      p = norm(p);
      if (!p) throw new Error("empty path");
      content = String(content == null ? "" : content);
      var n = nat("projWrite");
      if (n) { if (!n.projWrite(p, content)) throw new Error("write failed: " + p); }
      else { var m = mem(); m[p] = content; memSave(m); }
    },
    // base64 of a file (text or binary) for GitHub uploads
    readB64: async function (p) {
      p = norm(p);
      var n = nat("projReadB64");
      if (n) { var r = n.projReadB64(p); return r == null ? null : String(r); }
      var m = mem(); return Object.prototype.hasOwnProperty.call(m, p) ? b64enc(m[p]) : null;
    },
    // all file paths (relative to the projects root) under a folder, "" = everything
    list: async function (dir) {
      dir = norm(dir || "");
      var all, n = nat("projList");
      if (n) { try { all = JSON.parse(n.projList(dir)); } catch (e) { all = []; } }
      else { all = Object.keys(mem()); if (dir) all = all.filter(function (x) { return x.indexOf(dir + "/") === 0; }); }
      return all.map(function (x) { return String(x).replace(/\\/g, "/"); }).sort();
    },
    del: async function (p) {
      p = norm(p);
      if (!p) return false;
      var n = nat("projDelete");
      if (n) return !!n.projDelete(p);
      var m = mem(), hit = false;
      Object.keys(m).forEach(function (k) { if (k === p || k.indexOf(p + "/") === 0) { delete m[k]; hit = true; } });
      memSave(m); return hit;
    },

    // ---- native helpers that answer later through window.__native.onBuilderResult
    ask: function (start, timeoutMs) {
      return new Promise(function (resolve) {
        var id = "bd" + (++seq) + "_" + Date.now();
        var to = setTimeout(function () { delete waiters[id]; resolve({ ok: false, message: "The phone did not answer in time." }); }, timeoutMs || 120000);
        waiters[id] = function (r) { clearTimeout(to); resolve(r); };
        try { start(id); } catch (e) { clearTimeout(to); delete waiters[id]; resolve({ ok: false, message: String(e && e.message || e) }); }
      });
    },
    ghFetch: function (token, url, mode, destRel) {
      var n = nat("ghFetch");
      if (!n) return Promise.resolve({ ok: false, message: "This needs the Android app (build may be too old)." });
      return P.ask(function (id) { n.ghFetch(id, token, url, mode, destRel || ""); }, 300000);
    },
    pickZip: function (slug) {
      var n = nat("pickZip");
      if (!n) return Promise.resolve({ ok: false, message: "Importing a zip only works inside the Android app." });
      return P.ask(function (id) { n.pickZip(id, slug); }, 300000);
    },
    openPreview: function (slug, file) {
      var n = nat("openPreview");
      if (!n) return false;
      n.openPreview(slug, file); return true;
    },
    printPdf: function (slug, file, title) {
      var n = nat("printPdf");
      if (!n) return false;
      n.printPdf(slug, file, title); return true;
    },
    // a phone-sized screenshot (base64 JPEG) of a project page, so the coding engine can look at what it built
    shot: function (slug, file) {
      var n = nat("shotProject");
      if (!n) return Promise.resolve({ ok: false, message: "needs the Android app (build may be too old)" });
      return P.ask(function (id) { n.shotProject(id, slug, file); }, 25000);
    },
    share: function (slug) { var n = nat("shareProject"); return n ? !!n.shareProject(slug) : false; },
    installApk: function (rel) { var n = nat("installApk"); return n ? String(n.installApk(rel)) : "NO_APP"; },
  };

  window.__native = window.__native || {};
  window.__native.onBuilderResult = function (id, json) {
    var w = waiters[id];
    if (!w) return;
    delete waiters[id];
    var r; try { r = JSON.parse(json); } catch (e) { r = { ok: false, message: "unreadable reply from the phone" }; }
    w(r);
  };
})();
