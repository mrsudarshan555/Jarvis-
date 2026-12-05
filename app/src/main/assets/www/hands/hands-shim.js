/*
 * barehands on the phone: there is no Python server here, so this shim answers
 * the five endpoints the original stage.html asks for, straight from the app's
 * Markdown vault and the live voice bus. The stage itself is untouched.
 */
(function () {
  "use strict";
  var realFetch = window.fetch.bind(window);
  var cmds = [];

  // The page (and the AI tool) can drop board commands here; the stage's
  // /state heartbeat picks them up exactly like the desktop server did.
  window.addEventListener("message", function (e) {
    try {
      var d = e.data;
      if (d && d.type === "jarvis-cmd" && d.cmd && d.cmd.a && cmds.length < 40) cmds.push(d.cmd);
    } catch (err) {}
  });
  try { if (window.parent !== window) window.parent.postMessage({ type: "jarvis-hands-ready" }, "*"); } catch (e) {}

  function parentJ() {
    try { return window.parent !== window ? (window.parent.J || null) : null; }
    catch (e) { return null; }
  }
  function bus() {
    try { return window.parent !== window ? (window.parent.JBus || null) : null; }
    catch (e) { return null; }
  }
  function json(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  }
  function text(s) {
    return new Response(s, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  function pathOf(input) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    try { return new URL(url, location.href); } catch (e) { return new URL(location.href); }
  }

  function countTree(t, isProps) {
    var dirs = 0, leaves = 0;
    (function walk(d) {
      dirs += d.dirs.length;
      leaves += (isProps ? (d.items || []) : (d.notes || [])).length;
      d.dirs.forEach(walk);
    })(t);
    return { dirs: dirs, leaves: leaves };
  }

  function buildTree(paths) {
    var root = { name: "Notes", notes: [], dirs: [] };
    var dirMap = { "": root };
    function dirFor(parts) {
      var key = "", d = root;
      for (var i = 0; i < parts.length; i++) {
        key += (key ? "/" : "") + parts[i];
        if (!dirMap[key]) {
          var sub = { name: parts[i], notes: [], dirs: [] };
          d.dirs.push(sub);
          dirMap[key] = sub;
        }
        d = dirMap[key];
      }
      return d;
    }
    paths.forEach(function (p) {
      p = String(p).replace(/\\/g, "/");
      if (!/\.md$/i.test(p)) return;
      if (/(^|\/)CLAUDE\.md$/i.test(p)) return;      // the AI's boot file is not a note
      if (/(^|\/)\./.test(p)) return;
      var parts = p.split("/");
      var name = parts.pop();
      dirFor(parts).notes.push({
        title: name.replace(/\.md$/i, ""),
        file: "0/" + p
      });
    });
    function sort(d) {
      d.notes.sort(function (a, b) { return a.title.localeCompare(b.title); });
      d.dirs.sort(function (a, b) { return a.name.localeCompare(b.name); });
      d.dirs.forEach(sort);
      return d;
    }
    return sort(root);
  }

  window.fetch = function (input, init) {
    var u = pathOf(input);
    var path = u.pathname;
    var J = parentJ();

    // the barehands config is just the app itself
    if (path === "/config") {
      return Promise.resolve(json({
        name: (J && J.settings && J.settings.get().name) || "STONICX",
        orbs: [
          { title: "Notes", kind: "notes" },
          { title: "Props", kind: "media" }
        ]
      }));
    }

    if (path === "/tree") {
      if (!J || !J.vault) return Promise.resolve(json({ name: "Notes", notes: [], dirs: [] }));
      var orb = u.searchParams.get("orb") || "0";
      if (orb !== "0") return Promise.resolve(json({ name: "?", notes: [], dirs: [] }, 404));
      return Promise.resolve(J.vault.list("")).then(function (files) {
        var tree = buildTree(files || []);
        var c = countTree(tree, false);
        if (!c.leaves && !c.dirs) {
          tree.dirs.push({
            name: "Start here",
            notes: [{ title: "YOUR NOTES", file: "start" }],
            dirs: []
          });
        }
        return json(tree);
      }).catch(function () {
        return json({ name: "Notes", notes: [], dirs: [] });
      });
    }

    if (path === "/note") {
      var f = u.searchParams.get("f") || "";
      if (f === "start") {
        return Promise.resolve(text(
          "YOUR NOTES\n\n" +
          "Whatever you write in StonicX's Memory tab appears here as glass cards.\n" +
          "Pinch a card to grab it, move your hand to carry it, tap to open it.\n\n" +
          "Ask StonicX to write a note and it lands in this vault.\n" +
          "CLAUDE.md stays hidden: it is the app's boot file, not a note."
        ));
      }
      var rel = f.replace(/^0\//, "");
      if (!J || !J.vault || !rel) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(J.vault.read(rel)).then(function (body) {
        return body == null ? new Response("not found", { status: 404 }) : text(body);
      }).catch(function () {
        return new Response("not found", { status: 404 });
      });
    }

    if (path === "/props") {
      // same two folders the desktop media airlock ships with
      return Promise.resolve(json({
        name: "Props",
        items: [],
        dirs: [
          { name: "fx", items: ["fx/fireball.png"], dirs: [] },
          { name: "misc", items: ["misc/glass-hands.png"], dirs: [] }
        ]
      }));
    }

    if (path === "/orb") {
      var b = bus();
      var snap = b ? b.snapshot() : { state: "idle", alert: false, samples: null };
      return Promise.resolve(json({
        state: snap.state || "idle",
        mood: snap.alert ? "red" : "green",
        wave: snap.state === "speaking" && snap.samples ? snap.samples : null
      }));
    }

    if (path === "/state") {
      // the tracker's heartbeat (POST) and the render mirror (GET). The phone
      // is the only viewer, so there is no second page to mirror to.
      if (init && String(init.method || "").toUpperCase() === "POST") {
        var out = {};
        if (cmds.length) out.cmds = cmds.splice(0, 8);
        return Promise.resolve(json(out));
      }
      return Promise.resolve(json({ items: [], cursors: [] }));
    }

    if (path === "/cmd") {
      try {
        var cmd = JSON.parse(init && init.body || "{}");
        if (cmd && cmd.a && cmds.length < 40) cmds.push(cmd);
      } catch (e) {}
      return Promise.resolve(new Response(null, { status: 204 }));
    }

    return realFetch(input, init);
  };
})();
