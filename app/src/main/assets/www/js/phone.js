/* Phone actions: the tools the model can call to control the real phone.
 * The work itself is in MainActivity.kt (permissions, contacts, intents). This file is the model-facing side. */
(function () {
  "use strict";
  var J = window.J;
  var seq = 0, waiters = {}, deferred = [], epoch = 0;
  var DAY = { sun: 1, mon: 2, tue: 3, wed: 4, thu: 5, fri: 6, sat: 7 };   // java.util.Calendar numbering

  function prop(type, desc, extra) {
    var o = { type: type, description: desc };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc,
      parameters: { type: "object", properties: props, required: req } } };
  }

  var TOOLS = [
    fn("phone_call", "Phone call to a contact or a number. The call starts automatically right after you finish speaking, so just say you are calling. " +
      "If it returns that no contact matches, retry with another spelling (Latin or Devanagari letters, nickname, e.g. Mummy / Mom / मम्मी) before giving up.",
      { name: prop("string", "Contact name as the user said it, or a phone number") }, ["name"]),
    fn("phone_send_sms", "Send a text message (SMS). The user is shown the message on screen to confirm. Ask first if the recipient or the text is unclear.",
      { to: prop("string", "Contact name or phone number"), message: prop("string", "The exact text to send") }, ["to", "message"]),
    fn("phone_set_alarm", "Set an alarm on the phone's clock app.",
      { hour: prop("integer", "Hour, 0-23"), minute: prop("integer", "Minute, 0-59"),
        label: prop("string", "Optional alarm label"),
        days: prop("array", "Optional repeat days; omit for a one-time alarm", { items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] } }) },
      ["hour", "minute"]),
    fn("phone_set_timer", "Start a countdown timer.",
      { minutes: prop("integer", "Minutes"), seconds: prop("integer", "Extra seconds"), label: prop("string", "Optional label") }, []),
    fn("phone_torch", "Turn the phone's flashlight (torch) on, off or toggle it.",
      { state: prop("string", "on, off or toggle", { enum: ["on", "off", "toggle"] }) }, ["state"]),
    fn("phone_open_app", "Open an installed app. The app opens right after you finish speaking.",
      { name: prop("string", "The app's name as installed, usually in Latin letters, e.g. YouTube, WhatsApp, Camera"),
        immediate: prop("boolean", "true when you will work on the app's screen right away with the screen tools: it then opens at once instead of after you finish speaking") }, ["name"]),
    fn("phone_volume", "Read or change the phone volume.",
      { action: prop("string", "set (needs level), up, down, mute, unmute or get", { enum: ["set", "up", "down", "mute", "unmute", "get"] }),
        level: prop("integer", "0-100, for action set"),
        steps: prop("integer", "How many notches for up/down, default 2"),
        stream: prop("string", "media (default), ring or alarm", { enum: ["media", "ring", "alarm"] }) },
      ["action"]),
  ];

  function prep(act, a) {
    var o = {}, k;
    for (k in a) o[k] = a[k];
    if (act === "send_sms" && J.settings.get().confirmSms !== false) {
      o._confirm = { title: J.t("smsTitle"), to: J.t("smsTo"), send: J.t("smsSend"), cancel: J.t("smsCancel") };
    }
    if (act === "set_alarm" && Array.isArray(a.days)) {
      o.days = a.days.map(function (d) { return DAY[String(d).toLowerCase().slice(0, 3)]; }).filter(Boolean);
    }
    if (act === "set_timer") {
      o.seconds = (parseInt(a.minutes, 10) || 0) * 60 + (parseInt(a.seconds, 10) || 0);
      delete o.minutes;
    }
    if (act === "calendar_event") {
      var b = Date.parse(a.start);
      if (isNaN(b)) b = Date.now() + 3600000;
      o.begin = b;
      o.end = b + (parseInt(a.duration_minutes, 10) || 60) * 60000;
    }
    if (act === "whatsapp") o.cc = J.settings.get().countryCode || "91";
    delete o.immediate;
    return o;
  }

  function call(act, payload, timeoutMs) {
    var n = J.native();
    if (!n || !n.phoneAction) return Promise.resolve({ ok: false, message: "Phone actions only work inside the Android app (this build may be too old)." });
    return new Promise(function (resolve) {
      var id = "ph" + (++seq) + "_" + Date.now();
      var to = setTimeout(function () { delete waiters[id]; resolve({ ok: false, message: "The phone did not answer in time." }); }, timeoutMs || 120000);
      waiters[id] = function (r) { clearTimeout(to); r.id = id; resolve(r); };
      try {
        if (act === "__perms") n.phoneRequestPermissions(id);
        else n.phoneAction(id, act, JSON.stringify(payload || {}));
      } catch (e) { clearTimeout(to); delete waiters[id]; resolve({ ok: false, message: String(e && e.message || e) }); }
    });
  }

  var P = J.phone = {
    TOOLS: TOOLS,
    enabled: function () { var n = J.native(); return !!(n && n.phoneAction) && J.settings.get().phone !== false; },
    status: function () {
      var n = J.native();
      if (!n || !n.phoneStatus) return {};
      try { return JSON.parse(n.phoneStatus()); } catch (e) { return {}; }
    },
    requestPermissions: function () {
      return call("__perms", null, 180000).then(function () { return P.status(); });
    },
    // run one tool call from the model; always resolves with a string for the model
    run: async function (tool, args) {
      var act = String(tool).replace(/^phone_/, "");
      var r = await call(act, prep(act, args || {}));
      if (r.ok && r.defer) {
        // "immediate": the model will use the screen tools on what opens, so it must open now, not after speaking
        if (args && args.immediate) { try { J.native().phoneCommit(r.id); } catch (e) {} }
        else deferred.push(r.id);
      }
      var out = (r.ok ? "OK: " : "ERROR: ") + r.message;
      J.emit("phone", out);
      return out;
    },
    // calls and app launches wait until StonicX has finished speaking, so the voice is not cut off
    flush: async function () {
      if (!deferred.length) return;
      var ids = deferred.splice(0), my = epoch, t0 = Date.now();
      while (J.speech.speaking() && Date.now() - t0 < 25000) await J.sleep(150);
      await J.sleep(250);
      if (my !== epoch) return;
      var n = J.native();
      ids.forEach(function (id) { try { n.phoneCommit(id); } catch (e) {} });
    },
    // the user interrupted: drop anything still waiting to launch
    cancel: function () {
      epoch++; deferred = [];
      var n = J.native();
      if (n && n.phoneCancel) { try { n.phoneCancel(); } catch (e) {} }
    },
  };

  // the Android side answers here (speech.js created window.__native)
  window.__native = window.__native || {};
  window.__native.onPhoneResult = function (id, json) {
    var w = waiters[id];
    if (!w) return;
    delete waiters[id];
    var r; try { r = JSON.parse(json); } catch (e) { r = { ok: false, message: "unreadable reply from the phone" }; }
    w(r);
  };
})();
