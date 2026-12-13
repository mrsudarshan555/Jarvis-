/* Full chat page: the whole conversation on one screen, streaming text,
 * attachments, copy and clear. Voice keeps working; this is the readable
 * transcript the user can scroll back through. */
(function () {
  "use strict";
  var J = window.J;
  var live = "";

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function who(role) {
    if (role === "user") return J.t("chatYou");
    if (role === "jarvis") return J.t("chatStonicX");
    return J.t("chatSystem");
  }

  var C = J.chat = {
    isOpen: function () { return !$("chatPage").hidden; },
    open: function () {
      var tb = $("typebar");
      if (tb) { tb.hidden = true; var kb = $("kbBtn"); if (kb) kb.hidden = false; }
      if (J.ui && J.ui.closeTerm) J.ui.closeTerm();
      var panel = $("panel"); if (panel) panel.hidden = true;
      if (J.attach) J.attach.closeMenu();
      $("chatPage").hidden = false;
      $("chatMenu").hidden = true;
      $("chatSub").textContent = (J.settings.active && J.settings.active().model) || "";
      C.render();
    },
    close: function () {
      $("chatPage").hidden = true;
      $("chatMenu").hidden = true;
    },
    render: function () {
      var list = $("chatList");
      var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
      var rows = (J.log || []).map(function (m) {
        var role = m.role === "jarvis" ? "jarvis" : (m.role === "user" ? "user" : "sys");
        if (role === "sys") return '<div class="msg sys">' + esc(m.text) + "</div>";
        return '<div class="msg ' + role + '"><span class="who">' + esc(who(role)) + "</span>" + esc(m.text) + "</div>";
      });
      if (live) rows.push('<div class="msg jarvis live" id="chatLive"><span class="who">' + esc(who("jarvis")) + "</span>" + esc(live) + "</div>");
      if (!rows.length) rows.push('<div class="hint">' + esc(J.t("chatEmpty")) + "</div>");
      list.innerHTML = rows.join("");
      if (atBottom || live) list.scrollTop = list.scrollHeight;
      C.tray();
    },
    tray: function () {
      var box = $("chatTray"), n = J.attach ? J.attach.count() : 0;
      box.hidden = !n;
      if (!n) { box.innerHTML = ""; return; }
      box.innerHTML = J.attach.list().map(function (a, i) {
        var thumb = a.images && a.images[0] ? '<img alt="" src="data:image/jpeg;base64,' + a.images[0] + '">' : "";
        return '<div class="achip' + (a.kind === "text" ? " text" : "") + '" data-i="' + i + '" title="' + esc(a.kind === "text" ? J.t("pastePreviewTitle") : a.name) + '">' + thumb + '<span class="nm">' + esc(a.name) + '</span><button type="button" data-i="' + i + '" aria-label="remove">✕</button></div>';
      }).join("");
      Array.prototype.forEach.call(box.querySelectorAll(".achip"), function (c) {
        c.addEventListener("click", function (e) {
          if (e.target && e.target.tagName === "BUTTON") return;
          J.attach.preview(parseInt(c.getAttribute("data-i"), 10));
        });
      });
      Array.prototype.forEach.call(box.querySelectorAll("button"), function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          if (J.attach.remove) J.attach.remove(parseInt(b.getAttribute("data-i"), 10));
          C.tray();
        });
      });
    },
    send: function () {
      var inp = $("chatIn");
      var text = inp.value.trim();
      if (!text && !(J.attach && J.attach.count())) return;
      inp.value = "";
      inp.style.height = "";
      $("chatMenu").hidden = true;
      J.app.handleText(text);
    },
  };

  function init() {
    $("chatBtn").addEventListener("click", function () { C.open(); });
    $("chatClose").addEventListener("click", function () { C.close(); });
    $("chatForm").addEventListener("submit", function (e) { e.preventDefault(); C.send(); });
    $("chatIn").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); C.send(); }
    });
    $("chatIn").addEventListener("input", function () {
      this.style.height = "auto";
      this.style.height = Math.min(110, this.scrollHeight) + "px";
    });
    $("chatPlus").addEventListener("click", function () {
      $("chatMenu").hidden = !$("chatMenu").hidden;
    });
    Array.prototype.forEach.call($("chatMenu").querySelectorAll("button"), function (b) {
      b.addEventListener("click", async function () {
        $("chatMenu").hidden = true;
        await J.attach.pick(b.getAttribute("data-k"));
        C.tray();
      });
    });
    $("chatClear").addEventListener("click", function () {
      J.brain.clearHistory();
      if (J.clearLog) J.clearLog(); else J.log.length = 0;
      live = "";
      C.render();
      J.ui.toast(J.t("chatCleared"));
    });
    var copyHold = null, copyLong = false;
    function copyOut(text, msg) {
      if (!text) return;
      var done = function () { J.ui.toast(J.t(msg)); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      } else { fallbackCopy(text); done(); }
    }
    function fullChat() {
      var out = (J.log || []).map(function (m) {
        var role = m.role === "jarvis" ? "jarvis" : (m.role === "user" ? "user" : "sys");
        return who(role) + ":\n" + m.text;
      });
      if (live) out.push(who("jarvis") + ":\n" + live);
      copyOut(out.join("\n\n"), "chatCopiedAll");
    }
    function lastReply() {
      var last = null;
      for (var i = J.log.length - 1; i >= 0; i--) { if (J.log[i].role === "jarvis") { last = J.log[i].text; break; } }
      if (last == null) last = live;
      copyOut(last, "chatCopiedLast");
    }
    var cc = $("chatCopy");
    cc.addEventListener("pointerdown", function () {
      copyLong = false;
      clearTimeout(copyHold);
      copyHold = setTimeout(function () { copyLong = true; lastReply(); }, 550);
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) {
      cc.addEventListener(ev, function () { clearTimeout(copyHold); });
    });
    cc.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    cc.addEventListener("click", function () {
      if (copyLong) { copyLong = false; return; }
      fullChat();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && C.isOpen()) C.close();
    });
    J.on("log", function () { live = ""; if (C.isOpen()) C.render(); });
    J.on("chatStream", function (t) {
      live = t || "";
      if (C.isOpen()) {
        var el = $("chatLive");
        if (el) {
          el.textContent = "";
          el.innerHTML = '<span class="who">' + esc(who("jarvis")) + "</span>" + esc(live);
          var list = $("chatList"); list.scrollTop = list.scrollHeight;
        } else C.render();
      }
    });
    J.on("settings", function () {
      if (C.isOpen()) $("chatSub").textContent = J.settings.active().model;
    });

    // the Android share sheet / "process text" menu lands here
    var queued = null, tries = 0;
    function receive() {
      if (!queued) return;
      if (!J.ui || !J.app || !J.attach) {
        if (++tries > 40) { queued = null; return; }
        setTimeout(receive, 150); return;
      }
      var p = queued; queued = null;
      try {
        if (p.attachment && p.attachment.ok) J.attach.add(p.attachment);
        C.open();
        if (!p.text && (!p.attachment || !p.attachment.ok)) return;
        var inp = $("chatIn");
        if (inp) {
          inp.value = p.text || "";
          inp.dispatchEvent(new Event("input"));
        }
        if (p.error) J.ui.toast(p.error);
        else J.ui.toast(J.t("sharedIn"));
      } catch (e) { /* a bad share must never crash the app */ }
    }
    window.__jarvisShare = function (payload) {
      try { queued = typeof payload === "string" ? JSON.parse(payload) : payload; } catch (e) { return; }
      receive();
    };
  }
  function fallbackCopy(text) {
    var t = document.createElement("textarea");
    t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(t);
  }

  C.init = init;
})();
