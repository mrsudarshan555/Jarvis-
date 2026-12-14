/* UI: corner controls, captions, settings panel (face / brain / voice / language / phone / memory / log), model picker. */
(function () {
  "use strict";
  var J = window.J;
  function $(id) { return document.getElementById(id); }
  function t(k, v) { return J.t(k, v); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  var capT = null, toastT = null, tab = "home", modelCache = null;
  var handsReady = false, handsQueue = [];
  var bodyState = "idle";

  function stateLabel(s) {
    return s === "listening" ? "LISTENING" : s === "thinking" ? "THINKING" : s === "speaking" ? "SPEAKING" : "READY";
  }
  function applyBody() {
    document.body.className = (bodyState || "idle");
  }

  function flushHands() {
    var fr = $("handsFrame");
    if (!handsReady || !fr || !fr.contentWindow) return;
    while (handsQueue.length) {
      try { fr.contentWindow.postMessage({ type: "jarvis-cmd", cmd: handsQueue.shift() }, "*"); }
      catch (e) { break; }
    }
  }
  window.addEventListener("message", function (e) {
    if (e.data && e.data.type === "jarvis-hands-ready") { handsReady = true; flushHands(); }
  });

  var UI = J.ui = {
    caption: function (text, ms) {
      var c = $("caption"), v = $("storyText");
      clearTimeout(capT);
      if (!text) {
        c.classList.remove("on");
        if (v) { v.textContent = t("storyTapHint"); v.classList.add("placeholder"); }
        return;
      }
      c.textContent = text; c.classList.add("on");
      if (v) { v.textContent = text; v.classList.remove("placeholder"); }
      if (ms) capT = setTimeout(function () { c.classList.remove("on"); }, ms);
    },
    toast: function (text) {
      var el = $("toast"); el.textContent = text; el.classList.add("on");
      clearTimeout(toastT); toastT = setTimeout(function () { el.classList.remove("on"); }, 2200);
    },
    loadFace: function (id) {
      if (document.documentElement.classList.contains("phoneui")) return;   // phone layout: no animation running behind the chat
      if (!window.JBus.FACES.some(function (f) { return f.id === id; })) id = "board";
      var s = J.settings.get();
      var q = [];
      if (s.lite) q.push("lq=1");
      if (s.faceFps) q.push("fps=1");
      // the face reads this from the shared origin, before its own core.js runs
      try { localStorage.setItem("av_sound", s.faceSound === false ? "0" : "1"); } catch (e) {}
      $("face").src = "viz/faces/" + id + "/index.html" + (q.length ? "?" + q.join("&") : "");
      $("stage").classList.toggle("lite", !!s.lite);
      $("stage").classList.toggle("face-large", s.faceSize === "large");
      $("stage").classList.toggle("face-small", s.faceSize === "small");
    },
    init: function () {
      J.applyLang();
      bodyState = window.JBus.state || "idle";
      applyBody();
      J.on("state", function (s) { bodyState = s || "idle"; applyBody(); });

      $("storyTap").addEventListener("click", function () {
        if (J.live && J.live.wanted()) { J.live.tap(); return; }
        J.app.tapMic();
      });
      $("storyTap").addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.click(); }
      });
      $("gear").addEventListener("click", function () { UI.openPanel("home"); });
      var tb = $("termBtn");
      if (tb) tb.addEventListener("click", function () { UI.openTerm(); });
      var tlb = $("toolsBtn");
      if (tlb) tlb.addEventListener("click", function () { UI.openPanel("tools"); });
      Array.prototype.forEach.call(document.querySelectorAll("[data-nav]"), function (b) {
        b.addEventListener("click", function () {
          var what = b.getAttribute("data-nav");
          if (what === "chat") { if (J.chat) J.chat.open(); return; }
          if (what === "settings") what = "home";
          UI.openPanel(what);
        });
      });
      $("handsBtn").addEventListener("click", function () { UI.openHands(); });
      $("handsClose").addEventListener("click", function () { UI.closeHands(); });
      $("handsTouch").addEventListener("click", function () { UI.startTouch(); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("handsOv").hidden) UI.closeHands(); });
      $("pclose").addEventListener("click", function () { $("panel").hidden = true; });
      $("termClose").addEventListener("click", function () { UI.closeTerm(); });
      $("kbBtn").addEventListener("click", function () {
        var tb = $("typebar"); tb.hidden = !tb.hidden;
        $("kbBtn").hidden = !tb.hidden;
        if (!tb.hidden) $("typeIn").focus();
      });
      if (J.attach) J.attach.init();
      if (J.chat) J.chat.init();
      $("typebar").addEventListener("submit", function (e) {
        e.preventDefault();
        var v = $("typeIn").value.trim();
        if (!v && !(J.attach && J.attach.count())) return;
        $("typeIn").value = "";
        if (J.attach) J.attach.closeMenu();
        J.app.handleText(v);
      });
      $("typeIn").addEventListener("blur", function () {
        setTimeout(function () {
          if (document.activeElement && document.activeElement.id === "typeGo") return;
          if (J.attach && (J.attach.busy() || J.attach.count() || document.activeElement === document.getElementById("attachBtn") || !document.getElementById("attachMenu").hidden)) return;
          $("typebar").hidden = true; $("kbBtn").hidden = false;
        }, 200);
      });
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
        b.addEventListener("click", function () { tab = b.getAttribute("data-tab"); UI.renderTab(); });
      });

      // swipe the face = next/previous face; double tap = the board's fly-through
      var last = 0, px = 0, py = 0;
      var hit = $("hit");
      hit.addEventListener("pointerdown", function (e) { px = e.clientX; py = e.clientY; });
      hit.addEventListener("pointerup", function (e) {
        var dx = e.clientX - px, dy = e.clientY - py;
        if (Math.abs(dx) > 60 && Math.abs(dy) < 60) {
          var F = window.JBus.FACES, cur = J.settings.get().face, i = 0;
          F.forEach(function (f, k) { if (f.id === cur) i = k; });
          var next = F[(i + (dx < 0 ? 1 : F.length - 1)) % F.length];
          J.settings.save({ face: next.id });
          UI.loadFace(next.id);
          UI.toast(next.title);
          last = 0;
          return;
        }
        var n = Date.now();
        if (n - last < 320) {
          last = 0;
          document.body.classList.remove("fly");
          void document.body.offsetWidth;
          document.body.classList.add("fly");
          setTimeout(function () { document.body.classList.remove("fly"); }, 1700);
          try {
            var w = $("face").contentWindow;
            w.dispatchEvent(new w.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
          } catch (err) {}
        } else last = n;
      });
    },

    openPanel: function (name) {
      if (name === "code") name = "build";
      if (name === "settings") name = "home";
      if (name === "term") { UI.openTerm(); return; }
      if (name) tab = name;
      UI.closeTerm();
      $("panel").hidden = false; UI.renderTab();
    },
    openTab: function (name) {
      if (J.chat && J.chat.isOpen) { try { if (J.chat.isOpen()) J.chat.close(); } catch (e) {} }
      UI.openPanel(name || "home");
    },
    openTerm: function () {
      if (J.chat && J.chat.isOpen) { try { if (J.chat.isOpen()) J.chat.close(); } catch (e) {} }
      $("panel").hidden = true;
      $("termPage").hidden = false;
      $("termSub").textContent = "native shell · Termux when granted";
      if (J.termUI) J.termUI.tab($("termBody"));
    },
    closeTerm: function () { $("termPage").hidden = true; },
    overlayToggle: function () {
      var n = J.native();
      if (!n || !n.overlayStart || !n.overlayStatus) { UI.toast("Floating orb is not available in this build."); return; }
      var st = {};
      try { st = JSON.parse(n.overlayStatus() || "{}"); } catch (e) {}
      if (!st.permission) {
        try { n.overlayOpenSettings(); } catch (e) {}
        UI.toast("Allow StonicX to draw over other apps, then tap Floating orb again.");
        return;
      }
      if (st.running) { n.overlayStop(); UI.toast("Floating orb hidden"); }
      else { n.overlayStart(); UI.toast("Floating orb shown. Drag it to an edge; resize from the corner."); }
    },
    openHands: function () {
      var ov = $("handsOv"), fr = $("handsFrame");
      ov.hidden = false;
      var src = fr.getAttribute("src");
      if (!src || src === "about:blank") { handsReady = false; fr.src = "hands/stage.html"; }
    },
    closeHands: function () {
      $("handsOv").hidden = true;
      $("handsFrame").src = "about:blank";
      handsReady = false; handsQueue = [];
    },
    // whole-phone hand control: floating camera + cursor over any app
    startTouch: function () {
      var n = J.native();
      if (!n || !n.handsControlStatus) { UI.toast(t("handsTouchNo")); return; }
      var st = {};
      try { st = JSON.parse(n.handsControlStatus() || "{}"); } catch (e) {}
      if (!st.accessibility) {
        UI.toast(t("handsNeedA11y"));
        try { n.openAccessibilitySettings(); } catch (e) {}
        return;
      }
      if (st.running) { UI.toast(t("handsRunning")); return; }
      if (st.camera === false) { UI.toast(t("handsNeedCam")); return; }
      UI.closeHands();
      UI.toast(t("handsTouchOn"));
      setTimeout(function () { try { n.handsControlStart(); } catch (e) {} }, 450);
    },
    // the AI (and tests) can put a note, picture or the ring on the board
    handsCmd: function (cmd) {
      if (!cmd || !cmd.a) return;
      UI.openHands();
      handsQueue.push(cmd);
      flushHands();
    },

    renderTab: function () {
      var tabs = $("tabs");
      if (tabs) tabs.hidden = tab === "home";
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-tab") === tab);
      });
      Array.prototype.forEach.call(document.querySelectorAll("#appNav [data-nav]"), function (b) {
        var what = b.getAttribute("data-nav");
        b.classList.toggle("on", what === tab || (what === "settings" && ["home", "voice", "lang", "phone", "memory", "log", "face"].indexOf(tab) >= 0));
      });
      var pt = $("ptitle");
      if (pt) pt.textContent = t({ home: "settings", brain: "navBrain", build: "navBuild", tools: "navTools" }[tab] || "settings");
      var body = $("pbody"); body.scrollTop = 0;
      var views = { home: tabHome, face: tabFace, brain: tabBrain, voice: tabVoice, lang: tabLang, phone: tabPhone,
        build: function (b) { J.codeUI.tab(b); }, code: function (b) { J.codeUI.tab(b); },
        tools: function (b) { J.toolsUI.tab(b); },
        memory: tabMemory, log: tabLog };
      (views[tab] || tabHome)(body);
    },
  };

  /* ------------------------------ settings home ------------------------------ */
  function tabHome(body) {
    var s = J.settings.get(), a = J.settings.active();
    var face = (window.JBus.FACES || []).filter(function (f) { return f.id === s.face; })[0];
    var groups = [
      { title: t("setGroupAi"), cards: [
        ["brain", t("navBrain"), t("setBrainDesc")],
        ["build", t("navBuild"), t("setBuildDesc")],
        ["skills", t("setSkills"), t("setSkillsDesc")],
        ["tools", t("navTools"), t("setToolsDesc")]
      ] },
      { title: t("setGroupAssist"), cards: [
        ["voice", t("tabVoice"), t("setVoiceDesc")],
        ["lang", t("tabLang"), t("setLangDesc")],
        ["phone", t("tabPhone"), t("setPhoneDesc")],
        ["memory", t("tabMemory"), t("setMemoryDesc")]
      ] },
      { title: t("setGroupSystem"), cards: [
        ["layout", t("setLayout"), J.layout && J.layout.mode() === "phone" ? t("setLayoutPhone") : t("setLayoutTv")],
        ["files", t("setFiles"), J.fs && J.fs.allFiles().granted ? t("setFilesOn") : t("setFilesOff")],
        ["overlay", t("setOverlay"), t("setOverlayDesc")],
        ["face", t("tabFace"), t("setFaceDesc")],
        ["log", t("tabLog"), t("setLogDesc")]
      ] }
    ];
    var html = groups.map(function (g) {
      return '<section class="setSection"><h3>' + esc(g.title) + '</h3><div class="setGrid">' +
        g.cards.map(function (c) {
          return '<button type="button" class="setCard" data-card="' + c[0] + '">' +
            '<span class="setGlyph">' + esc(c[1].slice(0, 2).toUpperCase()) + '</span>' +
            '<span class="setText"><b>' + esc(c[1]) + '</b><small>' + esc(c[2]) + '</small></span>' +
            '<span class="setChev">›</span></button>';
        }).join("") + '</div></section>';
    }).join("");
    body.innerHTML =
      '<div class="setHero"><div><b>STONICX SETTINGS</b><small>' + esc(t("setHomeHint")) + '</small></div>' +
      '<span class="setBadge">HOME</span></div>' +
      '<div class="setStatus"><span>Brain: ' + esc((a.provider || "custom") + " · " + (a.model || "—")) + '</span>' +
      '<span>Face: ' + esc(face ? face.title : "Board") + '</span>' +
      '<span id="setSkillCount">Skills: …</span></div>' +
      '<section class="setSection"><h3>Try me out</h3>' +
      '<div class="hint">Talk hands-free · see and circle the screen · control Chrome/YouTube/apps · weather cards · Filmora edits and colour grading · files and commands · background agents.</div>' +
      '<div class="tryRow">' +
      '<button class="btn" type="button" data-demo="voice">Say hello</button>' +
      '<button class="btn alt" type="button" data-demo="screen">Check screen control</button>' +
      '<button class="btn alt" type="button" data-demo="draw">Draw &amp; explain</button>' +
      '<button class="btn alt" type="button" data-demo="weather">Show Miami weather</button>' +
      '<button class="btn alt" type="button" data-demo="filmora">Open Filmora</button>' +
      '<button class="btn alt" type="button" data-demo="agents">Choose an AI agent</button>' +
      '<button class="btn alt" type="button" data-demo="skip">Skip for now</button>' +
      '</div><div class="hint">Skip for now leaves cloud setup aside; add a key anytime in Brain.</div></section>' + html;
    fetch("skills/imported/manifest.json").then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      var el = document.getElementById("setSkillCount");
      if (el) el.textContent = "Skills: " + list.length;
    }).catch(function () {});
    Array.prototype.forEach.call(body.querySelectorAll("[data-demo]"), function (b) {
      b.addEventListener("click", function () {
        var what = b.getAttribute("data-demo");
        if (what === "voice") { try { J.speech.speak("Hello, I am StonicX. I can talk, see the screen, and get things done on your phone."); UI.toast("Speaking a test line."); } catch (e) { UI.toast("Voice is not ready: " + ((e && e.message) || e)); } return; }
        if (what === "screen") {
          var on = !!(J.screen && J.screen.enabled && J.screen.enabled());
          if (on) UI.toast("Screen control is on. Ask me: circle it and tell me what this is.");
          else { UI.toast("Screen control is off. Opening Android Accessibility settings."); try { J.screen.openSettings(); } catch (e) {} }
          return;
        }
        if (what === "draw") {
          if (window.AndroidBridge && AndroidBridge.startDraw) { AndroidBridge.startDraw(); UI.toast("Arrow/Circle se mark karo, phir Explain dabao."); }
          else UI.toast("Drawing needs the Android app build.");
          return;
        }
        if (what === "weather") { UI.toast("Fetching Miami weather…"); Promise.resolve(J.reg.run("weather_visual", { place: "Miami, Florida" })).catch(function (e) { UI.toast(String((e && e.message) || e).slice(0, 140)); }); return; }
        if (what === "filmora") { J.phone.run("phone_open_app", { name: "Filmora", immediate: true }).then(function () { UI.toast("Filmora opened. Ask me to edit or colour-grade a clip."); }).catch(function (e) { UI.toast("Filmora did not open: " + String((e && e.message) || e).slice(0, 120)); }); return; }
        if (what === "agents") { UI.openPanel("face"); return; }
        if (what === "skip") { J.settings.save({ setupSkipped: true }); document.getElementById("panel").hidden = true; UI.toast("Skipped for now. Add a Brain key whenever you want."); }
      });
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-card]"), function (b) {
      b.addEventListener("click", function () {
        var card = b.getAttribute("data-card");
        if (card === "overlay") { UI.overlayToggle(); return; }
        if (card === "layout") { document.getElementById("panel").hidden = true; J.layout.toggle(); return; }
        if (card === "files") {
          if (J.fs && J.fs.allFiles(true).granted) UI.toast(t("setFilesOn")); else if (J.fs) J.fs.requestAccess();
          return;
        }
        if (card === "skills") {
          UI.openPanel("build");
          setTimeout(function () {
            var el = document.getElementById("cdImportSkills");
            if (el) { el.scrollIntoView({ block: "center" }); el.focus(); }
          }, 350);
          return;
        }
        UI.openPanel(card);
      });
    });
  }

  /* ------------------------------ face tab ------------------------------ */
  function tabFace(body) {
    var s = J.settings.get(), cur = s.face;
    body.innerHTML = '<div class="hint">' + t("faceHint") + '</div>' +
      '<div class="hint">Your AI crew: the Brain stays the same, only the agent’s look and voice change. JARVIS Globe is the 3D model option.</div>' +
      '<div class="row"><label>Character size</label><div class="grow"><select id="fSize">' +
        [["fit", "Fit the screen"], ["large", "Large (zoomed)"], ["small", "Small"]].map(function (o) {
          return '<option value="' + o[0] + '"' + (s.faceSize === o[0] ? " selected" : "") + ">" + esc(o[1]) + "</option>";
        }).join("") + '</select></div></div><div class="faces"></div>';
    var g = body.querySelector(".faces");
    window.JBus.FACES.forEach(function (f) {
      var d = document.createElement("div");
      var initials = f.title.split(/\s+/).map(function (w) { return w.charAt(0); }).slice(0, 2).join("").toUpperCase();
      d.className = "fcard" + (f.id === cur ? " on" : "");
      d.innerHTML = '<div class="fthumb"><span>' + esc(initials) + '</span><img alt="" src="thumbs/' + f.id + '.jpg" onerror="this.remove()"></div>' +
        '<div class="ft">' + esc(f.title) + '</div><div class="fd">' + esc(f.tagline) + '</div>' +
        (f.id === "board" ? '<span class="tag">' + esc(t("defaultTag")) + '</span>' : "");
      d.addEventListener("click", function () {
        J.settings.save({ face: f.id });
        UI.loadFace(f.id);
        UI.toast(f.title);
        tabFace(body);
      });
      g.appendChild(d);
    });
    $("fSize").addEventListener("change", function () {
      J.settings.save({ faceSize: $("fSize").value });
      UI.loadFace(J.settings.get().face);
      UI.toast("Character size saved");
    });
  }

  /* ------------------------------ brain tab ------------------------------ */
  function tabBrain(body) {
    var s = J.settings.get(), a = J.settings.active(), P = J.settings.PRESETS;
    var opts = Object.keys(P).map(function (k) {
      var label = k === "custom" ? t("customProvider") : P[k].label;
      return '<option value="' + k + '"' + (k === s.provider ? " selected" : "") + ">" + esc(label) + "</option>";
    }).join("");
    var keyNote = a.key ? '<span class="ok">' + esc(t("keySaved")) + ' …' + esc(a.key.slice(-4)) + '</span>' : '<span class="bad">' + esc(t("keyMissing")) + '</span>';
    body.innerHTML =
      '<div class="hint">' + esc(t("brainOneKey")) + '</div>' +
      '<div class="row"><label>' + esc(t("provider")) + '</label><div class="grow"><select id="bProv">' + opts + '</select></div></div>' +
      '<div class="row"><label>' + esc(t("baseUrl")) + '</label><div class="grow"><input id="bBase" type="text" value="' + esc(a.base) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="row"><label>' + esc(t("apiKey")) + '</label><div class="grow"><input id="bKey" type="password" placeholder="' + esc(t("keyPh")) + '" autocomplete="off"></div></div>' +
      '<div class="hint">' + keyNote + '. ' + esc(t("keyNote")) + '</div>' +
      '<div class="row"><label>' + esc(t("model")) + '</label><div class="grow"><input id="bModel" type="text" value="' + esc(a.model) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div><button class="btn" id="bPick">' + esc(t("pickModel")) + '</button></div>' +
      '<div class="hint">' + t("modelHint") + '</div>' +
      '<div class="row"><label>' + esc(t("temperature")) + '</label><div class="grow"><input id="bTemp" type="number" min="0" max="2" step="0.1" value="' + esc(s.temperature) + '"></div></div>' +
      '<div class="row"><button class="btn" id="bSave">' + esc(t("save")) + '</button><button class="btn alt" id="bTest">' + esc(t("test")) + '</button><button class="btn alt" id="bSkip">Skip for now</button></div>' +
      '<pre class="res" id="bRes" hidden></pre>';
    $("bProv").addEventListener("change", function () { J.settings.save({ provider: $("bProv").value, providerPicked: true }); tabBrain(body); });
    function save() {
      var patch = { base: $("bBase").value.trim(), model: $("bModel").value.trim() };
      var k = J.settings.cleanKey($("bKey").value);
      if (k) patch.key = k;
      J.settings.saveProvider(patch);
      J.settings.save({ temperature: parseFloat($("bTemp").value) || 0.7 });
      $("bKey").value = "";
      UI.toast(t("saved"));
    }
    $("bSave").addEventListener("click", function () { save(); tabBrain(body); });
    $("bSkip").addEventListener("click", function () {
      J.settings.save({ setupSkipped: true });
      document.getElementById("panel").hidden = true;
      UI.toast("Skipped for now. Add a Brain key whenever you want.");
    });
    $("bTest").addEventListener("click", async function () {
      save();
      var r = $("bRes"); r.hidden = false; r.textContent = t("testing");
      try { r.textContent = "✓ " + await J.brain.test(); }
      catch (e) { r.textContent = "✗ " + (e.message || e) + (e.detail ? "\n" + e.detail : ""); }
    });
    $("bPick").addEventListener("click", function () { save(); openPicker(function (id) { $("bModel").value = id; save(); tabBrain(body); }); });
  }

  /* ------------------------------ model picker ------------------------------ */
  function openPicker(onPick) {
    var el = $("picker"); el.hidden = false;
    var list = $("pklist"), q = $("pkq"), fr = $("pkFree"), tl = $("pkTools");
    $("pkclose").onclick = function () { el.hidden = true; };
    list.innerHTML = '<div class="hint" style="padding:14px">' + esc(t("pkLoading")) + '</div>';
    function draw() {
      var cur = J.settings.active().model, term = q.value.toLowerCase().trim();
      var rows = (modelCache || []).filter(function (m) {
        if (fr.checked && !m.free) return false;
        if (tl.checked && m.tools === false) return false;
        return !term || m.id.toLowerCase().indexOf(term) >= 0 || String(m.name).toLowerCase().indexOf(term) >= 0;
      }).slice(0, 200);
      list.innerHTML = rows.length ? "" : '<div class="hint" style="padding:14px">' + esc(t("pkNone")) + '</div>';
      rows.forEach(function (m) {
        var d = document.createElement("div");
        d.className = "mrow" + (m.id === cur ? " on" : "");
        var price = m.free ? '<span class="fr">FREE</span>' : (m.priceIn != null ? "$" + m.priceIn.toFixed(2) + " in / $" + m.priceOut.toFixed(2) + " out per 1M" : "");
        d.innerHTML = '<div class="mid">' + esc(m.id) + '</div><div class="mmeta">' + esc(m.name) + (m.ctx ? " · " + Math.round(m.ctx / 1000) + "k ctx" : "") +
          (m.tools === true ? " · tools" : "") + (price ? " · " + price : "") + "</div>";
        d.addEventListener("click", function () { el.hidden = true; onPick(m.id); });
        list.appendChild(d);
      });
    }
    q.oninput = fr.onchange = tl.onchange = draw;
    (modelCache ? Promise.resolve(modelCache) : J.brain.models()).then(function (m) { modelCache = m; draw(); })
      .catch(function (e) { list.innerHTML = '<div class="hint bad" style="padding:14px">' + esc(t("pkFail", { msg: e.message || e })) + '</div>'; });
  }

  /* ------------------------------ voice tab ------------------------------ */
  function tabVoice(body) {
    var s = J.settings.get(), V = J.speech.GEMINI_VOICES;
    function sel(id, val, items) {
      return '<select id="' + id + '">' + items.map(function (i) { return '<option value="' + i[0] + '"' + (i[0] === val ? " selected" : "") + ">" + esc(i[1]) + "</option>"; }).join("") + "</select>";
    }
    function group(label, arr) {
      return '<optgroup label="' + esc(label) + '">' + arr.map(function (v) {
        return '<option value="' + v[0] + '"' + (v[0] === s.gemVoice ? " selected" : "") + ">" + esc(v[0] + " — " + v[1]) + "</option>";
      }).join("") + "</optgroup>";
    }
    var gk = J.settings.gemKey();
    var keyNote = gk ? '<span class="ok">' + esc(t("gemKeyFromBrain")) + ' …' + esc(gk.slice(-4)) + '</span>'
      : '<span class="bad">' + esc(t("keyMissing")) + '</span>';
    body.innerHTML =
      '<div class="row"><label>' + esc(t("engine")) + '</label><div class="grow">' + sel("vEng", s.voiceEngine, [["gemini", t("engineGemini")], ["android", t("engineAndroid")]]) + '</div></div>' +
      '<div class="row"><label>' + esc(t("gemVoice")) + '</label><div class="grow"><select id="vGem">' + group(t("male"), V.male) + group(t("female"), V.female) + '</select></div></div>' +
      '<div class="hint">' + esc(t("voiceBrainKey")) + ' ' + keyNote + '. ' + esc(t("gemHint")) + '</div>' +
      '<div class="row"><label>' + esc(t("liveModelLabel")) + '</label><div class="grow"><input id="vGemModel" type="text" value="' + esc(s.liveModel || "gemini-3.8-live") + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="row"><label>' + esc(t("sttLang")) + '</label><div class="grow">' + sel("vStt", s.sttLang, [["hi-IN", "हिन्दी (hi-IN)"], ["en-IN", "English India (en-IN)"], ["en-US", "English US (en-US)"], ["en-GB", "English UK (en-GB)"]]) + '</div></div>' +
      '<div class="row"><label>' + esc(t("enVoice")) + '</label><div class="grow">' + sel("vEn", s.ttsEn, [["en-GB", "British (en-GB)"], ["en-IN", "Indian (en-IN)"], ["en-US", "American (en-US)"]]) + '</div></div>' +
      '<div class="row"><label>Reply mode</label><div class="grow"><select id="vReply">' +
        '<option value="both"' + (s.speak !== false ? " selected" : "") + '>Voice + text</option>' +
        '<option value="text"' + (s.speak === false ? " selected" : "") + '>Text only (mute voice)</option></select></div></div>' +
      '<div class="row"><button class="btn alt" id="vTtsData">Download voices</button><button class="btn alt" id="vTtsSet">Voice settings</button></div>' +
      '<div class="hint">Download voices opens Android’s text-to-speech data installer; Voice settings opens the phone’s TTS engine screen. The Gemini voice uses the Brain key instead.</div>' +
      '<label class="switch"><input type="checkbox" id="vWel"' + (s.welcome ? " checked" : "") + '> ' + esc(t("welcomeSwitch")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="vWake"' + (s.wake ? " checked" : "") + '> ' + esc(t("wakeWord")) + '</label>' +
      '<div class="hint">' + esc(t("wakeHint")) + '</div>' +
      '<label class="switch"><input type="checkbox" id="vSound"' + (s.faceSound !== false ? " checked" : "") + '> ' + esc(t("faceSound")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="vFps"' + (s.faceFps ? " checked" : "") + '> ' + esc(t("faceFps")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="vLite"' + (s.lite ? " checked" : "") + '> ' + esc(t("lite")) + '</label>' +
      '<div class="row"><button class="btn" id="vTest">' + esc(t("testVoice")) + '</button></div>' +
      '<pre class="res" id="vRes" hidden></pre>' +
      '<div class="hint">' + esc(t("androidLink")) + ' ' + (J.native() ? '<span class="ok">' + esc(t("yes")) + '</span>' : '<span class="bad">' + esc(t("noBrowser")) + '</span>') +
      '. ' + esc(t("voiceHint")) + '</div>';
    function save() {
      var before = J.settings.get(), wasLite = !!before.lite, wasFps = !!before.faceFps;
      var patch = { voiceEngine: $("vEng").value, gemVoice: $("vGem").value, liveModel: $("vGemModel").value.trim().replace(/^models\//, "") || "gemini-3.8-live",
        sttLang: $("vStt").value, ttsEn: $("vEn").value, speak: $("vReply").value === "both", welcome: $("vWel").checked,
        wake: $("vWake").checked, faceSound: $("vSound").checked, faceFps: $("vFps").checked, lite: $("vLite").checked };
      J.settings.save(patch);
      if (wasLite !== patch.lite || wasFps !== patch.faceFps) UI.loadFace(J.settings.get().face);
    }
    ["vEng", "vGem", "vGemModel", "vStt", "vEn", "vReply", "vWel", "vWake", "vSound", "vFps", "vLite"].forEach(function (id) { $(id).addEventListener("change", save); });
    function ttsCall(method, missing) {
      var n = J.native();
      if (!n || !n[method]) { UI.toast(missing); return; }
      try { n[method](); } catch (e) { UI.toast(String((e && e.message) || e).slice(0, 140)); }
    }
    $("vTtsData").addEventListener("click", function () { ttsCall("installTtsData", "No Android TTS installer on this device."); });
    $("vTtsSet").addEventListener("click", function () { ttsCall("openTtsSettings", "No Android TTS settings on this device."); });
    $("vTest").addEventListener("click", async function () {
      save();
      var r = $("vRes");
      if (J.settings.get().voiceEngine === "gemini" && J.settings.gemKey()) {
        r.hidden = false; r.textContent = t("testing");
        try { await J.live.test(); r.textContent = t("gemTestOk"); }
        catch (e) { r.textContent = "✗ " + (e.message || e); }
      } else if (J.settings.get().voiceEngine === "gemini") {
        r.hidden = false; r.textContent = t("voiceNeedsGeminiKey");
      } else { r.hidden = true; J.speech.speak(t("testLine")); }
    });
  }

  /* ------------------------------ language tab ------------------------------ */
  function tabLang(body) {
    var cur = J.i18n.code();
    body.innerHTML =
      '<div class="row"><label>' + esc(t("langLabel")) + '</label><div class="grow"><select id="lSel">' +
      J.i18n.list().map(function (l) { return '<option value="' + l[0] + '"' + (l[0] === cur ? " selected" : "") + ">" + esc(l[1]) + "</option>"; }).join("") +
      '</select></div></div><div class="hint">' + esc(t("langHint")) + '</div>';
    $("lSel").addEventListener("change", function () {
      J.settings.save({ lang: $("lSel").value });
      J.applyLang();
      UI.renderTab();
      UI.toast(t("saved"));
    });
  }

  /* ------------------------------ phone tab ------------------------------ */
  function tabPhone(body) {
    var s = J.settings.get(), n = J.native(), st = J.phone.status();
    function mark(v) { return v ? '<span class="ok">' + esc(t("granted")) + '</span>' : '<span class="bad">' + esc(t("denied")) + '</span>'; }
    var perms = n ? '<div class="hint">' + esc(t("phonePerms")) + ': ' + esc(t("pCall")) + ' ' + mark(st.call) + ' · ' + esc(t("pSms")) + ' ' + mark(st.sms) +
      ' · ' + esc(t("pContacts")) + ' ' + mark(st.contacts) + ' · ' + esc(t("pMic")) + ' ' + mark(st.mic) + '</div>' : "";
    body.innerHTML =
      (n ? "" : '<div class="hint bad">' + esc(t("phoneNeedsApp")) + '</div>') +
      '<label class="switch"><input type="checkbox" id="pOn"' + (s.phone !== false ? " checked" : "") + '> ' + esc(t("phoneOn")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="pConf"' + (s.confirmSms !== false ? " checked" : "") + '> ' + esc(t("phoneConfirm")) + '</label>' +
      perms +
      '<div class="row"><button class="btn" id="pGrant">' + esc(t("grantBtn")) + '</button><button class="btn alt" id="pTorch">' + esc(t("torchTest")) + '</button></div>' +
      '<pre class="res" id="pRes" hidden></pre>' +
      '<div class="hint">' + esc(t("phoneExamples")) + '</div>' +
      '<div class="hint">' + esc(t("phoneSmsHint")) + '</div>';
    function save() { J.settings.save({ phone: $("pOn").checked, confirmSms: $("pConf").checked }); }
    $("pOn").addEventListener("change", save);
    $("pConf").addEventListener("change", save);
    $("pGrant").addEventListener("click", async function () { save(); await J.phone.requestPermissions(); tabPhone(body); });
    $("pTorch").addEventListener("click", async function () {
      var r = $("pRes"); r.hidden = false; r.textContent = t("testing");
      r.textContent = await J.phone.run("phone_torch", { state: "toggle" });
    });
  }

  /* ------------------------------ memory tab ------------------------------ */
  async function tabMemory(body) {
    var files = await J.vault.list("");
    var curPath = tabMemory.cur && files.indexOf(tabMemory.cur) >= 0 ? tabMemory.cur : (files.indexOf("CLAUDE.md") >= 0 ? "CLAUDE.md" : files[0]);
    tabMemory.cur = curPath;
    var roots = [];
    try { if (J.saf) roots = await J.saf.roots(); } catch (e) {}
    var safList = roots.length ? roots.map(function (r) {
      return '<div class="hint">' + (r.active ? '<span class="ok">✓</span>' : '<span class="bad">✕</span>') + " " + esc(r.name) +
        ' <span class="dim">' + (r.writable ? "read/write" : "read only") + '</span></div>';
    }).join("") : '<div class="hint">' + esc(t("safNone")) + '</div>';
    body.innerHTML =
      '<div class="hint">' + esc(t("memHint", { n: files.length, backend: J.vault.backend() })) + '</div>' +
      '<div class="row"><div class="grow"><select id="mSel">' + files.map(function (f) { return '<option value="' + esc(f) + '"' + (f === curPath ? " selected" : "") + ">" + esc(f) + "</option>"; }).join("") + '</select></div></div>' +
      '<textarea id="mText" spellcheck="false"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn" id="mSave">' + esc(t("memSave")) + '</button><button class="btn warn" id="mReset">' + esc(t("memReset")) + '</button></div>' +
      '<div class="row"><div class="grow"><input id="mQ" type="text" placeholder="' + esc(t("memSearchPh")) + '"></div><button class="btn alt" id="mFind">' + esc(t("memFind")) + '</button></div>' +
      '<pre class="res" id="mRes" hidden></pre>' +
      '<div class="row" style="margin-top:12px"><label class="grow"><input type="checkbox" id="mLearn"' + (J.settings.get().autoLearn !== false ? " checked" : "") + '> ' + esc(t("memAutoLearn")) + '</label></div>' +
      '<div class="hint">' + esc(t("memAutoLearnHint")) + '</div>' +
      '<div class="hint" style="margin-top:16px"><b>' + esc(t("safTitle")) + '</b> · ' + esc(t("safHint")) + '</div>' +
      safList +
      '<div class="row" style="margin-top:8px"><button class="btn alt" id="mSafAdd">' + esc(t("safConnect")) + '</button></div>';
    $("mText").value = (await J.vault.read(curPath)) || "";
    $("mSel").addEventListener("change", function () { tabMemory.cur = $("mSel").value; tabMemory(body); });
    $("mLearn").addEventListener("change", function () { J.settings.save({ autoLearn: $("mLearn").checked }); });
    $("mSave").addEventListener("click", async function () { await J.vault.write(curPath, $("mText").value); UI.toast(t("saved")); });
    $("mReset").addEventListener("click", async function () { await J.vault.resetBootFile(); UI.toast(t("memResetDone")); tabMemory(body); });
    $("mFind").addEventListener("click", async function () {
      var r = await J.vault.search($("mQ").value); var o = $("mRes"); o.hidden = false; o.textContent = r.join("\n") || t("memNone");
    });
    $("mSafAdd").addEventListener("click", async function () {
      try { var r = await J.saf.connect(); UI.toast((r.name || "Folder") + " connected"); tabMemory(body); }
      catch (e) { UI.toast(e.message || "Folder not connected"); }
    });
  }

  /* ------------------------------ log tab ------------------------------ */
  function tabLog(body) {
    body.innerHTML = '<div class="row"><button class="btn warn" id="lClear">' + esc(t("logClear")) + '</button></div><div id="lList"></div>';
    $("lClear").addEventListener("click", function () { J.brain.clearHistory(); UI.toast(t("logCleared")); });
    var list = $("lList");
    if (!J.log.length) list.innerHTML = '<div class="hint">' + esc(t("logEmpty")) + '</div>';
    J.log.slice().reverse().forEach(function (l) {
      var d = document.createElement("div");
      d.className = "logline " + l.role;
      d.innerHTML = "<small>" + esc({ user: t("roleUser"), jarvis: "STONICX", sys: t("roleSys") }[l.role] || l.role) + " · " + new Date(l.t).toLocaleTimeString() + "</small>" + esc(l.text);
      list.appendChild(d);
    });
  }
})();
