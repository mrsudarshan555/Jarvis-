/* Brain: any OpenAI-compatible chat API (OpenRouter by default), streaming, with note tools. */
(function () {
  "use strict";
  var J = window.J;
  var HKEY = "jarvis.history.v1";
  var MAX_CTX = 40;          // messages of past conversation sent word for word with each turn
  var MAX_STORE = 160;       // messages kept on the phone; older ones are folded into a short digest
  var SKEY = "jarvis.history.digest.v1";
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

  async function runTool(name, args, ctx) {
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
          var rr = await J.reg.run(name, args, ctx);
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
    var a = J.settings.active();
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
  var stored = J.ls.get(SKEY, "");          // digest of messages that fell off the end of the stored history
  var noTools = {};          // model -> time it rejected tools (forgotten after 10 minutes, so one bad answer is not forever)
  function toolsOff(model) { var t = noTools[model]; if (t && Date.now() - t > 600000) { delete noTools[model]; t = 0; } return !!t; }
  function persistHistory() { try { J.ls.set(HKEY, history); J.ls.set(SKEY, stored); } catch (e) {} }
  function oneLine(s, n) { s = String(s == null ? "" : s).replace(/\[tools used:[^\]]*\]/g, "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
  // fold messages into the long-term digest: one short line each, newest kept when it grows too long
  function fold(msgs) {
    var add = msgs.map(function (m) { return (m.role === "user" ? "User: " : "You: ") + oneLine(m.content, 150); }).join("\n");
    stored = (stored ? stored + "\n" : "") + add;
    if (stored.length > 5000) stored = stored.slice(-5000).replace(/^[^\n]*\n/, "");
  }
  function trimStore() { if (history.length > MAX_STORE) { fold(history.slice(0, history.length - MAX_STORE)); history = history.slice(-MAX_STORE); } }
  // what happened before the word-for-word window: the stored digest plus one line per older message
  function digest(windowSize) {
    var old = windowSize ? history.slice(0, Math.max(0, history.length - windowSize)) : history.slice();
    var lines = old.map(function (m) { return (m.role === "user" ? "User: " : "You: ") + oneLine(m.content, 150); }).join("\n");
    var all = (stored ? stored + "\n" : "") + lines;
    if (all.length > 3500) all = all.slice(-3500).replace(/^[^\n]*\n/, "");
    return all;
  }
  window.addEventListener("pagehide", persistHistory);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") persistHistory(); });

  var B = J.brain = {
    takeSentence: takeSentence,
    TOOLS: TOOLS,
    toolList: toolList,        // used by live.js to declare the same tools to Gemini Live
    runTool: runTool,          // ... and to run them
    history: function () { return history; },
    clearHistory: function () { history = []; stored = ""; persistHistory(); },
    // load a saved conversation as the current one (Chats > open)
    setHistory: function (msgs) {
      history = (msgs || []).filter(function (m) { return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string"; })
        .map(function (m) { return { role: m.role, content: m.content }; });
      stored = ""; trimStore(); persistHistory();
    },
    // the voice session (Gemini Live) talks to the user without going through ask(): it reports each finished line here,
    // so typed chat and voice chat are one conversation
    remember: function (role, text) {
      text = String(text || "").trim();
      if (!text || (role !== "user" && role !== "assistant")) return;
      history.push({ role: role, content: clip(text, 4000) });
      trimStore(); persistHistory();
      if (role === "assistant") { try { J.emit("turn", { voice: true }); } catch (e) {} }
    },
    // plain-text recap of the conversation so far, for prompts that cannot carry message objects
    recap: function (n) {
      n = n || 16;
      var d = digest(n);
      var recent = history.slice(-n).map(function (m) { return (m.role === "user" ? "User: " : "You: ") + oneLine(m.content, 400); }).join("\n");
      return (d ? "(older, short)\n" + d + "\n\n" : "") + "(latest, word for word)\n" + recent;
    },
    // opts: {signal, onSentence(s)}; resolves with the final text
    ask: async function (text, opts) {
      opts = opts || {};
      var sys = opts.system || await J.persona.build();
      if (opts.extraNote) sys += "\n\n=== NOTE FOR THIS TURN (not from the user)\n" + opts.extraNote;
      if (!opts.isolated) {
        var dg = digest(MAX_CTX);
        if (dg) sys += "\n\n=== EARLIER IN THIS CONVERSATION (short digest of what came before the messages below; use it when the user refers back)\n" + dg;
      }
      var model = J.settings.active().model;
      var atts = opts.atts || [];
      var hasImages = atts.some(function (a) { return a.images && a.images.length; });
      var vModel = hasImages ? (J.settings.get().visionModel || "").trim() : "";     // a vision model, when one is set, looks at the pictures
      var level = 0, netRetried = false;    // 0 = normal; 1..3 = ever shorter earlier chat when the request is too big
      var rounds = Math.max(1, opts.maxRounds || MAX_ROUNDS);
      function buildPast() {
        if (opts.isolated) return [];     // background work (jobs, agents) never reads or writes the chat
        var n = [MAX_CTX, 10, 4, 0][level], cl = [6000, 2000, 800, 0][level];
        var p = (n ? history.slice(-n) : []).map(function (m) { return { role: m.role, content: clip(m.content, cl) + (m.tools && cl >= 2000 ? "\n[tools used: " + clip(m.tools, 700) + "]" : "") }; });
        while (p.length && p[0].role !== "user") p.shift();
        return p;
      }
      var turn = [{ role: "user", content: userContent(text, atts) }];
      var pending = "", final = "", trail = [];

      function emitReady(force) {
        var t;
        while ((t = takeSentence(pending, force))) {
          pending = t[1];
          if (opts.onSentence) opts.onSentence(t[0]);
        }
      }
      function saveExchange(reply) {
        if (opts.isolated || opts.skipSave) return;      // skipSave: the voice session already reports its own lines
        // keep only the readable exchange in history, plus a one-line log of the tools used (so the next turn knows what was done)
        history.push({ role: "user", content: clip(historyText(text, atts), 8000) });
        var he = { role: "assistant", content: clip(reply || "(no reply)", 8000) };
        if (trail.length) he.tools = trail.join("; ");      // kept beside the text, so the chat screen shows only the answer
        history.push(he);
        trimStore();
        persistHistory();
      }
      var exhausted = true;
      try {
      for (var round = 0; round < rounds; round++) {
        var useTools = !toolsOff(model);
        if (level >= 3) shortenFirst(turn[0], 24000);
        var msgs = [{ role: "system", content: sys }].concat(buildPast(), turn);
        var r;
        // A round's text is held back until the round ends: if it turns out to have tool calls, that text was
        // working narration and is dropped, so only the final answer is ever shown or spoken.
        var roundText = "";
        try {
          r = await callModel(msgs, useTools, opts.signal, function (t) { roundText += t; },
            { model: vModel || null, tools: opts.tools || (level >= 2 && J.reg ? TOOLS.concat(J.reg.META) : null) });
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
            noTools[model] = Date.now();
            J.addLog("sys", J.t("logNoTools"));
            round--; continue;
          }
          throw e;
        }
        if (r.calls.length) {
          // Working narration is discarded: the tool calls are the round's real output.
          turn.push({ role: "assistant", content: r.content || null, tool_calls: r.calls });
          for (var k = 0; k < r.calls.length; k++) {
            var c = r.calls[k], args = {};
            try { args = JSON.parse(c.function.arguments || "{}"); } catch (e) {}
            var out = await runTool(c.function.name, args, opts.ctx);
            if (trail.length < 10) trail.push(c.function.name + (c.function.name === "run_tool" && args.name ? ":" + args.name : "") + " → " + oneLine(out, 90));
            turn.push({ role: "tool", tool_call_id: c.id, content: out });
          }
          continue;
        }
        // No tool calls: this is the answer. Give it to the display/voice now.
        final = roundText || r.content || "";
        pending = final;
        emitReady(false);
        exhausted = false;
        break;
      }
      // Ran out of tool rounds without ever answering: ask once more, with no tools, for a report of what was done and what is left.
      if (exhausted && !final.trim()) {
        turn.push({ role: "user", content: "[system] Tool-round limit reached. Do not call any more tools. In two or three short sentences say what you already did, what is still left, and what the user can say to continue." });
        var rf = await callModel([{ role: "system", content: sys }].concat(buildPast(), turn), false, opts.signal, function () {}, { model: vModel || null });
        final = rf.content || "";
        pending = final;
        emitReady(false);
      }
      } catch (err) {
        // A turn that is interrupted (the user spoke again) or fails must still be remembered, or the next message arrives with no context.
        var why = err && err.name === "AbortError" ? "(I was interrupted before I could answer this.)" : "(I could not answer this: " + oneLine(err && (err.message || err), 100) + ")";
        saveExchange((final || pending || "") ? oneLine(final || pending, 1500) + " " + why : why);
        throw err;
      }
      emitReady(true);
      saveExchange(final);
      if (!opts.isolated && !opts.skipSave) { try { J.emit("turn", { user: text, reply: final }); } catch (e) {} }
      return final;
    },
    // one plain model call: no tools, nothing from or to the chat history. For small background jobs (auto-learn).
    complete: async function (system, user, opts) {
      opts = opts || {};
      var out = "";
      await callModel([{ role: "system", content: String(system || "") }, { role: "user", content: String(user || "") }],
        false, opts.signal || null, function (t) { out += t; }, { model: opts.model || null });
      return out;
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
