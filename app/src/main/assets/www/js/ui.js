/* UI: corner controls, captions, settings panel (face / brain / voice / language / phone / memory / log), model picker. */
(function () {
  "use strict";
  var J = window.J;
  function $(id) { return document.getElementById(id); }
  function t(k, v) { return J.t(k, v); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  var capT = null, toastT = null, tab = "face", modelCache = null;

  var UI = J.ui = {
    caption: function (text, ms) {
      var c = $("caption");
      clearTimeout(capT);
      if (!text) { c.classList.remove("on"); return; }
      c.textContent = text; c.classList.add("on");
      if (ms) capT = setTimeout(function () { c.classList.remove("on"); }, ms);
    },
    toast: function (text) {
      var el = $("toast"); el.textContent = text; el.classList.add("on");
      clearTimeout(toastT); toastT = setTimeout(function () { el.classList.remove("on"); }, 2200);
    },
    loadFace: function (id) {
      if (!window.JBus.FACES.some(function (f) { return f.id === id; })) id = "board";
      $("face").src = "viz/faces/" + id + "/index.html";
      $("stage").classList.toggle("lite", !!J.settings.get().lite);
    },
    init: function () {
      J.applyLang();
      J.on("state", function (s) { document.body.className = s; });
      document.body.className = window.JBus.state;

      $("micBtn").addEventListener("click", function () { J.app.tapMic(); });
      $("gear").addEventListener("click", function () { UI.openPanel(); });
      $("pclose").addEventListener("click", function () { $("panel").hidden = true; });
      $("kbBtn").addEventListener("click", function () {
        var tb = $("typebar"); tb.hidden = !tb.hidden;
        $("bar").style.display = tb.hidden ? "flex" : "none";
        if (!tb.hidden) $("typeIn").focus();
      });
      $("typebar").addEventListener("submit", function (e) {
        e.preventDefault();
        var v = $("typeIn").value.trim();
        if (!v) return;
        $("typeIn").value = "";
        J.app.handleText(v);
      });
      $("typeIn").addEventListener("blur", function () {
        setTimeout(function () {
          if (document.activeElement && document.activeElement.id === "typeGo") return;
          $("typebar").hidden = true; $("bar").style.display = "flex";
        }, 200);
      });
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
        b.addEventListener("click", function () { tab = b.getAttribute("data-tab"); UI.renderTab(); });
      });

      // double tap anywhere on the face = the board's cinematic fly-through (Space)
      var last = 0;
      $("hit").addEventListener("pointerup", function () {
        var n = Date.now();
        if (n - last < 320) {
          last = 0;
          try {
            var w = $("face").contentWindow;
            w.dispatchEvent(new w.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
          } catch (e) {}
        } else last = n;
      });
    },

    openPanel: function () { $("panel").hidden = false; UI.renderTab(); },

    renderTab: function () {
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-tab") === tab);
      });
      var body = $("pbody"); body.scrollTop = 0;
      ({ face: tabFace, brain: tabBrain, voice: tabVoice, lang: tabLang, phone: tabPhone, build: function (b) { J.builderUI.tab(b); }, tools: function (b) { J.toolsUI.tab(b); }, memory: tabMemory, log: tabLog })[tab](body);
    },
  };

  /* ------------------------------ face tab ------------------------------ */
  function tabFace(body) {
    var cur = J.settings.get().face;
    body.innerHTML = '<div class="hint">' + t("faceHint") + '</div><div class="faces"></div>';
    var g = body.querySelector(".faces");
    window.JBus.FACES.forEach(function (f) {
      var d = document.createElement("div");
      d.className = "fcard" + (f.id === cur ? " on" : "");
      d.innerHTML = '<img alt="" src="thumbs/' + f.id + '.jpg"><div class="ft">' + esc(f.title) + '</div><div class="fd">' + esc(f.tagline) + '</div>' +
        (f.id === "board" ? '<span class="tag">' + esc(t("defaultTag")) + '</span>' : "");
      d.addEventListener("click", function () {
        J.settings.save({ face: f.id });
        UI.loadFace(f.id);
        UI.toast(f.title);
        tabFace(body);
      });
      g.appendChild(d);
    });
  }

  /* ------------------------------ brain tab ------------------------------ */
  function tabBrain(body) {
    var s = J.settings.get(), a = J.settings.active(), P = J.settings.PRESETS;
    var opts = Object.keys(P).map(function (k) {
      var label = k === "custom" ? t("customProvider") : P[k].label;
      return '<option value="' + k + '"' + (k === s.provider ? " selected" : "") + ">" + esc(label) + "</option>";
    }).join("");
    var keyNote = a.key ? (a.builtinKey ? '<span class="ok">' + esc(t("keyBuiltin")) + '</span>' : '<span class="ok">' + esc(t("keySaved")) + ' …' + esc(a.key.slice(-4)) + '</span>') : '<span class="bad">' + esc(t("keyMissing")) + '</span>';
    body.innerHTML =
      '<div class="row"><label>' + esc(t("provider")) + '</label><div class="grow"><select id="bProv">' + opts + '</select></div></div>' +
      '<div class="row"><label>' + esc(t("baseUrl")) + '</label><div class="grow"><input id="bBase" type="text" value="' + esc(a.base) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="row"><label>' + esc(t("apiKey")) + '</label><div class="grow"><input id="bKey" type="password" placeholder="' + esc(t("keyPh")) + '" autocomplete="off"></div></div>' +
      '<div class="hint">' + keyNote + '. ' + esc(t("keyNote")) + '</div>' +
      '<div class="row"><label>' + esc(t("model")) + '</label><div class="grow"><input id="bModel" type="text" value="' + esc(a.model) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div><button class="btn" id="bPick">' + esc(t("pickModel")) + '</button></div>' +
      '<div class="hint">' + t("modelHint") + '</div>' +
      '<div class="row"><label>' + esc(t("temperature")) + '</label><div class="grow"><input id="bTemp" type="number" min="0" max="2" step="0.1" value="' + esc(s.temperature) + '"></div></div>' +
      '<div class="row"><button class="btn" id="bSave">' + esc(t("save")) + '</button><button class="btn alt" id="bTest">' + esc(t("test")) + '</button></div>' +
      '<pre class="res" id="bRes" hidden></pre>';
    $("bProv").addEventListener("change", function () { J.settings.save({ provider: $("bProv").value }); tabBrain(body); });
    function save() {
      var patch = { base: $("bBase").value.trim(), model: $("bModel").value.trim() };
      var k = J.settings.cleanKey($("bKey").value);
      // a Google key (AIza...) pasted into another provider: keep the Brain provider as it is, and store the key for
      // Google Gemini and for the voice (Gemini Live)
      if (k && /^AIza/.test(k) && J.settings.get().provider !== "gemini") {
        var pv = Object.assign({}, J.settings.get().providers);
        var P2 = J.settings.PRESETS.gemini;
        pv.gemini = Object.assign({}, pv.gemini || {}, { key: k, base: P2.base, model: (pv.gemini && pv.gemini.model) || P2.model });
        J.settings.save({ providers: pv, gemKey: k });
        J.settings.saveProvider({ base: $("bBase").value.trim(), model: $("bModel").value.trim() });
        $("bKey").value = "";
        UI.toast(t("gemKeyDetected"));
        return;
      }
      if (k) patch.key = k;
      J.settings.saveProvider(patch);
      J.settings.save({ temperature: parseFloat($("bTemp").value) || 0.7 });
      $("bKey").value = "";
      UI.toast(t("saved"));
    }
    $("bSave").addEventListener("click", function () { save(); tabBrain(body); });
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
    var keyNote = s.gemKey ? '<span class="ok">' + esc(t("keySaved")) + ' …' + esc(J.settings.gemKey().slice(-4)) + '</span>'
      : (J.settings.gemKey() ? '<span class="ok">' + esc(t("gemKeyFromBrain")) + '</span>' : '<span class="bad">' + esc(t("keyMissing")) + '</span>');
    body.innerHTML =
      '<div class="row"><label>' + esc(t("engine")) + '</label><div class="grow">' + sel("vEng", s.voiceEngine, [["gemini", t("engineGemini")], ["android", t("engineAndroid")]]) + '</div></div>' +
      '<div class="row"><label>' + esc(t("gemVoice")) + '</label><div class="grow"><select id="vGem">' + group(t("male"), V.male) + group(t("female"), V.female) + '</select></div></div>' +
      '<div class="row"><label>' + esc(t("gemKey")) + '</label><div class="grow"><input id="vKey" type="password" placeholder="' + esc(t("gemKeyPh")) + '" autocomplete="off"></div></div>' +
      '<div class="hint">' + keyNote + '. ' + esc(t("gemHint")) + '</div>' +
      '<div class="row"><label>' + esc(t("liveModelLabel")) + '</label><div class="grow"><input id="vGemModel" type="text" value="' + esc(s.liveModel || "gemini-3.8-live") + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="row"><label>' + esc(t("sttLang")) + '</label><div class="grow">' + sel("vStt", s.sttLang, [["hi-IN", "हिन्दी (hi-IN)"], ["en-IN", "English India (en-IN)"], ["en-US", "English US (en-US)"], ["en-GB", "English UK (en-GB)"]]) + '</div></div>' +
      '<div class="row"><label>' + esc(t("enVoice")) + '</label><div class="grow">' + sel("vEn", s.ttsEn, [["en-GB", "British (en-GB)"], ["en-IN", "Indian (en-IN)"], ["en-US", "American (en-US)"]]) + '</div></div>' +
      '<label class="switch"><input type="checkbox" id="vSpeak"' + (s.speak ? " checked" : "") + '> ' + esc(t("speak")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="vWel"' + (s.welcome ? " checked" : "") + '> ' + esc(t("welcomeSwitch")) + '</label>' +
      '<label class="switch"><input type="checkbox" id="vLite"' + (s.lite ? " checked" : "") + '> ' + esc(t("lite")) + '</label>' +
      '<div class="row"><button class="btn" id="vTest">' + esc(t("testVoice")) + '</button></div>' +
      '<pre class="res" id="vRes" hidden></pre>' +
      '<div class="hint">' + esc(t("androidLink")) + ' ' + (J.native() ? '<span class="ok">' + esc(t("yes")) + '</span>' : '<span class="bad">' + esc(t("noBrowser")) + '</span>') +
      '. ' + esc(t("voiceHint")) + '</div>';
    function save() {
      var patch = { voiceEngine: $("vEng").value, gemVoice: $("vGem").value, liveModel: $("vGemModel").value.trim().replace(/^models\//, "") || "gemini-3.8-live",
        sttLang: $("vStt").value, ttsEn: $("vEn").value, speak: $("vSpeak").checked, welcome: $("vWel").checked, lite: $("vLite").checked };
      var k = J.settings.cleanKey($("vKey").value);
      if (k) { patch.gemKey = k; $("vKey").value = ""; }
      J.settings.save(patch);
      $("stage").classList.toggle("lite", $("vLite").checked);
      return !!k;
    }
    ["vEng", "vGem", "vGemModel", "vStt", "vEn", "vSpeak", "vWel", "vLite"].forEach(function (id) { $(id).addEventListener("change", save); });
    $("vKey").addEventListener("change", function () { if (save()) { UI.toast(t("saved")); tabVoice(body); } });
    $("vTest").addEventListener("click", async function () {
      var gotKey = save();
      var r = $("vRes");
      if (J.settings.get().voiceEngine === "gemini") {
        r.hidden = false; r.textContent = t("testing");
        try { await J.live.test(); r.textContent = t("gemTestOk"); if (gotKey) tabVoice(body); }
        catch (e) { r.textContent = "✗ " + (e.message || e); }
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
    body.innerHTML =
      '<div class="hint">' + esc(t("memHint", { n: files.length, backend: J.vault.backend() })) + '</div>' +
      '<div class="row"><div class="grow"><select id="mSel">' + files.map(function (f) { return '<option value="' + esc(f) + '"' + (f === curPath ? " selected" : "") + ">" + esc(f) + "</option>"; }).join("") + '</select></div></div>' +
      '<textarea id="mText" spellcheck="false"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn" id="mSave">' + esc(t("memSave")) + '</button><button class="btn warn" id="mReset">' + esc(t("memReset")) + '</button></div>' +
      '<div class="row"><div class="grow"><input id="mQ" type="text" placeholder="' + esc(t("memSearchPh")) + '"></div><button class="btn alt" id="mFind">' + esc(t("memFind")) + '</button></div>' +
      '<pre class="res" id="mRes" hidden></pre>';
    $("mText").value = (await J.vault.read(curPath)) || "";
    $("mSel").addEventListener("change", function () { tabMemory.cur = $("mSel").value; tabMemory(body); });
    $("mSave").addEventListener("click", async function () { await J.vault.write(curPath, $("mText").value); UI.toast(t("saved")); });
    $("mReset").addEventListener("click", async function () { await J.vault.resetBootFile(); UI.toast(t("memResetDone")); tabMemory(body); });
    $("mFind").addEventListener("click", async function () {
      var r = await J.vault.search($("mQ").value); var o = $("mRes"); o.hidden = false; o.textContent = r.join("\n") || t("memNone");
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
      d.innerHTML = "<small>" + esc({ user: t("roleUser"), jarvis: "JARVIS", sys: t("roleSys") }[l.role] || l.role) + " · " + new Date(l.t).toLocaleTimeString() + "</small>" + esc(l.text);
      list.appendChild(d);
    });
  }
})();
