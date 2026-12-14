/* Tests for the agent upgrade: markdown, files + shell tools, self-made tools, learning, saved chats, layout wiring.
 * The Termux side is the REAL termux/code_server.py running on a local port (needs python3; skipped without it). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WWW = path.join(ROOT, "app/src/main/assets/www");
const read = (p) => fs.readFileSync(path.join(WWW, p), "utf8");

function world({ native = null, base = "" } = {}) {
  const store = new Map();
  const vault = new Map();
  const listeners = {};
  const facts = [];
  const J = {
    ls: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    on: (e, f) => (listeners[e] = listeners[e] || []).push(f),
    emit: (e, a, b) => (listeners[e] || []).forEach((f) => f(a, b)),
    native: () => native,
    log: [], t: (k) => k,
    settings: { get: () => ({ autoLearn: true }), active: () => ({ key: "k", model: "m" }), save() {} },
    vault: {
      read: async (p) => (vault.has(p) ? vault.get(p) : null),
      write: async (p, c) => { vault.set(p, c); },
      list: async (d) => [...vault.keys()].filter((k) => k.startsWith(d + "/")),
      remove: async (p) => vault.delete(p),
    },
    rstore: { addFact: (t) => { const f = { id: "f" + facts.length, text: t }; facts.push(f); return f; }, allFacts: () => facts.slice() },
    saveLog() {}, clearLog() { J.log.length = 0; },
  };
  const ctx = { console, setTimeout, clearTimeout, Promise, JSON, Math, Date, AbortController, fetch, J,
    STONICX_CODE_BASE: base || undefined, document: { addEventListener() {}, documentElement: { classList: { contains: () => false } } } };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  const vmc = vm.createContext(ctx);
  ctx.run = (rel) => vm.runInContext(read(rel), vmc, { filename: rel });
  ctx.vault = vault; ctx.facts = facts; ctx.listeners = listeners;
  ctx.run("js/registry.js");
  J.brain = { runTool: (n, a, c) => J.reg.run(n, a, c), history: () => [], complete: async () => "[]" };
  return ctx;
}

test("markdown: escapes HTML, renders code/lists/links, survives an unfinished code block", () => {
  const w = world(); w.run("js/md.js");
  const r = w.J.md.render;
  assert.ok(!r("<script>alert(1)</script>").includes("<script>"));
  assert.ok(r("**bold** and `code`").includes("<strong>bold</strong>"));
  assert.ok(r("- a\n- b").includes("<ul><li>a</li><li>b</li></ul>"));
  assert.ok(r("1. a\n2. b").includes("<ol>"));
  assert.ok(r("[x](https://a.b/c)").includes('href="https://a.b/c"'));
  assert.ok(!r("[x](javascript:alert(1))").includes("<a "), "only http(s) links");
  const code = r("```python\nprint('<hi>')\n```");
  assert.ok(code.includes("mdcode") && code.includes("&lt;hi&gt;"));
  assert.ok(r("```js\nlet a = 1").includes("let a = 1"), "streaming: open fence still renders");
  assert.ok(r("| a | b |\n|---|---|\n| 1 | 2 |").includes("<table>"));
});

test("files + shell: the real Termux engine, phone-storage routing, permission hint, confirm before delete", async (t) => {
  if (spawnSync("python3", ["--version"]).status !== 0) return t.skip("python3 missing");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sx-home-"));
  const port = 47900 + Math.floor(Math.random() * 90);
  const srv = spawn("python3", ["-I", path.join(ROOT, "app/src/main/assets/termux/code_server.py")],
    { env: { ...process.env, HOME: home, STONICX_CODE_PORT: String(port), STONICX_CODE_HOME: path.join(home, "ws") }, stdio: "ignore" });
  try {
    const base = "http://127.0.0.1:" + port;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch (e) {} await new Promise((r) => setTimeout(r, 100)); }
    const phone = fs.mkdtempSync(path.join(os.tmpdir(), "sx-phone-"));
    fs.writeFileSync(path.join(phone, "a.txt"), "hello phone\n");
    const calls = [];
    const native = {
      fsOp(j) {
        const o = JSON.parse(j); calls.push(o.op);
        if (o.path.includes("/locked")) return JSON.stringify({ ok: false, error: "cannot read this folder (no permission?): " + o.path });
        if (o.op === "list") return JSON.stringify({ ok: true, path: o.path, items: fs.readdirSync(o.path).map((n) => ({ name: n, dir: false, size: 3 })) });
        if (o.op === "read") return JSON.stringify({ ok: true, path: o.path, size: 12, text: fs.readFileSync(o.path, "utf8") });
        return JSON.stringify({ ok: false, error: "unsupported in mock" });
      },
      allFilesStatus: () => JSON.stringify({ granted: false, home: phone }),
      allFilesRequest() { calls.push("request"); },
    };
    const w = world({ native, base });
    w.run("js/fs.js");
    const R = (n, a) => w.J.reg.run(n, a);

    assert.match(await R("fs_status", {}), /Termux engine: running/);
    assert.match(await R("fs_list", { path: phone }), /a\.txt/, "absolute paths go to phone storage");
    assert.match(await R("fs_read", { path: path.join(phone, "a.txt") }), /hello phone/);
    assert.ok(calls.includes("list") && calls.includes("read"));

    // Termux home: write, read with line numbers, exact edit, search
    assert.match(await R("fs_write", { path: "~/proj/app.py", content: "x = 1\nprint(x)\n" }), /OK wrote/);
    assert.match(await R("fs_read", { path: "~/proj/app.py", lines: 5 }), /1\tx = 1/);
    assert.match(await R("fs_edit", { path: "~/proj/app.py", old: "x = 1", new: "x = 42" }), /OK edited/);
    assert.match(await R("fs_edit", { path: "~/proj/app.py", old: "nope", new: "y" }), /ERROR.*not found/);
    assert.match(await R("fs_search", { path: "~/proj", text: "x = 42" }), /app\.py:1/);

    // shell: python from the engine, cwd is remembered, exit codes show
    const out = await R("shell_run", { command: "cd proj && python3 app.py" , cwd: "~" });
    assert.match(out, /42/); assert.match(out, /cwd .*proj/);
    assert.match(await R("shell_run", { command: "pwd" }), /proj/, "folder is remembered");
    assert.match(await R("shell_run", { command: "exit 3" }), /exit 3/);
    assert.match(await R("shell_python", { code: "print(6*7)" }), /42/);
    assert.match(await R("shell_install", { name: "foo; rm -rf /" }), /ERROR.*package names/);

    // delete needs a yes first; protected folders are refused
    assert.match(await R("fs_delete", { path: "~/proj/app.py" }), /NOT DELETED/);
    assert.match(await R("fs_delete", { path: "~/proj/app.py", confirm: true }), /OK deleted/);
    assert.match(await R("fs_delete", { path: "/sdcard", confirm: true, recursive: true }), /ERROR|refusing/);

    // blocked folder: the permission hint appears and the request tool opens Android's screen
    assert.match(await R("fs_list", { path: "/sdcard/locked" }), /All files access/);
    assert.match(await R("fs_request_access", {}), /OPENED/);
    assert.ok(calls.includes("request"));
  } finally { srv.kill(); }
});

test("custom tools: shell values are quoted, built-in names are protected, recipes validate, aliases merge, all survive a restart", async () => {
  const w = world();
  const ran = [];
  w.J.reg.add("base", [
    { type: "function", function: { name: "phone_open_app", description: "open", parameters: { type: "object", properties: { name: { type: "string" } } } } },
    { type: "function", function: { name: "shell_run", description: "sh", parameters: { type: "object", properties: {} } } },
  ], async (n, a) => { ran.push([n, a]); return "ran " + n; }, { core: [] });
  w.J.fs = {};
  w.run("js/customtools.js");
  await w.J.custom.ready;
  const R = (n, a) => w.J.reg.run(n, a);

  assert.match(await R("tool_create", { name: "phone_open_app", description: "x", kind: "prompt", template: "hi" }), /already a built-in/);
  assert.match(await R("tool_create", { name: "Bad Name", description: "x", kind: "prompt", template: "hi" }), /snake_case/);
  assert.match(await R("tool_create", { name: "greet_file", description: "show a file", kind: "shell", template: "cat {{path}}", params: { path: "file" }, aka: ["file dikhao"] }), /^OK/);
  await R("greet_file", { path: "a'; rm -rf ~ #" });
  assert.equal(ran.at(-1)[0], "shell_run");
  assert.equal(ran.at(-1)[1].command, "cat 'a'\\''; rm -rf ~ #'", "the value is one quoted word, never shell syntax");

  assert.match(await R("tool_create", { name: "bad_ph", description: "x", kind: "shell", template: "echo {{missing}}" }), /without a params/);
  assert.match(await R("tool_create", { name: "bad_recipe", description: "x", kind: "recipe", steps: [{ tool: "no_such", args: {} }] }), /not an existing tool/);
  assert.match(await R("tool_create", { name: "open_two", description: "open an app", kind: "recipe", params: { app: "app" }, steps: [{ tool: "phone_open_app", args: { name: "{{app}}" } }] }), /^OK/);
  await R("open_two", { app: "WhatsApp" });
  assert.equal(JSON.stringify(ran.at(-1)), JSON.stringify(["phone_open_app", { name: "WhatsApp" }]));
  assert.match(await R("open_two", { app: "X" }).then(String), /1\. phone_open_app/);

  assert.match(await R("tool_alias_add", { tool: "phone_open_app", aka: ["kholo bhai"], when: "any app" }), /^OK/);
  assert.ok(w.J.reg.hintOf("phone_open_app").aka.includes("kholo bhai"));
  assert.match(await R("tool_alias_add", { tool: "nope", aka: ["x"] }), /ERROR/);
  assert.match(await R("tool_delete", { name: "greet_file" }), /NOT DELETED/);

  // "restart": a fresh world reading the same vault brings everything back
  const w2 = world(); w2.vault.set("Tools/custom-tools.json", w.vault.get("Tools/custom-tools.json")); w2.vault.set("Tools/tool-aliases.json", w.vault.get("Tools/tool-aliases.json"));
  w2.J.reg.add("base", [{ type: "function", function: { name: "phone_open_app", description: "open", parameters: { type: "object", properties: {} } } }], async () => "ok", { core: [] });
  w2.J.fs = {}; w2.run("js/customtools.js"); await w2.J.custom.ready;
  assert.ok(w2.J.reg.has("greet_file") && w2.J.reg.has("open_two"));
  assert.ok(w2.J.reg.hintOf("phone_open_app").aka.includes("kholo bhai"));
  assert.match(await w2.J.reg.run("tool_delete", { name: "greet_file", confirm: true }), /OK: deleted/);
  assert.ok(!w2.J.reg.has("greet_file"));
});

test("learning: dedupes, never keeps secrets, learn_now saves a note and reads the chat", async () => {
  const w = world();
  w.J.brain.history = () => [{ role: "user", content: "mera naam Sudarshan hai aur mujhe chai pasand hai" }, { role: "assistant", content: "ok" }];
  w.J.brain.complete = async () => 'Sure: ["User ka naam Sudarshan hai", "User ko chai pasand hai", "Password hai hunter2", "x"]';
  w.run("js/learn.js");
  const L = w.J.learn;
  assert.equal(L.similar("User ko chai pasand hai", ["User ko chai bahut pasand hai"]), true);
  assert.equal(L.similar("User drives a Tata", ["User ko chai pasand hai"]), false);
  assert.equal(JSON.stringify(L.parseList('noise ["a b c d e f", 3] tail')), JSON.stringify(["a b c d e f"]));
  assert.ok(L.cues.test("mera naam Sudarshan hai") && L.cues.test("yaad rakhna") && !L.cues.test("what time is it"));
  const r = await w.J.reg.run("learn_now", {});
  assert.match(r, /SAVED 2/);
  assert.equal(w.facts.length, 2, "the password line and the one-letter line were dropped");
  assert.match(await w.J.reg.run("learn_now", { note: "User ko chai pasand hai" }), /Already known/);
  assert.match(await w.J.reg.run("learn_now", { note: "my api key is sk-abcdefghijkl" }), /NOT SAVED/);
  assert.match(await w.J.reg.run("learn_now", { note: "Lesson: reply short in Hindi" }), /SAVED/);
});

test("saved chats: New chat keeps the old one, and it can be opened again", async () => {
  const w = world();
  let hist = [{ role: "user", content: "pehla sawal" }, { role: "assistant", content: "pehla jawab -- with dashes <!-- x -->" }];
  w.J.brain = { history: () => hist.slice(), clearHistory() { hist = []; }, setHistory(m) { hist = m; } };
  w.J.log.push({ role: "user", text: "pehla sawal" });
  w.run("js/chats.js");
  const p = await w.J.chats.start();
  assert.match(p, /^Chats\/\d{4}-\d{2}-\d{2} \d{4} pehla sawal\.md$/);
  assert.equal(hist.length, 0);
  const list = await w.J.chats.list();
  assert.equal(list[0].title, "pehla sawal");
  const n = await w.J.chats.open(list[0].path);
  assert.equal(n, 2);
  assert.equal(hist[1].content, "pehla jawab -- with dashes <!-- x -->");
});

test("wiring: phone layout, files access, scripts and prompt are all hooked up", () => {
  const html = read("index.html");
  const order = ["js/fs.js", "js/learn.js", "js/toolguide.js", "js/customtools.js", "js/md.js", "js/chat.js", "js/chats.js", "js/layout.js", "js/ui.js"];
  let last = -1;
  for (const f of order) { const i = html.indexOf('src="' + f + '"'); assert.ok(i > last, f + " must load after the previous one"); last = i; }
  assert.ok(html.includes("css/phone.css") && html.includes("J.layout.apply()"));
  const man = fs.readFileSync(path.join(ROOT, "app/src/main/AndroidManifest.xml"), "utf8");
  assert.ok(man.includes("MANAGE_EXTERNAL_STORAGE"));
  const kt = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt"), "utf8");
  for (const f of ["fun fsOp", "fun allFilesStatus", "fun allFilesRequest", "fun setOrientation"]) assert.ok(kt.includes(f), f);
  assert.ok(fs.existsSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/FsBridge.kt")));
  const css = read("css/phone.css");
  assert.ok(css.includes("html.phoneui #stage") && css.includes("#puiDrawer"));
  assert.ok(read("js/persona.js").includes("agentNote") && read("js/toolguide.js").includes("CODING AGENT"));
  assert.ok(!/the JARVIS overlay/.test(read("js/roamies.js")), "error messages use the StonicX name");
  for (const k of ["setLayout", "phNewChat", "phHelloMorning", "memAutoLearn"]) { assert.ok(read("js/lang/en.js").includes(k + ":") && read("js/lang/hi.js").includes(k + ":"), k); }
});
