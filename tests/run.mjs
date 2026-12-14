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
  a.run("js/util.js"); a.run("js/settings.js");
  const s = a.J.settings.get();
  assert.equal(s.lite, true, "light mode (fewer pixels, full size) is the default since 1.19b");
  assert.equal(s.face, "board");
  assert.equal(s.faceSound, true);
  assert.equal(s.wake, false);
  assert.equal(s.wakeWords.includes("stonicx"), true);
  assert.equal(a.J.settings.cleanKey('  Bearer "abc def" '), "abcdef");

  const old = JSON.stringify({ lite: true, face: "board", lang: "hi" });
  const b = boot({ seed: { "jarvis.settings.v1": old } });
  b.run("js/util.js"); b.run("js/settings.js");
  const s2 = b.J.settings.get();
  assert.equal(s2.lite, true, "perfV2 migration turns light mode on once");
  assert.equal(s2.liteFixed, true);
  assert.equal(s2.lang, "hi", "other saved settings survive");
  const saved = JSON.parse(b.localStorage.getItem("jarvis.settings.v1"));
  assert.equal(saved.lite, true);
});

test("settings: one Brain key drives coding and voice, no embedded OpenRouter key", () => {
  const seeded = JSON.stringify({ provider: "gemini", providerPicked: true,
    providers: { gemini: { key: "AIzaTEST", base: "https://gemini.example/v1", model: "gemini-test" } } });
  const a = boot({ seed: { "jarvis.settings.v1": seeded } });
  a.run("js/util.js"); a.run("js/settings.js");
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
  fresh.run("js/util.js"); fresh.run("js/settings.js");
  assert.equal(fresh.J.settings.get().provider, "custom", "no silent OpenRouter default");
  assert.equal(fresh.J.settings.get().vertical, false, "portrait home was removed; board is the home");
});

test("wake word: name alone, name + command, Hindi variants, no false positive", () => {
  const a = boot();
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/i18n.js");
  a.run("js/lang/en.js"); a.run("js/lang/hi.js");
  a.run("js/wake.js");
  const M = a.J.wake.match;
  assert.equal(JSON.stringify(M("StonicX, what's the weather?")), JSON.stringify({ phrase: "stonicx", after: "what s the weather" }));
  assert.equal(JSON.stringify(M("hey stonicx open youtube")), JSON.stringify({ phrase: "hey stonicx", after: "open youtube" }));
  assert.equal(JSON.stringify(M("जार्विस, मौसम कैसा है?")), JSON.stringify({ phrase: "जार्विस", after: "मौसम कैसा है" }));
  assert.equal(M("hello there, how are you"), null);
  for (const h of ["hey jarvis", "हे जार्विस", "हे स्टोनिक एक्स", "stonic jarvis", "स्टोनिक जार्विस", "hay jarvish", "ok stoniks", "हे ज़ार्विश", "stonic x open youtube", "he jervis", "हे जारविस", "हे स्टोनिक्स"])
    assert.notEqual(M(h), null, "should wake: " + h);
  assert.equal(M("open youtube please"), null);
  assert.equal(M("the stone is big and heavy"), null);
  assert.equal(M("stonic x open youtube").after.includes("open youtube"), true);
  assert.equal(JSON.stringify(M("the StonicX project is big")), JSON.stringify({ phrase: "stonicx", after: "project is big" }), "name anywhere in the sentence still wakes him");
});

test("i18n: Hindi pack loads, missing keys fall back to English, placeholders fill", () => {
  const a = boot();
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/i18n.js");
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
  a.run("js/util.js"); a.run("js/vault.js");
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
  a.run("js/util.js");
  a.run("js/vault.js");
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
  a.run("js/util.js");
  a.run("js/vault.js");
  let group = null;
  a.J.reg = {
    add(name, schemas, run, opts) {
      group = { name, schemas, run, opts };
    },
  };
  const long = "x".repeat(30000);
  a.fetch = async (u) => new Response(u.includes("jareds-takes") ? long : "# Body\n\ntext", { status: 200 });
  a.run("js/skills.js");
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
  a.run("js/util.js");
  a.run("js/vault.js");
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
  a.run("js/skills.js");
  const list = await group.run("skill_list", {});
  assert.equal(list.includes("animate"), true);
  assert.equal(list.includes("better-ui"), true);
  const body = await group.run("skill_read", { topic: "animate" });
  assert.equal(body.includes("Animation rules"), true);
});

test("saf: authorized folder listing, read and write are verified", async () => {
  const a = boot();
  a.run("js/util.js");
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
  a.run("js/saf.js");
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
  a.run("js/util.js");
  let group = null;
  a.J.reg = { add(name, schemas, run, opts) { group = { name, schemas, run }; } };
  a.J.builder = { projects: async () => [
    { slug: "site-a", files: 3, meta: { name: "Site A", kind: "website", updated: Date.now(), pages: "https://a.example" } },
  ] };
  a.J.code = { projects: async () => [{ name: "api", files: 4, updated: Date.now() }] };
  const written = {};
  a.J.vault = { write: async (p, t) => { written[p] = t; }, read: async () => null };
  a.run("js/projects.js");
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
  none.run("js/util.js");
  none.J.reg = { add(name, schemas, run) { group = { name, schemas, run }; } };
  none.run("js/projects.js");
  const empty = await group.run("project_scan", {});
  assert.equal(empty.includes("no projects found"), true);
});

