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
})();
