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
    return J.reg ? J.reg.clean(TOOLS.concat(J.reg.visible(), J.reg.META)) : TOOLS;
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
          var inner = args.args;
          if (!inner && typeof args.args_json === "string" && args.args_json.trim()) {
            try { inner = JSON.parse(args.args_json); } catch (e) { return "ERROR: args_json is not valid JSON. Send an object like {\"query\":\"battery\"}."; }
          }
          name = String(args.name || "");
          args = inner && typeof inner === "object" ? inner : {};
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
    try {
      var j = JSON.parse(body);
      if (Array.isArray(j)) j = j[0] || {};          // Gemini sends its errors as [ { "error": ... } ]
      var er = j.error;
      msg = (er && (er.message || (typeof er === "string" ? er : ""))) || j.message || "";
      if (er && er.metadata && er.metadata.raw) msg += " · " + String(er.metadata.raw).slice(0, 200);   // OpenRouter: what the real model said
      if (typeof msg !== "string") msg = JSON.stringify(msg);
    } catch (e) { msg = String(body).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200); }
    var h = "";
    if (status === 401 || status === 403) h = J.t("errKey");
    else if (status === 402) h = J.t("errCredit");
    else if (status === 429) h = J.t("errRate");
    else if (status === 404) h = J.t("errModel404");
    else if (status >= 500) h = J.t("errServer");
    else h = J.t("errNoReply");
    var e = new Error(h); e.status = status; e.detail = ("HTTP " + status + (msg ? " · " + msg : "")).slice(0, 400); e.friendly = true;
    return e;
  }

  async function callModel(messages, useTools, signal, onText) {
    var a = J.settings.active();
    if (!a.key) { var ne = new Error(J.t("errNoKey")); ne.friendly = true; ne.noKey = true; throw ne; }
    if (!a.base || !a.model) { var me = new Error(J.t("errNoBase")); me.friendly = true; throw me; }
    var body = { model: a.model, messages: messages, stream: true, temperature: J.settings.get().temperature };
    if (useTools) { body.tools = toolList(); body.tool_choice = "auto"; }
    var headers = { "Content-Type": "application/json", "Authorization": "Bearer " + a.key };
    if (a.provider === "openrouter") {
      headers["HTTP-Referer"] = "https://github.com/mrsudarshan555/Jarvis-";
      headers["X-Title"] = "Jarvis";
    }
    var res;
    try {
      res = await fetch(a.base + "/chat/completions", { method: "POST", headers: headers, body: JSON.stringify(body), signal: signal });
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      var ne2 = new Error(J.t("errOffline")); ne2.friendly = true; ne2.network = true; throw ne2;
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
        if (Array.isArray(j)) j = j[0] || {};
        if (j.error) { var ee = new Error(J.t("errModelErr")); ee.friendly = true; ee.detail = String(j.error.message || ""); throw ee; }
        var ch = j.choices && j.choices[0];
        if (!ch) continue;
        var d = ch.delta || {};
        if (d.content) { content += d.content; onText(d.content); }
        if (d.tool_calls) d.tool_calls.forEach(function (tc) {
          var idx = tc.index == null ? 0 : tc.index;
          var c = calls[idx] || (calls[idx] = { id: "", type: "function", function: { name: "", arguments: "" } });
          if (tc.id) c.id = tc.id;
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

  var history = J.ls.get(HKEY, []);
  var noTools = {};          // model -> true when it rejected tools

  var B = J.brain = {
    takeSentence: takeSentence,
    TOOLS: TOOLS,
    history: function () { return history; },
    clearHistory: function () { history = []; J.ls.set(HKEY, history); },
    // opts: {signal, onSentence(s)}; resolves with the final text
    ask: async function (text, opts) {
      opts = opts || {};
      var sys = await J.persona.build();
      var model = J.settings.active().model;
      var past = history.slice(-MAX_CTX);
      while (past.length && past[0].role !== "user") past.shift();
      var turn = [{ role: "user", content: text }];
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
        var msgs = [{ role: "system", content: sys }].concat(past, turn);
        var r, attempt = 0, droppedTools = false;
        for (;;) {
          try {
            r = await callModel(msgs, useTools, opts.signal, function (t) { pending += t; emitReady(false); });
            break;
          } catch (e) {
            if (e && e.name === "AbortError") throw e;
            var st = e && e.status, d = String(e && e.detail || "").toLowerCase();
            // the provider refuses the tool list: talk without tools for this model
            if (useTools && (st === 404 || st === 400) && /tool|function/.test(d)) {
              noTools[model] = true; useTools = false;
              J.addLog("sys", J.t("logNoTools"));
              continue;
            }
            // busy or rate limited: wait a little and try again
            if ((st === 429 || st >= 500) && attempt < 2) {
              attempt++;
              await J.sleep(attempt * 2500);
              if (opts.signal && opts.signal.aborted) { var ab = new Error("aborted"); ab.name = "AbortError"; throw ab; }
              continue;
            }
            // still failing with tools on: maybe the tool list is what upsets it, so try once without
            if (st >= 500 && useTools) {
              useTools = false; droppedTools = true; attempt = 0;
              continue;
            }
            throw e;
          }
        }
        if (droppedTools) {
          noTools[model] = true;
          J.addLog("sys", J.t("logToolsDropped"));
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
      emitReady(true);
      // keep only the readable exchange in history (no tool plumbing)
      history.push({ role: "user", content: text });
      history.push({ role: "assistant", content: final || "(no reply)" });
      if (history.length > 60) history = history.slice(-60);
      J.ls.set(HKEY, history);
      return final;
    },
    // quick key/model check for the Settings "Test" button
    test: async function () {
      var a = J.settings.active();
      var out = "";
      await callModel([{ role: "user", content: "Reply with exactly: OK" }], false, null, function (t) { out += t; });
      return a.model + " → " + out.trim().slice(0, 60);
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
