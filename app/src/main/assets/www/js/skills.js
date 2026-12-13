/* Skills: the desktop playbooks (Jared's marketing pack first) live as notes the
 * model can read before it works. AI Priming, phone edition: never produce
 * marketing output cold — load the principles + the matching playbook first.
 * Users can also save their own skills into the vault's Skills/ folder. */
(function () {
  "use strict";
  var J = window.J;
  var CHUNK = 14000;

  var PACKS = [
    { id: "SKILL", title: "Marketing pack: how to use it", desc: "The map: read jareds-takes first, then the playbook that matches the task." },
    { id: "jareds-takes", title: "35 core marketing principles", desc: "Sell the feeling, the headline is the whole game, the list is a bank account, money after the first sale. Read this FIRST for any marketing work." },
    { id: "the-fundamentals", title: "The full funnel", desc: "Content → Lead Magnet → Tripwire → Core Offer → Profit Maximizer, and how the pieces fit." },
    { id: "marketing-copywriting", title: "Copywriting playbook", desc: "Headlines, offers, sales pages, opt-in pages, bullets and persuasion. Use for any copy task." },
    { id: "marketing-sales-letter", title: "Sales letter playbook", desc: "The 12-step long-form sales letter / sales page structure." },
    { id: "marketing-email", title: "Email playbook", desc: "Welcome sequences, broadcasts, subject lines, list monetisation." },
    { id: "marketing-fb-ads", title: "Paid ads playbook", desc: "Facebook ads and paid traffic: creative, audiences, testing, scaling." },
    { id: "marketing-lead-magnets", title: "Lead magnet playbook", desc: "Opt-in offers and lead magnets people actually want." },
    { id: "marketing-content", title: "Content playbook", desc: "Content marketing and building the content library that feeds the funnel." },
    { id: "marketing-analytics", title: "Analytics playbook", desc: "What to measure and what to ignore." },
    { id: "the-thesis", title: "The thesis", desc: "Why fundamentals beat tools." },
    { id: "about", title: "About Jared", desc: "Who wrote the pack." }
  ];
  function packById(q) {
    q = String(q || "").toLowerCase().replace(/\.md$/, "").replace(/\s+/g, "-");
    for (var i = 0; i < PACKS.length; i++) {
      var p = PACKS[i], id = p.id.toLowerCase();
      if (q === id || q === id.replace(/-/g, " ")) return p;
      if (id.indexOf(q) >= 0 && q.length >= 4) return p;
    }
    return null;
  }

  var imported = null;
  async function loadImported() {
    if (imported) return imported;
    try {
      var r = await fetch("skills/imported/manifest.json");
      imported = r.ok ? await r.json() : [];
    } catch (e) { imported = []; }
    return imported;
  }
  function importedHit(q, list) {
    q = String(q || "").toLowerCase().replace(/\.md$/, "").replace(/\s+/g, "-");
    if (!q) return null;
    var exact = null, loose = null;
    list.forEach(function (s) {
      var id = String(s.id || "").toLowerCase(), name = String(s.name || "").toLowerCase();
      if (q === id || q === name) exact = s;
      else if (!loose && q.length >= 4 && (id.indexOf(q) >= 0 || name.indexOf(q) >= 0)) loose = s;
    });
    return exact || loose;
  }

  async function vaultSkill(q) {
    var list = await J.vault.list("Skills");
    q = String(q || "").toLowerCase().replace(/\.md$/, "");
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var name = p.split("/").pop().replace(/\.md$/i, "");
      if (name.toLowerCase() === q || name.toLowerCase().indexOf(q) >= 0) return p;
    }
    return null;
  }

  function chunk(text, part) {
    text = String(text || "");
    var total = Math.max(1, Math.ceil(text.length / CHUNK));
    part = Math.max(1, Math.min(total, parseInt(part, 10) || 1));
    if (total === 1) return text;
    var body = text.slice((part - 1) * CHUNK, part * CHUNK);
    return "[part " + part + "/" + total + " — " + text.length + " characters total; call skill_read again with part:" + (part + 1) + " for more]\n\n" + body;
  }

  var S = {
    list: async function () {
      var lines = ["BUILT-IN SKILL PACKS (read with skill_read):"];
      PACKS.forEach(function (p) { lines.push("- " + p.id + " — " + p.title + ": " + p.desc); });
      var imp = await loadImported();
      if (imp.length) {
        lines.push("", "IMPORTED SKILLS (read with skill_read, topic = id):");
        imp.forEach(function (s) { lines.push("- " + s.id + " — " + (s.name || s.id) + ": " + String(s.description || "").slice(0, 180)); });
      }
      try {
        var saved = (await J.vault.list("Skills")).filter(function (x) { return /\.md$/i.test(x); });
        if (saved.length) {
          lines.push("", "YOUR SAVED SKILLS (read with skill_read, topic = the file name):");
          saved.forEach(function (p) { lines.push("- " + p.replace(/^Skills\//, "").replace(/\.md$/i, "")); });
        }
      } catch (e) {}
      lines.push("", "For any marketing task read jareds-takes first, then the matching playbook, BEFORE writing. For UI, animation, accessibility, mobile or writing work, read the matching imported skill first.");
      return lines.join("\n");
    },
    read: async function (topic, part) {
      var t = String(topic || "").trim();
      if (!t) return "ERROR: give a skill name. Use skill_list to see them.";
      var vs = null;
      try { vs = await vaultSkill(t); } catch (e) {}
      if (vs) {
        var body = await J.vault.read(vs);
        if (body != null) return chunk("SKILL: " + vs + "\n\n" + body, part);
      }
      var imp = importedHit(t, await loadImported());
      if (imp) {
        var ir = await fetch("skills/imported/" + encodeURIComponent(imp.id) + "/SKILL.md");
        if (ir.ok) {
          var itxt = await ir.text();
          return chunk("# " + (imp.name || imp.id) + " (" + imp.id + ")\n\n" + itxt.replace(/^---\n[\s\S]*?\n---\n/, ""), part);
        }
      }
      var p = packById(t);
      if (!p) return "ERROR: no skill called \"" + t + "\". Use skill_list.";
      var r = await fetch("skills/marketing/" + p.id + ".md");
      if (!r.ok) return "ERROR: could not load skill " + p.id + ".";
      var txt = await r.text();
      txt = txt.replace(/^---\n[\s\S]*?\n---\n/, "");     // drop the front matter
      return chunk("# " + p.title + " (" + p.id + ")\n\n" + txt, part);
    },
    save: async function (name, content) {
      name = String(name || "").trim().replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ");
      if (!name) return "ERROR: give the skill a name.";
      if (!content || String(content).trim().length < 20) return "ERROR: the skill content is empty.";
      var path = "Skills/" + name + ".md";
      await J.vault.write(path, String(content));
      J.emit("note", "write", path);
      return "Saved skill: " + path;
    },
  };

  function S2(d) { return { type: "string", description: d }; }
  J.reg.add("skills", [
    { type: "function", function: { name: "skill_list",
      description: "List every skill available to StonicX: the marketing packs, imported UI/animation/accessibility/mobile/writing skills and the user's saved skills. Call this before any specialist task.",
      parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "skill_read",
      description: "Load a skill's text before doing the work. Read the matching imported skill for UI, animation, accessibility, mobile or writing work; for marketing read jareds-takes first, then the matching playbook. Long skills come in parts; read part 1, and read more only when you need it.",
      parameters: { type: "object", properties: {
        topic: S2("Skill name or id from skill_list, e.g. jareds-takes, marketing-copywriting, marketing-email"),
        part: { type: "integer", description: "Chunk number for long skills (default 1)" }
      }, required: ["topic"] } } },
    { type: "function", function: { name: "skill_save",
      description: "Save a new reusable skill (a procedure, playbook or lesson) into the vault's Skills folder so it is available in future sessions.",
      parameters: { type: "object", properties: {
        name: S2("Short skill name"),
        content: S2("Full Markdown text of the skill")
      }, required: ["name", "content"] } } },
  ], function (n, a) {
    if (n === "skill_list") return S.list();
    if (n === "skill_read") return S.read(a.topic, a.part);
    if (n === "skill_save") return S.save(a.name, a.content);
    return "ERROR: unknown skill tool " + n;
  }, { core: ["skill_list", "skill_read"] });
})();
