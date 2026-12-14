/* Learning: StonicX picks up durable facts from the conversation by itself and keeps them (the same fact list
 * remember_fact / forget_fact use, which goes into every prompt). Two parts:
 *   - a quiet background pass after a turn that sounds like it contains something worth keeping (or every 6th turn)
 *   - the learn_now tool, to do it on request or to save a given note
 * Passwords, keys, OTPs and card numbers are never saved. Switch off in Settings > Memory (autoLearn). */
(function () {
  "use strict";
  var J = window.J;

  var CUES = new RegExp([
    "yaad rakh", "याद रख", "remember", "dhyan rakh", "ध्यान रख", "note kar", "save kar", "सेव कर",
    "mera naam", "मेरा नाम", "my name", "i am ", "i'm ", "i work", "i live", "i like", "i love", "i hate", "i prefer", "i don't", "i do not",
    "mujhe ", "मुझे ", "mai ", "main ", "मैं ", "meri ", "mera ", "मेरी ", "मेरा ", "mere ", "मेरे ",
    "hamesha", "हमेशा", "kabhi nahi", "कभी नहीं", "always", "never", "from now", "ab se", "अब से",
    "galat", "गलत", "wrong", "not what i", "instead", "mat karo", "मत कर", "don't do", "stop doing",
    "my (wife|husband|mom|mother|dad|father|brother|sister|friend|boss|dog|cat|son|daughter)", "birthday", "जन्मदिन"
  ].join("|"), "i");
  var DENY = /(password|passcode|pass word|\botp\b|one.time (code|pin)|api[ _-]?key|secret|token|cvv|card number|pin code|sk-[A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{15,}|ghp_[A-Za-z0-9]{10,}|\b\d{12,}\b)/i;
  var busy = false, count = 0, timer = null;

  function enabled() {
    try { return J.settings.get().autoLearn !== false && !!J.rstore && !!J.settings.active().key; } catch (e) { return false; }
  }
  function words(s) {
    return String(s || "").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(function (w) { return w.length > 2; });
  }
  // true when a new fact says (nearly) what a known one already says
  function similar(fact, known) {
    var a = words(fact); if (!a.length) return true;
    var set = {};
    a.forEach(function (w) { set[w] = 1; });
    for (var i = 0; i < known.length; i++) {
      var b = words(known[i]); if (!b.length) continue;
      var hit = 0; b.forEach(function (w) { if (set[w]) hit++; });
      var sim = hit / Math.max(a.length, b.length);
      if (sim >= 0.72) return true;
    }
    return false;
  }
  function parseList(raw) {
    var t = String(raw || "");
    var a = t.indexOf("["), b = t.lastIndexOf("]");
    if (a < 0 || b <= a) return [];
    try {
      var arr = JSON.parse(t.slice(a, b + 1));
      return Array.isArray(arr) ? arr.filter(function (x) { return typeof x === "string"; }) : [];
    } catch (e) { return []; }
  }
  function clip(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n) + "…" : s; }

  var SYSTEM =
    "You keep the long-term memory of a personal assistant. Read the conversation and list ONLY durable things worth remembering months from now: " +
    "who the user is (name, family, work, place), their preferences and habits, their projects and goals, decisions they made, and corrections about how the assistant should behave " +
    "(write those as \"Lesson: ...\"). Skip small talk, one-off requests, questions, anything temporary, anything the assistant said about itself, and anything already in KNOWN FACTS. " +
    "NEVER include passwords, keys, tokens, one-time codes, card or account numbers. " +
    "Write each item as one short sentence in the user's own language (Hindi in Devanagari, English, or the same mix), at most 140 characters, starting with \"User\" or \"Lesson:\" when natural. " +
    "Answer with a JSON array of strings and nothing else; [] when there is nothing new.";

  async function extract(opts) {
    opts = opts || {};
    var hist = (J.brain && J.brain.history && J.brain.history()) || [];
    var recent = hist.slice(-4);
    if (!recent.length) return { added: [], skipped: 0 };
    var known = J.rstore.allFacts().map(function (f) { return f.text; });
    var convo = recent.map(function (m) { return (m.role === "user" ? "USER: " : "ASSISTANT: ") + clip(String(m.content).replace(/\[tools used:[^\]]*\]/g, ""), 700); }).join("\n");
    var raw = await J.brain.complete(SYSTEM, "KNOWN FACTS:\n" + (known.slice(-60).map(function (k) { return "- " + k; }).join("\n") || "(none)") + "\n\nCONVERSATION:\n" + convo);
    var added = [], skipped = 0;
    parseList(raw).slice(0, 5).forEach(function (f) {
      f = f.replace(/\s+/g, " ").trim();
      if (f.length < 6 || f.length > 200 || DENY.test(f) || similar(f, known.concat(added))) { skipped++; return; }
      var rec = J.rstore.addFact(f);
      if (rec) added.push(f);
    });
    return { added: added, skipped: skipped };
  }

  async function pass() {
    if (busy) return;
    busy = true;
    try {
      var r = await extract();
      if (r.added.length) J.emit("note", "learned", "Memory (" + r.added.length + " new)");
    } catch (e) { /* learning is best effort: a failed call must never disturb the chat */ }
    busy = false;
  }

  J.on("turn", function (t) {
    if (!enabled()) return;
    count++;
    var hist = (J.brain.history && J.brain.history()) || [];
    var lastUser = "";
    for (var i = hist.length - 1; i >= 0; i--) { if (hist[i].role === "user") { lastUser = String(hist[i].content || ""); break; } }
    if (lastUser.length < 8) return;
    if (!CUES.test(lastUser) && count % 6 !== 0) return;
    clearTimeout(timer);
    timer = setTimeout(pass, 1200);
  });

  J.learn = { extract: extract, similar: similar, parseList: parseList, cues: CUES, deny: DENY, enabled: enabled };

  J.reg.add("learn", [
    { type: "function", function: { name: "learn_now",
      description: "Save what you just learned about the user to long-term memory. With note: save that exact sentence (a durable fact or a \"Lesson: ...\" about how to behave). Without note: look back over the recent conversation and save every durable fact in it. Use when the user says remember this, yaad rakho, isse seekh lo, save kar lo. Never store passwords, keys or card numbers.",
      parameters: { type: "object", properties: { note: { type: "string", description: "One sentence to remember; empty = learn from the recent chat" } }, required: [] } } },
  ], async function (name, a) {
    if (!J.rstore) return "ERROR: memory is not available in this build.";
    var note = String(a.note || "").replace(/\s+/g, " ").trim();
    if (note) {
      if (DENY.test(note)) return "NOT SAVED: that looks like a password, key or number I should not keep. Tell the user plainly.";
      var known = J.rstore.allFacts().map(function (f) { return f.text; });
      if (similar(note, known)) return "Already known: " + clip(note, 80);
      J.rstore.addFact(note.slice(0, 300));
      J.emit("note", "learned", "Memory");
      return "SAVED: " + clip(note, 120);
    }
    if (!enabled() && !(J.settings.active().key)) return "ERROR: no Brain key, so I cannot read the chat for facts. Pass note instead.";
    var r = await extract();
    return r.added.length ? "SAVED " + r.added.length + ": " + r.added.join(" | ") : "Nothing new worth keeping in the recent chat.";
  }, { core: [], enabled: function () { return true; } });
})();
