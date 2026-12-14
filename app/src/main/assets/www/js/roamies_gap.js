/* Tools Roamies has that StonicX lacked: about_roamies, orb (floating orb as a tool), whats_new. */
(function () {
  "use strict";
  var J = window.J; if (!J || !J.reg) return;
  function def(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc, parameters: { type: "object", properties: props || {}, required: req || [] } } };
  }
  var SCHEMAS = [
    def("about_roamies", "Explain what Roamies is: the open-source (AGPL-3.0) desktop assistant StonicX/Jarvis is derived from, and how StonicX differs. Use when the user asks about Roamies or where Jarvis comes from."),
    def("orb", "Turn the floating orb (the bubble that works over every other app) on, off, or toggle it.",
      { action: { type: "string", description: "on, off or toggle (default toggle)", enum: ["on", "off", "toggle"] } }),
    def("set_wake_name", "Change the name the user wakes the assistant with (\"Hey <name>\"). One word, letters only, 4-20 letters. Empty name resets to the default.",
      { name: { type: "string", description: "The new wake name, e.g. Jarvis" } }),
    def("whats_new", "Tell the user what is new in this version of StonicX.")
  ];
  J.reg.add("roamies_gap", SCHEMAS, async function (name, a) {
    if (name === "about_roamies")
      return "Roamies is an open-source (AGPL-3.0) desktop voice assistant by KenKaiii. StonicX / Jarvis is its Android sibling: same ink overlay, same tool style, plus phone control, a floating orb and an accessibility cursor. Source of both is open under AGPL-3.0.";
    if (name === "orb") {
      var b = document.getElementById("orbBtn");
      if (!b) return "ERROR: the orb is not available here.";
      var on = b.classList.contains("on"), act = (a && a.action) || "toggle";
      if ((act === "on" && on) || (act === "off" && !on)) return "Orb already " + (on ? "on" : "off") + ".";
      b.click();
      return "Orb " + (on ? "turned off" : "turned on") + ".";
    }
    if (name === "set_wake_name") {
      var COMMON = /^(hello|there|okay|yeah|thanks|sorry|right|what|this|that|with|have|just|like|about|would|could|really|maybe|guys|everyone|everybody|buddy|listen|look|siri|alexa|google)$/i;
      var t = String((a && a.name) || "").trim().replace(/^(hey|hi)[\s,]+/i, "");
      var st = J.settings.get(), base = String(st.wakeWords || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      var old = String(st.wakeName || "").toLowerCase();
      base = base.filter(function (w) { return !old || (w !== old && w !== "hey " + old && w !== "ok " + old); });
      if (!t) { J.settings.save({ wakeName: "", wakeWords: base.join(",") }); return "Wake name reset to the default."; }
      if (/\s/.test(t)) return "NOT SAVED: just one word, please.";
      var w = t.replace(/[^\p{L}]/gu, "");
      if (w.length !== t.length) return "NOT SAVED: letters only.";
      if (w.length < 4) return "NOT SAVED: at least 4 letters so it is not heard by mistake.";
      if (w.length > 20) return "NOT SAVED: 20 letters at most.";
      if (COMMON.test(w)) return "NOT SAVED: \"" + w + "\" is an everyday word and would wake by mistake.";
      var n = w[0].toUpperCase() + w.slice(1).toLowerCase(), l = n.toLowerCase();
      [l, "hey " + l, "ok " + l].forEach(function (x) { if (base.indexOf(x) < 0) base.push(x); });
      J.settings.save({ wakeName: n, wakeWords: base.join(",") });
      return "Wake name set to " + n + ". Say \"Hey " + n + "\" (turn on the wake-word switch if it is off).";
    }
    if (name === "whats_new")
      return "New: phone layout with a balanced top bar and a three-dot menu (chats, tools, terminal, orb, artifact, copy, clear); the orb is now a tool; the circuit-board face stays alive behind the chat; tools about_roamies, orb, set_wake_name and whats_new.";
    return "ERROR: unknown tool";
  }, { core: [], enabled: function () { return true; } });
})();