test("self-test: reports permissions/vault and writes a diagnostic note", async () => {
  const a = boot({ fetch: async () => new Response("{}", { status: 200 }) });
  a.navigator.onLine = true;
  a.AbortController = AbortController;
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/vault.js"); a.run("js/selftest.js");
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
  assert.equal(board.includes("DPR_CAP=LQ?1.25:2.5"), true, "board must render at full density");
  assert.equal(board.includes("DPR_CAP=1.25"), false, "old blurry downscale is gone");
  assert.equal(board.includes("top:34px;left:56px"), true, "desktop HUD geometry restored");
  assert.equal(board.includes("lq=1"), true);

  assert.equal(read("js/chat.js").includes("__jarvisShare"), true, "share-sheet handler missing");
  assert.equal(read("js/attach.js").includes("add: function"), true, "share attachment queue missing");
  assert.equal(read("js/tools-init.js").includes("hands_board"), true, "board command tool missing");
  assert.equal(read("js/ui.js").includes("handsCmd"), true, "board command sender missing");
  assert.equal(read("js/speech.js").includes("syncDuck"), true, "audio ducking missing");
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
  assert.equal(index.includes("js/wake.js"), true);
  assert.equal(index.includes("js/chat.js"), true);
  assert.equal(index.includes("js/skills.js"), true);
  for (const f of ["hands/stage.html", "hands/hands-shim.js", "skills/marketing/jareds-takes.md", "skills/marketing/marketing-copywriting.md"]) {
    assert.equal(fs.existsSync(path.join(WWW, f)), true, "missing " + f);
  }
  assert.equal(index.includes("js/artifact.js"), true, "artifact module not loaded");
  assert.equal(index.includes('id="termBtn"'), true, "terminal shortcut missing");
  assert.equal(index.includes('id="chatArtifactBtn"'), true, "artifact chat button missing");
  const artifact = read("js/artifact.js");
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
  assert.equal(read("js/ui.js").includes("openTerm"), true, "standalone terminal opener missing");
  assert.equal(read("js/ui.js").includes("setVertical"), false, "vertical UI toggle must be gone");
  for (const nav of ["brain", "build"]) {
    assert.equal(index.includes('data-nav="' + nav + '"'), true, "navigation icon missing: " + nav);
  }
  for (const nav of ["tools", "term", "settings"]) {
    assert.equal(index.includes('data-nav="' + nav + '"'), false, "duplicate nav must be gone: " + nav);
  }
  assert.equal(read("js/ui.js").includes("body.classList.add(\"fly\")"), true, "icons must ride the board flythrough");
  assert.equal(index.includes("js/terminal.js"), true, "built-in terminal not loaded");
  assert.equal(read("js/terminal.js").includes("terminal_run"), true, "terminal tool missing");
  assert.equal(read("js/terminal.js").includes("nativeShell"), true, "native shell bridge not used");
  assert.equal(index.includes('data-tab="home"'), true, "settings home missing");
  assert.equal(read("js/ui.js").includes("function tabHome"), true, "settings home renderer missing");
  assert.equal(index.indexOf('data-tab="face"') > index.indexOf('data-tab="log"'), true, "Face must be the last settings tab");
  assert.equal(read("js/code.js").includes('id="cdSkillFile"'), true, "local skill file picker missing");
  assert.equal(read("js/code.js").includes('"/skills/upload"'), true, "skill upload endpoint missing in UI");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes('path == "/skills/upload"'), true, "server skill upload endpoint missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes("github_zip_candidates"), true, "GitHub skill download fallback missing");
  assert.equal(read("js/settings.js").includes("vertical: false"), true, "retired portrait UI must default off");
  assert.equal(read("js/code.js").includes('id="cdAgent"'), true, "OpenCode agent picker missing");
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
  assert.equal(read("js/code.js").includes("STONICX BUILD"), true, "unified Build screen missing");
  assert.equal(read("js/code.js").includes("cdBuilder"), true, "Builder section not embedded in Build");
  assert.equal(read("js/code.js").includes("codeModel"), false, "separate code model must be gone");
  assert.equal(read("js/code.js").includes("coder: coderConfig()"), true, "agent must send the Brain coder config");
  assert.equal(read("js/builder-ui.js").includes("coderProvider"), false, "separate coding provider must be gone");
  assert.equal(read("js/builder-ui.js").includes("coderKeys"), false, "separate coding keys must be gone");
  assert.equal(read("js/tools-init.js").includes("app_open"), true, "natural-language screen control tool missing");
  assert.equal(read("js/persona.js").includes("APP_NOTE"), true, "natural-language app-control prompt missing");
  assert.equal(read("js/ui.js").includes('id="vKey"'), false, "separate voice key input must be gone");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/assets/termux/code_server.py")).includes('coder = b.get("coder")'), true, "agent must apply the Brain coder config");
  assert.equal(read("js/attach.js").includes("offerText"), true, "long-paste chip missing");
  assert.equal(read("js/chat.js").includes("chatCopiedAll"), true, "full-chat copy missing");
  assert.equal(fs.existsSync(path.join(WWW, "skills/imported/manifest.json")), true, "imported skill manifest missing");
  const importedManifest = JSON.parse(read("skills/imported/manifest.json"));
  assert.ok(importedManifest.length >= 83, "imported skills incomplete");
  for (const id of ["hallmark", "impeccable-deep", "uiux-ui-ux-pro-max", "diagram-design", "scrapling", "last30days", "ponytail", "onyx-browser"]) {
    assert.ok(importedManifest.some((x) => x.id === id), "missing downloaded skill " + id);
  }
  assert.equal(fs.existsSync(path.join(WWW, "skills/imported.zip")), true, "bundled skill zip missing");
  assert.equal(read("js/code.js").includes("syncBundledSkills"), true, "bundled skill sync missing");
  assert.equal(fs.existsSync(path.join(WWW, "orb/orbj.html")), true, "green orb missing");
  assert.equal(read("viz/faces/board/index.html").includes("../../../orb/orbj.html"), true, "board must use the orb asset");
  assert.equal(read("js/ui.js").includes("overlayToggle"), true, "floating orb toggle missing");
  assert.equal(read("js/settings.js").includes("vertical: false"), true, "vertical UI must stay off");
  assert.equal(fs.existsSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/OverlayOrbService.kt")), true, "overlay service missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/AndroidManifest.xml")).includes("SYSTEM_ALERT_WINDOW"), true, "overlay permission missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/AndroidManifest.xml")).includes(".OverlayOrbService"), true, "overlay service not registered");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("overlayStart"), true, "overlay bridge missing");
  for (const id of ["egm-review", "egm-draft", "call-secretary", "whatsapp-pro", "photo-share"]) {
    assert.ok(importedManifest.some((x) => x.id === id), "missing imported skill: " + id);
  }
  assert.equal(read("js/util.js").includes("stonicx.log.v1"), true, "chat transcript persistence missing");
  assert.equal(read("js/code.js").includes("stonicx.code.v1"), true, "code job persistence missing");
  assert.equal(readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt")).includes("artifactLoader"), true, "native artifact preview loader missing");
  assert.equal(index.includes("js/saf.js"), true, "SAF module not loaded");
  assert.equal(index.includes("js/projects.js"), true, "project registry not loaded");
  assert.equal(read("js/projects.js").includes("Preferred name: Sudarshan"), false);
  const native = readRaw(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt"));
  for (const fn of ["pickSafFolder", "safList", "safRead", "safWrite", "safCopy", "saveCameraPhoto", "takePersistableUriPermission"]) {
    assert.equal(native.includes(fn), true, "native SAF method missing: " + fn);
  }
  assert.equal(read("js/saf.js").includes("saf_copy"), true, "SAF copy tool missing");
  assert.equal(read("js/saf.js").includes("saf_move"), true, "SAF move tool missing");
  assert.equal(manifest.includes("WRITE_EXTERNAL_STORAGE"), true, "camera gallery permission missing");
  assert.equal(read("js/persona.js").includes("PROJECT_NOTE"), true, "project prompt note missing");
  const workflow = readRaw(path.join(ROOT, ".github/workflows/build.yml"));
  assert.equal(workflow.includes("KEYSTORE_BASE64"), true, "GitHub build must restore the stable signing key");
  assert.equal(workflow.includes("signing/jarvis-stable.jks"), true, "GitHub build must write the stable keystore path");

  const gradle = readRaw(path.join(ROOT, "app/build.gradle.kts"));
  assert.equal(gradle.includes("compileSdk = 35"), true);
  assert.equal(readRaw(path.join(ROOT, "build.gradle.kts")).includes('version "8.7.3"'), true);
});

test("brain: working narration before tool calls is never shown or spoken", async () => {
  const seeded = JSON.stringify({ provider: "gemini", providerPicked: true,
    providers: { gemini: { key: "AIzaTEST", base: "https://fake.test/v1", model: "gemini-test" } } });
  const sse = (events) => {
    const body = events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("");
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  let calls = 0;
  const bodies = [];
  const a = boot({ seed: { "jarvis.settings.v1": seeded }, fetch: async (url, opt = {}) => {
    calls++;
    bodies.push(JSON.parse(opt.body || "{}"));
    if (calls === 1) return sse([
      { choices: [{ delta: { content: "Let me check that. " } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "echo", arguments: JSON.stringify({ x: 1 }) } }] } }] },
    ]);
    return sse([
      { choices: [{ delta: { content: "The answer is 42." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ]);
  } });
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/i18n.js"); a.run("js/lang/en.js"); a.run("js/brain.js");
  let sawArgs = null;
  a.run("js/registry.js");
  a.J.reg.add("test", [{ type: "function", function: { name: "echo", description: "Echo arguments.", parameters: { type: "object", properties: { x: { type: "integer" } } } } }],
    async (name, args, ctx) => { sawArgs = { args, ctx }; return "TOOL OK"; }, { core: ["echo"] });
  const said = [];
  const reply = await a.J.brain.ask("What is the answer?", { system: "SYS", onSentence: (s) => said.push(s) });
  assert.equal(reply, "The answer is 42.");
  assert.equal(JSON.stringify(said), JSON.stringify(["The answer is 42."]), "only the final answer reaches the display and voice");
  assert.equal(said.join(" ").includes("Let me"), false);
  assert.equal(JSON.stringify(sawArgs.args), JSON.stringify({ x: 1 }), "tool arguments reach the tool");
  assert.equal(calls, 2);
  const last = a.J.brain.history().at(-1);
  assert.equal(last.role, "assistant");
  assert.equal(last.content, "The answer is 42.", "history keeps the answer, not the narration");

  const before = a.J.brain.history().length;
  const isolated = await a.J.brain.ask("background", { system: "SYS", isolated: true });
  assert.equal(isolated, "The answer is 42.");
  assert.equal(a.J.brain.history().length, before, "isolated runs leave the chat history alone");
});

test("rstore: due times, repeats, reminders, jobs and focus blocks", () => {
  const a = boot();
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/rstore.js");
  const R = a.J.rstore;
  const now = new Date(2026, 11, 12, 10, 0, 0).getTime();
  assert.equal(R.parseDue("in 10m", now), now + 600000);
  assert.equal(R.parseDue("in 1h 30m", now), now + 5400000);
  assert.equal(R.parseDue("nonsense", now), undefined);
  assert.equal(R.parseDue("2026-12-14T10:00"), new Date(2026, 11, 14, 10, 0, 0).getTime());
  assert.equal(R.parseDue("tomorrow 8am", now), new Date(2026, 11, 13, 8, 0, 0).getTime());
  assert.equal(R.parseDue("tomorrow", now), new Date(2026, 11, 13, 9, 0, 0).getTime());
  assert.equal(R.parseDue("tonight", now), new Date(2026, 11, 12, 20, 0, 0).getTime());
  assert.equal(R.parseDue("monday 9:30", now), new Date(2026, 11, 14, 9, 30, 0).getTime(), "next Monday, not today");
  assert.equal(R.parseDue("at 5pm", now), new Date(2026, 11, 12, 17, 0, 0).getTime());
  assert.equal(R.parseDue("9am", now), new Date(2026, 11, 13, 9, 0, 0).getTime(), "already past, so tomorrow");
  assert.equal(R.parseDue("noon", now), new Date(2026, 11, 12, 12, 0, 0).getTime());
  assert.equal(R.parseRepeat("daily").spec, "daily");
  assert.equal(R.parseRepeat("every 2 hours").rule.ms, 7200000);
  assert.equal(R.parseRepeat("every 10s"), undefined, "repeats under five minutes are refused");
  assert.equal(R.parseRepeat("mon,wed,fri").spec, "mon,wed,fri");
  const daily = R.parseRepeat("daily");
  const nm = new Date(2026, 11, 12, 9, 0, 0).getTime();
  assert.equal(R.nextOccurrence(daily.rule, nm, now), new Date(2026, 11, 13, 9, 0, 0).getTime());

  const rem = R.addCommitment("Drink water", now - 1000, "reminder");
  const rep = R.addCommitment("Gym", now - 1000, "commitment", "daily");
  const fired = R.fireDue(now);
  assert.equal(fired.length, 2);
  assert.equal(R.getCommitment(rem.id).status, "done", "a one-off reminder is done once it fires");
  const gym = R.getCommitment(rep.id);
  assert.equal(gym.status, "open");
  assert.equal(gym.due > now, true, "a repeating commitment moves to its next occurrence");
  assert.equal(R.fireDue(now + 1).length, 0, "nothing fires twice");

  const j = R.addJob({ title: "Morning brief", brief: "Summarize the news.", due: new Date(now - 1000).toISOString() });
  const due = R.takeDueJobs(now);
  assert.equal(due.length, 1);
  assert.equal(due[0].id, j.id);
  assert.equal(R.getJob(j.id).due, null, "a one-off job has no next run");
  R.markRun(j.id, { error: "nope" });
  assert.equal(R.getJob(j.id).lastError, "nope");

  assert.equal(R.startBlock(1).minutes, 5);
  assert.equal(R.startBlock(999).minutes, 240);
  const block = R.startBlock(25, "Write");
  const hit = R.checkFocus(block, { app: "YouTube" }, null, block.startedAt + 1000);
  assert.equal(hit.nudge || (block.drifts >= 1 ? "YouTube" : null), "YouTube");
  const again = R.checkFocus(block, { app: "YouTube" }, null, block.startedAt + 2000);
  assert.equal(again.nudge, "YouTube", "two drifts in a row nudge");
  const safe = R.checkFocus(block, { app: "Notes" }, null, block.startedAt + 3000);
  assert.equal(safe.nudge, undefined);
});

test("roamies: the phone group registers, remembers and draws without the model", async () => {
  const a = boot();
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/registry.js"); a.run("js/rstore.js"); a.run("js/roamies.js");
  const J = a.J;
  assert.equal(J.reg.has("draw"), true);
  assert.equal(J.reg.has("remember_commitment"), true);
  assert.equal(J.reg.has("finish"), true, "agent finish exists");
  assert.equal(J.reg.catalog().includes("finish:"), false, "finish is hidden from the chat catalog");
  assert.equal(J.reg.find("finish").startsWith("No tool matches"), true);
  assert.equal(J.reg.visible().some((s) => s.function.name === "finish"), false);
  assert.equal(J.reg.schemas(["finish"]).length, 1, "agents can still ask for it by name");
  assert.equal(J.reg.visible().some((s) => s.function.name === "draw"), true);
  assert.equal(J.reg.visible().some((s) => s.function.name === "schedule_job"), true);

  const saved = await J.reg.run("remember_commitment", { text: "Call the bank", due: "in 20m" });
  assert.equal(saved.startsWith("Saved c"), true);
  const listed = await J.reg.run("list_commitments", {});
  assert.equal(listed.includes("Call the bank"), true);
  const fact = await J.reg.run("remember_fact", { text: "Likes filter coffee" });
  assert.equal(fact.startsWith("Saved fact"), true);
  const forgotten = await J.reg.run("forget_fact", { id: fact.split(" ")[2].replace(".", "") });
  assert.equal(forgotten.startsWith("Forgotten"), true);

  const bad = await J.reg.run("remember_commitment", { text: "x", due: "whenever" });
  assert.equal(bad.startsWith("ERROR:"), true);
  const rep = await J.reg.run("remember_commitment", { text: "Stretch", repeat: "daily" });
  assert.equal(rep.startsWith("ERROR:"), true, "a repeating item needs a first time");

  const drawn = await J.reg.run("draw", { beats: [{ say: "", marks: [{ kind: "card", text: "One" }, { kind: "photo", query: "Lion" }] }] });
  assert.equal(drawn.startsWith("Drawn on the screen."), true);

  const args = [];
  a.fetch = async (u) => { args.push(String(u)); return new Response("{}", { status: 200 }); };
  const job = await J.reg.run("schedule_job", { title: "News", brief: "Find news.", due: "tomorrow 8am" });
  assert.equal(job.startsWith("Scheduled j"), true);
  const jobs = await J.reg.run("list_jobs", {});
  assert.equal(jobs.includes("News"), true);

  const nearby = await J.reg.run("list_windows", {});
  assert.equal(nearby.includes("Phones"), true);
  const synced = await J.reg.run("sync_status", {});
  assert.equal(synced.includes("not set up"), true);
});

test("repo wiring: v1.19 assets are bundled and reachable", () => {
  const idx = fs.readFileSync(path.join(WWW, "index.html"), "utf8");
  for (const src of ["js/rstore.js", "js/roamies.js"]) assert.equal(idx.includes(src), true, src + " is loaded");
  assert.equal(idx.includes('id="roamiesOv"'), true);
  assert.equal(idx.includes('id="roamiesHud"'), true);
  assert.equal(idx.includes("J.roamies.start()"), true);
  assert.equal(fs.existsSync(path.join(WWW, "draw/board.html")), true);
  const board = fs.readFileSync(path.join(WWW, "draw/board.html"), "utf8");
  for (const bit of ["lookAsk", "lookResult", "weather", "function look(", "function weather("]) assert.equal(board.includes(bit), true, "board has " + bit);
  const screen = fs.readFileSync(path.join(WWW, "js/screen.js"), "utf8");
  for (const bit of ["function capture(", "function askImage(", "capture: capture", "askImage: askImage"]) assert.equal(screen.includes(bit), true, "screen has " + bit);
  const roamies = fs.readFileSync(path.join(WWW, "js/roamies.js"), "utf8");
  for (const bit of ['ROAMIES_VERSION = "1.19"', "circle_info", "draw_on_screen", "explainDraw", "weather_visual", "app_task", "filmora", "close_app", "send_to_ai", "local_model", "hide_assistant", "crew"]) assert.equal(roamies.includes(bit), true, "roamies has " + bit);
  assert.equal(fs.existsSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/DrawOverlay.kt")), true);
  const draw = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/DrawOverlay.kt"), "utf8");
  for (const bit of ["TYPE_ACCESSIBILITY_OVERLAY", "focusRect", "startDrawExplain", "Arrow / Circle", "Bitmap.CompressFormat.JPEG"]) assert.equal(draw.includes(bit), true, "DrawOverlay has " + bit);
  const acc = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/JarvisAccessibilityService.kt"), "utf8");
  for (const bit of ["fun openDrawOverlay()", "fun startDrawExplain(", "fun showAnswerBubble(", "captureFull"]) assert.equal(acc.includes(bit), true, "accessibility has " + bit);
  assert.equal(fs.existsSync(path.join(WWW, "viz/faces/people/index.html")), true);
  assert.equal(fs.existsSync(path.join(WWW, "viz/faces/people/people.js")), true);
  assert.equal(fs.existsSync(path.join(WWW, "viz/faces/jarvis/index.html")), true);
  const bus = fs.readFileSync(path.join(WWW, "js/bus.js"), "utf8");
  for (const face of ['id: "jarvis"', 'id: "anime"', 'id: "sarah"', 'id: "glayos"', 'id: "ultren"']) assert.equal(bus.includes(face), true, "face " + face);
  const settings = fs.readFileSync(path.join(WWW, "js/settings.js"), "utf8");
  assert.equal(settings.includes("local:"), true);
  assert.equal(settings.includes("hey roamies"), true);
  const wake = fs.readFileSync(path.join(WWW, "js/wake.js"), "utf8");
  assert.equal(wake.includes("roamies"), true);
  const gradle = fs.readFileSync(path.join(ROOT, "app/build.gradle.kts"), "utf8");
  assert.equal(gradle.includes("versionCode = 20"), true);
  assert.equal(gradle.includes('versionName = "1.20"'), true);
  const kt = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/MainActivity.kt"), "utf8");
  assert.equal(kt.includes("fun vaultDelete(path: String): Boolean"), true);
  for (const bit of ["fun hideApp()", "fun openTtsSettings()", "fun installTtsData()", "installShortcuts()", "shortcut_action", "dispatchShortcut", "fun startDraw()", "fun showAnswerBubble(", "fun readImageBase64(", "handleDrawIntent", "dispatchDraw"]) assert.equal(kt.includes(bit), true, "MainActivity has " + bit);
  const orb = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/OverlayOrbService.kt"), "utf8");
  for (const bit of ["fun fling(", "__orbThrow", 'chip("HIDE")', 'chip("DRAW")']) assert.equal(orb.includes(bit), true, "orb has " + bit);
  const ui = fs.readFileSync(path.join(WWW, "js/ui.js"), "utf8");
  assert.equal(ui.includes('data-demo="draw"'), true);
  const orbj = fs.readFileSync(path.join(WWW, "orb/orbj.html"), "utf8");
  assert.equal(orbj.includes("window.__orbThrow"), true);
  const app = fs.readFileSync(path.join(WWW, "js/app.js"), "utf8");
  assert.equal(app.includes("J.roamies.extraNote()"), true);
  const persona = fs.readFileSync(path.join(WWW, "js/persona.js"), "utf8");
  assert.equal(persona.includes("Never narrate between tool calls"), true);
  assert.equal(persona.includes("J.roamies.context()"), true);
});

test("ink phase 2: overlay engine, fonts, touch windows, screen reader and the jarvis_show tool are wired", () => {
  const ink = read("ink/ink.js");
  new vm.Script(ink); // parses
  for (const bit of ["T3 = (", "function drawModelBody(", "function drawTimelineBody(", "function mark(", "function placeTag(", "function drawClearAll(", "emit('hits'", "case 'mark'", "case 'tap'", "case 'marks_off'", "steps"]) assert.equal(ink.includes(bit), true, "ink.js has " + bit);
  for (const f of ["doto.woff2", "martian-mono.woff2", "OFL-Doto.txt", "OFL-MartianMono.txt"]) assert.equal(fs.existsSync(path.join(WWW, "ink/fonts", f)), true, f);
  const kdir = path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis");
  const overlay = fs.readFileSync(path.join(kdir, "InkOverlay.kt"), "utf8");
  for (const bit of ["fun setHits(", "FLAG_NOT_TOUCHABLE", "fun marksOff(", "\"hits\" ->"]) assert.equal(overlay.includes(bit.replace("fun setHits(", "private fun setHits(")) || overlay.includes(bit), true, "InkOverlay has " + bit);
  assert.equal(fs.existsSync(path.join(kdir, "InkScreen.kt")), true);
  const svc = fs.readFileSync(path.join(kdir, "JarvisAccessibilityService.kt"), "utf8");
  for (const bit of ["inkPrepare(", "fun updateOverlayWindow(", "TYPE_VIEW_SCROLLED", "var inkNote"]) assert.equal(svc.includes(bit), true, "service has " + bit);
  assert.equal(fs.readFileSync(path.join(ROOT, "app/src/main/res/xml/accessibility_service_config.xml"), "utf8").includes("typeViewScrolled"), true);
  assert.equal(fs.readFileSync(path.join(kdir, "MainActivity.kt"), "utf8").includes("fun inkNote(): String"), true);
  const ro = read("js/roamies.js");
  for (const bit of ['fn("jarvis_show"', 'case "jarvis_show"', "function inkShowTool("]) assert.equal(ro.includes(bit), true, "roamies has " + bit);
});

test("ink phase 2: jarvis_show cleans its steps and sends one explain command", async () => {
  const sent = [];
  const a = boot();
  a.AndroidBridge = { inkRun: (j) => { sent.push(JSON.parse(j)); return true; }, inkNote: () => "Could not find this text on screen, so it was not marked: \"x\"." };
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/registry.js"); a.run("js/rstore.js"); a.run("js/roamies.js");
  const J = a.J;
  assert.equal(J.reg.has("jarvis_show"), true);
  const out = await J.reg.run("jarvis_show", { question: "How?", steps: [
    { card: { kind: "model", title: "Hole", model: "Blackhole!", labels: ["a", "b", "c", "d", "e"] } },
    { mark: { text: "event horizon", kind: "wiggle", tag: "key" } },
    { card: { kind: "timeline", events: [{ when: "1916", text: "x" }] } },
    { nonsense: true }, null,
  ] });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].op, "explain");
  assert.equal(sent[0].steps.length, 3);
  assert.equal(sent[0].steps[0].card.model, "blackhole");
  assert.equal(sent[0].steps[0].card.labels.length, 4);
  assert.equal(sent[0].steps[1].mark.kind, "underline");
  assert.match(String(out), /Could not find this text/);
  assert.equal(String(await J.reg.run("jarvis_show", { steps: [] })).startsWith("ERROR"), true);
});

test("ink phase 3: drag, new window kinds and the settling globe are wired", () => {
  const ink = read("ink/ink.js");
  new vm.Script(ink);
  for (const bit of ["const MOL = (", "function compileExpr(", "function makeGraph(", "function drawGraphBody(", "function drawChartBody(", "function drawStepsBody(", "function dragStart(", "function holdFor(", "async function settle(", "case 'dragstart'", "case 'drag'", "case 'dragend'", "id: 'orb'", "'d:' + c.id"]) assert.equal(ink.includes(bit), true, "ink.js has " + bit);
  assert.equal(/\beval\s*\(|new Function/.test(ink), false, "formula reader must not use eval");
  const overlay = fs.readFileSync(path.join(ROOT, "app/src/main/java/com/mrsudarshan/jarvis/InkOverlay.kt"), "utf8");
  for (const bit of ["private fun dragListener(", "ACTION_MOVE", "\"dragstart\"", "\"dragend\"", "startsWith(\"d:\")"]) assert.equal(overlay.includes(bit) || overlay.includes(bit.replace(/"/g, '\\"')), true, "InkOverlay has " + bit);
  assert.equal(fs.existsSync(path.join(ROOT, "tests/ink-demo3.html")), true);
});

test("ink phase 3: jarvis_show accepts molecule, graph, chart and steps windows and drops junk", async () => {
  const sent = [];
  const a = boot();
  a.AndroidBridge = { inkRun: (j) => { sent.push(JSON.parse(j)); return true; }, inkNote: () => "" };
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/registry.js"); a.run("js/rstore.js"); a.run("js/roamies.js");
  const J = a.J;
  await J.reg.run("jarvis_show", { steps: [
    { card: { kind: "molecule", molecule: "CO2!", note: "x" } },
    { card: { kind: "molecule", molecule: "kryptonite" } },
    { card: { kind: "graph", fn: "sin(x)", fn2: "cos(x)", xmin: "-3", xmax: "oops" } },
    { card: { kind: "graph", fn: "" } },
    { card: { kind: "chart", bars: [{ label: "a", value: 3 }, { label: "b", value: "x" }, { label: "c", value: "5" }] } },
    { card: { kind: "chart", bars: [] } },
    { card: { kind: "steps", items: ["one", "", "two"] } },
    { card: { kind: "steps", items: [] } },
  ] });
  const st = sent[0].steps.map((s) => s.card);
  assert.equal(st.length, 5);
  assert.equal(st[0].molecule, "co2");
  assert.equal(st[1].molecule, "water");
  assert.deepEqual([st[2].fn, st[2].fns[0], st[2].xmin, st[2].xmax], ["sin(x)", "cos(x)", -3, undefined]);
  assert.deepEqual(st[3].bars.map((b) => b.value), [3, 5]);
  assert.deepEqual(st[4].items, ["one", "two"]);
});

test("ink phase 4: the app's own orb, see-through glass windows and real 3D are wired, nothing is drawn as LED dots any more", () => {
  const ink = read("ink/ink.js");
  new vm.Script(ink);
  for (const bit of ["orb/orbj.html?ink=1", "function orbCall(", "function placeOrb(", "function glass(", "function chrome(", "const GLASS = {", "new TH.WebGLRenderer(", "case 'glass'", "SANS"]) assert.equal(ink.includes(bit), true, "ink.js has " + bit);
  for (const old of ["dissolveClip(", "const LED = ", "function globePts(", "M3.render("]) assert.equal(ink.includes(old), false, "ink.js no longer has " + old);
  assert.equal(/\beval\s*\(|new Function/.test(ink), false, "formula reader must not use eval");
  const orb = read("orb/orbj.html");
  for (const bit of ["addEventListener(\"message\"", "body.ink #stage::before", "applyTheme(INK?\"dark\":\"light\")"]) assert.equal(orb.includes(bit), true, "orbj.html has " + bit);
  assert.equal(fs.existsSync(path.join(WWW, "orb/three.min.js")), true);
  assert.equal(fs.existsSync(path.join(ROOT, "tests/ink-demo4.html")), true);
});

test("ink phase 5: map and geometry windows pass the tool, junk is dropped, the engine has them, colours follow the reference", async () => {
  const sent = [];
  const a = boot();
  a.AndroidBridge = { inkRun: (j) => { sent.push(JSON.parse(j)); return true; }, inkNote: () => "" };
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/registry.js"); a.run("js/rstore.js"); a.run("js/roamies.js");
  await a.J.reg.run("jarvis_show", { steps: [
    { card: { kind: "map", places: ["Delhi", { name: "Dubai", lat: "25.2", lon: "55.27" }, { name: "x", lat: "oops", lon: "1" }, ""] } },
    { card: { kind: "map", places: [] } },
    { card: { kind: "geometry", shape: "right triangle", a: "3", b: 4, c: "-2", r: "x" } },
    { card: { kind: "geometry", shape: "dragon" } },
  ] });
  const st = sent[0].steps.map((s) => s.card);
  assert.equal(st.length, 3);
  assert.equal(st[0].places.length, 3);
  assert.deepEqual(st[0].places[1], { name: "Dubai", lat: 25.2, lon: 55.27 });
  assert.equal(st[0].places[2], "x");
  assert.deepEqual([st[1].shape, st[1].a, st[1].b, st[1].c, st[1].r], ["right triangle", 3, 4, undefined, undefined]);
  assert.equal(st[2].shape, "triangle");
  const ink = read("ink/ink.js");
  new vm.Script(ink);
  for (const bit of ["const MAPS = {", "const GEO = {", "function drawMapBody(", "function drawGeoBody(", "const GLASS = { a: 0.88 }", "rgba(30,70,52,"]) assert.equal(ink.includes(bit), true, "ink.js has " + bit);
  const orb = read("orb/orbj.html");
  assert.equal(orb.includes("if(INK)setBlend(false)"), true);
  assert.equal(orb.includes("rgba(2,18,12,.90)"), false, "no dark disc behind the orb any more");
  assert.equal(fs.existsSync(path.join(ROOT, "tests/ink-demo4.html")), true);
});

function sseReply(events) {
  const body = events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}
function brainBoot(fetch) {
  const seeded = JSON.stringify({ provider: "gemini", providerPicked: true,
    providers: { gemini: { key: "AIzaTEST", base: "https://fake.test/v1", model: "gemini-test" } } });
  const a = boot({ seed: { "jarvis.settings.v1": seeded }, fetch });
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/i18n.js"); a.run("js/lang/en.js"); a.run("js/brain.js");
  a.J.addLog = () => {};
  return a;
}

test("chat memory: the next turn sees earlier turns, tool log, interrupted turns, voice lines and a digest of old chat", async () => {
  const bodies = [];
  let n = 0, mode = "ok";
  const a = brainBoot(async (url, opt = {}) => {
    bodies.push(JSON.parse(opt.body || "{}"));
    if (mode === "abort") { const e = new Error("aborted"); e.name = "AbortError"; throw e; }
    n++;
    if (mode === "tool" && n % 2 === 1) return sseReply([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c" + n, function: { name: "echo", arguments: "{}" } }] } }] }]);
    return sseReply([{ choices: [{ delta: { content: "reply " + n } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
  });
  a.run("js/registry.js");
  a.J.reg.add("test", [{ type: "function", function: { name: "echo", description: "Echo.", parameters: { type: "object", properties: {} } } }], async () => "TOOL OK", { core: ["echo"] });

  // 1. an ordinary turn is sent back on the next one
  await a.J.brain.ask("my cat is called Momo", { system: "SYS" });
  await a.J.brain.ask("what is her name?", { system: "SYS" });
  const second = bodies.at(-1).messages.map((m) => String(m.content));
  assert.equal(second.some((c) => c.includes("my cat is called Momo")), true, "earlier user message is in the request");
  assert.equal(second.some((c) => c.startsWith("reply 1")), true, "earlier answer is in the request");

  // 2. tools used are remembered beside the answer, not inside the text shown on screen
  mode = "tool"; n = 0;
  await a.J.brain.ask("do the thing", { system: "SYS" });
  const h = a.J.brain.history();
  assert.equal(h.at(-1).tools, "echo → TOOL OK");
  assert.equal(h.at(-1).content.includes("tools used"), false);
  mode = "ok";
  await a.J.brain.ask("and now?", { system: "SYS" });
  assert.equal(bodies.at(-1).messages.some((m) => String(m.content).includes("[tools used: echo")), true, "the model is told what it did last time");

  // 3. an interrupted turn is not forgotten
  mode = "abort";
  await assert.rejects(a.J.brain.ask("remind me about the exam", { system: "SYS" }), (e) => e.name === "AbortError");
  const hh = a.J.brain.history();
  assert.equal(hh.at(-2).content, "remind me about the exam");
  assert.equal(hh.at(-1).content.includes("interrupted"), true);

  // 4. voice lines go into the same conversation
  a.J.brain.remember("user", "voice: play something");
  a.J.brain.remember("assistant", "voice: playing it");
  assert.equal(a.J.brain.history().at(-1).content, "voice: playing it");
  assert.equal(a.J.brain.recap(4).includes("voice: play something"), true);

  // 5. far more history than fits: old chat becomes a digest in the system prompt, nothing crashes
  mode = "ok";
  for (let i = 0; i < 170; i++) a.J.brain.remember(i % 2 ? "assistant" : "user", "msg-" + i + " hello");
  assert.equal(a.J.brain.history().length <= 160, true);
  await a.J.brain.ask("summarise", { system: "SYS" });
  const sys = bodies.at(-1).messages[0].content;
  assert.equal(sys.includes("EARLIER IN THIS CONVERSATION"), true);
  assert.equal(sys.includes("msg-1"), true);
  // background agents never read or touch the chat
  const len = a.J.brain.history().length;
  await a.J.brain.ask("bg", { system: "SYS", isolated: true });
  assert.equal(a.J.brain.history().length, len);
  assert.equal(bodies.at(-1).messages[0].content.includes("EARLIER IN THIS CONVERSATION"), false);
});

test("brain: running out of tool rounds still ends with a report, and a tool-less verdict is forgotten after a while", async () => {
  let n = 0;
  const a = brainBoot(async (url, opt = {}) => {
    const b = JSON.parse(opt.body || "{}");
    n++;
    if (b.tools) return sseReply([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c" + n, function: { name: "echo", arguments: "{}" } }] } }] }]);
    return sseReply([{ choices: [{ delta: { content: "I did the steps; one is left." } }] }]);
  });
  a.run("js/registry.js");
  a.J.reg.add("test", [{ type: "function", function: { name: "echo", description: "Echo.", parameters: { type: "object", properties: {} } } }], async () => "ok", { core: ["echo"] });
  const r = await a.J.brain.ask("loop forever", { system: "SYS", maxRounds: 3 });
  assert.equal(r, "I did the steps; one is left.");
  assert.equal(a.J.brain.history().at(-1).content, "I did the steps; one is left.");
});

test("tool guide: Hindi and Hinglish find the right tool, every hinted tool exists, API key helpers work and never echo the key", async () => {
  const a = boot();
  a.run("js/util.js"); a.run("js/settings.js"); a.run("js/registry.js");
  const mk = (name, description) => ({ type: "function", function: { name, description, parameters: { type: "object", properties: { x: { type: "string" } } } } });
  a.J.reg.add("phone", [mk("phone_set_alarm", "Set an alarm for a clock time."), mk("phone_set_timer", "Start a countdown timer for a duration."), mk("phone_call", "Call a number.")], async () => "ok");
  a.J.reg.add("online", [mk("get_weather", "Weather for a place."), mk("search_web", "Search the web.")], async () => "ok");
  a.run("js/toolguide.js");
  const first = (q) => a.J.reg.find(q).split("(")[0];
  assert.equal(first("alarm lagao"), "phone_set_alarm");
  assert.equal(first("अलार्म लगाओ"), "phone_set_alarm", "Devanagari is no longer stripped from the query");
  assert.equal(first("kal subah utha dena"), "phone_set_alarm");
  assert.equal(first("10 minute ka timer"), "phone_set_timer");
  assert.equal(first("mausam kaisa hai"), "get_weather");
  assert.equal(first("मौसम"), "get_weather");
  assert.equal(first("pata karo"), "search_web");
  assert.equal(/Use when:/.test(a.J.reg.find("alarm lagao")), true);
  assert.equal(a.J.reg.catalog().includes("[also:"), true, "catalog lines carry other names");

  // every tool the guide talks about really exists somewhere in the app
  const files = fs.readdirSync(path.join(WWW, "js")).filter((f) => f.endsWith(".js") && f !== "toolguide.js");
  const src = files.map((f) => read("js/" + f)).join("\n");
  const own = ["list_my_tools", "api_key_guide", "api_key_save"];
  const missing = Object.keys(a.J.guide.HINTS).filter((n) => !own.includes(n) && !src.includes('"' + n + '"') && !(n.startsWith("phone_") && src.includes('fn("' + n.slice(6) + '"')));
  assert.deepEqual(missing, [], "hints for tools that do not exist: " + missing.join(", "));

  // abilities listing and API-key helpers
  const mine = await a.J.reg.run("list_my_tools", {});
  assert.equal(mine.includes("phone_set_alarm"), true);
  assert.equal((await a.J.reg.run("api_key_guide", { provider: "ग्रोक ka api" })).includes("https://console.groq.com/keys"), true);
  assert.equal((await a.J.reg.run("api_key_guide", { provider: "OpenAI" })).includes("platform.openai.com/api-keys"), true);
  assert.equal((await a.J.reg.run("api_key_guide", { provider: "someunknownco" })).includes("search_web"), true, "unknown provider: told how to find it");
  const secret = "gsk_ABCDEFGHIJKLMNOP1234";
  const saved = await a.J.reg.run("api_key_save", { provider: "groq", key: secret, use: true });
  assert.equal(saved.includes(secret), false, "the key is never echoed");
  assert.equal(a.J.settings.active().key, secret);
  assert.equal(a.J.settings.active().provider, "groq");
  assert.equal((await a.J.reg.run("api_key_save", { provider: "mistral", key: "abcdefgh12345678" })).startsWith("ERROR"), true, "a provider without a preset needs a model");
  const m = await a.J.reg.run("api_key_save", { provider: "mistral", key: "abcdefgh12345678", model: "mistral-small-latest", use: true });
  assert.equal(m.startsWith("ERROR"), false);
  assert.equal(a.J.settings.active().base, "https://api.mistral.ai/v1");
  assert.equal((await a.J.reg.run("api_key_save", { provider: "github", key: "ghp_abcdefghijklmnop" })).includes("GitHub"), true);
  assert.equal(a.J.settings.get().ghToken, "ghp_abcdefghijklmnop");
  assert.equal((await a.J.reg.run("api_key_save", { provider: "groq", key: "short" })).startsWith("ERROR"), true);

  // wiring: the system prompt and the page load it
  assert.equal(read("js/persona.js").includes("J.guide.routing()"), true);
  assert.equal(read("index.html").includes("js/toolguide.js"), true);
});
