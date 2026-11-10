/* Persona: builds the system prompt = CLAUDE.md + voice rules + vault snapshot. */
(function () {
  "use strict";
  var J = window.J;
  var MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  var DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  function p2(n) { return String(n).padStart(2, "0"); }

  function dailyPath(d) {
    return "01 - Daily Notes/" + p2(d.getMonth() + 1) + " - " + MONTHS[d.getMonth()] + " " + d.getFullYear() +
           "/" + d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + ".md";
  }
  function clip(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n) + "\n…(cut)" : s; }

  var VOICE =
    "VOICE SESSION (your reply is spoken aloud through a TTS engine, not displayed): you are SPEAKING, in your own " +
    "voice and personality — your CLAUDE.md is who you are. The TTS engine PERFORMS your punctuation, so write like a " +
    "performance, never like a memo: contractions always, punchy conversational sentences, and if a line could open a " +
    "quarterly report, rewrite it like you're telling a friend. Keep replies to a few short sentences; go longer only " +
    "when the question genuinely needs it. No markdown, no lists, no code blocks, no emoji, no URLs. Say numbers the way " +
    "a human says them out loud. NEVER SPEAK A FILE PATH: say the note, not its address. Skip any startup sequence; " +
    "answer directly. You are on a phone: when you use note tools, do it quietly and just report the outcome in a " +
    "sentence.";

  var TOOLS_NOTE =
    "NOTE TOOLS: read_note, write_note (create or overwrite), append_note, list_notes, search_notes. Paths are relative " +
    "to the vault root. This is your only memory beyond this chat. When something durable comes up (a fact about the " +
    "person, a decision, a task, a lesson), save it without being asked, following the checkpoint rules in your " +
    "CLAUDE.md. Today's daily note path is given below.";

  J.persona = {
    dailyPath: dailyPath,
    build: async function () {
      var now = new Date();
      var y = new Date(now.getTime() - 86400000);
      var tz = "";
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
      var boot = await J.vault.read("CLAUDE.md");
      if (boot == null) { await J.vault.seed(); boot = (await J.vault.read("CLAUDE.md")) || ""; }
      var idx = await J.vault.read("VAULT-INDEX.md");
      var act = await J.vault.read("Active Priorities.md");
      var yd = await J.vault.read(dailyPath(y));
      var td = await J.vault.read(dailyPath(now));

      var parts = [clip(boot, 14000), "", "=== " + VOICE, "", "=== " + TOOLS_NOTE, "",
        "=== NOW: " + DAYS[now.getDay()] + ", " + now.getFullYear() + "-" + p2(now.getMonth() + 1) + "-" + p2(now.getDate()) +
          " " + p2(now.getHours()) + ":" + p2(now.getMinutes()) + (tz ? " (" + tz + ")" : "") + ".",
        "Today's daily note path: " + dailyPath(now) + (td == null ? " (does not exist yet; create it from the template)" : " (exists)"),
        "", "=== VAULT SNAPSHOT (loaded by the app at startup)",
        "--- VAULT-INDEX.md ---", clip(idx, 6000),
        "--- Active Priorities.md ---", clip(act, 4000)];
      if (yd != null) parts.push("--- Yesterday's daily note (" + dailyPath(y) + ") ---", clip(yd, 3000));
      return parts.join("\n");
    },
  };
})();
