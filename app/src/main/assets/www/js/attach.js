/* Attach (+): send a camera photo, a picture or a file with the next message.
 * Pictures go to the model as images (a vision model is needed), text files / .docx are added as text,
 * PDF pages are turned into pictures by the Android app. */
(function () {
  "use strict";
  var J = window.J;
  var items = [], picking = false, menu = null, tray = null;
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  /* ---- desktop/browser fallback (the Android app uses its own picker) ---- */
  function browserPick(kind) {
    return new Promise(function (resolve) {
      var inp = document.createElement("input");
      inp.type = "file"; inp.accept = kind === "image" || kind === "camera" ? "image/*" : "*/*";
      if (kind === "camera") inp.setAttribute("capture", "environment");
      inp.onchange = function () {
        var f = inp.files && inp.files[0];
        if (!f) return resolve({ ok: false, message: "cancelled" });
        var rd = new FileReader();
        if (/^image\//.test(f.type)) {
          rd.onload = function () {
            var im = new Image();
            im.onload = function () {
              var k = Math.min(1, 1280 / Math.max(im.width, im.height)), c = document.createElement("canvas");
              c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
              c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
              resolve({ ok: true, name: f.name, kind: "image", images: [c.toDataURL("image/jpeg", 0.8).split(",")[1]] });
            };
            im.onerror = function () { resolve({ ok: false, message: "not a picture" }); };
            im.src = rd.result;
          };
          rd.readAsDataURL(f);
        } else {
          rd.onload = function () { resolve({ ok: true, name: f.name, kind: "text", text: String(rd.result).slice(0, 400000) }); };
          rd.readAsText(f);
        }
      };
      inp.click();
    });
  }

  function render() {
    if (!tray) return;
    tray.innerHTML = items.map(function (a, i) {
      var thumb = a.images && a.images[0]
        ? '<img alt="" src="data:image/jpeg;base64,' + a.images[0] + '">'
        : '<span class="ico">' + (a.kind === "text" ? "📝" : "📄") + '</span>';
      return '<div class="achip' + (a.kind === "text" ? " text" : "") + '" data-i="' + i + '" title="' + esc(a.kind === "text" ? J.t("pastePreviewTitle") : (a.savedPath || a.name)) + '">' + thumb + '<span class="nm">' + esc(a.name) + (a.pages > 1 ? " (" + a.pages + ")" : "") + '</span><button type="button" data-i="' + i + '" aria-label="remove">✕</button></div>';
    }).join("");
    Array.prototype.forEach.call(tray.querySelectorAll(".achip"), function (c) {
      c.addEventListener("click", function (e) {
        if (e.target && e.target.tagName === "BUTTON") return;
        A.preview(parseInt(c.getAttribute("data-i"), 10));
      });
    });
    Array.prototype.forEach.call(tray.querySelectorAll("button"), function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); items.splice(parseInt(b.getAttribute("data-i"), 10), 1); render(); });
    });
  }

  var pasteOv = null;
  function ensurePasteOverlay() {
    if (pasteOv) return pasteOv;
    pasteOv = document.createElement("div");
    pasteOv.id = "pasteOv"; pasteOv.hidden = true;
    pasteOv.innerHTML = '<div id="pasteCard"><div id="pasteHead"><div id="pasteTitle"></div><button type="button" id="pasteClose" aria-label="close">✕</button></div><pre id="pasteText"></pre></div>';
    document.body.appendChild(pasteOv);
    pasteOv.addEventListener("click", function (e) { if (e.target === pasteOv) pasteOv.hidden = true; });
    pasteOv.querySelector("#pasteClose").addEventListener("click", function () { pasteOv.hidden = true; });
    return pasteOv;
  }
  function showTypebar() {
    if (J.chat && J.chat.isOpen()) return;      // the full chat page has its own composer
    var tb = $("typebar"); if (!tb) return;
    tb.hidden = false; $("bar").style.display = "none";
  }

  var A = J.attach = {
    count: function () { return items.length; },
    busy: function () { return picking; },
    list: function () { return items.slice(); },
    clear: function () { items = []; render(); },
    remove: function (i) { items.splice(i, 1); render(); },
    take: function () { var t = items; items = []; render(); return t; },
    // used by the share sheet: queue an incoming picture/file with the next message
    add: function (r) {
      if (!r || !r.ok) return;
      if (items.length >= 5) items.shift();
      items.push({ name: r.name || "file", kind: r.kind, images: r.images || [], text: r.text || "", truncated: !!r.truncated, pages: r.pages || 0, savedPath: r.savedPath || "" });
      render();
    },
    preview: function (i) {
      var a = items[i];
      if (!a || !a.text) return;
      var ov = ensurePasteOverlay();
      ov.querySelector("#pasteTitle").textContent = (a.kind === "text" ? J.t("pastePreviewTitle") : a.name) + " · " + a.text.length + (a.truncated ? "+" : "") + " chars";
      ov.querySelector("#pasteText").textContent = a.text;
      ov.hidden = false;
      ov.querySelector("#pasteText").scrollTop = 0;
    },
    // A long paste becomes a chip instead of a wall of text in the input box.
    offerText: function (text) {
      text = String(text || "");
      if (!text) return false;
      var long = text.length >= 200 || text.split(/\r?\n/).length >= 4;
      if (!long) return false;
      var clipped = text.slice(0, 400000);
      A.add({ ok: true, name: J.t("pastePreviewTitle") + " · " + text.length + " chars", kind: "text", text: clipped, truncated: clipped.length < text.length });
      J.ui.toast(J.t("longPasteAttached"));
      if (J.chat && J.chat.isOpen()) J.chat.tray(); else showTypebar();
      return true;
    },
    pick: async function (kind) {
      if (picking) return;
      picking = true; A.closeMenu();
      try {
        var r;
        var n = J.native && J.native();
        if (n && n.pickAttach) r = await J.proj.ask(function (id) { n.pickAttach(id, kind); }, 600000);
        else r = await browserPick(kind);
        showTypebar();
        if (!r || !r.ok) { if (r && r.message && r.message !== "cancelled") J.ui.toast(r.message); return; }
        if (items.length >= 5) items.shift();
        items.push({ name: r.name || "file", kind: r.kind, images: r.images || [], text: r.text || "", truncated: !!r.truncated, pages: r.pages || 0, savedPath: r.savedPath || "" });
        render();
        if (r.savedPath) J.ui.toast("Photo saved: " + r.savedPath);
        if (r.note) J.ui.toast(r.note);
        if (J.chat && J.chat.isOpen()) J.chat.tray();
      } finally {
        picking = false;
        var ti = $("typeIn");
        if (J.chat && J.chat.isOpen()) { var ci = $("chatIn"); if (ci) ci.focus(); }
        else if (ti) ti.focus();
      }
    },
    openMenu: function () { if (menu) menu.hidden = false; },
    closeMenu: function () { if (menu) menu.hidden = true; },
    init: function () {
      var tb = $("typebar"); if (!tb || $("attachBtn")) return;
      var b = document.createElement("button");
      b.type = "button"; b.id = "attachBtn"; b.setAttribute("aria-label", "attach"); b.textContent = "+";
      tb.insertBefore(b, tb.firstChild);
      menu = document.createElement("div"); menu.id = "attachMenu"; menu.hidden = true;
      menu.innerHTML = '<button type="button" data-k="camera">📷 ' + esc(J.t("attCamera")) + '</button>' +
        '<button type="button" data-k="image">🖼 ' + esc(J.t("attPhoto")) + '</button>' +
        '<button type="button" data-k="file">📄 ' + esc(J.t("attFile")) + '</button>';
      tb.appendChild(menu);
      tray = document.createElement("div"); tray.id = "attachTray"; tb.appendChild(tray);
      ["chatIn", "typeIn"].forEach(function (id) {
        var el = $(id); if (!el) return;
        el.addEventListener("paste", function (e) {
          var txt = e.clipboardData && e.clipboardData.getData("text/plain");
          if (txt && A.offerText(txt)) { e.preventDefault(); }
        });
      });
      b.addEventListener("click", function () { menu.hidden = !menu.hidden; });
      Array.prototype.forEach.call(menu.querySelectorAll("button"), function (x) {
        x.addEventListener("click", function () { A.pick(x.getAttribute("data-k")); });
      });
    },
  };
})();
