/* Settings -> Tools: switch on screen control, test it, grant the extra phone permissions, vision model, WhatsApp country code, Telegram. */
(function () {
  "use strict";
  var J = window.J;
  function $(id) { return document.getElementById(id); }
  function t(k, v) { return J.t(k, v); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function mark(v) { return v ? '<span class="ok">' + esc(t("granted")) + '</span>' : '<span class="bad">' + esc(t("denied")) + '</span>'; }

  function tabTools(body) {
    var s = J.settings.get(), st = J.phone.status(), avail = J.screen.available(), on = J.screen.enabled();
    var state = !avail ? '<span class="bad">' + esc(t("tlScreenNA")) + '</span>' : on ? '<span class="ok">' + esc(t("tlScreenOn")) + '</span>' : '<span class="bad">' + esc(t("tlScreenOff")) + '</span>';
    body.innerHTML =
      '<div class="hint">' + t("tlHint") + '</div>' +
      '<div class="hint"><b>' + esc(t("tlScreen")) + '</b>: ' + state + '</div>' +
      '<label class="switch"><input type="checkbox" id="tlScr"' + (s.screen !== false ? " checked" : "") + '> ' + esc(t("tlScreenSwitch")) + '</label>' +
      '<div class="row"><button class="btn" id="tlA11y">' + esc(t("tlOpenA11y")) + '</button><button class="btn alt" id="tlApp">' + esc(t("tlAppInfo")) + '</button></div>' +
      '<div class="hint">' + t("tlA11yNote") + '</div>' +
      '<div class="row"><button class="btn alt" id="tlRead">' + esc(t("tlTestRead")) + '</button><button class="btn alt" id="tlLook">' + esc(t("tlTestLook")) + '</button></div>' +
      '<div class="row"><button class="btn" id="tlSelf">' + esc(t("tlSelf")) + '</button></div>' +
      '<pre class="res" id="tlRes" hidden></pre>' +
      '<div class="row"><label>' + esc(t("tlVision")) + '</label><div class="grow"><input id="tlVis" type="text" placeholder="' + esc(J.settings.active().model) + '" value="' + esc(s.visionModel || "") + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="hint">' + esc(t("tlVisionHint")) + '</div>' +
      '<div class="hint"><b>' + esc(t("tlPerms")) + '</b>: ' + esc(t("pCall")) + ' ' + mark(st.call) + ' · ' + esc(t("pSms")) + ' ' + mark(st.sms) + ' · ' + esc(t("pContacts")) + ' ' + mark(st.contacts) +
      ' · ' + esc(t("pLoc")) + ' ' + mark(st.location) + ' · ' + esc(t("pLog")) + ' ' + mark(st.calllog) + ' · ' + esc(t("pAns")) + ' ' + mark(st.answer) + ' · ' + esc(t("pSet")) + ' ' + mark(st.settings) + '</div>' +
      '<div class="row"><button class="btn" id="tlGrant">' + esc(t("grantBtn")) + '</button><button class="btn alt" id="tlWrite">' + esc(t("tlWrite")) + '</button><button class="btn alt" id="tlDnd">' + esc(t("tlDnd")) + '</button></div>' +
      '<div class="row"><label>' + esc(t("tlCountry")) + '</label><div class="grow"><input id="tlCc" type="text" inputmode="numeric" value="' + esc(s.countryCode || "91") + '"></div></div>' +
      '<div class="row"><label>' + esc(t("tlTgToken")) + '</label><div class="grow"><input id="tlTok" type="password" placeholder="' + esc(s.tgToken ? t("keySaved") : "123456:ABC…") + '" autocomplete="off"></div></div>' +
      '<div class="row"><label>' + esc(t("tlTgChat")) + '</label><div class="grow"><input id="tlChat" type="text" value="' + esc(s.tgChat || "") + '" autocapitalize="off" autocorrect="off"></div></div>' +
      '<div class="row"><button class="btn" id="tlSave">' + esc(t("save")) + '</button></div>';

    function save() {
      var patch = { screen: $("tlScr").checked, visionModel: $("tlVis").value.trim(), countryCode: ($("tlCc").value.replace(/\D/g, "") || "91"), tgChat: $("tlChat").value.trim() };
      var tk = $("tlTok").value.trim();
      if (tk) patch.tgToken = tk;
      J.settings.save(patch);
      $("tlTok").value = "";
    }
    function show(txt) { var r = $("tlRes"); r.hidden = false; r.textContent = txt; }
    $("tlScr").addEventListener("change", save);
    $("tlSave").addEventListener("click", function () { save(); J.ui.toast(t("saved")); tabTools(body); });
    $("tlA11y").addEventListener("click", function () { J.screen.openSettings(); });
    $("tlApp").addEventListener("click", function () { J.phone.run("phone_open_settings", { page: "this_app", immediate: true }); });
    $("tlRead").addEventListener("click", async function () { show(t("testing")); show(await J.screen.test()); });
    $("tlSelf").addEventListener("click", async function () {
      show(t("testing"));
      try { var report = await J.selftest.run(); show(report.text); } catch (e) { show("ERROR: " + (e.message || e)); }
    });
    $("tlLook").addEventListener("click", async function () { save(); show(t("testing")); show(await J.screen.lookAt("Describe this screen in one sentence.")); });
    $("tlGrant").addEventListener("click", async function () { save(); await J.phone.requestPermissions(); tabTools(body); });
    $("tlWrite").addEventListener("click", function () { J.phone.run("phone_open_settings", { page: "write_settings", immediate: true }); });
    $("tlDnd").addEventListener("click", function () { J.phone.run("phone_open_settings", { page: "dnd", immediate: true }); });
  }
  J.toolsUI = { tab: tabTools };
})();
