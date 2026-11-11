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

  var LANG_NOTE =
    "LANGUAGE: the app language is {lang}. Reply in the language the user speaks to you; if they mix Hindi and English, " +
    "follow them. When you speak Hindi, write it in Devanagari script (never romanised), so the voice pronounces it correctly. " +
    "If it is unclear, use the app language.";

  var PHONE_NOTE =
    "PHONE TOOLS: phone_call, phone_send_sms, phone_set_alarm, phone_set_timer, phone_torch, phone_open_app, phone_volume. " +
    "They control the user's real phone. When asked for one of these things, actually call the tool; never say you did " +
    "something you did not call a tool for. If a tool returns ERROR, say plainly what went wrong, in a sentence. Never read " +
    "phone numbers aloud. For an SMS the app shows the user a confirmation, so ask first only when the recipient or the text " +
    "is unclear. A call or app launch starts by itself right after you finish speaking: just say, briefly, that you are " +
    "doing it.";

  var BUILDER_NOTE =
    "BUILDER TOOLS: create_website, create_code_project, update_website, coding_status, cancel_coding, resume_coding, open_website, " +
    "list_websites, list_project_files, read_website_code, project_history, delete_website, export_project_files, import_project_zip, " +
    "create_document, open_document, list_documents, read_document, build_apk, apk_status, install_apk, publish_to_github, deploy_website. " +
    "When the user wants a website, web app, game, tool or any program made, call create_website (web) or create_code_project (anything else, " +
    "including a native Android app) with a DETAILED description; never write code yourself and never speak code. A separate coding engine " +
    "builds it in the background for a few minutes and the code scrolls live on the user's screen in green. Say in one short sentence that you " +
    "started, then keep talking; the app announces by itself when it is ready. Use update_website for changes and for answering the engine's " +
    "question, coding_status when asked about progress. For an installable Android app call build_apk (about 4-10 minutes; needs a GitHub token " +
    "in Settings, Builder: if the tool says it is missing, explain that in one sentence). Documents: create_document with the full text in " +
    "Markdown. Ask before delete_website and before deploy_website (it makes the code public). Never read file paths, repository addresses or code aloud.";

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

      var langName = (J.i18n.list().filter(function (l) { return l[0] === J.i18n.code(); })[0] || [0, "English"])[1];
      var parts = [clip(boot, 14000), "", "=== " + VOICE, "", "=== " + LANG_NOTE.replace("{lang}", langName), "", "=== " + TOOLS_NOTE, "",
        J.phone && J.phone.enabled() ? "=== " + PHONE_NOTE : "",
        J.builder && J.builder.enabled() ? "=== " + BUILDER_NOTE : "",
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
