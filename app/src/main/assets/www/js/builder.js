/* Builder: the "maker" side of StonicX.
 * The voice brain gets tools (create_website, update_website, create_document, ...). Creating or changing a project
 * starts a live CODING ENGINE: its own agent loop (plan -> write_file/edit_file -> finish) on the same
 * OpenAI-compatible provider, streaming the code live to the green screen overlay (builder-ui.js).
 * Tool names follow the Maya app's builder tools; the implementation is StonicX's own. */
(function () {
  "use strict";
  var J = window.J, P = J.proj;
  var JOBKEY = "jarvis.coding.job.v1";
  var MAX_TURNS = 40;

  var job = J.ls.get(JOBKEY, null);        // the running or last coding job (no chat messages inside)
  var running = false, abortCtl = null, jobPromise = null;
  if (job && job.status === "running") { job.status = "interrupted"; J.ls.set(JOBKEY, job); }

  /* ------------------------------ schema helpers ------------------------------ */
  function prop(type, desc) { return { type: type, description: desc }; }
  function str(d) { return prop("string", d); }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc,
      parameters: { type: "object", properties: props, required: req || [] } } };
  }
  var NAME = str("Project name, as the user calls it");

  var TOOLS = [
    fn("create_website", "Build a website, web app, game or web tool (static HTML/CSS/JS) live on the user's screen. Give a DETAILED description: purpose, pages/sections, features, look, language, content.",
      { name: str("Short project name"), description: str("Detailed description of what to build") }, ["name", "description"]),
    fn("create_code_project", "Build any non-website code project live on the user's screen: Python, Node, scripts, or a native Android/Kotlin app. Code streams on screen. Give a DETAILED description.",
      { name: str("Short project name"), description: str("Detailed description of what to build") }, ["name", "description"]),
    fn("update_website", "Change an existing project (website or code), or send the answer to a question a paused coding job asked. Runs live on screen.",
      { name: NAME, instruction: str("What to change, or the answer to the question") }, ["name", "instruction"]),
    fn("coding_status", "Progress of the running or the last coding job.", {}, []),
    fn("cancel_coding", "Stop the running coding job. Whatever is built so far is kept.", {}, []),
    fn("resume_coding", "Continue a stopped, failed or interrupted coding job where it left off.", { name: str("Project name (optional)") }, []),
    fn("open_website", "Open a project's website preview full screen on the phone.", { name: NAME }, ["name"]),
    fn("list_websites", "List all projects with their kind and last change.", {}, []),
    fn("list_project_files", "List the files of a project.", { name: NAME }, ["name"]),
    fn("read_website_code", "Read a file of a project (max about 200 lines at a time).",
      { name: NAME, file: str("File path inside the project"), from: prop("integer", "First line (optional)"), to: prop("integer", "Last line (optional)") }, ["name", "file"]),
    fn("project_history", "Past coding jobs of a project.", { name: NAME }, ["name"]),
    fn("delete_website", "Delete a project for good. Ask the user first; call with confirm=true only after they agree.",
      { name: NAME, confirm: prop("boolean", "true only after the user agreed") }, ["name"]),
    fn("export_project_files", "Zip a project and open the phone's share sheet (save to Drive/Files, send on WhatsApp...).", { name: NAME }, ["name"]),
    fn("import_project_zip", "Let the user pick a .zip with source code on the phone and import it as a project (then build_apk can make an APK from it).",
      { name: str("Name for the new project") }, ["name"]),
    fn("create_document", "Write a document (report, letter, notes, resume, essay) from the full text you provide. Saved on the phone; format pdf opens the print dialog so the user can save a PDF.",
      { title: str("Document title"), content: str("The full document in Markdown (headings, lists, bold, tables)"), format: { type: "string", description: "md (default) or pdf", enum: ["md", "pdf"] } }, ["title", "content"]),
    fn("open_document", "Open a saved document full screen.", { title: str("Document title") }, ["title"]),
    fn("list_documents", "List saved documents.", {}, []),
    fn("read_document", "Read a saved document's text.", { title: str("Document title") }, ["title"]),
  ];
  var HANDLERS = {};

  /* ------------------------------ project meta ------------------------------ */
  function now() { return Date.now(); }
  async function readMeta(slug) {
    var t = await P.read(slug + "/.jarvis/meta.json");
    try { return t ? JSON.parse(t) : null; } catch (e) { return null; }
  }
  async function writeMeta(slug, m) { await P.write(slug + "/.jarvis/meta.json", JSON.stringify(m)); }
  async function patchMeta(slug, patch) {
    var m = (await readMeta(slug)) || { name: slug, kind: "website", created: now() };
    for (var k in patch) m[k] = patch[k];
    m.updated = now();
    await writeMeta(slug, m);
    return m;
  }
  function hidden(rel) { return rel.indexOf(".jarvis/") === 0 || rel.indexOf(".git/") === 0; }
  async function visibleFiles(slug) {
    var all = await P.list(slug), out = [], pre = slug + "/";
    all.forEach(function (f) { if (f.indexOf(pre) === 0) { var rel = f.slice(pre.length); if (!hidden(rel)) out.push(rel); } });
    return out;
  }
  async function projects() {
    var all = await P.list(""), counts = {};
    all.forEach(function (f) {
      var i = f.indexOf("/"); if (i < 1) return;
      var s = f.slice(0, i); if (s === "documents") return;
      var rel = f.slice(i + 1); if (!counts[s]) counts[s] = 0;
      if (!hidden(rel)) counts[s]++;
    });
    var out = [];
    for (var s in counts) {
      var m = (await readMeta(s)) || { name: s, kind: "website" };
      out.push({ slug: s, meta: m, files: counts[s] });
    }
    out.sort(function (a, b) { return (b.meta.updated || 0) - (a.meta.updated || 0); });
    return out;
  }
  async function resolve(name) {
    var list = await projects();
    if (!list.length) return { error: "ERROR: there are no projects yet." };
    var q = String(name || "").trim().toLowerCase(), hit = null;
    if (!q) {
      hit = (job && list.filter(function (p) { return p.slug === job.slug; })[0]) || list[0];
    } else {
      var sl = P.slug(q);
      hit = list.filter(function (p) { return p.slug === sl; })[0] ||
        list.filter(function (p) { return p.slug.indexOf(sl) >= 0 || String(p.meta.name || "").toLowerCase().indexOf(q) >= 0; })[0];
    }
    if (!hit) return { error: "ERROR: no project matches '" + name + "'. Projects: " + list.map(function (p) { return p.meta.name || p.slug; }).join(", ") };
    return { slug: hit.slug, meta: hit.meta, files: hit.files };
  }
  function entryOf(files) {
    if (files.indexOf("index.html") >= 0) return "index.html";
    var h = files.filter(function (f) { return /\.html?$/i.test(f); })[0];
    return h || "";
  }

  /* ------------------------------ the coding engine ------------------------------ */
  var CODER_SYS =
    "You are the coding engine inside StonicX, a voice assistant on an Android phone. You build the user's project by calling tools. Never print code in chat.\n" +
    "RULES:\n" +
    "1. First call plan with 2-6 short steps. Then create files with write_file. Always write COMPLETE files; never placeholders like '... rest of the code'.\n" +
    "2. Kind WEBSITE: a self-contained static site with entry file index.html, relative paths, no build step, nothing that needs npm. Mobile-first and responsive, modern clean design, working JavaScript, real content (no lorem ipsum unless asked). Keep CSS/JS inside index.html for small sites, split into files for big ones. External libraries only from https://cdnjs.cloudflare.com or https://cdn.jsdelivr.net/npm with a pinned version. Avoid remote images; use CSS, SVG or emoji. Games and tools must work with touch.\n" +
    "3. Kind CODE PROJECT: any language the user asked for, plus a README.md saying how to run it.\n" +
    "4. ANDROID APP (when the user wants a native app): make a complete Gradle project that builds with `gradle assembleDebug` on GitHub Actions (Gradle 8.7, JDK 17): settings.gradle.kts, build.gradle.kts, gradle.properties, app/build.gradle.kts, app/src/main/AndroidManifest.xml and Kotlin sources. Use EXACTLY this known-good setup. Root build.gradle.kts plugins: id(\"com.android.application\") version \"8.5.2\" apply false and id(\"org.jetbrains.kotlin.android\") version \"1.9.24\" apply false. settings.gradle.kts: pluginManagement{repositories{google();mavenCentral();gradlePluginPortal()}}, dependencyResolutionManagement{repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS);repositories{google();mavenCentral()}}, rootProject.name, include(\":app\"). gradle.properties: android.useAndroidX=true, android.nonTransitiveRClass=true, org.gradle.jvmargs=-Xmx2048m. app/build.gradle.kts: plugins com.android.application + org.jetbrains.kotlin.android, android{namespace, compileSdk=34, defaultConfig{applicationId, minSdk=24, targetSdk=34, versionCode=1, versionName=\"1.0\"}, compileOptions and kotlinOptions jvmTarget on Java 17}. Use plain Android views or WebView (no Compose, no extra plugins), and no launcher icon resource (use android:icon=\"@android:drawable/sym_def_app_icon\"). Do NOT add a gradle wrapper and do NOT add GitHub workflow files; StonicX adds the CI itself.\n" +
    "5. Keep each file under about 400 lines so no single tool call gets cut off. If a file must be long, write the first part with write_file and the REST with append_file (continue exactly where you stopped, never repeat). If a tool result says a file was cut off or looks incomplete, fix it with append_file before anything else.\n" +
    "5b. Websites must look finished on a phone: nothing overlapping or running off the screen, readable text (good contrast, not tiny), one consistent colour scheme, buttons and links with space around them, and a viewport meta tag. Never leave a section half built.\n" +
    "6. When changing an existing project: list_files, read_file what you need, then edit_file (old text copied exactly, replaced once) for small changes; write_file only for new files or full rewrites.\n" +
    "7. Do not ask for confirmation; choose sensible defaults. Use ask_user ONLY if the task cannot go on without a fact only the user knows.\n" +
    "8. When everything is complete call finish with a one or two sentence plain-language summary, no code.\n" +
    "Write all user-facing text (page content, UI labels, summary) in the language of the user's request.";

  var CODER_TOOLS = [
    fn("plan", "Record your plan: 2-6 short steps.", { steps: { type: "array", items: { type: "string" }, description: "The steps" } }, ["steps"]),
    fn("write_file", "Create or fully overwrite a file with COMPLETE content.", { path: str("Path inside the project, e.g. index.html or css/style.css"), content: str("The complete file content") }, ["path", "content"]),
    fn("append_file", "Add text to the END of an existing file (use it to finish a long or cut-off file). Do not repeat what is already there.", { path: str("File path"), content: str("The text to add after the current end of the file") }, ["path", "content"]),
    fn("edit_file", "Replace one exact piece of text in an existing file (must occur exactly once).", { path: str("File path"), old: str("Exact existing text"), "new": str("Replacement text") }, ["path", "old", "new"]),
    fn("read_file", "Read a file (optionally a line range).", { path: str("File path"), from: prop("integer", "First line"), to: prop("integer", "Last line") }, ["path"]),
    fn("list_files", "List all files of the project.", {}, []),
    fn("delete_file", "Delete a file.", { path: str("File path") }, ["path"]),
    fn("finish", "Call when the project is complete.", { summary: str("One or two plain sentences about what was built") }, ["summary"]),
    fn("ask_user", "Ask the user ONE question when you truly cannot continue without it.", { question: str("The question") }, ["question"]),
  ];

  function coderCfg() { return J.settings.coder(); }

  /* ---- provider quirks learned during a run (per base|model): token limit, tool_choice, temperature ---- */
  var QUIRKS = {};
  function quirk(cfg) { var k = cfg.base + "|" + cfg.model; return QUIRKS[k] || (QUIRKS[k] = { maxTokens: 16000, mct: false, noToolChoice: false, noTemp: false }); }
  /* ---- several keys: when one is rate-limited / out of credit the next one is used ---- */
  var KEYCOOL = {};
  function keyFor(cfg) {
    var t = now(), best = null, bestT = Infinity;
    for (var i = 0; i < cfg.keys.length; i++) {
      var k = cfg.keys[i], until = KEYCOOL[k] || 0;
      if (until <= t) return { key: k, wait: 0, n: i + 1 };
      if (until < bestT) { bestT = until; best = k; }
    }
    return { key: best, wait: Math.max(1, Math.ceil((bestT - t) / 1000)), n: Math.max(1, cfg.keys.indexOf(best) + 1) };
  }
  function coolKey(k, ms) { if (k) KEYCOOL[k] = now() + ms; }
  function save(j) { try { J.ls.set(JOBKEY, j); } catch (e) {} }
  function aborted() { var e = new Error("aborted"); e.name = "AbortError"; return e; }
  function sleepAbortable(ms, signal) {
    return new Promise(function (res, rej) {
      var t = setTimeout(res, ms);
      if (signal) signal.addEventListener("abort", function () { clearTimeout(t); rej(aborted()); });
    });
  }
  function httpError(status, body, retryAfter) {
    var msg = "";
    try { var j = JSON.parse(body); if (Array.isArray(j)) j = j[0] || {}; msg = (j.error && (j.error.message || j.error)) || j.message || ""; if (typeof msg !== "string") msg = JSON.stringify(msg); }
    catch (e) { msg = String(body).slice(0, 300); }
    var h = status === 401 || status === 403 ? J.t("errKey") : status === 402 ? J.t("errCredit") : status === 429 ? J.t("errRate")
      : status === 404 ? J.t("errModel404") : status >= 500 ? J.t("errServer") : J.t("errHttp", { status: status });
    var e = new Error(h); e.status = status; e.detail = String(msg).slice(0, 300); e.friendly = true; e.retryAfter = retryAfter || 0;
    return e;
  }

  // text of a JSON string that may still be incomplete (stops at the closing quote or the cut)
  function decodePartial(s) {
    var out = "", i = 0, MAP = { n: "\n", t: "\t", r: "", b: "", f: "", "\"": "\"", "\\": "\\", "/": "/" };
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === "\"") break;
      if (ch === "\\") {
        if (i + 1 >= s.length) break;
        var e = s.charAt(i + 1);
        if (e === "u") {
          if (i + 5 >= s.length) break;
          var hex = s.substr(i + 2, 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 6; continue; }
          i += 2; continue;
        }
        out += Object.prototype.hasOwnProperty.call(MAP, e) ? MAP[e] : e; i += 2; continue;
      }
      out += ch; i++;
    }
    return out;
  }
  // push the code of a streaming write_file / edit_file call to the green overlay
  function feedOverlay(c, o) {
    if (!J.codeview) return;
    var n = c.function.name, a = c.function.arguments;
    if (n !== "write_file" && n !== "edit_file") return;
    if (!o.path) {
      var m = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(a);
      if (!m) return;
      try { o.path = JSON.parse("\"" + m[1] + "\""); } catch (e) { o.path = m[1]; }
      J.codeview.begin(o.path, n === "edit_file" ? "edit" : "write");
    }
    var key = n === "write_file" ? "content" : "new";
    var km = new RegExp("\"" + key + "\"\\s*:\\s*\"").exec(a);
    if (!km) return;
    var text = decodePartial(a.slice(km.index + km[0].length));
    if (text.length > o.sent) { J.codeview.feed(text.slice(o.sent)); o.sent = text.length; }
  }

  async function coderStream(cfg, key, msgs, signal) {
    var q = quirk(cfg);
    var body = { model: cfg.model, messages: msgs, stream: true, tools: CODER_TOOLS };
    if (!q.noTemp) body.temperature = 0.3;
    if (!q.noToolChoice) body.tool_choice = "auto";
    if (q.maxTokens) body[q.mct ? "max_completion_tokens" : "max_tokens"] = q.maxTokens;
    var headers = { "Content-Type": "application/json", "Authorization": "Bearer " + key };
    if (cfg.provider === "openrouter") { headers["HTTP-Referer"] = "https://github.com/mrsudarshan555/Jarvis-"; headers["X-Title"] = "StonicX"; }
    var res;
    try { res = await fetch(cfg.base + "/chat/completions", { method: "POST", headers: headers, body: JSON.stringify(body), signal: signal }); }
    catch (e) {
      if (e && e.name === "AbortError") throw e;
      var ne = new Error(J.t("errOffline")); ne.friendly = true; ne.network = true; ne.status = 599; throw ne;
    }
    if (!res.ok) throw httpError(res.status, await res.text(), parseInt(res.headers.get("retry-after") || "0", 10) || 0);

    var reader = res.body.getReader(), dec = new TextDecoder();
    var buf = "", content = "", calls = [], marks = [], finish = null;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      var i;
      while ((i = buf.indexOf("\n")) >= 0) {
        var line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.indexOf("data:") !== 0) continue;
        var data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        var j; try { j = JSON.parse(data); } catch (e) { continue; }
        if (Array.isArray(j)) j = j[0] || {};
        if (j.error) { var ee = new Error(J.t("errModelErr")); ee.friendly = true; ee.detail = String(j.error.message || j.error).slice(0, 300); throw ee; }
        var ch = j.choices && j.choices[0];
        if (!ch) continue;
        var d = ch.delta || {};
        if (d.content) content += d.content;
        if (d.tool_calls) d.tool_calls.forEach(function (tc) {
          // OpenAI-style streams number their calls (index). Gemini's compatible API sends NO index and each call whole:
          // a chunk that carries a name starts a new call, anything else continues the last one.
          var idx;
          if (tc.index != null) idx = tc.index;
          else if (tc.function && tc.function.name) idx = calls.length;
          else idx = Math.max(0, calls.length - 1);
          var c = calls[idx] || (calls[idx] = { id: "", type: "function", function: { name: "", arguments: "" } });
          var o = marks[idx] || (marks[idx] = { path: "", sent: 0 });
          if (tc.id) c.id = tc.id;
          if (tc.extra_content) c.extra_content = tc.extra_content;      // Gemini 3 "thought signature": must be sent back
          if (tc.function) {
            if (tc.function.name && !c.function.name) c.function.name = tc.function.name;
            if (tc.function.arguments) { c.function.arguments += tc.function.arguments; feedOverlay(c, o); }
          }
        });
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    }
    if (J.codeview) J.codeview.end();
    calls = calls.filter(Boolean);
    calls.forEach(function (c, k) { if (!c.id) c.id = "call_" + Date.now() + "_" + k; });
    if (!content && !calls.length) {
      var em = new Error(J.t("errEmpty", { model: cfg.model })); em.friendly = true; em.empty = true; em.status = 598; em.detail = "finish_reason=" + finish; throw em;
    }
    return { content: content, calls: calls, finish: finish, cut: finish === "length" };
  }

  async function coderCall(msgs, j, signal) {
    var cfg = coderCfg();
    if (!cfg.keys.length) { var e0 = new Error(J.t("errNoKey")); e0.friendly = true; throw e0; }
    if (!cfg.base || !cfg.model) { var e1 = new Error(J.t("errNoBase")); e1.friendly = true; throw e1; }
    j.model = cfg.model; j.nkeys = cfg.keys.length;
    var attempt = 0, tweaks = 0, limited = 0, lastKeyErr = null;
    for (;;) {
      var kk = keyFor(cfg);
      if (kk.wait > 0) {                       // every key is resting
        if (kk.wait > 120 && lastKeyErr) throw lastKeyErr;
        var w0 = Math.min(90, kk.wait);
        j.waiting = w0; save(j); J.emit("coding", j);
        await sleepAbortable(w0 * 1000, signal);
        j.waiting = 0; save(j); J.emit("coding", j);
        continue;
      }
      j.keyN = kk.n;
      try { return await coderStream(cfg, kk.key, msgs, signal); }
      catch (e) {
        if (e && e.name === "AbortError") throw e;
        var st = e && e.status, d = String(e && e.detail || "").toLowerCase();
        // 400/422: the provider dislikes one of our request settings -> drop it and try again
        if ((st === 400 || st === 422) && tweaks < 6) {
          var q = quirk(cfg), ch = false;
          if (/max_completion_tokens/.test(d) && !q.mct) { q.mct = true; ch = true; }
          else if (/max_tokens|max_completion_tokens|output token|too large|maximum|context/.test(d) && q.maxTokens) {
            q.maxTokens = q.maxTokens > 8192 ? 8192 : q.maxTokens > 4096 ? 4096 : 0; ch = true;
          }
          if (/tool_choice/.test(d) && !q.noToolChoice) { q.noToolChoice = true; ch = true; }
          if (/temperature/.test(d) && !q.noTemp) { q.noTemp = true; ch = true; }
          if (ch) { tweaks++; continue; }
        }
        if ((st === 400 || st === 404) && /tool|function/.test(d)) {
          var te = new Error(J.t("errCoderTools")); te.friendly = true; te.status = st; te.detail = e.detail; throw te;
        }
        if (st === 429 || st === 402 || st === 401 || st === 403) {
          lastKeyErr = e;
          coolKey(kk.key, st === 429 ? Math.max(20000, (e.retryAfter || 0) * 1000) : 900000);
          if (st === 429 && ++limited > 8) throw e;
          continue;                             // next key (or wait for the first one to rest)
        }
        if ((st >= 500 || e.empty || e.network) && attempt < (e.empty ? 2 : 4)) {
          attempt++;
          var wait = Math.min(60, e.retryAfter || (e.empty ? 3 : 6 * attempt));
          j.waiting = wait; save(j); J.emit("coding", j);
          await sleepAbortable(wait * 1000, signal);
          j.waiting = 0; save(j); J.emit("coding", j);
          continue;
        }
        throw e;
      }
    }
  }

  function cleanPath(p) {
    var n = P.norm(p);
    if (!n || hidden(n) || n === ".jarvis" || n === ".git") throw new Error("bad path: " + p);
    return n;
  }
  function touched(j, p) {
    if (j.files.indexOf(p) < 0) j.files.push(p);
    save(j); J.emit("coding", j);
  }
  function lineRange(text, from, to) {
    var lines = text.split("\n");
    var a = Math.max(1, parseInt(from, 10) || 1), b = Math.min(lines.length, parseInt(to, 10) || (a + 199));
    if (b - a > 399) b = a + 399;
    var out = [];
    for (var k = a; k <= b; k++) out.push(k + ": " + lines[k - 1]);
    var s = out.join("\n");
    if (s.length > 14000) s = s.slice(0, 14000) + "\n…(cut, ask a smaller range)";
    return s + (b < lines.length ? "\n(file has " + lines.length + " lines; continue from line " + (b + 1) + ")" : "");
  }

  // does this file look cut off in the middle? ("" = looks complete)
  function looksCut(path, text) {
    if (!text || !text.trim()) return "the file is empty";
    var ext = (path.split(".").pop() || "").toLowerCase();
    if (ext === "html" || ext === "htm") {
      var low = text.toLowerCase();
      if (/<html[\s>]/.test(low) && low.indexOf("</html>") < 0) return "</html> is missing";
      if (/<body[\s>]/.test(low) && low.indexOf("</body>") < 0) return "</body> is missing";
      var so = (low.match(/<script[\s>]/g) || []).length, sc = (low.match(/<\/script>/g) || []).length;
      if (so > sc) return "a <script> block is not closed";
      var to = (low.match(/<style[\s>]/g) || []).length, tc = (low.match(/<\/style>/g) || []).length;
      if (to > tc) return "a <style> block is not closed";
    }
    if (ext === "json") { try { JSON.parse(text); } catch (e) { return "the JSON is not valid (cut off?)"; } }
    if (ext === "js" || ext === "css" || ext === "ts" || ext === "kt" || ext === "java") {
      var o = (text.match(/\{/g) || []).length, c = (text.match(/\}/g) || []).length;
      if (o - c >= 2) return "there are " + (o - c) + " more { than } (cut off?)";
    }
    return "";
  }
  function tail(text, n) { var l = String(text).split("\n"); return l.slice(-(n || 4)).join("\n").slice(-300); }
  // a tool call whose JSON arguments were cut off: pull out what was written so far
  function partialWrite(args) {
    var pm = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args);
    var km = /"content"\s*:\s*"/.exec(args);
    if (!pm || !km) return null;
    var path; try { path = JSON.parse("\"" + pm[1] + "\""); } catch (e) { path = pm[1]; }
    return { path: path, content: decodePartial(args.slice(km.index + km[0].length)) };
  }

  async function coderTool(j, st, name, a) {
    var slug = j.slug;
    try {
      if (name === "plan") {
        j.plan = (Array.isArray(a.steps) ? a.steps : []).map(String).slice(0, 8);
        save(j); J.emit("coding", j);
        return "OK. Plan saved. Now write the files.";
      }
      if (name === "write_file") {
        var p = cleanPath(a.path);
        if (typeof a.content !== "string") return "ERROR: content must be a string.";
        if (a.content.length > 300000) return "ERROR: file too large. Split it into several files.";
        if (!a.content.trim()) return "ERROR: the content is empty. Write the complete file.";
        await P.write(slug + "/" + p, a.content);
        touched(j, p);
        if (J.codeview) J.codeview.done(p, a.content.length);
        var w1 = looksCut(p, a.content);
        return "OK wrote " + p + " (" + a.content.length + " chars)." + (w1 ? " WARNING: " + p + " looks cut off: " + w1 + ". Its last lines are:\n" + tail(a.content) + "\nCall append_file with ONLY the missing rest." : "");
      }
      if (name === "append_file") {
        var ap = cleanPath(a.path);
        var cur0 = await P.read(slug + "/" + ap);
        if (cur0 == null) return "ERROR: file not found: " + ap + ". Use write_file to create it.";
        if (typeof a.content !== "string" || !a.content) return "ERROR: content is empty.";
        if (cur0.length + a.content.length > 300000) return "ERROR: file would be too large. Split it into several files.";
        var joined = cur0 + a.content;
        await P.write(slug + "/" + ap, joined);
        touched(j, ap);
        if (J.codeview) J.codeview.done(ap, a.content.length);
        var w2 = looksCut(ap, joined);
        return "OK appended " + a.content.length + " chars to " + ap + " (now " + joined.length + " chars)." + (w2 ? " WARNING: still looks incomplete: " + w2 + ". Last lines:\n" + tail(joined) + "\nAppend the rest." : " The file looks complete.");
      }
      if (name === "edit_file") {
        var ep = cleanPath(a.path);
        var cur = await P.read(slug + "/" + ep);
        if (cur == null) return "ERROR: file not found: " + ep + ". Use write_file to create it.";
        var old = String(a.old == null ? "" : a.old);
        if (!old) return "ERROR: old must not be empty.";
        var cnt = cur.split(old).length - 1;
        if (cnt === 0) return "ERROR: old text not found in " + ep + ". read_file it and copy the text exactly.";
        if (cnt > 1) return "ERROR: old text occurs " + cnt + " times in " + ep + ". Include more surrounding text so it is unique.";
        var rep = String(a["new"] == null ? "" : a["new"]);
        await P.write(slug + "/" + ep, cur.replace(old, function () { return rep; }));
        touched(j, ep);
        if (J.codeview) J.codeview.done(ep, rep.length);
        return "OK edited " + ep + ".";
      }
      if (name === "read_file") {
        var rp = cleanPath(a.path);
        if (!P.isText(rp)) return "ERROR: " + rp + " is a binary file.";
        var t = await P.read(slug + "/" + rp);
        return t == null ? "ERROR: file not found: " + rp : lineRange(t, a.from, a.to);
      }
      if (name === "list_files") {
        var fl = await visibleFiles(slug);
        return fl.length ? fl.join("\n") : "(no files yet)";
      }
      if (name === "delete_file") {
        var dp = cleanPath(a.path);
        await P.del(slug + "/" + dp);
        return "OK deleted " + dp;
      }
      if (name === "finish") {
        if (j.kind === "website") {
          var fl2 = await visibleFiles(slug);
          if (!entryOf(fl2)) return "ERROR: a website needs index.html. Create it first, then call finish.";
        }
        // refuse to finish while a page is visibly cut off (twice at most, so a false alarm can never block forever)
        var bad = [];
        for (var q2 = 0; q2 < j.files.length; q2++) {
          var ff = j.files[q2], tx = await P.read(slug + "/" + ff);
          if (tx != null && /\.(html?|json)$/i.test(ff)) { var why = looksCut(ff, tx); if (why) bad.push(ff + " (" + why + ")"); }
        }
        if (bad.length && (st.finishTries = (st.finishTries || 0) + 1) <= 2) return "ERROR: not finished: " + bad.join("; ") + ". Complete these files (append_file / write_file) and call finish again.";
        st.done = true; st.summary = String(a.summary || "");
        return "OK. Finished.";
      }
      if (name === "ask_user") {
        st.asked = String(a.question || "").trim() || "What should I do?";
        return "OK. The user will be asked.";
      }
      return "ERROR: unknown tool " + name;
    } catch (e) { return "ERROR: " + (e && e.message || e); }
  }

  // old file contents inside the chat history are replaced by a stub so a long build keeps a small context
  var shrunk = new WeakSet();
  function shrink(msgs) {
    for (var i = 2; i < msgs.length - 4; i++) {
      var m = msgs[i];
      if (m.role !== "assistant" || !m.tool_calls || shrunk.has(m)) continue;
      m.tool_calls.forEach(function (c) {
        var f = c.function;
        if ((f.name === "write_file" || f.name === "append_file" || f.name === "edit_file") && f.arguments.length > 500) {
          try {
            var a = JSON.parse(f.arguments);
            f.arguments = JSON.stringify(f.name === "write_file" || f.name === "append_file"
              ? { path: a.path, content: "[" + String(a.content).length + " chars written; read_file to see them]" }
              : { path: a.path, old: "[…]", "new": "[edit applied]" });
          } catch (e) { f.arguments = "{}"; }
        }
      });
      shrunk.add(m);
    }
  }

  async function briefMessage(j) {
    var files = await visibleFiles(j.slug);
    var head = "Project name: " + j.name + "\nProject kind: " + (j.kind === "website" ? "WEBSITE (static site, entry index.html)" : "CODE PROJECT") + "\n";
    if (j.mode === "create" && !files.length) return head + "TASK: " + j.brief;
    var label = { update: "UPDATE REQUEST", fix: "FIX REQUEST", answer: "CONTINUE THE TASK", resume: "CONTINUE THE TASK", create: "TASK" }[j.mode] || "TASK";
    return head + "Existing files:\n" + (files.length ? files.join("\n") : "(none)") + "\n" + label + ": " + j.brief;
  }

  async function codeLoop(j, signal, opts) {
    opts = opts || {};
    var jj = opts.brief ? Object.assign({}, j, { mode: opts.mode || "fix", brief: opts.brief }) : j;
    var msgs = [{ role: "system", content: CODER_SYS }, { role: "user", content: await briefMessage(jj) }];
    var st = { done: false, asked: null, summary: "" }, idle = 0, maxT = opts.maxTurns || MAX_TURNS, base = opts.base || 0;
    for (var turn = 1; turn <= maxT; turn++) {
      if (signal.aborted) throw aborted();
      j.turns = base + turn; save(j); J.emit("coding", j);
      var r = await coderCall(msgs, j, signal);
      if (!r.calls.length) {
        msgs.push({ role: "assistant", content: r.content || "(no reply)" });
        if (++idle > 3) {
          if (j.files.length) { st.done = true; st.summary = (r.content || "").slice(0, 300); }
          break;
        }
        msgs.push({ role: "user", content: j.files.length
          ? "If the project is complete call finish; otherwise continue with the tools."
          : "You must build the project with the tools. Call plan, then write_file for every file." });
        continue;
      }
      idle = 0;
      var bad = [], part = [];
      r.calls.forEach(function (c, k) {
        try { JSON.parse(c.function.arguments || "{}"); bad[k] = false; }
        catch (e) {
          bad[k] = true;
          if (c.function.name === "write_file" || c.function.name === "append_file") part[k] = partialWrite(c.function.arguments || "");
          c.function.arguments = "{}";
        }
        if (!c.function.arguments) c.function.arguments = "{}";
      });
      msgs.push({ role: "assistant", content: r.content || null, tool_calls: r.calls });
      for (var k = 0; k < r.calls.length; k++) {
        var c = r.calls[k], out;
        if (bad[k]) {
          var pw = part[k];
          if (pw && pw.path && pw.content && pw.content.length > 80) {
            // keep what arrived and ask for the rest (like Maya: "got part 1, writing on")
            try {
              var pp = cleanPath(pw.path);
              var base0 = c.function.name === "append_file" ? ((await P.read(j.slug + "/" + pp)) || "") : "";
              await P.write(j.slug + "/" + pp, base0 + pw.content);
              touched(j, pp);
              out = "ERROR: your output was cut off after " + pw.content.length + " chars, but that first part IS SAVED in " + pp + ". Its last lines are:\n" + tail(pw.content) +
                "\nDo NOT rewrite the file. Call append_file with path " + pp + " and ONLY the remaining part, continuing exactly after the last line above. Keep each call shorter (about 250 lines).";
            } catch (e2) { out = "ERROR: your arguments were cut off. Write a smaller file (split it into parts) and call the tool again."; }
          } else out = "ERROR: your arguments were cut off or not valid JSON. Write a smaller file (split it into parts, use append_file for the rest) and call the tool again.";
        }
        else out = await coderTool(j, st, c.function.name, JSON.parse(c.function.arguments || "{}"));
        msgs.push({ role: "tool", tool_call_id: c.id, content: out });
      }
      shrink(msgs);
      if (st.done || st.asked) break;
    }
    return st;
  }

  /* ---- look at the finished page (a real screenshot) and fix what is visibly broken ---- */
  var QA_PROMPT =
    "This is a screenshot of a freshly built web page, as shown on a phone. Decide if it is fit to hand to the user.\n" +
    "Only report REAL breakage that anyone would call 'broken':\n" +
    "- something overlapping something else (text over an image, over a menu heading)\n" +
    "- content running off the screen, or needing sideways scrolling\n" +
    "- a blank/white page or a half-rendered section\n" +
    "- text that cannot be read (lost in the background, or far too small)\n" +
    "- two different accent colours or two card styles fighting on one page\n" +
    "- buttons/links that are invisible or glued together\n" +
    "Small taste issues (a bit more spacing, a nicer shade) are NOT breakage.\n" +
    "Your LAST line must be exactly one of:\nVERDICT: OK\nVERDICT: BROKEN - <what is broken, one line, with where>";

  async function askVision(jpeg, signal) {
    var s = J.settings.get(), a = J.settings.active(), cfg = coderCfg(), base, key, model;
    if ((s.visionModel || "").trim()) { base = a.base; key = a.key; model = s.visionModel.trim(); }
    else { base = cfg.base; var kk = keyFor(cfg); key = kk.key; model = cfg.model; }
    if (!base || !key || !model) return "";
    var ac = new AbortController(), to = setTimeout(function () { ac.abort(); }, 70000);
    var onAbort = function () { ac.abort(); };
    signal.addEventListener("abort", onAbort);
    try {
      var body = { model: model, temperature: 0, max_tokens: 900,
        messages: [{ role: "user", content: [{ type: "text", text: QA_PROMPT }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + jpeg } }] }] };
      var res = await fetch(base + "/chat/completions", { method: "POST", signal: ac.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key }, body: JSON.stringify(body) });
      if (!res.ok) return "";
      var j = await res.json();
      var m = j && j.choices && j.choices[0] && j.choices[0].message;
      var c = m && m.content;
      if (Array.isArray(c)) c = c.map(function (x) { return x.text || ""; }).join("");
      return String(c || "");
    } catch (e) { return ""; }
    finally { clearTimeout(to); signal.removeEventListener("abort", onAbort); }
  }

  async function qaPass(j, signal) {
    if (J.settings.get().coderCheck === false || j.kind !== "website") return;
    var entry = entryOf(await visibleFiles(j.slug));
    if (!entry) return;
    j.phase = "checking"; save(j); J.emit("coding", j);
    var shot = await P.shot(j.slug, entry);
    if (!shot || !shot.ok || !shot.jpeg) { j.qa = "skipped (no screenshot)"; return; }
    var verdict = await askVision(shot.jpeg, signal);
    if (!verdict) { j.qa = "skipped (the model could not look at pictures; set a Vision model in Settings → Tools)"; return; }
    if (/VERDICT:\s*OK/i.test(verdict) && !/VERDICT:\s*BROKEN/i.test(verdict)) { j.qa = "checked, looks fine"; return; }
    var m = /VERDICT:\s*BROKEN\s*[-:–—]?\s*([^\n]*)/i.exec(verdict);
    var what = ((m && m[1]) || verdict).trim().slice(0, 400);
    if (!what) { j.qa = "skipped (unclear answer)"; return; }
    j.qa = "fixing: " + what; j.phase = "fixing"; save(j); J.emit("coding", j);
    var st = await codeLoop(j, signal, { mode: "fix", base: j.turns, maxTurns: 12,
      brief: "A visual check of the finished page (screenshot on a phone) found this problem: " + what + "\nFix exactly this, change nothing else, then call finish." });
    j.qa = (st.done ? "fixed: " : "tried to fix: ") + what;
  }

  async function finalizeJob(j) {
    try {
      var files = await visibleFiles(j.slug);
      var patch = { kind: j.kind, files: files.length };
      if (j.kind === "website") patch.entry = entryOf(files);
      await patchMeta(j.slug, patch);
      var hist = [];
      try { hist = JSON.parse((await P.read(j.slug + "/.jarvis/history.json")) || "[]"); } catch (e) {}
      hist.push({ t: j.startedAt, mode: j.mode, brief: String(j.brief).slice(0, 300), status: j.status, turns: j.turns, files: j.files.slice(0, 30), summary: j.summary || j.error || j.question || "" });
      await P.write(j.slug + "/.jarvis/history.json", JSON.stringify(hist.slice(-20)));
    } catch (e) { console.error("finalize", e); }
  }

  function startJob(o) {
    if (running) return null;
    var j = job = {
      id: "j" + now().toString(36), slug: o.slug, name: o.name, kind: o.kind, mode: o.mode || "create", brief: o.brief,
      status: "running", turns: 0, plan: [], files: [], summary: "", question: "", error: "", waiting: 0,
      startedAt: now(), endedAt: 0,
    };
    running = true; abortCtl = new AbortController(); save(j);
    if (J.codeview) J.codeview.start(j);
    J.emit("coding", j);
    jobPromise = (async function () {
      try {
        var st = await codeLoop(j, abortCtl.signal);
        if (st.asked) { j.status = "asked"; j.question = st.asked; }
        else if (st.done) {
          try { await qaPass(j, abortCtl.signal); } catch (qe) { if (qe && qe.name === "AbortError") throw qe; j.qa = "skipped (" + ((qe && qe.message) || qe) + ")"; }
          j.status = "done"; j.summary = st.summary; j.phase = "";
        }
        else { j.status = "failed"; j.error = "It ran out of turns before finishing."; }
      } catch (e) {
        if (e && e.name === "AbortError") j.status = "cancelled";
        else { j.status = "failed"; j.error = (e && e.message) || String(e); if (e && e.status && e.status < 590 && j.error.indexOf("HTTP") < 0) j.error += " (HTTP " + e.status + ")"; if (e && e.detail) j.error += " [" + e.detail + "]"; }
      }
      j.endedAt = now(); running = false; abortCtl = null;
      await finalizeJob(j);
      save(j);
      if (J.codeview) J.codeview.stop(j);
      J.emit("coding", j); J.emit("coding:end", j);
      return j;
    })();
    return jobPromise;
  }

  /* ------------------------------ tools the voice brain calls ------------------------------ */
  function secs(ms) { var s = Math.round(ms / 1000); return s < 90 ? s + " seconds" : Math.round(s / 60) + " minutes"; }
  function busyMsg() {
    return "ERROR: a coding job is already running ('" + job.name + "', turn " + job.turns + "). Use coding_status, or cancel_coding first.";
  }
  var STARTED = " live on the user's screen (usually 1-4 minutes). The green code overlay and the Code tab terminal show every step, and the app announces when it is ready. " +
    "Tell the user in ONE short sentence that you started, then carry on talking. Do NOT write or speak any code yourself.";

  async function createTool(a, kind) {
    var desc = String(a.description || "").trim(), name = String(a.name || "").trim();
    if (!desc) return "ERROR: description is empty. Ask the user what to build.";
    if (!name) name = desc.slice(0, 30);
    if (running) return busyMsg();
    var slug = P.slug(name);
    var ex = await readMeta(slug);
    if (ex || (await visibleFiles(slug)).length) {
      return "ERROR: a project called '" + ((ex && ex.name) || slug) + "' already exists. Use update_website to change it, or choose another name.";
    }
    await writeMeta(slug, { name: name, kind: kind, desc: desc.slice(0, 400), created: now(), updated: now() });
    startJob({ slug: slug, name: name, kind: kind, mode: "create", brief: desc });
    return "STARTED: building '" + name + "'" + STARTED;
  }
  HANDLERS.create_website = function (a) { return createTool(a, "website"); };
  HANDLERS.create_code_project = function (a) { return createTool(a, "code"); };

  HANDLERS.update_website = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    var ins = String(a.instruction || "").trim();
    if (!ins) return "ERROR: instruction is empty. Ask what to change.";
    if (running) return busyMsg();
    var asked = job && job.status === "asked" && job.slug === r.slug;
    startJob({ slug: r.slug, name: r.meta.name || r.slug, kind: r.meta.kind || "website", mode: asked ? "answer" : "update",
      brief: asked ? job.brief + "\nQUESTION YOU ASKED: " + job.question + "\nUSER ANSWER: " + ins : ins });
    return "STARTED: " + (asked ? "continuing" : "updating") + " '" + (r.meta.name || r.slug) + "'" + STARTED;
  };

  function statusOf(j) {
    if (!j) return "No coding job has been run yet.";
    var s = "Project '" + j.name + "' (" + j.kind + "): " + j.status.toUpperCase();
    if (j.status === "running") s += ", step " + j.turns + " of at most " + MAX_TURNS + ", running for " + secs(now() - j.startedAt);
    if (j.status === "running" && j.model) s += ", model " + j.model + (j.nkeys > 1 ? " (key " + j.keyN + " of " + j.nkeys + ")" : "");
    if (j.phase === "checking") s += ". Now LOOKING at the finished page to check it";
    if (j.phase === "fixing") s += ". Now fixing a problem the visual check found";
    if (j.waiting) s += ". Paused " + j.waiting + " seconds by the model's rate limit; it continues by itself";
    if (j.plan && j.plan.length) s += "\nPlan: " + j.plan.join(" | ");
    if (j.files.length) s += "\nFiles so far: " + j.files.join(", ");
    if (j.status === "done") s += "\nSummary: " + j.summary + (j.qa ? "\nPage check: " + j.qa : "");
    if (j.status === "asked") s += "\nThe engine is waiting for an answer to: " + j.question + "\nAsk the user, then send the answer with update_website.";
    if (j.status === "failed") s += "\nError: " + j.error + "\nYou can offer resume_coding.";
    if (j.status === "cancelled" || j.status === "interrupted") s += "\nStopped before finishing; built files are kept. resume_coding continues it.";
    return s;
  }
  HANDLERS.coding_status = function () { return statusOf(job); };
  HANDLERS.cancel_coding = function () {
    if (!running) return "ERROR: no coding job is running.";
    abortCtl.abort();
    return "OK. Stopping. What was built so far is kept.";
  };
  HANDLERS.resume_coding = async function (a) {
    if (running) return busyMsg();
    if (!job) return "ERROR: there is no earlier coding job.";
    if (a.name) { var r = await resolve(a.name); if (!r.error && r.slug !== job.slug) return "ERROR: the last job was for '" + job.name + "', not '" + a.name + "'."; }
    if (job.status === "asked") return "The last job is waiting for an answer to: " + job.question + ". Ask the user and send it with update_website.";
    if (job.status === "done") return "The last job already finished. Use update_website to change the project.";
    startJob({ slug: job.slug, name: job.name, kind: job.kind, mode: "resume",
      brief: job.brief + "\n(The earlier run stopped before finishing. Check the existing files, complete what is missing, then call finish.)" });
    return "STARTED: resuming '" + job.name + "'" + STARTED;
  };

  HANDLERS.open_website = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    var files = await visibleFiles(r.slug), entry = entryOf(files);
    if (!entry) return "ERROR: '" + (r.meta.name || r.slug) + "' has no HTML page to show. Use list_project_files.";
    if (!P.openPreview(r.slug, entry)) return "ERROR: the preview needs the Android app.";
    return "OK: opened '" + (r.meta.name || r.slug) + "' full screen. The user closes it with the ✕ in the corner.";
  };
  HANDLERS.list_websites = async function () {
    var list = await projects();
    if (!list.length) return "No projects yet.";
    return list.map(function (p) {
      var m = p.meta, d = m.updated ? new Date(m.updated).toISOString().slice(0, 10) : "?";
      return (m.name || p.slug) + " [" + (m.kind || "website") + ", " + p.files + " files, changed " + d + "]" +
        (m.pages ? " live: " + m.pages : "") + (m.apkReady ? " apk: ready" : "");
    }).join("\n");
  };
  HANDLERS.list_project_files = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    var fl = await visibleFiles(r.slug);
    return fl.length ? fl.join("\n") : "(no files)";
  };
  HANDLERS.read_website_code = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    var f;
    try { f = cleanPath(a.file); } catch (e) { return "ERROR: bad file path."; }
    if (!P.isText(f)) return "ERROR: " + f + " is a binary file.";
    var t = await P.read(r.slug + "/" + f);
    if (t == null) return "ERROR: no such file. Files: " + (await visibleFiles(r.slug)).join(", ");
    return lineRange(t, a.from, a.to);
  };
  HANDLERS.project_history = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    var hist = [];
    try { hist = JSON.parse((await P.read(r.slug + "/.jarvis/history.json")) || "[]"); } catch (e) {}
    if (!hist.length) return "No coding history for '" + (r.meta.name || r.slug) + "'.";
    return hist.slice(-10).map(function (h) {
      return new Date(h.t).toISOString().slice(0, 16).replace("T", " ") + " " + h.mode + " → " + h.status + " (" + h.turns + " steps): " + h.brief.slice(0, 120) + (h.summary ? " | " + String(h.summary).slice(0, 120) : "");
    }).join("\n");
  };
  HANDLERS.delete_website = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    if (a.confirm !== true) return "NOT DELETED. Ask the user to confirm deleting '" + (r.meta.name || r.slug) + "' permanently, then call again with confirm=true.";
    if (running && job && job.slug === r.slug) return "ERROR: that project is being built right now. cancel_coding first.";
    await P.del(r.slug);
    return "OK: deleted '" + (r.meta.name || r.slug) + "'.";
  };
  HANDLERS.export_project_files = async function (a) {
    var r = await resolve(a.name); if (r.error) return r.error;
    return P.share(r.slug) ? "OK: the share sheet is open with the zip of '" + (r.meta.name || r.slug) + "'." : "ERROR: exporting needs the Android app.";
  };
  HANDLERS.import_project_zip = async function (a) {
    var name = String(a.name || "").trim() || ("imported-" + now().toString(36)), slug = P.slug(name);
    if (await readMeta(slug) || (await visibleFiles(slug)).length) return "ERROR: a project named '" + name + "' exists. Choose another name.";
    var r = await P.pickZip(slug);
    if (!r.ok) return "ERROR: " + r.message;
    var files = await visibleFiles(slug);
    var gradle = files.some(function (f) { return /(^|\/)settings\.gradle(\.kts)?$/.test(f); });
    var kind = !gradle && entryOf(files) ? "website" : "code";
    await writeMeta(slug, { name: name, kind: kind, desc: "Imported from a zip", created: now(), updated: now(), files: files.length, entry: kind === "website" ? entryOf(files) : "" });
    return "OK: imported " + files.length + " files as '" + name + "' (" + kind + ")." + (gradle ? " It is an Android Gradle project: build_apk can make the APK." : "");
  };

  /* ------------------------------ documents ------------------------------ */
  function escHtml(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function inline(s) {
    s = escHtml(s);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "<a href=\"$2\">$1</a>");
    return s;
  }
  function cells(l) { return l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return c.trim(); }); }
  function mdToHtml(md) {
    var lines = String(md).replace(/\r/g, "").split("\n"), out = [], list = null, para = [], code = null;
    function flushPara() { if (para.length) { out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; } }
    function flushList() { if (list) { out.push("</" + list + ">"); list = null; } }
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], m;
      if (code !== null) { if (/^```/.test(l)) { out.push("<pre><code>" + escHtml(code.join("\n")) + "</code></pre>"); code = null; } else code.push(l); continue; }
      if (/^```/.test(l)) { flushPara(); flushList(); code = []; continue; }
      if (!l.trim()) { flushPara(); flushList(); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
        flushPara(); flushList();
        var t = "<table><thead><tr>" + cells(l).map(function (c) { return "<th>" + inline(c) + "</th>"; }).join("") + "</tr></thead><tbody>";
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { t += "<tr>" + cells(lines[i]).map(function (c) { return "<td>" + inline(c) + "</td>"; }).join("") + "</tr>"; i++; }
        i--; out.push(t + "</tbody></table>"); continue;
      }
      if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { flushPara(); flushList(); out.push("<h" + m[1].length + ">" + inline(m[2]) + "</h" + m[1].length + ">"); continue; }
      if (/^\s*([-*_])\1\1+\s*$/.test(l)) { flushPara(); flushList(); out.push("<hr>"); continue; }
      if ((m = /^\s*[-*+]\s+(.*)$/.exec(l))) { flushPara(); if (list !== "ul") { flushList(); out.push("<ul>"); list = "ul"; } out.push("<li>" + inline(m[1]) + "</li>"); continue; }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { flushPara(); if (list !== "ol") { flushList(); out.push("<ol>"); list = "ol"; } out.push("<li>" + inline(m[1]) + "</li>"); continue; }
      if ((m = /^>\s?(.*)$/.exec(l))) { flushPara(); flushList(); out.push("<blockquote>" + inline(m[1]) + "</blockquote>"); continue; }
      flushList(); para.push(l.trim());
    }
    if (code !== null) out.push("<pre><code>" + escHtml(code.join("\n")) + "</code></pre>");
    flushPara(); flushList();
    return out.join("\n");
  }
  function wrapHtml(title, body) {
    return "<!DOCTYPE html>\n<html><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<title>" + escHtml(title) + "</title><style>" +
      "body{font-family:system-ui,-apple-system,'Noto Sans Devanagari','Segoe UI',sans-serif;max-width:760px;margin:0 auto;padding:22px 18px 60px;line-height:1.65;color:#1b1f1d;background:#fff}" +
      "h1,h2,h3{line-height:1.25;margin:1.4em 0 .5em}h1{font-size:1.9em;border-bottom:2px solid #3ddc84;padding-bottom:.2em}" +
      "code{background:#eef3f0;padding:1px 5px;border-radius:4px;font-size:.92em}pre{background:#eef3f0;padding:12px;border-radius:8px;overflow-x:auto}pre code{background:none;padding:0}" +
      "table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #c9d6cf;padding:6px 10px;text-align:left}th{background:#eef3f0}" +
      "blockquote{margin:1em 0;padding:.2em 1em;border-left:4px solid #3ddc84;color:#44514b;background:#f6faf8}a{color:#127a45}" +
      "@media print{body{padding:0}}</style></head><body>" + body + "</body></html>";
  }
  async function docList() {
    var all = await P.list("documents"), seen = {}, out = [];
    all.forEach(function (f) {
      var m = /^documents\/(.+)\.(md|html)$/.exec(f); if (!m) return;
      if (!seen[m[1]]) { seen[m[1]] = { slug: m[1], md: false, html: false }; out.push(seen[m[1]]); }
      seen[m[1]][m[2]] = true;
    });
    return out;
  }
  async function findDoc(title) {
    var list = await docList(), q = P.slug(title);
    var hit = list.filter(function (d) { return d.slug === q; })[0] || list.filter(function (d) { return d.slug.indexOf(q) >= 0; })[0];
    return hit ? { doc: hit } : { error: "ERROR: no document matches '" + title + "'. Documents: " + (list.map(function (d) { return d.slug; }).join(", ") || "none") };
  }
  HANDLERS.create_document = async function (a) {
    var title = String(a.title || "").trim() || "Document", content = String(a.content || "");
    if (!content.trim()) return "ERROR: content is empty. Write the full document text.";
    var slug = P.slug(title), looksHtml = /^\s*(<!doctype|<html|<h1|<div|<section|<article|<p[ >])/i.test(content);
    var html = looksHtml ? (/<html/i.test(content) ? content : wrapHtml(title, content)) : wrapHtml(title, mdToHtml(content));
    if (!looksHtml) await P.write("documents/" + slug + ".md", content);
    await P.write("documents/" + slug + ".html", html);
    J.emit("document", title);
    if (String(a.format || "md").toLowerCase() === "pdf") {
      return P.printPdf("documents", slug + ".html", title)
        ? "OK: '" + title + "' saved and the print dialog is open; the user picks 'Save as PDF'."
        : "Saved '" + title + "', but PDF needs the Android app.";
    }
    return "OK: document '" + title + "' saved. Offer to open it (open_document) or make a PDF.";
  };
  HANDLERS.open_document = async function (a) {
    var r = await findDoc(a.title); if (r.error) return r.error;
    if (!r.doc.html) return "ERROR: this document has no viewable version.";
    return P.openPreview("documents", r.doc.slug + ".html") ? "OK: opened '" + r.doc.slug + "' full screen." : "ERROR: the viewer needs the Android app.";
  };
  HANDLERS.list_documents = async function () {
    var l = await docList();
    return l.length ? l.map(function (d) { return d.slug; }).join("\n") : "No documents yet.";
  };
  HANDLERS.read_document = async function (a) {
    var r = await findDoc(a.title); if (r.error) return r.error;
    var t = await P.read("documents/" + r.doc.slug + (r.doc.md ? ".md" : ".html"));
    return t == null ? "ERROR: unreadable." : (t.length > 12000 ? t.slice(0, 12000) + "\n…(cut)" : t);
  };

  /* ------------------------------ public API ------------------------------ */
  J.builder = {
    TOOLS: TOOLS,
    MAX_TURNS: MAX_TURNS,
    enabled: function () { return J.settings.get().builder !== false; },
    owns: function (name) { return Object.prototype.hasOwnProperty.call(HANDLERS, name); },
    // other modules (gh.js) add their tools here
    register: function (tools, handlers) {
      tools.forEach(function (t) { TOOLS.push(t); });
      for (var k in handlers) HANDLERS[k] = handlers[k];
    },
    run: async function (name, args) {
      try { return String(await HANDLERS[name](args || {})); }
      catch (e) { return "ERROR: " + (e && e.message || e); }
    },
    job: function () { return job; },
    running: function () { return running; },
    status: function () { return statusOf(job); },
    cancel: function () { if (running && abortCtl) abortCtl.abort(); },
    startJob: startJob,
    // run a job and wait until it is over (used by the APK auto-fix); resolves with the job
    runJobAndWait: async function (o) {
      if (running) return null;
      var p = startJob(o);
      return p ? await p : null;
    },
    projects: projects,
    resolve: resolve,
    readMeta: readMeta,
    patchMeta: patchMeta,
    visibleFiles: visibleFiles,
    entryOf: entryOf,
    docList: docList,
    mdToHtml: mdToHtml,
  };
})();
