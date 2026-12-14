/* Layout: two ways to wear the same app.
 *   tv     the wide board (default): sensor-landscape, face in the middle, icons in the corners
 *   phone  portrait chat like the Claude app: top bar, side menu with chats, big message box with mic
 * The switch sets <html class="phoneui">, tells Android to rotate (setOrientation), and keeps the heavy face
 * animation off while the phone layout is on. The AI can switch it too (set_layout). */
(function () {
  "use strict";
  var J = window.J;
  var root = document.documentElement;
  var built = false;
  function $(id) { return document.getElementById(id); }
  function t(k, v) { return J.t(k, v); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function isPhone() { return root.classList.contains("phoneui"); }

  var ICON = {
    dots: '<svg viewBox="0 0 24 24"><circle cx="12" cy="5.5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="18.5" r="1.6"/></svg>',
    menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
    mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
    tv: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 20h8"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M11 18.5h2"/></svg>'
  };

  function build() {
    if (built) return;
    built = true;
    var d = document.createElement("div");
    d.id = "pui";
    d.hidden = true;
    d.innerHTML =
      '<header id="puiBar">' +
        '<button type="button" id="puiMore" aria-label="More">' + ICON.dots + '</button>' +
        '<div id="puiTitle"><b>StonicX</b><small id="puiModel"></small></div>' +
        '<button type="button" id="puiNew" aria-label="New chat">' + ICON.edit + '</button>' +
      '</header>' +
      '<div id="puiPop" hidden></div>' +
      '<div id="puiPopScrim" hidden></div>' +
      '<div id="puiIcons"></div>' +
      '<div id="puiScrim" hidden></div>' +
      '<aside id="puiDrawer" aria-label="Menu">' +
        '<div class="puiDHead"><b>StonicX</b><button type="button" id="puiClose" aria-label="Close menu">✕</button></div>' +
        '<button type="button" class="puiBig" id="puiNewBig">' + ICON.edit + '<span>' + esc(t("phNewChat")) + '</span></button>' +
        '<nav class="puiNav">' +
          '<button type="button" data-go="tools"><i>⚙</i><span>' + esc(t("navTools")) + '</span></button>' +
          '<button type="button" data-go="term"><i>&gt;_</i><span>' + esc(t("navTerm")) + '</span></button>' +
          '<button type="button" data-go="build"><i>&lt;/&gt;</i><span>' + esc(t("navBuild")) + '</span></button>' +
          '<button type="button" data-go="memory"><i>◈</i><span>' + esc(t("tabMemory")) + '</span></button>' +
          '<button type="button" data-go="brain"><i>✦</i><span>' + esc(t("navBrain")) + '</span></button>' +
          '<button type="button" data-go="home"><i>☰</i><span>' + esc(t("navSettings")) + '</span></button>' +
        '</nav>' +
        '<div class="puiSec">' + esc(t("phRecent")) + '</div>' +
        '<div id="puiChats" class="puiChats"></div>' +
        '<div class="puiFoot">' +
          '<button type="button" id="puiTheme"><span id="puiThemeLbl"></span></button>' +
          '<button type="button" id="puiTv">' + ICON.tv + '<span>' + esc(t("phTv")) + '</span></button>' +
        '</div>' +
      '</aside>';
    document.body.appendChild(d);

    // mic + stop live in the message box (hidden by CSS outside the phone layout)
    var form = $("chatForm"), send = $("chatSend");
    if (form && send && !$("chatMic")) {
      var mic = document.createElement("button");
      mic.type = "button"; mic.id = "chatMic"; mic.setAttribute("aria-label", "Speak"); mic.innerHTML = ICON.mic;
      form.insertBefore(mic, send);
      mic.addEventListener("click", function () { try { J.app.tapMic(); } catch (e) {} });
    }

    // the round icons of the home screen (brain, build, tools, hands, camera, screen share) live in one tidy row under the top bar
    (function () {
      var row = $("puiIcons"), svgOf = function (id, sel) { var e = sel ? document.querySelector(sel) : $(id), v = e && e.querySelector("svg"); return v ? v.outerHTML : ""; };
      [["brain", "Brain", svgOf(0, '[data-nav="brain"]')], ["build", "Build", svgOf(0, '[data-nav="build"]')], ["handsBtn", "Hands", svgOf("handsBtn")], ["toolsBtn", "Tools", svgOf("toolsBtn")], ["camBtn", "Live camera", svgOf("camBtn")], ["shareBtn", "Screen share", svgOf("shareBtn")]].forEach(function (q) {
        var b = document.createElement("button"); b.type = "button"; b.setAttribute("aria-label", q[1]); b.title = q[1]; b.innerHTML = q[2] || "<b>" + q[1][0] + "</b>"; row.appendChild(b);
        var src = $(q[0]);
        if (!src) { b.addEventListener("click", function () { J.ui.openPanel(q[0]); }); return; }
        b.addEventListener("click", function () { src.click(); });
        var mirror = function () { b.classList.toggle("on", src.classList.contains("on")); };
        mirror(); try { new MutationObserver(mirror).observe(src, { attributes: true, attributeFilter: ["class"] }); } catch (e) {}
      });
    })();
    // three-dot menu in the left corner: every action that used to crowd the top bar and the chat header
    (function () {
      var pop = $("puiPop"), scrim = $("puiPopScrim");
      function T(k, f) { var v = t(k); return v && v !== k ? v : f; }
      var rows = [
        ["act", "chats", "☰", T("phRecent", "Chats")],
        ["go", "tools", "⚒", T("navTools", "Tools")],
        ["go", "term", ">_", T("navTerm", "Terminal")],
        ["go", "build", "</>", T("navBuild", "Build")],
        ["go", "brain", "✦", T("navBrain", "Brain")],
        ["go", "memory", "◈", T("tabMemory", "Memory")],
        ["go", "home", "⚙", T("navSettings", "Settings")],
        ["sep"],
        ["act", "orb", "◉", "Floating orb"],
        ["act", "artifact", "▣", "Artifact preview"],
        ["act", "copy", "⧉", T("chatCopyTitle", "Copy last reply")],
        ["act", "clear", "⌫", T("chatClearTitle", "Clear chat")]
      ];
      pop.innerHTML = rows.map(function (r) {
        if (r[0] === "sep") return '<hr>';
        return '<button type="button" ' + (r[0] === "go" ? 'data-go="' : 'data-act="') + r[1] + '"><i>' + esc(r[2]) + "</i><span>" + esc(r[3]) + "</span>" + (r[1] === "orb" ? '<em id="puiOrbState"></em>' : "") + "</button>";
      }).join("");
      function closePop() { pop.hidden = true; scrim.hidden = true; }
      $("puiMore").addEventListener("click", function () {
        var open = pop.hidden;
        if (open) { var o = $("orbBtn"), st = $("puiOrbState"); if (st) st.textContent = o && o.classList.contains("on") ? "ON" : "OFF"; }
        pop.hidden = !open; scrim.hidden = !open;
      });
      scrim.addEventListener("click", closePop);
      Array.prototype.forEach.call(pop.querySelectorAll("button"), function (b) {
        b.addEventListener("click", function () {
          closePop();
          var act = b.getAttribute("data-act");
          if (!act) return;                                   // data-go rows are handled below
          if (act === "chats") return openDrawer();
          var map = { orb: "orbBtn", artifact: "chatArtifactBtn", copy: "chatCopy", clear: "chatClear" };
          var el = $(map[act]); if (el) el.click();
        });
      });
    })();
    $("puiScrim").addEventListener("click", closeDrawer);
    $("puiClose").addEventListener("click", closeDrawer);
    function newChat() {
      closeDrawer();
      if (J.app && J.app.interrupt) J.app.interrupt();
      J.chats.start().then(function () { if (J.chat) J.chat.render(); J.ui.toast(t("phChatSaved")); });
    }
    $("puiNew").addEventListener("click", newChat);
    $("puiNewBig").addEventListener("click", newChat);
    Array.prototype.forEach.call(document.querySelectorAll("#puiDrawer [data-go], #puiPop [data-go]"), function (b) {
      b.addEventListener("click", function () {
        var go = b.getAttribute("data-go");
        closeDrawer();
        if (go === "term") J.ui.openTerm(); else J.ui.openPanel(go);
      });
    });
    $("puiTheme").addEventListener("click", function () {
      var order = ["auto", "dark", "light"], cur = J.settings.get().phoneTheme || "auto";
      J.settings.save({ phoneTheme: order[(order.indexOf(cur) + 1) % 3] });
      applyTheme();
    });
    $("puiTv").addEventListener("click", function () { L.set("tv"); });
    J.on("settings", function () { updateModel(); });

    // the TV layout gets one small button to come back to the phone layout
    var b = document.createElement("button");
    b.id = "layoutBtn"; b.type = "button"; b.title = "Phone layout"; b.setAttribute("aria-label", "phone layout"); b.innerHTML = ICON.phone;
    b.addEventListener("click", function () { L.set("phone"); });
    document.body.appendChild(b);
  }

  function updateModel() {
    var m = $("puiModel");
    if (m) { try { m.textContent = (J.settings.active().model || "").replace(/^.*\//, ""); } catch (e) {} }
  }
  function applyTheme() {
    var th = (J.settings.get().phoneTheme || "auto");
    var light = th === "light" || (th === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
    root.classList.toggle("light", !!light && isPhone());
    var lbl = $("puiThemeLbl");
    if (lbl) lbl.textContent = t("phTheme") + ": " + t(th === "light" ? "phThemeLight" : th === "dark" ? "phThemeDark" : "phThemeAuto");
  }
  function openDrawer() {
    $("puiDrawer").classList.add("on"); $("puiScrim").hidden = false;
    refreshChats();
  }
  function closeDrawer() {
    var d = $("puiDrawer"); if (d) d.classList.remove("on");
    var s = $("puiScrim"); if (s) s.hidden = true;
  }
  async function refreshChats() {
    var box = $("puiChats");
    if (!box) return;
    var list = [];
    try { list = await J.chats.list(25); } catch (e) {}
    if (!list.length) { box.innerHTML = '<div class="puiNone">' + esc(t("phNoChats")) + "</div>"; return; }
    box.innerHTML = list.map(function (c, i) {
      return '<button type="button" class="puiChat" data-i="' + i + '"><span>' + esc(c.title) + "</span><small>" + esc(c.when) + "</small></button>";
    }).join("");
    Array.prototype.forEach.call(box.querySelectorAll(".puiChat"), function (b) {
      b.addEventListener("click", async function () {
        var c = list[+b.getAttribute("data-i")];
        closeDrawer();
        try { var n = await J.chats.open(c.path); J.ui.toast(t("phOpened", { n: n })); if (J.chat) J.chat.render(); }
        catch (e) { J.ui.toast(String(e.message || e)); }
      });
    });
  }
  function orient(phone) {
    var n = J.native();
    try { if (n && n.setOrientation) n.setOrientation(phone ? "portrait" : "landscape"); } catch (e) {}
  }

  var L = J.layout = {
    mode: function () { return isPhone() ? "phone" : "tv"; },
    apply: function (mode) {
      mode = mode || J.settings.get().layout || "tv";
      var phone = mode === "phone";
      build();
      root.classList.toggle("phoneui", phone);
      $("pui").hidden = !phone;
      applyTheme();
      orient(phone);
      updateModel();
      if (phone) {
        var fr = $("face"); if (fr) { try { fr.src = "about:blank"; } catch (e) {} }   // no hidden animation draining the battery
        $("chatPage").hidden = false;
        if (J.chat) J.chat.render();
      } else {
        $("chatPage").hidden = true;
        closeDrawer();
        try { J.ui.loadFace(J.settings.get().face); } catch (e) {}
      }
      J.emit("layout", mode);
    },
    set: function (mode) {
      mode = mode === "phone" ? "phone" : "tv";
      J.settings.save({ layout: mode });
      L.apply(mode);
      return mode;
    },
    toggle: function () { return L.set(isPhone() ? "tv" : "phone"); },
    openDrawer: openDrawer, closeDrawer: closeDrawer, refreshChats: refreshChats,
  };

  J.reg.add("layout", [
    { type: "function", function: { name: "set_layout",
      description: "Switch the app between the wide TV layout (landscape, face in the middle) and the phone layout (portrait chat like the Claude app). Use when the user says phone mode, portrait, vertical, seedha, TV mode, wide, landscape, tedha, or asks to change the screen layout.",
      parameters: { type: "object", properties: { mode: { type: "string", enum: ["tv", "phone", "toggle"], description: "tv, phone or toggle" } }, required: ["mode"] } } },
  ], async function (name, a) {
    var m = a.mode === "toggle" ? L.toggle() : L.set(a.mode);
    return "OK: layout is now " + (m === "phone" ? "PHONE (portrait chat)" : "TV (wide)") + ". The screen rotates by itself.";
  }, { core: [], enabled: function () { return true; } });
})();
