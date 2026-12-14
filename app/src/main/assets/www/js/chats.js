/* Chats: "New chat" keeps the old conversation in the vault (Chats/…md) instead of throwing it away,
 * and any saved chat can be opened again. The file is readable Markdown; the machine-readable copy sits in one comment. */
(function () {
  "use strict";
  var J = window.J;
  var DIR = "Chats/";
  var MARK = "<!--stonicx-chat ";

  function p2(n) { return String(n).padStart(2, "0"); }
  function stamp(d) { return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + p2(d.getMinutes()); }
  function safe(s) { return String(s || "").replace(/[\\/:*?"<>|#\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40); }
  function titleOf(msgs) {
    for (var i = 0; i < msgs.length; i++) if (msgs[i].role === "user") return safe(String(msgs[i].content).replace(/\s*📎.*$/, "")) || "Chat";
    return "Chat";
  }

  var C = J.chats = {
    // the current conversation, as the brain remembers it (what the model sees)
    current: function () { return (J.brain && J.brain.history && J.brain.history().slice()) || []; },
    isEmpty: function () { return !C.current().length && !(J.log || []).some(function (m) { return m.role !== "sys"; }); },
    // write the current conversation to the vault; returns the path, or "" when there is nothing to keep
    archive: async function () {
      var msgs = C.current();
      if (!msgs.length) return "";
      var title = titleOf(msgs), path = DIR + stamp(new Date()) + " " + title + ".md";
      var body = ["# " + title, ""];
      msgs.forEach(function (m) { body.push("**" + (m.role === "user" ? "You" : "StonicX") + ":** " + String(m.content).replace(/\n/g, "\n> "), ""); });
      body.push(MARK + JSON.stringify(msgs.map(function (m) { return { role: m.role, content: m.content }; })).replace(/--/g, "\\u002d\\u002d") + " -->");
      await J.vault.write(path, body.join("\n"));
      return path;
    },
    // keep the old chat, start a clean one
    start: async function () {
      var p = "";
      try { p = await C.archive(); } catch (e) {}
      J.brain.clearHistory();
      J.clearLog();
      return p;
    },
    list: async function (max) {
      var all = (await J.vault.list("Chats")).filter(function (x) { return /\.md$/i.test(x); }).sort().reverse();
      return all.slice(0, max || 30).map(function (p) {
        var m = /^Chats\/(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2}) (.*)\.md$/.exec(p);
        return { path: p, title: m ? m[4] : p.replace(/^Chats\//, ""), when: m ? m[1] + " " + m[2] + ":" + m[3] : "" };
      });
    },
    // open a saved chat (the current one is kept first)
    open: async function (path) {
      var txt = await J.vault.read(path);
      if (txt == null) throw new Error("That chat is gone.");
      var i = txt.lastIndexOf(MARK);
      if (i < 0) throw new Error("That chat file has no saved conversation.");
      var json = txt.slice(i + MARK.length, txt.lastIndexOf("-->")).trim();
      var msgs = JSON.parse(json);
      if (!Array.isArray(msgs)) throw new Error("Damaged chat file.");
      msgs = msgs.filter(function (m) { return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string"; });
      try { await C.archive(); } catch (e) {}
      J.brain.setHistory(msgs);
      J.log.length = 0;
      msgs.forEach(function (m) { J.log.push({ role: m.role === "user" ? "user" : "jarvis", text: m.content, t: Date.now() }); });
      J.saveLog();
      J.emit("log:clear");
      return msgs.length;
    },
    remove: async function (path) { return J.vault.remove(path); },
  };
})();
