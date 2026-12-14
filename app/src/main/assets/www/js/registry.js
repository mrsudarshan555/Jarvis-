/* Tool registry. Around a hundred tools would swamp the model, so (like Maya's find_tool / run_tool)
 * only the CORE tools of each group go into every request. The others are listed by name in the system
 * prompt (catalog) and the model fetches exact parameters with find_tool, then calls run_tool.
 * Calling a hidden tool directly by name works too. */
(function () {
  "use strict";
  var J = window.J;
  var tools = {};      // name -> { schema, group, core }
  var groups = {};     // group -> { run(name,args)->Promise<string>, enabled() }
  var order = [];
  var hints = {};      // name -> { aka: [other names a user may say, any language], when: "use when ..." } (toolguide.js)
  // lower-case, keep letters and digits of ANY script (Hindi included), everything else becomes a space
  function norm(s) {
    var t = String(s || "").toLowerCase();
    try { t = t.replace(/[^\p{L}\p{M}\p{N}_ ]+/gu, " "); } catch (e) { t = t.replace(/[^a-z0-9_\u0900-\u097f ]+/g, " "); }
    return t.replace(/\s+/g, " ").trim();
  }

  function nameOf(s) { return s.function.name; }
  function firstSentence(d) {
    d = String(d || "").replace(/\s+/g, " ").trim();
    var m = /^(.{12,}?[.!?])(\s|$)/.exec(d);
    var s = m ? m[1] : d;
    return s.length > 95 ? s.slice(0, 92) + "..." : s;
  }
  function usage(schema) {
    var f = schema.function, p = (f.parameters && f.parameters.properties) || {}, req = (f.parameters && f.parameters.required) || [];
    var args = Object.keys(p).map(function (k) {
      var t = p[k].type || "any";
      if (p[k].enum) t = p[k].enum.join("|");
      return k + (req.indexOf(k) >= 0 ? "" : "?") + ": " + t;
    });
    return f.name + "(" + args.join(", ") + ")";
  }

  var R = J.reg = {
    // group: name; schemas: OpenAI tool schemas; run(name,args): Promise<string>; opts: { core: [names], enabled: fn }
    add: function (group, schemas, run, opts) {
      opts = opts || {};
      var core = opts.core || [];
      groups[group] = { run: run, enabled: opts.enabled || function () { return true; } };
      schemas.forEach(function (s) {
        var n = nameOf(s);
        if (!tools[n]) order.push(n);
        tools[n] = { schema: s, group: group, core: core.indexOf(n) >= 0, hidden: !!opts.hidden };
      });
    },
    // take a tool away again (custom tools the user deleted)
    remove: function (name) {
      if (!tools[name]) return false;
      delete tools[name];
      var i = order.indexOf(name); if (i >= 0) order.splice(i, 1);
      delete hints[name];
      return true;
    },
    owner: function (name) { return tools[name] ? tools[name].group : ""; },
    has: function (name) { return !!tools[name] && groups[tools[name].group].enabled(); },
    // schemas that go into every request
    visible: function () {
      var out = [];
      order.forEach(function (n) { var t = tools[n]; if (!t.hidden && t.core && groups[t.group].enabled()) out.push(t.schema); });
      return out;
    },
    // schemas for an explicit list of tool names (background agents get a small, safe set)
    schemas: function (names) {
      var out = [];
      (names || []).forEach(function (n) { var t = tools[n]; if (t && groups[t.group].enabled()) out.push(t.schema); });
      return out;
    },
    // one line per non-core tool, for the system prompt
    catalog: function () {
      var lines = [];
      order.forEach(function (n) {
        var t = tools[n];
        if (!t.hidden && !t.core && groups[t.group].enabled()) {
          var h = hints[n], aka = h && h.aka && h.aka.length ? "  [also: " + h.aka.slice(0, 3).join(" / ") + "]" : "";
          lines.push(n + ": " + firstSentence(t.schema.function.description) + aka);
        }
      });
      return lines.join("\n");
    },
    // answer to find_tool
    find: function (query) {
      var q = norm(query);
      if (!q) return "ERROR: give a tool name or a topic, e.g. find_tool(\"battery\") or find_tool(\"alarm lagao\").";
      var words = q.split(" ").filter(Boolean), scored = [];
      order.forEach(function (n) {
        var t = tools[n];
        if (t.hidden || !groups[t.group].enabled()) return;
        var h = hints[n] || {}, akaText = norm((h.aka || []).join(" | ")), whenText = norm(h.when || "");
        var hay = norm(n + " " + t.schema.function.description), sc = 0;
        if (n === q.replace(/ /g, "_")) sc += 100;
        (h.aka || []).forEach(function (a) { if (norm(a) === q) sc += 60; else if (norm(a).indexOf(q) >= 0) sc += 25; });
        words.forEach(function (w) {
          if (n.indexOf(w) >= 0) sc += 5;
          if (akaText.indexOf(w) >= 0) sc += 6;
          if (whenText.indexOf(w) >= 0) sc += 2;
          if (hay.indexOf(w) >= 0) sc += 1;
        });
        if (sc > 0) scored.push([sc, n]);
      });
      scored.sort(function (a, b) { return b[0] - a[0]; });
      if (!scored.length) return "No tool matches \"" + query + "\". Try other words (English or Hindi), call list_my_tools to see every group, or check the catalog in your instructions.";
      return scored.slice(0, 6).map(function (x) {
        var s = tools[x[1]].schema, h = hints[x[1]];
        return usage(s) + "\n  " + String(s.function.description).replace(/\s+/g, " ").slice(0, 300) +
          (h && h.when ? "\n  Use when: " + h.when : "");
      }).join("\n") + "\nCall one with run_tool(name, args).";
    },
    run: async function (name, args, ctx) {
      var t = tools[name];
      if (!t) return "ERROR: unknown tool '" + name + "'. Use find_tool.";
      if (!groups[t.group].enabled()) return "ERROR: '" + name + "' is switched off (Settings).";
      args = args && typeof args === "object" ? args : {};
      var req = (t.schema.function.parameters && t.schema.function.parameters.required) || [];
      var missing = req.filter(function (k) { return args[k] === undefined || args[k] === null || args[k] === ""; });
      if (missing.length) return "ERROR: missing " + missing.join(", ") + ". Usage: " + usage(t.schema);
      try { return String(await groups[t.group].run(name, args, ctx)); }
      catch (e) { return "ERROR: " + (e && e.message || e); }
    },
    usage: function (name) { return tools[name] ? usage(tools[name].schema) : ""; },
    // other names / use-when lines for tools, from toolguide.js
    hint: function (map) { Object.keys(map || {}).forEach(function (n) { hints[n] = map[n]; }); },
    hintOf: function (name) { return hints[name] || null; },
    norm: norm,
    // group -> [tool names] for what is switched on right now
    groupsInfo: function () {
      var g = {};
      order.forEach(function (n) {
        var t = tools[n];
        if (t.hidden || !groups[t.group].enabled()) return;
        (g[t.group] = g[t.group] || []).push(n);
      });
      return g;
    },
    describe: function (name) {
      var t = tools[name]; if (!t) return "";
      var h = hints[name];
      return usage(t.schema) + " - " + firstSentence(t.schema.function.description) + (h && h.aka && h.aka.length ? "  [also: " + h.aka.slice(0, 4).join(" / ") + "]" : "");
    },
    count: function () { return order.length; },
  };

  // the two meta tools every request carries
  R.META = [
    { type: "function", function: { name: "find_tool", description: "Look up an extra tool from the catalog in your instructions (or search by topic) and get its exact parameters.",
      parameters: { type: "object", properties: { query: { type: "string", description: "Tool name or topic" } }, required: ["query"] } } },
    { type: "function", function: { name: "run_tool", description: "Run an extra tool after find_tool showed its parameters.",
      parameters: { type: "object", properties: { name: { type: "string", description: "Tool name" }, args: { type: "object", description: "Arguments object" } }, required: ["name"] } } },
  ];
})();
