/* First-run "waking up" intro. Runs once (settings.introDone). */
(function () {
  "use strict";
  var J = window.J, root, cv, cx, stage, cap, dots, mode = "spiral", col = "#2dff8a", raf, t0 = 0, dead = false;
  var STEPS = 12;
  var CSS = "#sxi{position:fixed;inset:0;z-index:99999;background:radial-gradient(circle at 50% 40%,#0d241b,#06100c 75%);color:#eafff3;font:500 18px/1.4 Rajdhani,system-ui,sans-serif;text-align:center;--c:#2dff8a}" +
    "#sxi canvas{position:absolute;inset:0;width:100%;height:100%}" +
    "#sxi .st{position:absolute;left:16px;right:16px;top:40%;transform:translateY(-50%);display:flex;flex-wrap:wrap;gap:12px;justify-content:center}" +
    "#sxi .cap{position:absolute;left:20px;right:20px;bottom:14%;font-size:23px;text-shadow:0 0 8px #000}" +
    "#sxi .cap span{display:inline-block;margin:0 .14em;opacity:0;filter:blur(8px);transition:.45s}#sxi .cap span.on{opacity:1;filter:none}#sxi .cap .hi{color:var(--c)}#sxi .cap .nm{color:#ffb43a}" +
    "#sxi .dots{position:absolute;bottom:7%;left:0;right:0;display:flex;gap:9px;justify-content:center}#sxi .dots i{width:5px;height:5px;border-radius:9px;background:var(--c);opacity:.35}#sxi .dots i.now{background:#ffb43a;opacity:1;box-shadow:0 0 9px #ffb43a}" +
    "#sxi button,#sxi input{font:inherit;color:inherit;background:#0b2017e6;border:1px solid var(--c);border-radius:12px;padding:11px 18px;box-shadow:0 0 14px #2dff8a33}#sxi input{width:100%;max-width:320px;text-align:center;user-select:text}" +
    "#sxi .skip{position:absolute;right:12px;top:calc(12px + env(safe-area-inset-top,0px));opacity:.6;font-size:14px}" +
    "#sxi .num{font-size:76px;font-weight:700;text-shadow:0 0 22px var(--c)}#sxi .big{font-size:min(22vw,96px);font-weight:700;color:#ffb43a;text-shadow:0 0 24px #ffb43a;animation:sxz 1.2s}@keyframes sxz{from{transform:scale(.3);opacity:0}}" +
    "#sxi .panel{width:100%;max-width:320px;text-align:left;background:#0b2017ee;border-radius:14px;padding:14px}#sxi .bar{height:8px;background:#1b3a2c;border-radius:9px;margin:4px 0 12px}#sxi .bar b{display:block;height:100%;width:0;background:var(--c);border-radius:9px;transition:width 1s}" +
    "#sxi .orb{padding:8px;width:30%;background:none;border:0;box-shadow:none}#sxi .orb i{display:block;width:58px;height:58px;margin:auto;border-radius:50%;background:var(--o);box-shadow:0 0 22px var(--o)}#sxi .orb.sel i{outline:2px solid #fff;outline-offset:4px}#sxi small{display:block;opacity:.65;font-size:13px}";

  CSS += "#sxi .core{position:absolute;left:50%;top:40%;width:62vw;height:62vw;max-width:300px;max-height:300px;transform:translate(-50%,-50%);border:0;pointer-events:none;transition:.6s}" +
    "#sxi .ap{position:absolute;left:50%;top:40%;width:58px;margin:-29px;font-size:10px;white-space:nowrap;transition:transform .9s cubic-bezier(.2,1.3,.4,1),opacity .5s;opacity:0;transform:scale(.1)}" +
    "#sxi .ap img,#sxi .ap b{width:46px;height:46px;border-radius:12px;display:block;margin:0 auto 3px;box-shadow:0 0 14px var(--c);line-height:46px;font-size:22px}#sxi .ap span{display:block;overflow:hidden;text-overflow:ellipsis}" +
    "#sxi .cnt{position:absolute;left:0;right:0;top:40%;transform:translateY(-50%);font-size:44px;font-weight:700;text-shadow:0 0 16px #000,0 0 20px var(--c)}";
  CSS += "#sxi .core{width:30vmin;height:30vmin}#sxi .cap{bottom:13%;font-size:clamp(17px,5vmin,30px)}#sxi .st{left:4%;right:4%}" +
    "#sxi .row{display:flex;gap:6px;overflow-x:auto;width:100%}#sxi .row .orb{flex:none;width:104px}" +
    "#sxi .go,#sxi input+button{background:var(--c);color:#04130b;border-radius:99px;font-weight:700}" +
    "#sxi .node{border-top:2px solid var(--c);padding:10px 8px;min-width:76px;font-size:14px;text-shadow:0 0 8px var(--c);animation:sxz .5s backwards}";
  CSS += "#sxi{font-family:Rajdhani,'Roboto Condensed',system-ui,sans-serif;font-weight:700}#sxi .core{width:15vmin;height:15vmin;transition:1s}#sxi .core.corner{left:88%;top:84%}" +
    "#sxi .cap.top{bottom:auto;top:7%}#sxi .top~.st{top:56%}#sxi .cnt small{font-size:16px}" +
    "#sxi .call{position:absolute;font-size:12px;border-bottom:1px solid #eafff3aa;width:22vw;text-align:left;animation:sxz .8s}#sxi .call b{font-size:19px;margin-right:4px}" +
    "#sxi .cal{position:absolute;right:2%;top:6%;width:33vmin;min-width:150px;background:#0c2419e8;border:1px solid #2dff8a44;border-radius:14px;padding:8px;text-align:left;font-size:3.6vmin}" +
    "#sxi .cal div{display:flex;justify-content:space-between;padding:1.1vmin 6px;margin-top:3px;border-radius:9px;background:#ffffff0a}#sxi .cal .on{background:#2dff8a26}#sxi .cal .ok i{color:var(--c)}" +
    "#sxi .vol{position:absolute;left:3%;top:10%;width:34vmin;background:#0c2419e8;border-radius:14px;padding:10px;text-align:right;font-size:9vmin}#sxi .vol s{display:block;height:8vmin;background:repeating-linear-gradient(90deg,var(--c) 0 3px,transparent 3px 7px);transition:width 1.1s;width:30%}" +
    "#sxi .win{position:absolute;left:8%;top:10%;width:52%;height:56%;overflow:hidden;background:#0c2419f0;border:1px solid var(--c);border-radius:12px;text-align:left;padding:0 14px;font-size:15px}#sxi .win p{margin:7px 0;border-bottom:1px solid #ffffff14;animation:sxz .4s backwards}";
  CSS += "#sxi .st input[type=password]{order:1;max-width:460px;border-bottom:3px solid #ffb43a}#sxi .st input[type=password]~button{order:2}#sxi .st input[type=password]+button{order:0;background:#0b2017;color:inherit}#sxi .top~.st:has(input){flex-direction:column;align-items:center;gap:8px;top:58%}#sxi .top~.st:has(input) button{padding:6px 18px}";
  var orb;
  function orbState(s) { try { orb.contentWindow.postMessage({ __orb: 1, fn: "setState", args: [s] }, "*"); } catch (e) {} }

  // the phone's real launcher apps fly out of the orb
  async function appShow() {
    var data;
    try { data = JSON.parse(J.native().introApps()); }
    catch (e) { var s = "Phone,Messages,Camera,Photos,Chrome,Maps,YouTube,WhatsApp,Gmail,Clock,Files,Music,Calendar,Settings,Contacts,Calculator,Notes,Store".split(","); data = { total: s.length, apps: s.map(function (n) { return { n: n }; }) }; }
    var w = root.clientWidth, h = root.clientHeight, list = data.apps.slice(0, 24), cnt = el("div", "cnt", "0"), els = [];
    orb.style.opacity = .25; root.appendChild(cnt);
    list.forEach(function (a, i) {
      var d = el("div", "ap"), ic;
      if (a.i) { ic = el("img"); ic.src = "data:image/png;base64," + a.i; }
      else { ic = el("b", "", a.n[0]); ic.style.background = "hsl(" + i * 47 % 360 + ",55%,38%)"; }
      d.appendChild(ic); d.appendChild(el("span", "", a.n)); root.appendChild(d); els.push(d);
      var inner = i < 9, k = inner ? i / 9 : (i - 9) / Math.max(1, list.length - 9), ang = k * 6.283 - 1.57, r = inner ? .25 : .42;
      setTimeout(function () { d.style.opacity = 1; d.style.transform = "translate(" + Math.cos(ang) * w * r + "px," + Math.sin(ang) * Math.min(h * r * .65, 260) + "px)"; cnt.textContent = Math.round(data.total * (i + 1) / list.length); }, 110 * i + 50);
    });
    await say("Yeh rahe tumhare apps. Inmein se koi bhi, bas bolo, main khol doonga.", 1);
    els.forEach(function (d) { d.style.transform = "scale(.1)"; d.style.opacity = 0; });
    await sleep(800);
    els.concat(cnt).forEach(function (d) { d.remove(); }); orb.style.opacity = 1;
  }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var P = [];
  function rnd(k) { var v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); }
  for (var n = 0; n < 260; n++) P.push({ arm: n % 17, q: Math.sqrt(rnd(n + 1)), j: (rnd(n + 900) - .5) * 1.6, c: n % 11 === 0 });
  function draw(now) {
    var w = cv.clientWidth, h = cv.clientHeight, d = 1, t = (now - t0) / 1000;
    if (cv.width !== Math.round(w * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
    cx.setTransform(d, 0, 0, d, 0, 0); cx.clearRect(0, 0, w, h); cx.globalCompositeOperation = "lighter";
    var x = w / 2, y = h * .4, R = Math.min(h * .62, w * .42), ring = mode === "ring", twist = mode === "burst" ? 0 : 1;
    var tails = [new Path2D(), new Path2D(), new Path2D()], white = new Path2D(), tint = new Path2D();
    P.forEach(function (p, i) {
      var r = ring ? R * (.6 + p.j * .08) : R * (.14 + .86 * p.q);
      var a = ring ? i * .00739 + t * .5 : p.arm / 17 * 6.283 + p.q * 2.7 * twist + p.j * .3 + t * .12;
      function at(k) { var rr = r - (ring ? 0 : k * R * .3 * p.q), aa = a - k * (ring ? .09 : .55 * twist); return [x + Math.cos(aa) * rr, y + Math.sin(aa) * rr * (ring ? 1 : .64)]; }
      var prev = at(1);
      for (var g = 0; g < 3; g++) { var next = at(1 - (g + 1) / 3); tails[g].moveTo(prev[0], prev[1]); tails[g].lineTo(next[0], next[1]); prev = next; }
      var dot = p.c ? tint : white, sz = p.c ? 2.3 : .7 + p.q * 1.1;
      dot.moveTo(prev[0] + sz, prev[1]); dot.arc(prev[0], prev[1], sz, 0, 7);
    });
    cx.strokeStyle = col; cx.lineWidth = .7;
    tails.forEach(function (path, g) { cx.globalAlpha = [.07, .18, .4][g]; cx.stroke(path); });
    cx.globalAlpha = .9; cx.fillStyle = "#eafff3"; cx.fill(white); cx.fillStyle = col; cx.fill(tint);
    var halo = cx.createRadialGradient(x, y, 0, x, y, R * .3); halo.addColorStop(0, col); halo.addColorStop(1, "transparent");
    cx.globalAlpha = .35; cx.fillStyle = halo; cx.fillRect(x - R, y - R, R * 2, R * 2); cx.globalAlpha = 1;
    if (!dead) raf = requestAnimationFrame(draw);
  }

  // caption words appear one by one (blur to sharp) while the line is spoken
  async function say(text, step) {
    if (dead) return new Promise(function () {});
    if (step != null) Array.prototype.forEach.call(dots.children, function (d, i) { d.className = i === step ? "now" : ""; });
    cap.textContent = "";
    var name = J.settings.get().userName;
    var spans = text.split(" ").map(function (word) {
      var bare = word.replace(/[.,?!:]/g, "");
      var s = el("span", /^(StonicX|Gemini|Friday|Venom|Jarvis|Ultron)$/.test(bare) ? "hi" : name && bare === name ? "nm" : "", word);
      cap.appendChild(s); cap.appendChild(document.createTextNode(" ")); return s;
    });
    var voiced = false;
    try { J.speech.stop(); J.speech.introSay(text); voiced = true; } catch (e) {}
    var wait = Date.now() + 2500;
    while (voiced && !J.speech.introStarted() && J.speech.speaking() && Date.now() < wait) await sleep(60);
    orbState("speaking");
    for (var i = 0; i < spans.length; i++) {
      spans[i].className += " on";
      if (!voiced || J.speech.speaking() || i < 2) await sleep(120 + spans[i].textContent.length * 42); else await sleep(40);
    }
    var end = Date.now() + 3500;
    do { await sleep(300); } while (J.speech.speaking() && Date.now() < end);
    orbState("idle"); await sleep(350);
  }

  // show controls, resolve with the tapped value
  function choose(items) {
    return new Promise(function (res) {
      stage.textContent = "";
      items.forEach(function (it) { var b = el("button", "", it[0]); if (it[2]) b.appendChild(el("small", "", it[2])); b.onclick = function () { stage.textContent = ""; res(it[1]); }; stage.appendChild(b); });
    });
  }
  function ask(placeholder, type, buttons) {
    var inp = el("input"); inp.type = type; inp.placeholder = placeholder;
    var p = choose(buttons);
    stage.insertBefore(inp, stage.firstChild);
    return p.then(function (v) { return { v: v, text: inp.value.trim() }; });
  }

  async function calibrate() {
    mode = "ring"; await say("Ab main khud ko is phone ke saath calibrate karta hoon.", 2);
    var data; try { data = JSON.parse(J.native().introApps()); } catch (e) { data = { total: 0, apps: [] }; }
    var names = data.apps.length ? data.apps.map(function (a) { return a.n; }) : ["Phone", "Messages", "Camera", "Photos", "Chrome", "Maps", "YouTube", "WhatsApp", "Gmail", "Files"];
    var cal = el("div", "cal"), head = el("div", "", "Calibration"), count = el("i", "", "0/5"); head.appendChild(count); cal.appendChild(head);
    var rows = ["✋ Haath", "👁 Aankhein", "🔊 Awaaz", "👂 Kaan", "☀ Roshni"].map(function (n) { var r = el("div", "", n); r.appendChild(el("i", "", "○")); cal.appendChild(r); return r; });
    mode = "spiral"; orb.classList.add("corner"); root.appendChild(cal);
    function on(i) { rows[i].className = "on"; }
    function ok(i) { rows[i].className = "ok"; rows[i].lastChild.textContent = "✓"; count.textContent = i + 1 + "/5"; }
    cv.style.opacity = .25;
    on(0); await say("Yeh rahe tumhare apps. Inhein main chala sakta hoon.", 2); ok(0);
    on(1); var win = el("div", "win"); root.appendChild(win);
    names.forEach(function (n, i) { var p = el("p", "", n); p.style.animationDelay = i * .18 + "s"; win.appendChild(p); });
    var sc = setInterval(function () { win.scrollTop += 3; }, 40);
    await say("Sabse pehle meri aankhein. Main tumhara phone dekh raha hoon.", 2); clearInterval(sc); win.remove(); ok(1);
    on(2); var vol = el("div", "vol", "30%"), bar = el("s"); vol.appendChild(bar); root.appendChild(vol);
    function level(v) { vol.firstChild.textContent = v + "%"; bar.style.width = v + "%"; }
    await say("Ab meri awaaz. Thodi dheemi,", 2); level(100);
    await say("aur thodi tez.", 2); level(60); await sleep(700); vol.remove(); ok(2);
    on(3); await say("Ab mere kaan. Tumhari baat sunne ke liye.", 2); ok(3);
    on(4); root.style.transition = "filter .9s"; root.style.filter = "brightness(.35)"; setTimeout(function () { root.style.filter = ""; }, 1800);
    await say("Ab light. Screen thodi dim, aur wapas.", 2); ok(4);
    await say("Calibration poora. Ab yeh phone mera ghar hai.", 3);
    cal.remove(); cv.style.opacity = 1; orb.classList.remove("corner");
  }

  async function brain() {
    if (J.settings.active().key || J.settings.gemKey()) return;
    var line = "Ab mera dimaag: Google Gemini. Uski ek muft chaabi chahiye.";
    cap.classList.add("top"); mode = "burst"; await say(line, 4);
    for (;;) {
      var r = await ask("② Create API key dabao, copy karke yahan daalo", "password", [["① Google AI Studio kholo", "get"], ["Check karo", "go"], ["Baad mein", "skip"]]);
      if (r.v === "skip") { cap.classList.remove("top"); mode = "spiral"; return; }
      if (r.v === "get") { window.open("https://aistudio.google.com/apikey", "_blank"); continue; }
      var key = J.settings.cleanKey(r.text);
      if (!key) continue;
      cap.textContent = "Jod raha hoon…";
      try {
        var res = await fetch(J.settings.PRESETS.gemini.base + "/models", { headers: { Authorization: "Bearer " + key } });
        if (!res.ok) { cap.textContent = "Yeh key nahi chali (" + res.status + "). Dobara paste karo."; continue; }
      } catch (e) { cap.textContent = "Internet nahi mil raha. Dobara try karo."; continue; }
      J.settings.save({ provider: "gemini", gemKey: key });
      J.settings.saveProvider({ key: key });
      cap.classList.remove("top"); mode = "spiral";
      await say("Dimaag jud gaya. Ab main soch sakta hoon.", 4);
      return;
    }
  }

  async function voice() {
    await say("Ab sabse zaroori cheez: tumhari awaaz.", 5);
    if (await choose([["Mic chalu karo", 1], ["Baad mein", 0]])) {
      cap.textContent = "Kuch bolo…";
      try { var heard = await J.speech.listen(); if (heard) cap.textContent = "Suna: " + heard; await sleep(900); }
      catch (e) { cap.textContent = "Mic abhi nahi chala. Baad mein settings se chalu kar sakte ho."; await sleep(1800); }
    }
    await say("Aur meri awaaz kahan se sunoge?", 5);
    var v = await choose([["Gemini awaaz", "gemini", "Asli jaisi, key chahiye"], ["Phone awaaz", "android", "Turant, bina key"]]);
    J.settings.save({ voiceEngine: v });
  }

  async function userName() {
    await say("Main tumhe kya bulaun?", 6);
    var r = await ask("Apna naam likho", "text", [["Yahi naam", 1]]);
    var n = r.text.slice(0, 24) || "boss";
    J.settings.save({ userName: n });
    cap.textContent = ""; stage.appendChild(el("div", "big", n)); await sleep(1600);
    await say(n + ". Ab yeh naam kabhi nahi bhoolunga.", 6);
    stage.textContent = "";
  }

  async function character() {
    var cols = ["#2dff8a", "#3de0ff", "#d65cff", "#ffa51f", "#ff3b4e"], list = window.JBus.FACES, pick = J.settings.get().face;
    await say("Ab tum chuno, main kaisa dikhun.", 7);
    await new Promise(function (res) {
      var row = el("div", "row"), ok = el("button", "go", "Yahi pakka");
      list.forEach(function (f, i) {
        var c = cols[i % cols.length], b = el("button", "orb"); b.style.setProperty("--o", c);
        b.appendChild(el("i")); b.appendChild(el("div", "", f.title));
        b.onclick = function () {
          pick = f.id; col = c; root.style.setProperty("--c", c); ok.textContent = f.title + " pakka";
          Array.prototype.forEach.call(row.children, function (x) { x.classList.remove("sel"); }); b.classList.add("sel");
        };
        row.appendChild(b);
      });
      ok.onclick = function () { stage.textContent = ""; res(); };
      stage.appendChild(row); stage.appendChild(ok);
    });
    J.settings.save({ face: pick }); J.ui.loadFace(pick);
    col = "#2dff8a"; root.style.setProperty("--c", col);
    await say("Theek hai, " + J.settings.get().userName + ". Ab main StonicX hoon.", 7);
  }

  async function finish() {
    mode = "burst";
    cap.classList.add("top");
    await say("Ab mujhe apne phone mein haath do. Apps, message, form, sab wahin hota hai.", 8);
    for (;;) {
      var c = await choose([["Screen control", 1, "Apps khud chalaun"], ["Floating orb", 2, "Har app ke upar"], ["Aage badho", 0]]);
      if (!c) break;
      try { if (c === 1) J.screen.openSettings(); else J.native().overlayStart(); } catch (e) {}
    }
    cap.classList.remove("top");
    await say("Aur yeh meri team hai. Bada kaam aaya, to sab ek saath lag jaate hain.", 9);
    ["Browser", "Coder", "Builder", "Screen", "Phone", "Memory"].forEach(function (n, i) { var m = el("div", "node", n); m.style.animationDelay = i * .15 + "s"; stage.appendChild(m); });
    await sleep(1200); stage.textContent = "";
    await say("Ab ek kaam do. Abhi karke dikhata hoon.", 10);
    var task = await choose([["Aaj ka plan banao", "Aaj ka plan banane mein meri madad karo"], ["Ek gaana chalao", "Mujhe ek gaana sunao, pehle pucho kaunsa"], ["Baad mein", ""]]);
    if (task) await say("Pakka. Poori tarah khulte hi sabse pehle yahi karunga.", 10);
    mode = "ring";
    await say("Main taiyaar hoon, " + J.settings.get().userName + ".", 11);
    return task;
  }

  function close(task) {
    if (dead) return;
    dead = true; cancelAnimationFrame(raf);
    J.settings.save({ introDone: true });
    J.speech.stop(); root.remove();
    if (J.wake) J.wake.sync();
    if (task && J.settings.active().key) J.app.handleText(task);
  }

  J.intro = {
    run: async function () {
      var css = el("style", "", CSS); document.head.appendChild(css);
      root = el("div"); root.id = "sxi"; cv = el("canvas"); cx = cv.getContext("2d");
      stage = el("div", "st"); cap = el("div", "cap"); dots = el("div", "dots");
      for (var i = 0; i < STEPS; i++) dots.appendChild(el("i"));
      orb = el("iframe", "core"); if (window.SXI_ORB) orb.srcdoc = window.SXI_ORB; else orb.src = "orb/orbj.html?ink=1";
      [cv, orb, stage, cap, dots].forEach(function (e) { root.appendChild(e); });
      root.addEventListener("pointerdown", function () { J.speech.unlock(); });
      var sk = el("button", "skip", "Skip ⏭"); sk.style.cssText = "z-index:5;opacity:.9;padding:9px 16px;font-size:15px";
      sk.onclick = function (e) { e.stopPropagation(); close(null); };
      root.appendChild(sk);
      document.body.appendChild(root);
      dead = false; mode = "spiral"; t0 = performance.now(); raf = requestAnimationFrame(draw);
      J.speech._warnedKey = true;
      await say("Namaste.", 0);
      await say("Main StonicX hoon. Aur aaj, pehli baar jaag raha hoon.", 0);
      await say("Pehle zara dekh loon, kahan aa gaya hoon.", 1);
      var calls = [[navigator.hardwareConcurrency || 8, "cores", "6%", "30%"], [(navigator.deviceMemory || 4) + (navigator.deviceMemory >= 8 ? "+" : ""), "GB RAM", "62%", "10%"]].map(function (c) {
        var d = el("div", "call"); d.appendChild(el("b", "", c[0])); d.appendChild(document.createTextNode(c[1])); d.style.left = c[2]; d.style.top = c[3]; root.appendChild(d); return d; });
      await sleep(1600); calls.forEach(function (d) { d.remove(); });
      var total = J.reg.count(), num = el("div", "num", "0"); stage.appendChild(num); var sub = el("small", "", "kaam, jo ab main kar sakta hoon"); stage.appendChild(sub);
      for (var k = 1; k <= 30; k++) { num.textContent = Math.round(total * k / 30); await sleep(40); }
      await say("Tumhara phone dekh liya. Ab " + total + " kaam mere haath mein hain.", 1);
      stage.textContent = "";
      await appShow(); await calibrate(); await brain(); await voice(); await userName(); await character();
      close(await finish());
    }
  };
})();
