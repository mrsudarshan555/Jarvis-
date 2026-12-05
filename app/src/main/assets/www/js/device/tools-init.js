/* Wires the phone and builder tools into the registry (loaded after every module that adds tools). */
(function () {
  "use strict";
  var J = window.J;
  J.reg.add("phone", J.phone.TOOLS, function (n, a) { return J.phone.run(n, a); }, {
    core: ["phone_call", "phone_send_sms", "phone_set_alarm", "phone_set_timer", "phone_torch", "phone_open_app", "phone_volume"],
    enabled: function () { return J.phone.enabled(); },
  });
  J.reg.add("builder", J.builder.TOOLS, function (n, a) { return J.builder.run(n, a); }, {
    core: ["create_website", "create_code_project", "update_website", "coding_status", "open_website", "create_document", "build_apk", "apk_status"],
    enabled: function () { return J.builder.enabled(); },
  });

  var APP_TOOLS = [{
    type: "function", function: {
      name: "app_open",
      description: "Open a StonicX screen for the user: chat, brain, build (Builder + Code), tools, settings, voice, language, phone, memory, log or face. Use when the user says open/show/go to a screen.",
      parameters: { type: "object", properties: {
        screen: { type: "string", enum: ["chat", "brain", "build", "tools", "settings", "voice", "language", "phone", "memory", "log", "face"] },
      }, required: ["screen"] },
    },
  }];
  J.reg.add("app", APP_TOOLS, function (n, a) {
    var s = String(a.screen || "").toLowerCase();
    if (s === "chat") { if (J.chat) J.chat.open(); return "Opened Chat."; }
    if (s === "settings") s = "face";
    if (s === "language") s = "lang";
    var tabs = { brain: 1, build: 1, tools: 1, voice: 1, lang: 1, phone: 1, memory: 1, log: 1, face: 1 };
    if (!tabs[s]) return "ERROR: unknown screen. Use chat, brain, build, tools, settings, voice, language, phone, memory, log or face.";
    J.ui.openPanel(s);
    return "Opened " + (s === "face" ? "Settings" : s.charAt(0).toUpperCase() + s.slice(1)) + ".";
  }, { core: ["app_open"] });

  // the barehands board is always available: the AI can throw a note, a prop
  // or the ring onto it, the same verbs the desktop server exposed as /cmd
  var HANDS_TOOLS = [{
    type: "function", function: {
      name: "hands_board",
      description: "Show something on the Barehands camera board (glass cards in mid-air), or clear it. Use when the user says show/pin/throw something on the board or in the air.",
      parameters: { type: "object", properties: {
        action: { type: "string", enum: ["add_note", "add_prop", "widget", "clear", "reset"],
          description: "add_note = a vault note as a glass card; add_prop = a picture; widget = the assistant ring; clear = empty the board; reset = sweep and bring the ring back" },
        note: { type: "string", description: "Vault-relative note path for add_note, e.g. Inbox/idea.md" },
        title: { type: "string", description: "Card title; defaults to the note name" },
        open: { type: "boolean", description: "add_note: unfurl the full note panel immediately" },
        prop: { type: "string", enum: ["glass-hands.png", "fireball.png"], description: "Picture for add_prop" },
      }, required: ["action"] },
    },
  }];
  J.reg.add("hands", HANDS_TOOLS, async function (n, a) {
    var act = String(a.action || "");
    if (act === "add_note") {
      if (!a.note) return "ERROR: give note (vault-relative .md path).";
      var rel = String(a.note).replace(/^0\//, "");
      var body = await J.vault.read(rel);
      if (body == null) return "ERROR: no note at \"" + rel + "\". Use list_notes or search_notes first.";
      var title = a.title || rel.split("/").pop().replace(/\.md$/i, "");
      var excerpt = String(body).replace(/```[\s\S]*?```/g, " ").replace(/[#*_>`\[\]()]/g, " ")
        .replace(/\s+/g, " ").trim().slice(0, 160);
      J.ui.handsCmd({ a: "add_card", title: title, body: excerpt, file: "0/" + rel, open: a.open ? 1 : 0 });
      return "The note \"" + title + "\" is on the board.";
    }
    if (act === "add_prop") {
      var p = a.prop === "glass-hands.png" ? "glass-hands.png" : "fireball.png";
      var src = p === "fireball.png" ? "media/fx/fireball.png" : "media/misc/glass-hands.png";
      J.ui.handsCmd({ a: "add_img", src: src, title: p.replace(/\.[a-z0-9]+$/i, "") });
      return "Added " + p + " to the board.";
    }
    if (act === "widget") { J.ui.handsCmd({ a: "widget", w: "ring" }); return "The ring is on the board."; }
    if (act === "clear") { J.ui.handsCmd({ a: "clear" }); return "The board is clear."; }
    if (act === "reset") { J.ui.handsCmd({ a: "reset" }); return "The board was reset."; }
    return "ERROR: unknown action (add_note, add_prop, widget, clear, reset).";
  }, { core: ["hands_board"] });
})();
