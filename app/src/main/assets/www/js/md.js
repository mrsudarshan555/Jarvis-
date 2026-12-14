/* Markdown for chat replies: small, safe (everything is escaped first), streaming-friendly (an unfinished
 * code block or list still renders). Supports headings, bold/italic, inline code, fenced code with a Copy button,
 * lists, quotes, tables, rules and http(s) links. */
(function () {
  "use strict";
  var J = window.J = window.J || {};

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function inline(raw) {
    var s = esc(raw), codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (m, c) { codes.push(c); return "\u0000" + (codes.length - 1) + "\u0000"; });
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?![*\w])/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    return s.replace(/\u0000(\d+)\u0000/g, function (m, i) { return "<code>" + codes[+i] + "</code>"; });
  }
  function cells(line) {
    return line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map(function (c) { return c.trim(); });
  }
  function render(src) {
    var lines = String(src == null ? "" : src).replace(/\r/g, "").split("\n"), out = [], i = 0;
    function para(buf) { if (buf.length) out.push("<p>" + buf.map(inline).join("<br>") + "</p>"); }
    var buf = [];
    while (i < lines.length) {
      var ln = lines[i], m;
      if ((m = /^\s*```\s*([\w+#.-]*)\s*$/.exec(ln))) {                 // fenced code, closed or still streaming
        para(buf); buf = [];
        var body = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i++; }
        i++;
        out.push('<div class="mdcode"><div class="mdcodeHead"><span>' + esc(m[1] || "code") + '</span><button type="button" class="mdcopy">Copy</button></div><pre><code>' + esc(body.join("\n")) + "</code></pre></div>");
        continue;
      }
      if ((m = /^(#{1,4})\s+(.*)$/.exec(ln))) { para(buf); buf = []; var lv = Math.min(4, m[1].length) + 1; out.push("<h" + lv + ">" + inline(m[2]) + "</h" + lv + ">"); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { para(buf); buf = []; out.push("<hr>"); i++; continue; }
      if (/^\s*>\s?/.test(ln)) {
        para(buf); buf = [];
        var q = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        out.push("<blockquote>" + q.map(inline).join("<br>") + "</blockquote>");
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(ln)) {
        para(buf); buf = [];
        var ord = /^\s*\d+[.)]\s+/.test(ln), items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          items.push("<li>" + inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "")) + "</li>"); i++;
        }
        out.push((ord ? "<ol>" : "<ul>") + items.join("") + (ord ? "</ol>" : "</ul>"));
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(ln) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        para(buf); buf = [];
        var head = cells(ln), rows = [];
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        out.push('<div class="mdtable"><table><thead><tr>' + head.map(function (c) { return "<th>" + inline(c) + "</th>"; }).join("") + "</tr></thead><tbody>" +
          rows.map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + inline(c) + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>");
        continue;
      }
      if (!ln.trim()) { para(buf); buf = []; i++; continue; }
      buf.push(ln); i++;
    }
    para(buf);
    return out.join("");
  }

  J.md = { render: render, inline: inline, esc: esc };

  // Copy buttons inside rendered code blocks (one handler for the whole page)
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest(".mdcopy") : null;
    if (!b) return;
    var code = b.parentNode && b.parentNode.parentNode && b.parentNode.parentNode.querySelector("code");
    var text = code ? code.textContent : "";
    function done() { b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; }, 1400); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, done); return; }
    } catch (x) {}
    var ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (x) {}
    document.body.removeChild(ta); done();
  });
})();
