/* Offline test suite for the phone app's web layer and build wiring.
 * Run: node --test tests/
 * No browser, no network: every module gets a tiny fake window/document and
 * the files they read are served from the real assets folder. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WWW = path.join(ROOT, "app/src/main/assets/www");
const read = (p) => fs.readFileSync(path.join(WWW, p), "utf8");
const readRaw = (p) => fs.readFileSync(p, "utf8");

function fakeLocalStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function fakeDoc() {
  const els = {};
  return {
    _els: els,
    hidden: false,
    addEventListener() {},
    documentElement: {},
    querySelectorAll: () => [],
    getElementById(id) {
      if (!els[id]) els[id] = { hidden: true, textContent: "", innerHTML: "", style: {}, addEventListener() {}, setAttribute() {}, getAttribute() { return null; }, querySelectorAll: () => [] };
      return els[id];
    },
    createElement() { return { style: {}, addEventListener() {}, appendChild() {}, select() {}, setAttribute() {}, querySelectorAll: () => [] }; },
    body: { appendChild() {}, removeChild() {}, className: "" },
    activeElement: null,
  };
}

function boot({ seed = {}, doc = fakeDoc(), fetch = async () => { throw new Error("no fetch"); } } = {}) {
  const J = {
    ls: {
      get(k, d) { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); },
      set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
    },
    on() {}, emit() {},
  };
  const localStorage = fakeLocalStorage(seed);
  const ctx = {
    console, URL, Response, TextEncoder, TextDecoder, setTimeout, clearTimeout, Promise, JSON, Math, Date, Intl, AbortController,
    localStorage, document: doc, performance: { now: () => Date.now() }, navigator: {},
    addEventListener() {}, removeEventListener() {},
    fetch, atob: (s) => Buffer.from(s, "base64").toString("binary"),
    J, JARVIS_LOCAL: {},
    _listeners: {},
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.J = J;
  J.on = (ev, fn) => { (ctx._listeners[ev] = ctx._listeners[ev] || []).push(fn); };
  J.emit = (ev, a, b) => { (ctx._listeners[ev] || []).slice().forEach((f) => f(a, b)); };
  const vmc = vm.createContext(ctx);
  ctx.run = (rel) => vm.runInContext(read(rel), vmc, { filename: path.join(WWW, rel) });
  return ctx;
}

test("settings: defaults are sane and old blurry Lite mode is migrated off once", () => {
  const a = boot();
  a.run("js/core/util.js"); a.run("js/core/settings.js");
  const s = a.J.settings.get();
  assert.equal(s.lite, false);
  assert.equal(s.faceSound, true);
  assert.equal(s.wake, false);
  assert.equal(s.wakeWords.includes("stonicx"), true);
  assert.equal(a.J.settings.cleanKey('  Bearer "abc def" '), "abcdef");

  const old = JSON.stringify({ lite: true, face: "board", lang: "hi" });
  const b = boot({ seed: { "jarvis.settings.v1": old } });
  b.run("js/core/util.js"); b.run("js/core/settings.js");
  const s2 = b.J.settings.get();
  assert.equal(s2.lite, false, "half-resolution lite mode must be reset");
  assert.equal(s2.liteFixed, true);
  assert.equal(s2.lang, "hi", "other saved settings survive");
  const saved = JSON.parse(b.localStorage.getItem("jarvis.settings.v1"));
  assert.equal(saved.lite, false);
});

test("settings: one Brain key drives coding and voice, no embedded OpenRouter key", () => {
  const seeded = JSON.stringify({ provider: "gemini", providerPicked: true,
    providers: { gemini: { key: "AIzaTEST", base: "https://gemini.example/v1", model: "gemini-test" } } });
  const a = boot({ seed: { "jarvis.settings.v1": seeded } });
  a.run("js/core/util.js"); a.run("js/core/settings.js");
  const active = a.J.settings.active();
  assert.equal(active.key, "AIzaTEST");
  assert.equal(active.builtinKey, undefined, "no built-in key may be reported");
  const coder = a.J.settings.coder();
  assert.equal(coder.provider, "gemini");
  assert.equal(coder.base, "https://gemini.example/v1");
  assert.equal(coder.model, "gemini-test");
  assert.equal(JSON.stringify(coder.keys), JSON.stringify(["AIzaTEST"]));
  assert.equal(a.J.settings.gemKey(), "AIzaTEST");
  const fresh = boot();
  fresh.run("js/core/util.js"); fresh.run("js/core/settings.js");
  assert.equal(fresh.J.settings.get().provider, "custom", "no silent OpenRouter default");
  assert.equal(fresh.J.settings.get().vertical, false, "portrait home was removed; board is the home");
});

test("wake word: name alone, name + command, Hindi variants, no false positive", () => {
  const a = boot();
  a.run("js/core/util.js"); a.run("js/core/settings.js"); a.run("js/core/i18n.js");
  a.run("js/lang/en.js"); a.run("js/lang/hi.js");
  a.run("js/voice/wake.js");
  const M = a.J.wake.match;
  assert.equal(JSON.stringify(M("StonicX, what's the weather?")), JSON.stringify({ phrase: "stonicx", after: "what s the weather" }));
  assert.equal(JSON.stringify(M("hey stonicx open youtube")), JSON.stringify({ phrase: "hey stonicx", after: "open youtube" }));
  assert.equal(JSON.stringify(M("जार्विस, मौसम कैसा है?")), JSON.stringify({ phrase: "जार्विस", after: "मौसम कैसा है" }));
  assert.equal(M("hello there, how are you"), null);
  assert.equal(JSON.stringify(M("the StonicX project is big")), JSON.stringify({ phrase: "stonicx", after: "project is big" }), "name anywhere in the sentence still wakes him");
});

test("i18n: Hindi pack loads, missing keys fall back to English, placeholders fill", () => {
  const a = boot();
  a.run("js/core/util.js"); a.run("js/core/settings.js"); a.run("js/core/i18n.js");
  a.run("js/lang/en.js"); a.run("js/lang/hi.js");
  a.J.settings.save({ lang: "hi" });
  assert.equal(a.J.t("tabFace"), "चेहरा");
  assert.equal(a.J.t("tabBrain"), "Brain", "missing Hindi key falls back to English");
  assert.equal(a.J.t("errGeneric", { msg: "x" }).includes("x"), true);
  a.J.settings.save({ lang: "en" });
  assert.equal(a.J.t("chatTitle"), "CHAT");
  assert.equal(a.J.t("wakeWord").includes("StonicX"), true);
});

test("vault: browser backend writes, appends, lists and refuses path traversal", async () => {
  const a = boot();
  a.run("js/core/util.js"); a.run("js/core/vault.js");
  const V = a.J.vault;
  await V.write("00 - Inbox/a.md", "hello");
  await V.append("00 - Inbox/a.md", "world");
  assert.equal(await V.read("00 - Inbox/a.md"), "hello\nworld\n");
  assert.equal(JSON.stringify(await V.list("00 - Inbox")), JSON.stringify(["00 - Inbox/a.md"]));
  await assert.rejects(() => V.write("../evil.md", "x"));
  assert.equal(V.backend(), "browser");
});

test("hands shim: serves config, vault tree, notes, orb state and passes unknown URLs through", async () => {
  const doc = fakeDoc();
  const a = boot({ doc });
  a.run("js/core/util.js");
  a.run("js/core/vault.js");
  await a.J.vault.write("00 - Inbox/Idea.md", "buy milk");
  await a.J.vault.write("CLAUDE.md", "secret boot");
  a.J.settings = { get: () => ({ name: "STONICX" }) };
  a.window.JBus = { snapshot: () => ({ state: "speaking", alert: false, samples: [1, 2, 3] }) };

  const parent = { J: a.J, JBus: a.window.JBus, postMessage() {} };
  const realFetch = async (u) => new Response("real:" + String(u), { status: 200 });
  const listeners = {};
  const ctx = {
    console, URL, Response, setTimeout, clearTimeout, Promise, JSON, Math, Date,
    location: { href: "https://appassets.androidplatform.net/assets/www/hands/stage.html" },
    parent,
    fetch: realFetch, J: a.J, JBus: parent.JBus,
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  ctx.window = ctx;
  vm.runInContext(read("hands/hands-shim.js"), vm.createContext(ctx), { filename: "hands-shim.js" });

  const cfg = await (await ctx.fetch("/config")).json();
  assert.equal(cfg.name, "STONICX");
  assert.equal(cfg.orbs.length, 2);

  const tree = await (await ctx.fetch("/tree?orb=0")).json();
  const names = JSON.stringify(tree);
  assert.equal(names.includes("Idea"), true);
  assert.equal(names.includes("CLAUDE"), false, "boot file stays hidden");
  assert.equal(names.includes('"file":"0/00 - Inbox/Idea.md"'), true);

  const note = await (await ctx.fetch("/note?f=0/00 - Inbox/Idea.md")).text();
  assert.equal(note, "buy milk");

  const orb = await (await ctx.fetch("/orb")).json();
  assert.equal(orb.state, "speaking");
  assert.equal(JSON.stringify(orb.wave), JSON.stringify([1, 2, 3]));

  const props = await (await ctx.fetch("/props")).json();
  assert.equal(props.dirs.map((d) => d.name).join(","), "fx,misc");
  assert.equal(props.dirs[0].items[0], "fx/fireball.png");

  const st = await ctx.fetch("/state", { method: "POST", body: "{}" });
  assert.equal(st.status, 200);
  assert.equal((await st.json()).cmds, undefined, "empty board sends no commands");

  listeners.message({ data: { type: "jarvis-cmd", cmd: { a: "add_card", title: "Idea", file: "0/00 - Inbox/Idea.md" } } });
  const queued = await (await ctx.fetch("/state", { method: "POST", body: "{}" })).json();
  assert.equal(queued.cmds.length, 1);
  assert.equal(queued.cmds[0].a, "add_card");
  const drained = await (await ctx.fetch("/state", { method: "POST", body: "{}" })).json();
  assert.equal(drained.cmds, undefined, "commands are drained once");

  const posted = await ctx.fetch("/cmd", { method: "POST", body: JSON.stringify({ a: "clear" }) });
  assert.equal(posted.status, 204);
  const queued2 = await (await ctx.fetch("/state", { method: "POST", body: "{}" })).json();
  assert.equal(queued2.cmds[0].a, "clear");

  const pass = await (await ctx.fetch("https://example.com/x")).text();
  assert.equal(pass, "real:https://example.com/x");
});

test("skills: marketing pack is readable, chunked, saved skills show up", async () => {
  const a = boot();
  a.run("js/core/util.js");
  a.run("js/core/vault.js");
  let group = null;
  a.J.reg = {
    add(name, schemas, run, opts) {
      group = { name, schemas, run, opts };
    },
  };
  const long = "x".repeat(30000);
  a.fetch = async (u) => new Response(u.includes("jareds-takes") ? long : "# Body\n\ntext", { status: 200 });
  a.run("js/device/skills.js");
  assert.equal(group.name, "skills");
  assert.equal(JSON.stringify(group.opts.core), JSON.stringify(["skill_list", "skill_read"]));
  const list = await group.run("skill_list", {});
  assert.equal(list.includes("jareds-takes"), true);
  assert.equal(list.includes("marketing-email"), true);
  const part1 = await group.run("skill_read", { topic: "jareds-takes" });
  assert.equal(part1.startsWith("[part 1/3"), true);
  const saved = await group.run("skill_save", { name: "My Procedure", content: "step one, step two, step three" });
  assert.equal(saved.includes("Skills/My Procedure.md"), true);
  const list2 = await group.run("skill_list", {});
  assert.equal(list2.includes("My Procedure"), true);
  const missing = await group.run("skill_read", { topic: "nope-nope" });
  assert.equal(missing.startsWith("ERROR:"), true);
});

test("skills: imported UI skills are bundled, listed and readable", async () => {
  const a = boot();
  a.run("js/core/util.js");
  a.run("js/core/vault.js");
  let group = null;
  a.J.reg = { add(name, schemas, run, opts) { group = { name, schemas, run, opts }; } };
  a.fetch = async (u) => {
    if (u.includes("manifest.json")) return new Response(JSON.stringify([
      { id: "animate", name: "animate", description: "Motion decisions" },
      { id: "better-ui", name: "better-ui", description: "UI review" },
    ]), { status: 200 });
    if (u.includes("animate/SKILL.md")) return new Response("---\nname: animate\n---\n# Animation rules\nUse good curves.", { status: 200 });
    return new Response("", { status: 404 });
  };
  a.run("js/device/skills.js");
  const list = await group.run("skill_list", {});
  assert.equal(list.includes("animate"), true);
  assert.equal(list.includes("better-ui"), true);
  const body = await group.run("skill_read", { topic: "animate" });
  assert.equal(body.includes("Animation rules"), true);
});

test("saf: authorized folder listing, read and write are verified", async () => {
  const a = boot();
  a.run("js/core/util.js");
  let group = null;
  a.J.reg = { add(name, schemas, run, opts) { group = { name, schemas, run }; } };
  const bridge = {
    pickSafFolder(id) {},
    safRoots: () => JSON.stringify({ ok: true, roots: [{ uri: "content://tree/root", name: "Phone", active: true, writable: true }] }),
    safList: (uri, path) => JSON.stringify(path === ""
      ? { ok: true, entries: [{ name: "notes.txt", path: "notes.txt", dir: false, size: 5 }, { name: "src", path: "src", dir: true, size: 0 }] }
      : { ok: true, entries: [{ name: "main.js", path: "src/main.js", dir: false, size: 9 }] }),
    safRead: (uri, path) => JSON.stringify({ ok: true, path, name: "notes.txt", text: "hello", size: 5 }),
    safWrite: (uri, path, content) => JSON.stringify({ ok: true, path, bytes: content.length }),
    safMkdir: (uri, path) => JSON.stringify({ ok: true, path }),
    safRename: (uri, path, name) => JSON.stringify({ ok: true, path: "renamed-" + name }),
    safCopy: (uri, from, to, move) => JSON.stringify({ ok: true, from, to, bytes: 3, moved: move }),
    safDelete: (uri, path) => JSON.stringify({ ok: true, path }),
    safForget: () => JSON.stringify({ ok: true }),
  };
  a.J.native = () => bridge;
  a.run("js/build/saf.js");
  assert.equal(group.name, "saf");
  assert.equal((await group.run("saf_roots", {})).includes("Phone"), true);
  assert.equal((await group.run("saf_list", { path: "" })).includes("notes.txt"), true);
  const read = await group.run("saf_read", { path: "notes.txt" });
  assert.equal(read.includes("hello"), true);
  assert.equal((await group.run("saf_write", { path: "new.txt", content: "abc" })).startsWith("WRITTEN:"), true);
  assert.equal((await group.run("saf_copy", { from: "new.txt", to: "copy.txt" })).startsWith("COPIED:"), true);
  assert.equal((await group.run("saf_move", { from: "copy.txt", to: "moved.txt" })).startsWith("MOVED:"), true);
  assert.equal((await group.run("saf_delete", { path: "new.txt" })).startsWith("NOT DELETED"), true);
  assert.equal((await group.run("saf_delete", { path: "new.txt", confirm: true })).startsWith("DELETED:"), true);
});

test("projects: registry uses evidence, preserves status and remembers Sudarshan", async () => {
  const a = boot();
  a.run("js/core/util.js");
  let group = null;
  a.J.reg = { add(name, schemas, run, opts) { group = { name, schemas, run }; } };
  a.J.builder = { projects: async () => [
    { slug: "site-a", files: 3, meta: { name: "Site A", kind: "website", updated: Date.now(), pages: "https://a.example" } },
  ] };
  a.J.code = { projects: async () => [{ name: "api", files: 4, updated: Date.now() }] };
  const written = {};
  a.J.vault = { write: async (p, t) => { written[p] = t; }, read: async () => null };
  a.run("js/build/projects.js");
  assert.equal(group.name, "projects");
  const scanned = await group.run("project_scan", {});
  assert.equal(scanned.includes("Site A"), true);
  assert.equal(scanned.includes("api"), true);
  assert.equal(scanned.includes("builder 1"), true);
  assert.equal(scanned.includes("HTML / CSS / JS"), true);
  const upd = await group.run("project_update", { name: "Site A", status: "paused", description: "client website" });
  assert.equal(upd.startsWith("UPDATED:"), true);
  const info = await group.run("project_info", { name: "Site A" });
  assert.equal(info.includes("paused"), true);
  assert.equal(info.includes("client website"), true);
  const prof = await group.run("profile_get", {});
  assert.equal(prof.includes("Sudarshan"), true);
  const saved = await group.run("profile_set", { preferredName: "Sudarshan", language: "Hinglish", notes: "likes direct answers" });
  assert.equal(saved.includes("Sudarshan"), true);
  assert.equal(written["USER-PROFILE.md"].includes("likes direct answers"), true);
  const none = boot();
  none.run("js/core/util.js");
  none.J.reg = { add(name, schemas, run) { group = { name, schemas, run }; } };
  none.run("js/build/projects.js");
  const empty = await group.run("project_scan", {});
  assert.equal(empty.includes("no projects found"), true);
});

test("self-test: reports permissions/vault and writes a diagnostic note", async () => {
  const a = boot({ fetch: async () => new Response("{}", { status: 200 }) });
  a.navigator.onLine = true;
  a.AbortController = AbortController;
  a.run("js/core/util.js"); a.run("js/core/settings.js"); a.run("js/core/vault.js"); a.run("js/device/selftest.js");
  a.J.phone = { status: () => ({ mic: true, camera: true, notifications: true }) };
  a.J.screen = { enabled: () => true, available: () => true };
  a.J.brain = { history: () => [{ role: "user", content: "hi" }] };
  a.document.getElementById("face").getAttribute = () => "viz/faces/board/index.html";
  await a.J.vault.write("CLAUDE.md", "# Boot Config\n\nYou are StonicX, a chief of staff on a phone. This is long enough to count as a real boot file.");
  const r = await a.J.selftest.run();
  assert.equal(r.items.find((x) => x.name === "Microphone permission").ok, true, "mic item: " + JSON.stringify(r.items.find((x) => x.name === "Microphone permission")));
  assert.equal(r.items.find((x) => x.name === "Memory vault").ok, true, "vault item: " + JSON.stringify(r.items.find((x) => x.name === "Memory vault")));
  assert.equal(r.items.find((x) => x.name === "Camera permission").ok, true);
  assert.equal(r.items.find((x) => x.name === "Internet / model server").ok, true, r.text);
  assert.equal(r.text.includes("Microphone permission — granted"), true);
  const note = await a.J.vault.read("00 - Inbox/StonicX self-test.md");
  assert.equal(note.includes("StonicX self-test"), true);
});

test("repo wiring: manifest permissions, board sharpness, chat/hands/skills files", () => {
  const manifest = readRaw(path.join(ROOT, "app/src/main/AndroidManifest.xml"));
  for (const p of ["CAMERA", "READ_SMS", "READ_CALENDAR", "READ_PHONE_STATE", "ACCESS_WIFI_STATE", "VIBRATE", "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"]) {
    assert.equal(manifest.includes("android.permission." + p), true, "missing permission " + p);
  }
  assert.equal(manifest.includes("JarvisNotificationListener"), true);
  assert.equal(manifest.includes("android.intent.action.SEND"), true);

  const board = read("viz/faces/board/index.html");
  assert.equal(board.includes("DPR_CAP=LQ?1.5:2.5"), true, "board must render at full density");
  assert.equal(board.includes("DPR_CAP=1.25"), false, "old blurry downscale is gone");
  assert.equal(board.includes("top:34px;left:56px"), true, "desktop HUD geometry restored");
  assert.equal(board.includes("lq=1"), true);

  assert.equal(read("js/ui/chat.js").includes("__jarvisShare"), true, "share-sheet handler missing");
  assert.equal(read("js/ui/attach.js").includes("add: function"), true, "share attachment queue missing");
  assert.equal(read("js/device/tools-init.js").includes("hands_board"), true, "board command tool missing");
  assert.equal(read("js/ui/ui.js").includes("handsCmd"), true, "board command sender missing");
  assert.equal(read("js/voice/speech.js").includes("syncDuck"), true, "audio ducking missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("fun duck("), true, "native duck bridge missing");

  assert.equal(fs.existsSync(path.join(WWW, "hands/control.html")), true, "hand cursor page missing");
  const ctl = read("hands/control.html");
  assert.equal(ctl.includes("hand_landmarker.task"), true, "hand tracker model missing");
  assert.equal(ctl.includes('t: "down"'), true, "pinch down not wired");
  assert.equal(ctl.includes('t: "up"'), true, "pinch up not wired");
  assert.equal(read("index.html").includes('id="handsTouch"'), true, "Touch button missing");
  const svc = readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/HandsControlService.kt"));
  assert.equal(svc.includes("TYPE_ACCESSIBILITY_OVERLAY"), true, "overlay window missing");
  assert.equal(svc.includes("FOREGROUND_SERVICE_TYPE_CAMERA"), true, "camera foreground service missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/JarvisAccessibilityService.kt")).includes("fun handTap"), true, "accessibility tap missing");
  assert.equal(manifest.includes("HandsControlService"), true, "service not in manifest");
  assert.equal(manifest.includes("FOREGROUND_SERVICE_CAMERA"), true, "camera service permission missing");

  const index = read("index.html");
  for (const id of ["chatPage", "chatForm", "handsOv", "handsFrame", "wake"]) {
    if (id === "wake") continue;
    assert.equal(index.includes('id="' + id + '"'), true, "missing #" + id);
  }
  assert.equal(index.includes("js/voice/wake.js"), true);
  assert.equal(index.includes("js/ui/chat.js"), true);
  assert.equal(index.includes("js/device/skills.js"), true);
  for (const f of ["hands/stage.html", "hands/hands-shim.js", "skills/marketing/jareds-takes.md", "skills/marketing/marketing-copywriting.md"]) {
    assert.equal(fs.existsSync(path.join(WWW, f)), true, "missing " + f);
  }
  assert.equal(index.includes("js/build/artifact.js"), true, "artifact module not loaded");
  assert.equal(index.includes('id="termBtn"'), true, "terminal shortcut missing");
  assert.equal(index.includes('id="chatArtifactBtn"'), true, "artifact chat button missing");
  const artifact = read("js/build/artifact.js");
  for (const tool of ["publish_artifact", "update_artifact", "read_artifact", "open_artifact", "publish_artifact_github"]) {
    assert.equal(artifact.includes(tool), true, "missing artifact tool " + tool);
  }
  assert.equal(artifact.includes("preview.jarvis.local"), true, "artifact preview origin missing");
  assert.equal(read("css/shell.css").includes("#artifactPane"), true, "artifact split pane CSS missing");
  assert.equal(index.includes('id="vHome"'), false, "vertical home must be gone");
  assert.equal(index.includes('id="vListen"'), false, "big Listen button must be gone");
  assert.equal(index.includes('id="micBtn"'), false, "center mic button must be gone");
  assert.equal(index.includes('id="storyTap"'), true, "center tap-to-speak box missing");
  assert.equal(index.includes('id="storyText"'), true, "story text missing");
  assert.equal(index.includes('id="kbBtn"'), true, "bottom-left keyboard button missing");
  assert.equal(index.includes('id="toolsBtn"'), true, "right-side Tools button missing");
  assert.equal(index.includes('id="termPage"'), true, "standalone terminal page missing");
  assert.equal(index.includes('data-tab="term"'), false, "terminal must not be a Settings tab");
  assert.equal(read("js/ui/ui.js").includes("openTerm"), true, "standalone terminal opener missing");
  assert.equal(read("js/ui/ui.js").includes("setVertical"), false, "vertical UI toggle must be gone");
  for (const nav of ["brain", "build"]) {
    assert.equal(index.includes('data-nav="' + nav + '"'), true, "navigation icon missing: " + nav);
  }
  for (const nav of ["tools", "term", "settings"]) {
    assert.equal(index.includes('data-nav="' + nav + '"'), false, "duplicate nav must be gone: " + nav);
  }
  assert.equal(read("js/ui/ui.js").includes("body.classList.add(\"fly\")"), true, "icons must ride the board flythrough");
  assert.equal(index.includes("js/build/terminal.js"), true, "built-in terminal not loaded");
  assert.equal(read("js/build/terminal.js").includes("terminal_run"), true, "terminal tool missing");
  assert.equal(read("js/build/terminal.js").includes("nativeShell"), true, "native shell bridge not used");
  assert.equal(index.includes('data-tab="home"'), true, "settings home missing");
  assert.equal(read("js/ui/ui.js").includes("function tabHome"), true, "settings home renderer missing");
  assert.equal(index.indexOf('data-tab="face"') > index.indexOf('data-tab="log"'), true, "Face must be the last settings tab");
  assert.equal(read("js/build/code.js").includes('id="cdSkillFile"'), true, "local skill file picker missing");
  assert.equal(read("js/build/code.js").includes('"/skills/upload"'), true, "skill upload endpoint missing in UI");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes('path == "/skills/upload"'), true, "server skill upload endpoint missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes("github_zip_candidates"), true, "GitHub skill download fallback missing");
  assert.equal(read("js/core/settings.js").includes("vertical: false"), true, "retired portrait UI must default off");
  assert.equal(read("js/build/code.js").includes('id="cdAgent"'), true, "OpenCode agent picker missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("fun nativeShell"), true, "native shell method missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("onShowFileChooser"), true, "local file picker bridge missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes("def skill_pack_kind"), true, "flat skill pack importer missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes("flat"), true, "flat .md skill support missing");
  assert.equal(index.includes('id="appNav"'), true, "icon navigation bar missing");
  assert.equal(index.includes('id="vNav"'), false, "duplicate vertical nav must be gone");
  assert.equal(index.includes('data-tab="brain"'), true, "Brain must be available in Settings");
  assert.equal(index.includes('data-tab="build"'), true, "Builder must be available in Settings");
  assert.equal(index.includes('data-tab="code"'), false, "Code stays merged into Build");
  assert.equal(index.includes('data-tab="tools"'), true, "Tools must be available in Settings");
  assert.equal(read("js/build/code.js").includes("STONICX BUILD"), true, "unified Build screen missing");
  assert.equal(read("js/build/code.js").includes("cdBuilder"), true, "Builder section not embedded in Build");
  assert.equal(read("js/build/code.js").includes("codeModel"), false, "separate code model must be gone");
  assert.equal(read("js/build/code.js").includes("coder: coderConfig()"), true, "agent must send the Brain coder config");
  assert.equal(read("js/ui/builder-ui.js").includes("coderProvider"), false, "separate coding provider must be gone");
  assert.equal(read("js/ui/builder-ui.js").includes("coderKeys"), false, "separate coding keys must be gone");
  assert.equal(read("js/device/tools-init.js").includes("app_open"), true, "natural-language screen control tool missing");
  assert.equal(read("js/core/persona.js").includes("APP_NOTE"), true, "natural-language app-control prompt missing");
  assert.equal(read("js/ui/ui.js").includes('id="vKey"'), false, "separate voice key input must be gone");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes('coder = b.get("coder")'), true, "agent must apply the Brain coder config");
  assert.equal(read("js/ui/attach.js").includes("offerText"), true, "long-paste chip missing");
  assert.equal(read("js/ui/chat.js").includes("chatCopiedAll"), true, "full-chat copy missing");
  assert.equal(fs.existsSync(path.join(WWW, "skills/imported/manifest.json")), true, "imported skill manifest missing");
  const importedManifest = JSON.parse(read("skills/imported/manifest.json"));
  assert.ok(importedManifest.length >= 83, "imported skills incomplete");
  for (const id of ["hallmark", "impeccable-deep", "uiux-ui-ux-pro-max", "diagram-design", "scrapling", "last30days", "ponytail", "onyx-browser"]) {
    assert.ok(importedManifest.some((x) => x.id === id), "missing downloaded skill " + id);
  }
  assert.equal(fs.existsSync(path.join(WWW, "skills/imported.zip")), true, "bundled skill zip missing");
  assert.equal(read("js/build/code.js").includes("syncBundledSkills"), true, "bundled skill sync missing");
  assert.equal(fs.existsSync(path.join(WWW, "orb/orbj.html")), true, "green orb missing");
  assert.equal(read("viz/faces/board/index.html").includes("../../../orb/orbj.html"), true, "board must use the orb asset");
  assert.equal(read("js/ui/ui.js").includes("overlayToggle"), true, "floating orb toggle missing");
  assert.equal(read("js/core/settings.js").includes("vertical: false"), true, "vertical UI must stay off");
  assert.equal(fs.existsSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/OverlayOrbService.kt")), true, "overlay service missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/AndroidManifest.xml")).includes("SYSTEM_ALERT_WINDOW"), true, "overlay permission missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/AndroidManifest.xml")).includes(".OverlayOrbService"), true, "overlay service not registered");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("overlayStart"), true, "overlay bridge missing");
  for (const id of ["egm-review", "egm-draft", "call-secretary", "whatsapp-pro", "photo-share"]) {
    assert.ok(importedManifest.some((x) => x.id === id), "missing imported skill: " + id);
  }
  assert.equal(read("js/core/util.js").includes("stonicx.log.v1"), true, "chat transcript persistence missing");
  assert.equal(read("js/build/code.js").includes("stonicx.code.v1"), true, "code job persistence missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("artifactLoader"), true, "native artifact preview loader missing");
  assert.equal(index.includes("js/build/saf.js"), true, "SAF module not loaded");
  assert.equal(index.includes("js/build/projects.js"), true, "project registry not loaded");
  assert.equal(read("js/build/projects.js").includes("Preferred name: Sudarshan"), false);
  const native = readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt"));
  for (const fn of ["pickSafFolder", "safList", "safRead", "safWrite", "safCopy", "saveCameraPhoto", "takePersistableUriPermission"]) {
    assert.equal(native.includes(fn), true, "native SAF method missing: " + fn);
  }
  assert.equal(read("js/build/saf.js").includes("saf_copy"), true, "SAF copy tool missing");
  assert.equal(read("js/build/saf.js").includes("saf_move"), true, "SAF move tool missing");
  assert.equal(manifest.includes("WRITE_EXTERNAL_STORAGE"), true, "camera gallery permission missing");
  assert.equal(read("js/core/persona.js").includes("PROJECT_NOTE"), true, "project prompt note missing");
  const workflow = readRaw(path.join(ROOT, ".github/workflows/build.yml"));
  assert.equal(workflow.includes("KEYSTORE_BASE64"), true, "GitHub build must restore the stable signing key");
  assert.equal(workflow.includes("signing/jarvis-stable.jks"), true, "GitHub build must write the stable keystore path");

  const gradle = readRaw(path.join(ROOT, "app/build.gradle.kts"));
  assert.equal(gradle.includes("compileSdk = 35"), true);
  assert.equal(readRaw(path.join(ROOT, "build.gradle.kts")).includes('version "8.7.3"'), true);
});

test("brain: several providers, the next one answers when the first fails", async () => {
  const seeded = JSON.stringify({ provider: "openai", providerPicked: true, providers: {
    openai: { key: "sk-A", base: "https://a.example/v1", model: "ma" },
    groq: { key: "gsk-B", base: "https://b.example/v1", model: "mb" },
    gemini: { key: "AIzaC", base: "https://c.example/v1", model: "mc", off: true },
  } });
  const calls = [];
  const sse = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`;
  const fetch = async (url) => {
    calls.push(url);
    if (url.startsWith("https://a.example")) return new Response('{"error":{"message":"rate"}}', { status: 429 });
    return new Response(sse("Hello there. "), { status: 200 });
  };
  const a = boot({ seed: { "jarvis.settings.v1": seeded }, fetch });
  a.J.t = (k, v) => k + (v ? JSON.stringify(v) : "");
  a.J.addLog = () => {};
  a.J.persona = { build: async () => "sys" };
  a.run("js/core/util.js"); a.run("js/core/settings.js");
  const chain = a.J.settings.chain().map((c) => c.provider);
  assert.equal(JSON.stringify(chain), JSON.stringify(["openai", "groq"]), "main first, then the ticked ones; the switched-off one is left out");
  a.run("js/ai/brain.js");
  const sentences = [];
  const out = await a.J.brain.ask("hi", { onSentence: (s) => sentences.push(s) });
  assert.equal(out.trim(), "Hello there.");
  assert.equal(calls.length, 2, "first provider failed, second answered");
  assert.ok(calls[1].startsWith("https://b.example"));
  a.J.brain.remember("user", "spoken");
  assert.equal(a.J.brain.history().slice(-1)[0].content, "spoken", "voice lines share the same memory");
});

test("voice: Gemini only listens and speaks, the Brain gets every request", () => {
  const live = read("js/voice/live.js");
  assert.ok(/if \(brainReady\(\)\) return \[ASK_BRAIN\]/.test(live), "with a Brain, ask_brain is the only tool Gemini gets");
  assert.ok(/J\.t\("liveRelay"\)/.test(live));
  const app = read("js/core/app.js");
  assert.ok(/J\.live\.say\(reply\)/.test(app), "typed messages are spoken through the voice session when it is open");
});

test("home: no transcript box, round icon-only Brain/Build, overlay glow wired", () => {
  const html = read("index.html");
  assert.ok(!/id="storyBox"/.test(html));
  assert.ok(!/class="navBtn"[\s\S]*?<span data-i18n="nav(Brain|Build)">/.test(html), "nav buttons carry no text labels");
  assert.ok(fs.existsSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/EdgeGlowView.kt")));
  const kt = readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt"));
  assert.ok(/fun overlayState\(state: String\)/.test(kt));
});
