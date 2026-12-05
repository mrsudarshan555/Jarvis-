/* Brain: any OpenAI-compatible chat API (OpenRouter by default), streaming, with note tools. */
(function () {
  "use strict";
  var J = window.J;
  var HKEY = "jarvis.history.v1";
  var MAX_CTX = 24;          // messages of past conversation sent with each turn
  var MAX_ROUNDS = 14;       // tool-call rounds per turn (screen tasks need many small steps)

  var TOOLS = [
    fn("read_note", "Read one Markdown note from the vault.", { path: str("Vault-relative path, e.g. VAULT-INDEX.md") }, ["path"]),
    fn("write_note", "Create or overwrite a note. Use for new notes and full rewrites.", { path: str("Vault-relative path"), content: str("Full Markdown content") }, ["path", "content"]),
    fn("append_note", "Append text to the end of a note (creates it if missing). Best for daily-note entries.", { path: str("Vault-relative path"), content: str("Markdown to append") }, ["path", "content"]),
    fn("list_notes", "List note paths in the vault, optionally inside one folder.", { folder: str("Folder path, empty for everything") }, []),
    fn("search_notes", "Search all notes for a word or phrase; returns path:line: text.", { query: str("Text to find") }, ["query"]),
  ];
  function str(d) { return { type: "string", description: d }; }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc,
      parameters: { type: "object", properties: props, required: req } } };
  }

  // note tools always; phone tools only inside the Android app and when switched on; builder tools when the Builder is on
  function toolList() {
    // notes + the core tools of every switched-on group + find_tool / run_tool for the rest (registry.js)
    return J.reg ? TOOLS.concat(J.reg.visible(), J.reg.META) : TOOLS;
  }

  async function runTool(name, args) {
    try {
      if (J.reg) {
        if (name === "find_tool") {
          var fr = J.reg.find(args.query);
          J.addLog("sys", "find_tool " + (args.query || "") + " → " + fr.split("\n")[0].slice(0, 120));
          return fr;
        }
        if (name === "run_tool") {
          name = String(args.name || "");
          args = args.args && typeof args.args === "object" ? args.args : {};
        }
        if (J.reg.has(name)) {
          var rr = await J.reg.run(name, args);
          J.addLog("sys", name + " → " + String(rr).slice(0, 160));
          return rr;
        }
      }
      if (name.indexOf("phone_") === 0) {
        var pr = await J.phone.run(name, args);
        J.addLog("sys", name + " → " + pr);
        return pr;
      }
      if (J.builder && J.builder.enabled() && J.builder.owns(name)) {
        var br = await J.builder.run(name, args);
        J.addLog("sys", name + " → " + String(br).slice(0, 160));
        return br;
      }
      if (name === "read_note") {
        var t = await J.vault.read(args.path);
        return t == null ? "NOT FOUND: " + args.path : t.slice(0, 12000);
      }
      if (name === "write_note") {
        if (!/\.md$/i.test(args.path || "")) return "ERROR: note paths must end in .md";
        await J.vault.write(args.path, args.content);
        J.emit("note", "write", args.path);
        return "OK, wrote " + args.path;
      }
      if (name === "append_note") {
        if (!/\.md$/i.test(args.path || "")) return "ERROR: note paths must end in .md";
        await J.vault.append(args.path, args.content);
        J.emit("note", "append", args.path);
        return "OK, appended to " + args.path;
      }
      if (name === "list_notes") return (await J.vault.list(args.folder || "")).join("\n") || "(empty)";
      if (name === "search_notes") return (await J.vault.search(args.query)).join("\n") || "(no matches)";
      return "ERROR: unknown tool " + name;
    } catch (e) { return "ERROR: " + (e && e.message || e); }
  }

  function friendly(status, body) {
    var msg = "";
    try { var j = JSON.parse(body); if (Array.isArray(j)) j = j[0] || {}; msg = (j.error && (j.error.message || j.error)) || j.message || ""; if (typeof msg !== "string") msg = JSON.stringify(msg); }
    catch (e) { msg = String(body).slice(0, 300); }
    var h = "";
    if (status === 401 || status === 403) h = J.t("errKey");
    else if (status === 402) h = J.t("errCredit");
    else if (status === 429) h = J.t("errRate");
    else if (status === 404) h = J.t("errModel404");
    else if (status >= 500) h = J.t("errServer");
    else h = J.t("errHttp", { status: status });
    var e = new Error(h); e.status = status; e.detail = String(msg).slice(0, 300); e.friendly = true;
    return e;
  }

  async function callModel(messages, useTools, signal, onText, o) {
    o = o || {};
    var a = o.cfg || J.settings.active();
    if (!a.key) { var ne = new Error(J.t("errNoKey")); ne.friendly = true; ne.noKey = true; throw ne; }
    if (!a.base || !a.model) { var me = new Error(J.t("errNoBase")); me.friendly = true; throw me; }
    var body = { model: o.model || a.model, messages: messages, stream: true, temperature: J.settings.get().temperature };
    if (useTools) { body.tools = o.tools || toolList(); body.tool_choice = "auto"; }
    var headers = { "Content-Type": "application/json", "Authorization": "Bearer " + a.key };
    if (a.provider === "openrouter") {
      headers["HTTP-Referer"] = "https://github.com/mrsudarshan555/Jarvis-";
      headers["X-Title"] = "StonicX";
    }
    var res;
    try {
      res = await fetch(a.base + "/chat/completions", { method: "POST", headers: headers, body: JSON.stringify(body), signal: signal });
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      var ne2 = new Error(J.t("errOffline")); ne2.friendly = true; ne2.network = true;
      ne2.detail = String(e && e.message || e) + " · request " + Math.round(JSON.stringify(body).length / 1024) + " KB";
      throw ne2;
    }
    if (!res.ok) throw friendly(res.status, await res.text());

    var reader = res.body.getReader(), dec = new TextDecoder();
    var buf = "", content = "", calls = [], finish = null;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      var i;
      while ((i = buf.indexOf("\n")) >= 0) {
        var line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.indexOf("data:") !== 0) continue;
        var data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        var j; try { j = JSON.parse(data); } catch (e) { continue; }
        if (j.error) { var ee = new Error(J.t("errModelErr")); ee.friendly = true; ee.detail = String(j.error.message || ""); throw ee; }
        var ch = j.choices && j.choices[0];
        if (!ch) continue;
        var d = ch.delta || {};
        if (d.content) { content += d.content; onText(d.content); }
        if (d.tool_calls) d.tool_calls.forEach(function (tc) {
          // Gemini's compatible stream sends no index and each call whole: a chunk with a name starts a new call
          var idx = tc.index != null ? tc.index : (tc.function && tc.function.name ? calls.length : Math.max(0, calls.length - 1));
          var c = calls[idx] || (calls[idx] = { id: "", type: "function", function: { name: "", arguments: "" } });
          if (tc.id) c.id = tc.id;
          if (tc.extra_content) c.extra_content = tc.extra_content;      // Gemini 3 thought signature, sent back unchanged
          if (tc.function) {
            if (tc.function.name && !c.function.name) c.function.name = tc.function.name;
            if (tc.function.arguments) c.function.arguments += tc.function.arguments;
          }
        });
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    }
    calls = calls.filter(Boolean);
    calls.forEach(function (c, k) { if (!c.id) c.id = "call_" + Date.now() + "_" + k; });
    return { content: content, calls: calls, finish: finish };
  }

  // Try the main provider, then every other provider that has a key. A provider that is down, out of credit,
  // rate limited or has dropped the model is skipped, so one failure never stops the conversation. Only
  // before any text has streamed: after that the answer is already on screen and is finished as it is.
  async function callChain(messages, useTools, signal, onText, o) {
    o = o || {};
    var chain = J.settings.chain();
    if (!chain.length) return callModel(messages, useTools, signal, onText, o);
    var first = null, started = false, tried = [];
    for (var i = 0; i < chain.length; i++) {
      var cfg = chain[i];
      var oo = Object.assign({}, o, { cfg: cfg });
      if (i > 0) oo.model = null, oo.tools = o.tools;      // a backup uses its own model, never the main one's
      try {
        return await callModel(messages, useTools, signal, function (t) { started = true; onText(t); }, oo);
      } catch (e) {
        if (e && e.name === "AbortError") throw e;
        if (!first) first = e;
        tried.push(cfg.label);
        var st = e && e.status;
        var skip = e && (e.network || e.noKey || st === 401 || st === 402 || st === 403 || st === 404 || st === 408 || st === 429 || st >= 500 || (e.friendly && !st));
        if (started || !skip || i === chain.length - 1) {
          if (first && tried.length > 1) first.detail = (first.detail || "") + " · also tried: " + tried.slice(1).join(", ");
          throw first;
        }
        J.addLog("sys", J.t("logSwitch", { from: cfg.label, to: chain[i + 1].label }));
      }
    }
  }

  // pull complete sentences out of a streaming buffer
  function takeSentence(buf, force) {
    var re = /[.!?।…]+["')\]]*\s|\n+/g, m;
    while ((m = re.exec(buf))) {
      var end = m.index + m[0].length;
      var s = buf.slice(0, end).trim();
      if (s.length >= 8 || m[0].indexOf("\n") >= 0) { if (s) return [s, buf.slice(end)]; }
    }
    if (force) return buf.trim() ? [buf.trim(), ""] : null;
    if (buf.length > 260) {
      var k = buf.lastIndexOf(",", 260);
      if (k > 60) return [buf.slice(0, k + 1).trim(), buf.slice(k + 1)];
    }
    return null;
  }

  // keep a long text's beginning and end (the middle is what we can do without)
  function clip(s, n) {
    s = String(s == null ? "" : s);
    if (!n || s.length <= n) return n === 0 ? "" : s;
    var h = Math.floor(n * 0.75);
    return s.slice(0, h) + "\n…[shortened]…\n" + s.slice(-(n - h));
  }
  function shortenFirst(m, n) {
    if (typeof m.content === "string") m.content = clip(m.content, n);
    else if (Array.isArray(m.content) && m.content[0] && m.content[0].text) m.content[0].text = clip(m.content[0].text, n);
  }
  // what the model gets for this message: the text, attached files as text, pictures as images
  function userContent(text, atts) {
    if (!atts || !atts.length) return text;
    var t = text, imgs = [];
    atts.forEach(function (a) {
      (a.images || []).forEach(function (b) { imgs.push(b); });
      if (a.text) t += "\n\n[Attached file: " + a.name + (a.truncated ? " (only the start is shown)" : "") + "]\n" + a.text;
      else if (a.images && a.images.length) t += "\n\n[Attached picture: " + a.name + (a.pages > 1 ? ", first " + a.images.length + " pages" : "") + "]";
    });
    if (!imgs.length) return t;
    var parts = [{ type: "text", text: t }];
    imgs.forEach(function (b) { parts.push({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + b } }); });
    return parts;
  }
  // the saved chat keeps the words and the file text, never the picture bytes
  function historyText(text, atts) {
    var t = text;
    (atts || []).forEach(function (a) {
      if (a.text) t += "\n\n[Attached file: " + a.name + "]\n" + clip(a.text, 6000);
      else t += "\n\n[Attached picture: " + a.name + "]";
    });
    return t;
  }

  var history = J.ls.get(HKEY, []);
  var noTools = {};          // model -> true when it rejected tools
  function persistHistory() { try { J.ls.set(HKEY, history); } catch (e) {} }
  window.addEventListener("pagehide", persistHistory);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") persistHistory(); });

  var B = J.brain = {
    takeSentence: takeSentence,
    TOOLS: TOOLS,
    toolList: toolList,        // used by live.js to declare the same tools to Gemini Live
    runTool: runTool,          // ... and to run them
    history: function () { return history; },
    clearHistory: function () { history = []; persistHistory(); },
    // one shared memory: lines spoken through the voice layer are added here too
    remember: function (role, text) {
      text = String(text || "").trim(); if (!text) return;
      history.push({ role: role === "user" ? "user" : "assistant", content: clip(text, 8000) });
      if (history.length > 60) history = history.slice(-60);
      persistHistory();
    },
    // opts: {signal, onSentence(s)}; resolves with the final text
    ask: async function (text, opts) {
      opts = opts || {};
      var sys = await J.persona.build();
      var model = J.settings.active().model;
      var atts = opts.atts || [];
      var hasImages = atts.some(function (a) { return a.images && a.images.length; });
      var vModel = hasImages ? (J.settings.get().visionModel || "").trim() : "";     // a vision model, when one is set, looks at the pictures
      var level = 0, netRetried = false;    // 0 = normal; 1..3 = ever shorter earlier chat when the request is too big
      function buildPast() {
        var n = [MAX_CTX, 10, 4, 0][level], cl = [6000, 2000, 800, 0][level];
        var p = (n ? history.slice(-n) : []).map(function (m) { return { role: m.role, content: clip(m.content, cl) }; });
        while (p.length && p[0].role !== "user") p.shift();
        return p;
      }
      var turn = [{ role: "user", content: userContent(text, atts) }];
      var pending = "", final = "";

      function emitReady(force) {
        var t;
        while ((t = takeSentence(pending, force))) {
          pending = t[1];
          if (opts.onSentence) opts.onSentence(t[0]);
        }
      }
      for (var round = 0; round < MAX_ROUNDS; round++) {
        var useTools = !noTools[model];
        if (level >= 3) shortenFirst(turn[0], 24000);
        var msgs = [{ role: "system", content: sys }].concat(buildPast(), turn);
        var r;
        try {
          r = await callChain(msgs, useTools, opts.signal, function (t) { pending += t; emitReady(false); },
            { model: vModel || null, tools: level >= 2 && J.reg ? TOOLS.concat(J.reg.META) : null });
        } catch (e) {
          var d = (e && e.detail || "").toLowerCase();
          if (hasImages && e && (e.status === 400 || e.status === 404 || e.status === 422) && /image|vision|multimodal|modalit|image_url/.test(d)) {
            var nv = new Error(J.t("errNoVision")); nv.friendly = true; nv.detail = e.detail; throw nv;
          }
          // too big (or the connection was cut because it was): same request once more, then with ever less earlier chat
          var big = e && !e.noKey && (e.network || e.status === 413 || ((e.status === 400 || e.status === 422) && /too (large|long|big)|context|token|length|maximum|exceed|limit/.test(d)));
          if (big) {
            if (e.network && !netRetried) { netRetried = true; await new Promise(function (r2) { setTimeout(r2, 1200); }); round--; continue; }
            if (level < 3) { level++; J.addLog("sys", J.t("logShrink")); round--; continue; }
            if (e.status === 413 || e.network) { var bf = new Error(J.t("errBigFinal")); bf.friendly = true; bf.detail = e.detail; throw bf; }
          }
          if (useTools && e && e.status && (e.status === 404 || e.status === 400) && /tool|function/.test(d)) {
            noTools[model] = true;
            J.addLog("sys", J.t("logNoTools"));
            round--; continue;
          }
          throw e;
        }
        if (r.calls.length) {
          emitReady(true);
          turn.push({ role: "assistant", content: r.content || null, tool_calls: r.calls });
          for (var k = 0; k < r.calls.length; k++) {
            var c = r.calls[k], args = {};
            try { args = JSON.parse(c.function.arguments || "{}"); } catch (e) {}
            var out = await runTool(c.function.name, args);
            turn.push({ role: "tool", tool_call_id: c.id, content: out });
          }
          final += r.content || "";
          continue;
        }
        final += r.content || "";
        break;
      }
      if (!String(final).trim() && turn.length > 1) {
        try {
          var lastR = await callChain([{ role: "system", content: sys }].concat(buildPast(), turn,
            [{ role: "user", content: "Now answer the user in a few plain sentences with what you did and found." }]),
            false, opts.signal, function (t) { pending += t; emitReady(false); }, {});
          final += lastR.content || "";
        } catch (e) { if (e && e.name === "AbortError") throw e; }
      }
      emitReady(true);
      // keep only the readable exchange in history (no tool plumbing)
      history.push({ role: "user", content: clip(historyText(text, atts), 8000) });
      history.push({ role: "assistant", content: clip(final || "(no reply)", 8000) });
      if (history.length > 60) history = history.slice(-60);
      persistHistory();
      return final;
    },
    // quick key/model check for the Settings "Test" button
    test: async function () {
      var chain = J.settings.chain(), lines = [];
      if (!chain.length) { var a = J.settings.active(); chain = [a]; }
      for (var i = 0; i < chain.length; i++) {
        var out = "";
        try {
          await callModel([{ role: "user", content: "Reply with exactly: OK" }], false, null, function (t) { out += t; }, { cfg: chain[i] });
          lines.push("✓ " + (chain[i].label || chain[i].provider) + " · " + chain[i].model + " → " + out.trim().slice(0, 40));
        } catch (e) {
          lines.push("✗ " + (chain[i].label || chain[i].provider) + " · " + (e.message || e) + (e.detail ? " [" + e.detail + "]" : ""));
        }
      }
      return lines.join("\n");
    },
    // model list for the picker (OpenRouter's is public; others need the key)
    models: async function () {
      var a = J.settings.active();
      var res = await fetch(a.base + "/models", { headers: a.key ? { Authorization: "Bearer " + a.key } : {} });
      if (!res.ok) throw new Error("models " + res.status);
      var j = await res.json();
      var arr = j.data || j.models || [];
      return arr.map(function (m) {
        var id = String(m.id || m.name || "").replace(/^models\//, "");
        var pp = m.pricing ? parseFloat(m.pricing.prompt) : NaN;
        var cp = m.pricing ? parseFloat(m.pricing.completion) : NaN;
        return {
          id: id, name: m.name || id, ctx: m.context_length || 0,
          free: m.pricing ? (pp === 0 && cp === 0) : /:free$/.test(id),
          priceIn: isNaN(pp) ? null : pp * 1e6, priceOut: isNaN(cp) ? null : cp * 1e6,
          tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.indexOf("tools") >= 0 : null,
        };
      }).filter(function (m) { return m.id; }).sort(function (x, y) { return x.id < y.id ? -1 : 1; });
    },
  };
})();
