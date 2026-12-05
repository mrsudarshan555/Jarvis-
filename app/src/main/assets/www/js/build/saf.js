/* SAF: user-authorized phone folders through Android's Storage Access Framework.
 * The app never asks for broad storage permission and never bypasses scoped storage:
 * the user picks a folder, Android keeps a persisted URI permission, and every read or
 * write is checked against that permission in native code. */
(function () {
  "use strict";
  var J = window.J;
  var ROOTS = null;
  function bridge() { var n = J.native(); return n && n.pickSafFolder ? n : null; }
  function parse(s, fallback) { try { return JSON.parse(s); } catch (e) { return fallback; } }
  function unavailable() { return { ok: false, error: "Phone-folder access needs the Android app." }; }
  function text(v) { return String(v == null ? "" : v); }
  function isTextFile(p) { return /\.(md|txt|json|js|mjs|jsx|ts|tsx|html?|css|xml|yml|yaml|toml|kt|kts|java|py|rb|go|rs|c|h|cpp|hpp|cs|php|sh|gradle|properties|gitignore|csv|sql|ini|cfg|env|vue|svelte|bat|pro|webmanifest|log)$/i.test(String(p || "")); }

  var S = J.saf = {
    available: function () { return !!bridge(); },
    connect: async function () {
      var n = bridge(); if (!n) throw new Error("Phone-folder access needs the Android app.");
      var r = await J.proj.ask(function (id) { n.pickSafFolder(id); }, 300000);
      if (!r || !r.ok) throw new Error((r && r.message) || "No folder was picked.");
      ROOTS = null;
      J.emit("saf", r);
      return r;
    },
    roots: async function (refresh) {
      var n = bridge(); if (!n) return [];
      if (ROOTS && !refresh) return ROOTS;
      var r = parse(n.safRoots(), { ok: false });
      ROOTS = r.ok && Array.isArray(r.roots) ? r.roots : [];
      return ROOTS;
    },
    forget: async function (root) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      ROOTS = null;
      return parse(n.safForget(rr.uri), unavailable());
    },
    resolve: async function (q) {
      var roots = await S.roots(true);
      if (!roots.length) return { error: "No phone folder is connected yet. Use saf_connect or Settings → Memory → Connect folder." };
      q = text(q).trim();
      if (!q) return { root: roots[0], uri: roots[0].uri, name: roots[0].name };
      var hit = roots.filter(function (x) { return x.uri === q; })[0] ||
        roots.filter(function (x) { return text(x.name).toLowerCase() === q.toLowerCase(); })[0] ||
        roots.filter(function (x) { return text(x.name).toLowerCase().indexOf(q.toLowerCase()) >= 0; })[0];
      if (!hit) return { error: "No connected folder matches '" + q + "'. Connected: " + roots.map(function (x) { return x.name; }).join(", ") };
      return { root: hit, uri: hit.uri, name: hit.name };
    },
    list: async function (root, path) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safList(rr.uri, text(path)), { ok: false, error: "Could not read the phone folder." });
    },
    read: async function (root, path) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safRead(rr.uri, text(path)), { ok: false, error: "Could not read the file." });
    },
    write: async function (root, path, content) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safWrite(rr.uri, text(path), text(content)), { ok: false, error: "Could not write the file." });
    },
    mkdir: async function (root, path) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safMkdir(rr.uri, text(path)), { ok: false, error: "Could not create the folder." });
    },
    rename: async function (root, path, name) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safRename(rr.uri, text(path), text(name)), { ok: false, error: "Could not rename it." });
    },
    copy: async function (root, from, to) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safCopy(rr.uri, text(from), text(to), false), { ok: false, error: "Could not copy it." });
    },
    move: async function (root, from, to) {
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safCopy(rr.uri, text(from), text(to), true), { ok: false, error: "Could not move it." });
    },
    remove: async function (root, path, confirm) {
      if (confirm !== true) return { ok: false, error: "NOT DELETED. Ask the user to confirm, then call again with confirm=true." };
      var n = bridge(); if (!n) return unavailable();
      var rr = await S.resolve(root); if (rr.error) return rr;
      return parse(n.safDelete(rr.uri, text(path)), { ok: false, error: "Could not delete it." });
    },
    search: async function (root, path, query, content, max) {
      var rr = await S.resolve(root); if (rr.error) return rr;
      var q = text(query).trim().toLowerCase();
      if (!q) return { ok: false, error: "Give a search word." };
      var out = [], limit = Math.max(1, Math.min(200, parseInt(max, 10) || 40));
      async function walk(rel, depth) {
        if (out.length >= limit || depth > 6) return;
        var r = await S.list(rr.uri, rel);
        if (!r.ok) return;
        for (var i = 0; i < r.entries.length && out.length < limit; i++) {
          var e = r.entries[i];
          if (e.dir) { await walk(e.path, depth + 1); continue; }
          if (e.name.toLowerCase().indexOf(q) >= 0) {
            out.push({ path: e.path, line: 0, text: e.name, why: "name" });
            continue;
          }
          if (!content || !isTextFile(e.path) || e.size > 600000) continue;
          var f = await S.read(rr.uri, e.path);
          if (!f.ok) continue;
          var lines = text(f.text).split(/\r?\n/);
          for (var j = 0; j < lines.length && out.length < limit; j++) {
            if (lines[j].toLowerCase().indexOf(q) >= 0)
              out.push({ path: e.path, line: j + 1, text: lines[j].trim().slice(0, 240), why: "content" });
          }
        }
      }
      await walk(text(path), 0);
      return { ok: true, root: rr.name, hits: out, count: out.length, partial: out.length >= limit };
    }
  };

  function rootArg() { return { type: "string", description: "Connected folder name or URI; empty = first connected folder" }; }
  function S2(d) { return { type: "string", description: d }; }
  if (J.reg) J.reg.add("saf", [
    { type: "function", function: { name: "saf_connect",
      description: "Open Android's folder picker so the user can authorize a real phone folder (SAF). Call this when the user asks to access phone files or a project outside the app; never claim access before the picker succeeds.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "saf_roots",
      description: "List phone folders the user has authorized, with active/writable permission status.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "saf_list",
      description: "List files and folders inside an authorized phone folder. Paths are relative to the folder root.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative folder path; empty = root") } } } },
    { type: "function", function: { name: "saf_read",
      description: "Read a text/source file from an authorized phone folder (max 4 MB).",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative file path") }, required: ["path"] } } },
    { type: "function", function: { name: "saf_search",
      description: "Search file names and, optionally, file contents inside an authorized phone folder.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative folder to start from; empty = root"), query: S2("Search text"), content: { type: "boolean", description: "Also search inside text/source files" }, max: { type: "integer", description: "Maximum hits (default 40)" } }, required: ["query"] } } },
    { type: "function", function: { name: "saf_write",
      description: "Create or overwrite a text/source file in an authorized phone folder. Paths are relative and folders are created as needed.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative file path"), content: S2("Full file text") }, required: ["path", "content"] } } },
    { type: "function", function: { name: "saf_mkdir",
      description: "Create a folder inside an authorized phone folder.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative folder path") }, required: ["path"] } } },
    { type: "function", function: { name: "saf_rename",
      description: "Rename a file or folder inside an authorized phone folder.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative path"), name: S2("New name") }, required: ["path", "name"] } } },
    { type: "function", function: { name: "saf_copy",
      description: "Copy a file inside an authorized phone folder. Destination folders are created as needed; existing destination files are overwritten.",
      parameters: { type: "object", properties: { root: rootArg(), from: S2("Source relative path"), to: S2("Destination relative path") }, required: ["from", "to"] } } },
    { type: "function", function: { name: "saf_move",
      description: "Move or rename a file inside an authorized phone folder by copying it and deleting the original after the copy succeeds.",
      parameters: { type: "object", properties: { root: rootArg(), from: S2("Source relative path"), to: S2("Destination relative path") }, required: ["from", "to"] } } },
    { type: "function", function: { name: "saf_delete",
      description: "Delete a file or folder inside an authorized phone folder. Ask the user first; pass confirm=true only after they agree.",
      parameters: { type: "object", properties: { root: rootArg(), path: S2("Relative path"), confirm: { type: "boolean", description: "true only after the user agreed" } }, required: ["path"] } } },
    { type: "function", function: { name: "saf_forget",
      description: "Forget an authorized phone folder and release Android's persisted permission.",
      parameters: { type: "object", properties: { root: rootArg() } } } }
  ], async function (name, a) {
    try {
      if (name === "saf_connect") {
        var c = await S.connect();
        return "CONNECTED: " + c.name + " (" + c.uri + ")" + (c.writable ? " — read/write" : " — read only");
      }
      if (name === "saf_roots") {
        var rs = await S.roots(true);
        return rs.length ? rs.map(function (x) { return (x.active ? "✓" : "✕") + " " + x.name + " [" + (x.writable ? "read/write" : "read only") + "] " + x.uri; }).join("\n") : "No phone folders connected. Use saf_connect.";
      }
      if (name === "saf_list") {
        var l = await S.list(a.root, a.path);
        if (!l.ok) return "ERROR: " + l.error;
        return l.entries.length ? l.entries.map(function (e) {
          var when = e.updated ? " · " + new Date(e.updated).toLocaleString() : "";
          return (e.dir ? "📁 " : "📄 ") + e.path + (e.dir ? "/" : " (" + e.size + " bytes" + when + ")");
        }).join("\n") : "(empty folder)";
      }
      if (name === "saf_read") {
        var f = await S.read(a.root, a.path);
        if (!f.ok) return "ERROR: " + f.error;
        return "FILE: " + f.path + " (" + f.size + " bytes)\n\n" + text(f.text).slice(0, 60000) + (f.text.length > 60000 ? "\n…(cut; use a smaller range/file)" : "");
      }
      if (name === "saf_search") {
        var s = await S.search(a.root, a.path, a.query, a.content, a.max);
        if (!s.ok) return "ERROR: " + s.error;
        return "SEARCH in " + s.root + " — " + s.count + (s.partial ? "+" : "") + " hit(s)\n" +
          s.hits.map(function (h) { return h.path + (h.line ? ":" + h.line : "") + " — " + h.text; }).join("\n");
      }
      if (name === "saf_write") { var w = await S.write(a.root, a.path, a.content); return w.ok ? "WRITTEN: " + w.path + " (" + w.bytes + " bytes)" : "ERROR: " + w.error; }
      if (name === "saf_mkdir") { var d = await S.mkdir(a.root, a.path); return d.ok ? "CREATED: " + d.path : "ERROR: " + d.error; }
      if (name === "saf_rename") { var rn = await S.rename(a.root, a.path, a.name); return rn.ok ? "RENAMED: " + rn.path : "ERROR: " + rn.error; }
      if (name === "saf_copy") { var cp = await S.copy(a.root, a.from, a.to); return cp.ok ? "COPIED: " + cp.from + " -> " + cp.to + " (" + cp.bytes + " bytes)" : "ERROR: " + cp.error; }
      if (name === "saf_move") { var mv = await S.move(a.root, a.from, a.to); return mv.ok ? "MOVED: " + mv.from + " -> " + mv.to + " (" + mv.bytes + " bytes)" : "ERROR: " + mv.error; }
      if (name === "saf_delete") {
        var dl = await S.remove(a.root, a.path, a.confirm === true);
        if (dl.ok) return "DELETED: " + dl.path;
        return /^NOT DELETED/.test(dl.error) ? dl.error : "ERROR: " + dl.error;
      }
      if (name === "saf_forget") { var fg = await S.forget(a.root); return fg.ok ? "FORGOTTEN" : "ERROR: " + fg.error; }
      return "ERROR: unknown SAF tool " + name;
    } catch (e) { return "ERROR: " + (e.message || e); }
  }, { core: ["saf_connect", "saf_roots", "saf_list", "saf_read", "saf_search"] });
})();
