/* Project registry + user profile. The registry only contains evidence: a project is
 * listed because the in-app builder, the OpenCode workspace, or a user-authorized SAF
 * folder actually returned it. It never invents names, and unobserved projects are marked
 * unavailable instead of silently disappearing. */
(function () {
  "use strict";
  var J = window.J;
  var REGKEY = "stonicx.projects.registry.v1";
  var PROFILEKEY = "stonicx.profile.v1";
  var SCAN_MS = 60000;
  var scanCache = { at: 0, value: null };
  var VALID = { completed: 1, active: 1, paused: 1, planned: 1 };

  function text(v) { return String(v == null ? "" : v); }
  function now() { return Date.now(); }
  function reg() { var a = J.ls.get(REGKEY, []); return Array.isArray(a) ? a : []; }
  function saveReg(a) { J.ls.set(REGKEY, a.slice(-300)); }
  function slug(s) { return text(s).toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60); }
  function statusOf(meta, updated, available) {
    if (!available) return "paused";
    var s = text(meta && meta.status).toLowerCase();
    if (VALID[s]) return s;
    if (meta && (meta.apkReady || meta.pages || meta.deployed)) return "completed";
    if (updated && now() - Number(updated) < 30 * 86400000) return "active";
    return "paused";
  }
  function techOf(kind, files) {
    var f = (files || []).join(" ").toLowerCase();
    if (/build\.gradle|androidmanifest/.test(f)) return "Android / Kotlin";
    if (/package\.json|vite\.config|next\.config/.test(f)) return "Web / Node";
    if (/index\.html|\.css|\.js/.test(f)) return "HTML / CSS / JS";
    if (/pubspec\.yaml/.test(f)) return "Flutter";
    if (/cargo\.toml/.test(f)) return "Rust";
    if (/pyproject\.toml|requirements\.txt|\.py/.test(f)) return "Python";
    if (/dockerfile|compose\.ya?ml/.test(f)) return "Docker";
    var k = text(kind).toLowerCase();
    if (k === "website" || k === "web") return "HTML / CSS / JS";
    if (k === "android" || k === "apk") return "Android / Kotlin";
    if (k === "game") return "Game (web)";
    if (k === "code") return "OpenCode project";
    return kind || "unknown";
  }
  function entry(id, name, kind, location, source, files, updated, meta, available) {
    return {
      id: id, name: name || id, kind: kind || "project", location: location || "",
      source: source || "", tech: techOf(kind, []), description: text(meta && meta.description),
      status: statusOf(meta, updated, available), files: Number(files || 0), updated: Number(updated || 0),
      available: available !== false, evidence: source + ":" + location, lastSeen: now(),
      firstSeen: now(), history: [], manualStatus: false
    };
  }
  function merge(found) {
    var old = reg(), byId = {}, out = [];
    old.forEach(function (p) { if (p && p.id) byId[p.id] = p; });
    found.forEach(function (p) {
      var prev = byId[p.id];
      if (prev) {
        p.firstSeen = prev.firstSeen || p.firstSeen;
        p.history = Array.isArray(prev.history) ? prev.history : [];
        if (prev.manualStatus) { p.status = prev.status; p.manualStatus = true; }
        if (prev.description && !p.description) p.description = prev.description;
        delete byId[p.id];
      }
      out.push(p);
    });
    Object.keys(byId).forEach(function (id) {
      var p = byId[id];
      p.available = false;
      p.lastSeen = p.lastSeen || 0;
      out.push(p);
    });
    out.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0) || text(a.name).localeCompare(text(b.name)); });
    saveReg(out);
    return out;
  }

  async function scanBuilder() {
    var out = [];
    if (!J.builder || !J.builder.projects) return out;
    try {
      var list = await J.builder.projects();
      (list || []).forEach(function (p) {
        var m = p.meta || {}, files = [p.slug];
        out.push(entry("builder:" + p.slug, m.name || p.slug, m.kind || "website", "builder/" + p.slug, "builder", p.files, m.updated || m.created, m, true));
      });
    } catch (e) {}
    return out;
  }
  async function scanCode() {
    var out = [];
    if (!J.code || !J.code.projects) return out;
    try {
      var list = await J.code.projects();
      (list || []).forEach(function (p) {
        var name = p.name || p.slug || "";
        if (!name) return;
        out.push(entry("code:" + name, name, "code", "termux:" + name, "opencode", p.files, p.updated, {}, true));
      });
    } catch (e) {}
    return out;
  }
  function hasMarker(entries) {
    var dirs = {}, names = {};
    (entries || []).forEach(function (e) { if (e.dir) dirs[e.name] = 1; else names[e.name] = 1; });
    return { dirs: dirs, names: names,
      project: !!(names["package.json"] || names["build.gradle"] || names["build.gradle.kts"] ||
        names["settings.gradle"] || names["settings.gradle.kts"] || names["pubspec.yaml"] ||
        names["Cargo.toml"] || names["pyproject.toml"] || names["index.html"] || dirs[".git"]) };
  }
  async function scanSaf() {
    var out = [];
    if (!J.saf) return out;
    var roots = [];
    try { roots = await J.saf.roots(true); } catch (e) {}
    for (var i = 0; i < roots.length && i < 12; i++) {
      var r = roots[i];
      if (!r.active) continue;
      var top = await J.saf.list(r.uri, "");
      if (!top.ok) continue;
      var mark = hasMarker(top.entries);
      var rootName = r.name || "Phone folder";
      if (mark.project) {
        out.push(entry("saf:" + r.uri + ":/", rootName, mark.names["build.gradle"] || mark.names["build.gradle.kts"] ? "android" : "project",
          r.uri + ":/", "saf", top.entries.length, 0, {}, true));
        continue;
      }
      var dirs = top.entries.filter(function (e) { return e.dir && e.name[0] !== "."; }).slice(0, 24);
      for (var j = 0; j < dirs.length; j++) {
        var sub = await J.saf.list(r.uri, dirs[j].path);
        if (!sub.ok) continue;
        if (!hasMarker(sub.entries).project) continue;
        out.push(entry("saf:" + r.uri + ":" + dirs[j].path, dirs[j].name, "project",
          r.uri + ":" + dirs[j].path, "saf", sub.entries.length, 0, {}, true));
      }
    }
    return out;
  }

  var R = J.projects = {
    scan: async function (force) {
      if (!force && scanCache.value && now() - scanCache.at < SCAN_MS) return scanCache.value;
      var groups = { builder: await scanBuilder(), opencode: await scanCode(), saf: await scanSaf() };
      var found = groups.builder.concat(groups.opencode, groups.saf);
      var merged = merge(found);
      var value = { ok: true, scannedAt: now(), found: found.length, bySource: {
        builder: groups.builder.length, opencode: groups.opencode.length, saf: groups.saf.length
      }, projects: merged };
      scanCache = { at: now(), value: value };
      return value;
    },
    list: async function (force) { return (await R.scan(force)).projects; },
    get: async function (q) {
      var list = await R.list(false), key = text(q).toLowerCase().trim();
      if (!key) return null;
      return list.filter(function (p) {
        return text(p.id).toLowerCase() === key || text(p.name).toLowerCase() === key ||
          text(p.location).toLowerCase() === key || text(p.name).toLowerCase().indexOf(key) >= 0;
      })[0] || null;
    },
    update: async function (q, patch) {
      patch = patch || {};
      var list = await R.list(false), hit = null, key = text(q).toLowerCase().trim();
      for (var i = 0; i < list.length; i++) {
        var p = list[i];
        if (text(p.id).toLowerCase() === key || text(p.name).toLowerCase() === key) { hit = p; break; }
      }
      if (!hit) return { ok: false, error: "No registered project called '" + q + "'. Run project_scan first; do not invent it." };
      var regs = reg();
      var r = regs.filter(function (x) { return x.id === hit.id; })[0];
      if (!r) return { ok: false, error: "The registry changed; scan again." };
      if (patch.status && VALID[String(patch.status).toLowerCase()]) { r.status = String(patch.status).toLowerCase(); r.manualStatus = true; }
      if (patch.description != null) r.description = text(patch.description).slice(0, 2000);
      if (patch.tech != null) r.tech = text(patch.tech).slice(0, 120);
      r.lastSeen = now();
      saveReg(regs);
      scanCache = { at: 0, value: null };
      return { ok: true, project: r };
    },
    history: async function (q) {
      var hit = await R.get(q);
      if (!hit) return { ok: false, error: "Unknown project; run project_scan." };
      var hist = [];
      if (hit.source === "builder") {
        try {
          var slug = hit.location.replace(/^builder\//, "");
          var t = await J.proj.read(slug + "/.jarvis/history.json");
          hist = t ? JSON.parse(t) : [];
        } catch (e) {}
      }
      return { ok: true, project: hit, history: (hit.history || []).concat(hist || []) };
    },
    profile: async function () {
      var p = J.ls.get(PROFILEKEY, null);
      if (!p || typeof p !== "object") p = {};
      var out = { preferredName: p.preferredName || "Sudarshan", language: p.language || "Hindi/English", notes: p.notes || "", updated: p.updated || 0 };
      if (!p.preferredName) { p = out; p.updated = now(); J.ls.set(PROFILEKEY, p); }
      return out;
    },
    setProfile: async function (patch) {
      patch = patch || {};
      var p = await R.profile();
      if (patch.preferredName != null) p.preferredName = text(patch.preferredName).trim().slice(0, 80) || p.preferredName;
      if (patch.language != null) p.language = text(patch.language).trim().slice(0, 80);
      if (patch.notes != null) p.notes = text(patch.notes).slice(0, 4000);
      p.updated = now();
      J.ls.set(PROFILEKEY, p);
      try {
        await J.vault.write("USER-PROFILE.md", "# User Profile\n\n- Preferred name: " + p.preferredName +
          "\n- Language: " + p.language + "\n- Notes: " + p.notes + "\n- Updated: " + new Date(p.updated).toISOString() + "\n");
      } catch (e) {}
      return p;
    }
  };

  function fmt(p) {
    var d = p.updated ? new Date(p.updated).toISOString().slice(0, 10) : "unknown";
    return "- " + p.name + " [" + p.kind + ", " + p.status + (p.available ? "" : ", missing") + "] · " +
      p.tech + " · " + p.location + " · " + p.files + " files · changed " + d;
  }
  function S2(d) { return { type: "string", description: d }; }
  if (J.reg) J.reg.add("projects", [
    { type: "function", function: { name: "project_scan",
      description: "Scan the in-app builder projects, OpenCode workspace and user-authorized phone folders, then update the persistent project registry. Always call this before saying that no projects exist. It never invents projects.",
      parameters: { type: "object", properties: { force: { type: "boolean", description: "Ignore the 60-second cache" } } } } },
    { type: "function", function: { name: "project_list",
      description: "List known projects with status, technology, location and evidence. If empty, call project_scan first.",
      parameters: { type: "object", properties: { force: { type: "boolean", description: "Run a fresh scan first" } } } } },
    { type: "function", function: { name: "project_info",
      description: "Show one registered project, its real location and coding history.",
      parameters: { type: "object", properties: { name: S2("Project name, slug or location") }, required: ["name"] } } },
    { type: "function", function: { name: "project_update",
      description: "Set a registered project's status (completed/active/paused/planned), description or tech. Use only after project_scan found it.",
      parameters: { type: "object", properties: { name: S2("Registered project name or id"), status: S2("completed, active, paused or planned"), description: S2("Optional new description"), tech: S2("Optional technology label") }, required: ["name"] } } },
    { type: "function", function: { name: "profile_get",
      description: "Read the persistent user profile. The user's preferred name is Sudarshan.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "profile_set",
      description: "Remember a user preference such as preferred name, language or notes. Default name is Sudarshan.",
      parameters: { type: "object", properties: { preferredName: S2("Preferred name"), language: S2("Language preference"), notes: S2("Durable notes") } } } }
  ], async function (name, a) {
    try {
      if (name === "project_scan") {
        var s = await R.scan(!!a.force);
        return "SCANNED " + s.found + " project(s) — builder " + s.bySource.builder + ", OpenCode " + s.bySource.opencode + ", SAF " + s.bySource.saf + "\n" +
          (s.projects.length ? s.projects.map(fmt).join("\n") : "(no projects found; this is evidence, not a guess)");
      }
      if (name === "project_list") {
        var list = await R.list(!!a.force);
        return list.length ? list.map(fmt).join("\n") : "No projects registered. Call project_scan to scan the real sources.";
      }
      if (name === "project_info") {
        var h = await R.history(a.name);
        if (!h.ok) return "ERROR: " + h.error;
        return fmt(h.project) + "\nDescription: " + (h.project.description || "(none)") + "\nEvidence: " + h.project.evidence +
          "\nHistory: " + (h.history.length ? JSON.stringify(h.history.slice(-8)) : "(none)");
      }
      if (name === "project_update") {
        var u = await R.update(a.name, a);
        return u.ok ? "UPDATED: " + fmt(u.project) : "ERROR: " + u.error;
      }
      if (name === "profile_get") {
        var p = await R.profile();
        return "Preferred name: " + p.preferredName + "\nLanguage: " + p.language + "\nNotes: " + (p.notes || "(none)");
      }
      if (name === "profile_set") {
        var p2 = await R.setProfile(a);
        return "PROFILE SAVED: " + p2.preferredName + " · " + p2.language + (p2.notes ? " · " + p2.notes : "");
      }
      return "ERROR: unknown project tool " + name;
    } catch (e) { return "ERROR: " + (e.message || e); }
  }, { core: ["project_scan", "project_list", "project_info", "profile_get", "profile_set"] });
})();
