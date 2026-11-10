/* UI: corner controls, captions, settings panel (face / brain / voice / memory / log), model picker. */
(function () {
  "use strict";
  var J = window.J;
  function $(id) { return document.getElementById(id); }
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
      var t = $("toast"); t.textContent = text; t.classList.add("on");
      clearTimeout(toastT); toastT = setTimeout(function () { t.classList.remove("on"); }, 2200);
    },
    loadFace: function (id) {
      if (!window.JBus.FACES.some(function (f) { return f.id === id; })) id = "board";
      $("face").src = "viz/faces/" + id + "/index.html";
      $("stage").classList.toggle("lite", !!J.settings.get().lite);
    },
    init: function () {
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
      ({ face: tabFace, brain: tabBrain, voice: tabVoice, memory: tabMemory, log: tabLog })[tab](body);
    },
  };

  /* ------------------------------ face tab ------------------------------ */
  function tabFace(body) {
    var cur = J.settings.get().face;
    body.innerHTML = '<div class="hint">चेहरा चुनो। शुरू में <b>The Circuit Board</b> रहता है। Board पर दो बार tap करो तो camera circuit के अंदर उड़ता है।</div><div class="faces"></div>';
    var g = body.querySelector(".faces");
    window.JBus.FACES.forEach(function (f) {
      var d = document.createElement("div");
      d.className = "fcard" + (f.id === cur ? " on" : "");
      d.innerHTML = '<img alt="" src="thumbs/' + f.id + '.jpg"><div class="ft">' + esc(f.title) + '</div><div class="fd">' + esc(f.tagline) + '</div>' +
        (f.id === "board" ? '<span class="tag">DEFAULT</span>' : "");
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
    var opts = Object.keys(P).map(function (k) { return '<option value="' + k + '"' + (k === s.provider ? " selected" : "") + ">" + esc(P[k].label) + "</option>"; }).join("");
    var keyNote = a.key ? (a.builtinKey ? '<span class="ok">built-in key लगी है</span>' : '<span class="ok">key सेव है</span>') : '<span class="bad">key नहीं है</span>';
    body.innerHTML =
      '<div class="row"><label>Provider</label><div class="grow"><select id="bProv">' + opts + '</select></div></div>' +
      '<div class="row"><label>Base URL</label><div class="grow"><input id="bBase" type="text" value="' + esc(a.base) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>' +
      '<div class="row"><label>API key</label><div class="grow"><input id="bKey" type="password" placeholder="नई key यहाँ चिपकाओ (ख़ाली = जैसी है वैसी)" autocomplete="off"></div></div>' +
      '<div class="hint">' + keyNote + '. Key सिर्फ़ इस फोन में रहती है।</div>' +
      '<div class="row"><label>मॉडल</label><div class="grow"><input id="bModel" type="text" value="' + esc(a.model) + '" autocapitalize="off" autocorrect="off" spellcheck="false"></div><button class="btn" id="bPick">मॉडल चुनो</button></div>' +
      '<div class="hint">कोई भी model id सीधे लिख सकते हो (जैसे <b>openai/gpt-4o</b>), या "मॉडल चुनो" से list में खोजो। Memory/notes के लिए ऐसा मॉडल लो जिसमें <b>Tools</b> हो।</div>' +
      '<div class="row"><label>Temperature</label><div class="grow"><input id="bTemp" type="number" min="0" max="2" step="0.1" value="' + esc(s.temperature) + '"></div></div>' +
      '<div class="row"><button class="btn" id="bSave">सेव करो</button><button class="btn alt" id="bTest">जाँचो (test)</button></div>' +
      '<pre class="res" id="bRes" hidden></pre>';
    $("bProv").addEventListener("change", function () { J.settings.save({ provider: $("bProv").value }); tabBrain(body); });
    function save() {
      var patch = { base: $("bBase").value.trim(), model: $("bModel").value.trim() };
      var k = $("bKey").value.trim();
      if (k) patch.key = k;
      J.settings.saveProvider(patch);
      J.settings.save({ temperature: parseFloat($("bTemp").value) || 0.7 });
      $("bKey").value = "";
      UI.toast("सेव हो गया");
    }
    $("bSave").addEventListener("click", function () { save(); tabBrain(body); });
    $("bTest").addEventListener("click", async function () {
      save();
      var r = $("bRes"); r.hidden = false; r.textContent = "जाँच रहा हूँ…";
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
    list.innerHTML = '<div class="hint" style="padding:14px">list ला रहा हूँ…</div>';
    function draw() {
      var cur = J.settings.active().model, term = q.value.toLowerCase().trim();
      var rows = (modelCache || []).filter(function (m) {
        if (fr.checked && !m.free) return false;
        if (tl.checked && m.tools === false) return false;
        return !term || m.id.toLowerCase().indexOf(term) >= 0 || String(m.name).toLowerCase().indexOf(term) >= 0;
      }).slice(0, 200);
      list.innerHTML = rows.length ? "" : '<div class="hint" style="padding:14px">कुछ नहीं मिला।</div>';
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
      .catch(function (e) { list.innerHTML = '<div class="hint bad" style="padding:14px">list नहीं आई (' + esc(e.message || e) + '). Model id हाथ से लिख सकते हो।</div>'; });
  }
  J.on("settings", function () { modelCache = modelCache; });

  /* ------------------------------ voice tab ------------------------------ */
  function tabVoice(body) {
    var s = J.settings.get();
    function sel(id, val, items) {
      return '<select id="' + id + '">' + items.map(function (i) { return '<option value="' + i[0] + '"' + (i[0] === val ? " selected" : "") + ">" + esc(i[1]) + "</option>"; }).join("") + "</select>";
    }
    body.innerHTML =
      '<div class="row"><label>बोलने की भाषा (mic)</label><div class="grow">' + sel("vStt", s.sttLang, [["hi-IN", "हिन्दी (hi-IN)"], ["en-IN", "English India (en-IN)"], ["en-US", "English US (en-US)"], ["en-GB", "English UK (en-GB)"]]) + '</div></div>' +
      '<div class="row"><label>English आवाज़</label><div class="grow">' + sel("vEn", s.ttsEn, [["en-GB", "British (en-GB)"], ["en-IN", "Indian (en-IN)"], ["en-US", "American (en-US)"]]) + '</div></div>' +
      '<label class="switch"><input type="checkbox" id="vSpeak"' + (s.speak ? " checked" : "") + '> जवाब बोलकर सुनाओ</label>' +
      '<label class="switch"><input type="checkbox" id="vWel"' + (s.welcome ? " checked" : "") + '> शुरू में "All systems online, sir" बोलो</label>' +
      '<label class="switch"><input type="checkbox" id="vLite"' + (s.lite ? " checked" : "") + '> हल्का मोड (फोन धीमा चले तो चेहरा कम resolution पर चलता है)</label>' +
      '<div class="row"><button class="btn" id="vTest">आवाज़ टेस्ट</button></div>' +
      '<div class="hint">Android से जुड़ाव: ' + (J.native() ? '<span class="ok">हाँ</span>' : '<span class="bad">नहीं (browser मोड)</span>') +
      '. हिन्दी आवाज़ के लिए फोन में Google की Speech Services और Text-to-speech में Hindi डाउनलोड होना चाहिए। Gemini Live की आवाज़ अगले चरण में जुड़ेगी।</div>';
    function save() {
      J.settings.save({ sttLang: $("vStt").value, ttsEn: $("vEn").value, speak: $("vSpeak").checked, welcome: $("vWel").checked, lite: $("vLite").checked });
      $("stage").classList.toggle("lite", $("vLite").checked);
    }
    ["vStt", "vEn", "vSpeak", "vWel", "vLite"].forEach(function (id) { $(id).addEventListener("change", save); });
    $("vTest").addEventListener("click", function () { save(); J.speech.speak("All systems online, sir."); J.speech.speak("सब कुछ चालू है, सर।"); });
  }

  /* ------------------------------ memory tab ------------------------------ */
  async function tabMemory(body) {
    var files = await J.vault.list("");
    var curPath = tabMemory.cur && files.indexOf(tabMemory.cur) >= 0 ? tabMemory.cur : (files.indexOf("CLAUDE.md") >= 0 ? "CLAUDE.md" : files[0]);
    tabMemory.cur = curPath;
    body.innerHTML =
      '<div class="hint">यही Jarvis की Markdown memory है (' + files.length + ' notes, ' + J.vault.backend() + '). यहाँ खुद देख और बदल सकते हो।</div>' +
      '<div class="row"><div class="grow"><select id="mSel">' + files.map(function (f) { return '<option value="' + esc(f) + '"' + (f === curPath ? " selected" : "") + ">" + esc(f) + "</option>"; }).join("") + '</select></div></div>' +
      '<textarea id="mText" spellcheck="false"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn" id="mSave">सेव</button><button class="btn warn" id="mReset">CLAUDE.md को original करो</button></div>' +
      '<div class="row"><div class="grow"><input id="mQ" type="text" placeholder="notes में खोजो…"></div><button class="btn alt" id="mFind">खोजो</button></div>' +
      '<pre class="res" id="mRes" hidden></pre>';
    $("mText").value = (await J.vault.read(curPath)) || "";
    $("mSel").addEventListener("change", function () { tabMemory.cur = $("mSel").value; tabMemory(body); });
    $("mSave").addEventListener("click", async function () { await J.vault.write(curPath, $("mText").value); UI.toast("सेव हो गया"); });
    $("mReset").addEventListener("click", async function () { await J.vault.resetBootFile(); UI.toast("CLAUDE.md original हो गई"); tabMemory(body); });
    $("mFind").addEventListener("click", async function () {
      var r = await J.vault.search($("mQ").value); var o = $("mRes"); o.hidden = false; o.textContent = r.join("\n") || "कुछ नहीं मिला।";
    });
  }

  /* ------------------------------ log tab ------------------------------ */
  function tabLog(body) {
    body.innerHTML = '<div class="row"><button class="btn warn" id="lClear">बातचीत का context मिटाओ</button></div><div id="lList"></div>';
    $("lClear").addEventListener("click", function () { J.brain.clearHistory(); UI.toast("context साफ़"); });
    var list = $("lList");
    if (!J.log.length) list.innerHTML = '<div class="hint">अभी कोई बातचीत नहीं हुई।</div>';
    J.log.slice().reverse().forEach(function (l) {
      var d = document.createElement("div");
      d.className = "logline " + l.role;
      d.innerHTML = "<small>" + ({ user: "तुम", jarvis: "JARVIS", sys: "सिस्टम" }[l.role] || l.role) + " · " + new Date(l.t).toLocaleTimeString() + "</small>" + esc(l.text);
      list.appendChild(d);
    });
  }
})();
