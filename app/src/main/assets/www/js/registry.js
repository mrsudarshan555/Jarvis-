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
        tools[n] = { schema: s, group: group, core: core.indexOf(n) >= 0 };
      });
    },
    has: function (name) { return !!tools[name] && groups[tools[name].group].enabled(); },
    // schemas that go into every request
    visible: function () {
      var out = [];
      order.forEach(function (n) { var t = tools[n]; if (t.core && groups[t.group].enabled()) out.push(t.schema); });
      return out;
    },
    // one line per non-core tool, for the system prompt
    catalog: function () {
      var lines = [];
      order.forEach(function (n) {
        var t = tools[n];
        if (!t.core && groups[t.group].enabled()) lines.push(n + ": " + firstSentence(t.schema.function.description));
      });
      return lines.join("\n");
    },
    // answer to find_tool
    find: function (query) {
      var q = String(query || "").toLowerCase().replace(/[^a-z0-9_ ]+/g, " ").trim();
      if (!q) return "ERROR: give a tool name or a topic, e.g. find_tool(\"battery\").";
      var words = q.split(/\s+/).filter(Boolean), scored = [];
      order.forEach(function (n) {
        var t = tools[n];
        if (!groups[t.group].enabled()) return;
        var hay = (n + " " + t.schema.function.description).toLowerCase(), sc = 0;
        if (n === q.replace(/ /g, "_")) sc += 100;
        words.forEach(function (w) {
          if (n.indexOf(w) >= 0) sc += 5;
          if (hay.indexOf(w) >= 0) sc += 1;
        });
        if (sc > 0) scored.push([sc, n]);
      });
      scored.sort(function (a, b) { return b[0] - a[0]; });
      if (!scored.length) return "No tool matches \"" + query + "\". Check the catalog in your instructions.";
      return scored.slice(0, 6).map(function (x) {
        var s = tools[x[1]].schema;
        return usage(s) + "\n  " + String(s.function.description).replace(/\s+/g, " ").slice(0, 300);
      }).join("\n") + "\nCall one with run_tool(name, args).";
    },
    run: async function (name, args) {
      var t = tools[name];
      if (!t) return "ERROR: unknown tool '" + name + "'. Use find_tool.";
      if (!groups[t.group].enabled()) return "ERROR: '" + name + "' is switched off (Settings).";
      args = args && typeof args === "object" ? args : {};
      var req = (t.schema.function.parameters && t.schema.function.parameters.required) || [];
      var missing = req.filter(function (k) { return args[k] === undefined || args[k] === null || args[k] === ""; });
      if (missing.length) return "ERROR: missing " + missing.join(", ") + ". Usage: " + usage(t.schema);
      try { return String(await groups[t.group].run(name, args)); }
      catch (e) { return "ERROR: " + (e && e.message || e); }
    },
    usage: function (name) { return tools[name] ? usage(tools[name].schema) : ""; },
    count: function () { return order.length; },
  };

  // Providers (Gemini above all) reject tool schemas with an object that has no properties, an array without items,
  // or a function with an empty parameter list. Returns clean copies that every OpenAI-compatible API accepts.
  R.clean = function (list) {
    return list.map(function (s) {
      var f = s.function, out = { type: "function", function: { name: f.name, description: f.description } }, p = f.parameters;
      if (p && p.properties && Object.keys(p.properties).length) {
        var props = {};
        Object.keys(p.properties).forEach(function (k) {
          var v = p.properties[k], c = {};
          for (var x in v) c[x] = v[x];
          if (c.type === "array" && !c.items) c.items = { type: "string" };
          if (c.type === "object" && !c.properties) c.type = "string";
          props[k] = c;
        });
        var np = { type: "object", properties: props };
        if (p.required && p.required.length) np.required = p.required;
        out.function.parameters = np;
      }
      return out;
    });
  };

  // the two meta tools every request carries
  R.META = [
    { type: "function", function: { name: "find_tool", description: "Look up an extra tool from the catalog in your instructions (or search by topic) and get its exact parameters.",
      parameters: { type: "object", properties: { query: { type: "string", description: "Tool name or topic" } }, required: ["query"] } } },
    { type: "function", function: { name: "run_tool", description: "Run an extra tool after find_tool showed its parameters.",
      parameters: { type: "object", properties: { name: { type: "string", description: "Tool name" }, args_json: { type: "string", description: "The arguments as a JSON object text, e.g. {\"query\":\"battery\"}; {} when there are none" } }, required: ["name"] } } },
  ];
})();
