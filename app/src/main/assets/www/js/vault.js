/* Vault: plain Markdown notes. Native folder on Android, localStorage in a browser. */
(function () {
  "use strict";
  var J = window.J;
  var LSKEY = "jarvis.vault.v1";

  function norm(p) {
    p = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    var parts = p.split("/").filter(function (x) { return x && x !== "."; });
    if (parts.some(function (x) { return x === ".."; })) throw new Error("bad path");
    return parts.join("/");
  }
  function mem() { return J.ls.get(LSKEY, {}); }
  function memSave(m) { J.ls.set(LSKEY, m); }

  var V = J.vault = {
    norm: norm,
    backend: function () { return J.native() ? "native" : "browser"; },
    read: async function (p) {
      p = norm(p);
      var n = J.native();
      if (n) { var r = n.vaultRead(p); return r == null ? null : String(r); }
      var m = mem(); return Object.prototype.hasOwnProperty.call(m, p) ? m[p] : null;
    },
    write: async function (p, content) {
      p = norm(p);
      if (!p) throw new Error("empty path");
      content = String(content == null ? "" : content);
      var n = J.native();
      if (n) { if (!n.vaultWrite(p, content)) throw new Error("write failed"); }
      else { var m = mem(); m[p] = content; memSave(m); }
      J.emit("vault", p);
    },
    remove: async function (p) {
      p = norm(p);
      if (!p) return false;
      var n = J.native();
      if (n && n.vaultDelete) { var ok = !!n.vaultDelete(p); if (!ok) return false; }
      else { var m = mem(); if (!Object.prototype.hasOwnProperty.call(m, p)) return false; delete m[p]; memSave(m); }
      J.emit("vault", p);
      return true;
    },
    append: async function (p, content) {
      var old = await V.read(p);
      var add = String(content == null ? "" : content);
      await V.write(p, old == null ? add : (old.replace(/\s*$/, "") + "\n" + add + "\n"));
    },
    list: async function (dir) {
      dir = norm(dir || "");
      var all;
      var n = J.native();
      if (n) { try { all = JSON.parse(n.vaultList("")); } catch (e) { all = []; } }
      else all = Object.keys(mem());
      all = all.map(function (x) { return String(x).replace(/\\/g, "/"); }).sort();
      if (dir) all = all.filter(function (x) { return x.indexOf(dir + "/") === 0; });
      return all;
    },
    search: async function (q, max) {
      q = String(q || "").toLowerCase().trim();
      if (!q) return [];
      var hits = [], files = await V.list("");
      for (var i = 0; i < files.length && hits.length < (max || 25); i++) {
        if (!/\.md$/i.test(files[i])) continue;
        var txt = await V.read(files[i]);
        if (txt == null) continue;
        var lines = txt.split("\n");
        for (var j = 0; j < lines.length && hits.length < (max || 25); j++) {
          if (lines[j].toLowerCase().indexOf(q) >= 0)
            hits.push(files[i] + ":" + (j + 1) + ": " + lines[j].trim().slice(0, 200));
        }
      }
      return hits;
    },
    // first run: copy the seed vault (original StonicX CLAUDE.md etc.) into place
    seed: async function (force) {
      var man;
      try { man = await (await fetch("seed/manifest.json")).json(); } catch (e) { return; }
      for (var i = 0; i < man.length; i++) {
        var p = man[i];
        if (!force && (await V.read(p)) != null) continue;
        var r = await fetch("seed/" + p.split("/").map(encodeURIComponent).join("/"));
        if (r.ok) await V.write(p, await r.text());
      }
    },
    resetBootFile: async function () {
      var r = await fetch("seed/CLAUDE.md");
      if (r.ok) await V.write("CLAUDE.md", await r.text());
    },
  };
})();
