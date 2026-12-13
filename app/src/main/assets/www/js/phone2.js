/* More phone tools. They are native actions handled by Extras.kt (phone.js sends any phone_<action> to the phone).
 * Only the first seven phone tools stay in every request; these are found with find_tool. */
(function () {
  "use strict";
  var J = window.J;
  function prop(type, desc, extra) {
    var o = { type: type, description: desc };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: "phone_" + name, description: desc,
      parameters: { type: "object", properties: props || {}, required: req || [] } } };
  }
  var IMM = prop("boolean", "true if you will work on the opened screen right away with the screen tools; otherwise it opens after you finish speaking");
  var S = function (d) { return prop("string", d); };

  J.phone.TOOLS.push(
    fn("battery", "Battery level and whether the phone is charging."),
    fn("storage", "Free and total storage of the phone."),
    fn("brightness", "Read or set the screen brightness (0-100) or switch auto brightness on or off. Needs the 'modify system settings' permission once.",
      { level: prop("integer", "0-100; omit to just read"), auto: prop("boolean", "Auto brightness on/off") }),
    fn("ringer", "Read or set the ringer mode: normal, vibrate or silent. Silent and vibrate need Do-not-disturb access once.",
      { mode: prop("string", "normal, vibrate, silent or get", { enum: ["normal", "vibrate", "silent", "get"] }) }, ["mode"]),
    fn("open_settings", "Open a settings page: wifi, bluetooth, hotspot, battery, location, display, sound, accessibility, apps, storage, airplane, date, nfc, notifications, write_settings, dnd, this_app or settings.",
      { page: S("The settings page"), immediate: IMM }, ["page"]),
    fn("clipboard", "Read the clipboard text or put text on it.",
      { action: prop("string", "read or write", { enum: ["read", "write"] }), text: S("Text for write") }, ["action"]),
    fn("open_url", "Open a web link in the phone's browser.", { url: S("The link"), immediate: IMM }, ["url"]),
    fn("web_search", "Open a Google search in the browser for the user to look at. To get the answer yourself use search_web instead.", { query: S("Search text"), immediate: IMM }, ["query"]),
    fn("compose_email", "Open an email draft with recipient, subject and text filled in; the user presses send.",
      { to: S("Email address"), subject: S("Subject"), body: S("Message text") }, ["body"]),
    fn("share_text", "Open the phone's share sheet with some text (to send it to anyone through any app).", { text: S("Text to share") }, ["text"]),
    fn("calendar_event", "Open a calendar event with title and time filled in; the user presses save.",
      { title: S("Event title"), start: S("Start as local ISO time, e.g. 2026-11-13T15:30"), duration_minutes: prop("integer", "Default 60"),
        location: S("Optional place"), description: S("Optional notes") }, ["title", "start"]),
    fn("map", "Show a place on the map or start navigation to it.",
      { query: S("Place name or address"), action: prop("string", "show (default) or navigate", { enum: ["show", "navigate"] }), immediate: IMM }, ["query"]),
    fn("location", "The phone's current location (coordinates and address). Use it for 'near me' questions, then pass the coordinates to get_weather or search_web."),
    fn("media", "Control the music or video player that is playing: play_pause, play, pause, next, previous or stop.",
      { action: prop("string", "play_pause, play, pause, next, previous or stop", { enum: ["play_pause", "play", "pause", "next", "previous", "stop"] }) }, ["action"]),
    fn("youtube", "Open YouTube, with search results for a query.", { query: S("What to search for"), immediate: IMM }),
    fn("whatsapp", "Open a WhatsApp chat with a contact or number with the message typed in but NOT sent; the user presses send, or you tap Send with the screen tools.",
      { to: S("Contact name or number"), message: S("Message text"), immediate: IMM }, ["to"]),
    fn("find_contact", "Look up a contact's phone number by name.", { name: S("Contact name") }, ["name"]),
    fn("save_contact", "Open a new-contact form with name and number filled in; the user presses save.", { name: S("Name"), number: S("Phone number") }, ["name", "number"]),
    fn("call_log", "Recent calls: incoming, outgoing, missed.", { limit: prop("integer", "How many, default 8") }),
    fn("call_control", "Answer the ringing call or end the current call.", { action: prop("string", "answer or end", { enum: ["answer", "end"] }) }, ["action"]),
    fn("list_apps", "List installed apps, optionally filtered by a name.", { query: S("Optional filter") }),
    fn("uninstall_app", "Open the uninstall confirmation of an app; the user confirms.", { name: S("App name") }, ["name"]),
    fn("install_app", "Open the Play Store search for an app.", { name: S("App name") }, ["name"]),
    fn("show_alarms", "Open the list of alarms."),
    fn("cancel_alarm", "Cancel the next alarm, or the alarm with a given label.", { label: S("Alarm label, optional") }),
    fn("camera", "Open the camera app."),
    fn("read_sms", "Read the latest SMS messages on the phone. Needs the SMS read permission once.",
      { limit: prop("integer", "How many, default 8, max 40"), sent: prop("boolean", "true to read sent messages instead of the inbox") }),
    fn("calendar_read", "Read the phone calendar's upcoming events.",
      { days: prop("integer", "How many days ahead, default 7") }),
    fn("device_info", "Phone model, Android version, RAM, storage, battery and screen size."),
    fn("network", "Current connection type (WiFi/mobile), WiFi network name and IP address."),
    fn("vibrate", "Vibrate the phone once.", { ms: prop("integer", "Duration in milliseconds, default 250") }),
    fn("app_info", "Open the Android App info page of an installed app (permissions, storage, force stop).", { name: S("App name") }, ["name"]),
    fn("battery_opt", "Open the battery optimization settings, so the user can let StonicX run in the background."),
    fn("notification_settings", "Open the notification-access screen, so StonicX can read notifications.")
  );
})();
