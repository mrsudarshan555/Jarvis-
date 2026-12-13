/* GitHub side of the builder: publish_to_github, deploy_website (GitHub Pages) and build_apk.
 * An APK is built the same way StonicX itself is built: the project is pushed to a GitHub repo, a GitHub Actions
 * workflow runs `gradle assembleDebug`, and the finished APK is downloaded to the phone and handed to the installer.
 * - Android Gradle project  -> built as it is (a workflow is added when it has none)
 * - Website project         -> wrapped into a small WebView app (template below), then built
 * If a Gradle build fails, the log is given to the coding engine, which fixes the code; then it builds again. */
(function () {
  "use strict";
  var J = window.J, P = J.proj, B = J.builder;
  var API = "https://api.github.com";
  var BKEY = "jarvis.apk.build.v1";
  var ACTIVE = ["preparing", "pushing", "building", "fixing", "downloading"];

  var build = J.ls.get(BKEY, null);       // state of the running or last APK build
  var busy = false;
  if (build && ACTIVE.indexOf(build.status) >= 0) { build.status = "interrupted"; J.ls.set(BKEY, build); }

  function prop(type, desc) { return { type: type, description: desc }; }
  function str(d) { return prop("string", d); }
  function fn(name, desc, props, req) {
    return { type: "function", function: { name: name, description: desc,
      parameters: { type: "object", properties: props, required: req || [] } } };
  }
  function cfg() {
    var s = J.settings.get();
    return { token: (s.ghToken || "").trim(), priv: s.ghPrivate !== false };
  }
  function now() { return Date.now(); }
  function fail(msg, status) { var e = new Error(msg); if (status) e.status = status; return e; }

  async function gh(method, path, body) {
    var c = cfg();
    if (!c.token) throw fail("No GitHub token. Add one in Settings → Builder.");
    var headers = { "Authorization": "Bearer " + c.token, "Accept": "application/vnd.github+json" };
    var opts = { method: method, headers: headers };
    if (body) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    var res;
    try { res = await fetch(path.indexOf("http") === 0 ? path : API + path, opts); }
    catch (e) { throw fail("Could not reach GitHub (network)."); }
    if (res.status === 204) return {};
    var txt = await res.text(), j;
    try { j = JSON.parse(txt); } catch (e) { j = { message: txt.slice(0, 200) }; }
    if (!res.ok) {
      var m = j.message || "error";
      if (res.status === 401) m = "GitHub rejected the token (expired or wrong).";
      if (res.status === 403 && /workflow/i.test(m)) m = "The token needs the 'workflow' scope to upload build files.";
      var er = fail("GitHub " + res.status + ": " + m, res.status); er.body = j; throw er;
    }
    return j;
  }

  /* ------------------------------ repository + commit ------------------------------ */
  async function whoami() { return (await gh("GET", "/user")).login; }

  async function ensureRepo(owner, name, priv, makePublic) {
    var path = "/repos/" + owner + "/" + name, r = null;
    try { r = await gh("GET", path); } catch (e) { if (e.status !== 404) throw e; }
    if (r) {
      if (makePublic && r.private) await gh("PATCH", path, { private: false });
      return { path: path, owner: owner, name: name, branch: r.default_branch || "main", url: r.html_url, existed: true };
    }
    var c = await gh("POST", "/user/repos", { name: name, private: !!priv, auto_init: true, description: "Built by StonicX" });
    return { path: path, owner: owner, name: name, branch: c.default_branch || "main", url: c.html_url, existed: false };
  }
  async function getRef(repo) {
    for (var i = 0; i < 7; i++) {
      try { return await gh("GET", repo.path + "/git/ref/heads/" + repo.branch); }
      catch (e) { if (e.status !== 404 || i === 6) throw e; await J.sleep(1500); }
    }
  }
  // one commit that replaces the whole tree with [{path, text?, b64?}]; returns the commit sha
  async function pushFiles(repo, files, message) {
    var base = (await getRef(repo)).object.sha, entries = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i], mode = /(^|\/)gradlew$/.test(f.path) ? "100755" : "100644";
      if (f.text != null) entries.push({ path: f.path, mode: mode, type: "blob", content: f.text === "" ? "\n" : f.text });
      else {
        var b = await gh("POST", repo.path + "/git/blobs", { content: f.b64, encoding: "base64" });
        entries.push({ path: f.path, mode: mode, type: "blob", sha: b.sha });
      }
    }
    var tree = await gh("POST", repo.path + "/git/trees", { tree: entries });
    var commit = await gh("POST", repo.path + "/git/commits", { message: message, tree: tree.sha, parents: [base] });
    await gh("PATCH", repo.path + "/git/refs/heads/" + repo.branch, { sha: commit.sha, force: true });
    return commit.sha;
  }
  async function collect(slug) {
    var rels = await B.visibleFiles(slug), out = [];
    for (var i = 0; i < rels.length; i++) {
      var rel = rels[i];
      if (P.isText(rel)) { var t = await P.read(slug + "/" + rel); if (t != null) out.push({ path: rel, text: t }); }
      else { var b = await P.readB64(slug + "/" + rel); if (b != null) out.push({ path: rel, b64: b }); }
    }
    return out;
  }

  /* ------------------------------ build templates ------------------------------ */
  var WORKFLOW = [
    "name: Build APK",
    "",
    "on:",
    "  push:",
    "    branches: [main, master]",
    "  workflow_dispatch:",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  apk:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-java@v4",
    "        with:",
    "          distribution: temurin",
    "          java-version: \"17\"",
    "      - uses: gradle/actions/setup-gradle@v4",
    "        with:",
    "          gradle-version: \"8.7\"",
    "      - name: Build debug APK",
    "        run: |",
    "          if [ -f ./gradlew ]; then chmod +x ./gradlew && ./gradlew --no-daemon assembleDebug; else gradle --no-daemon assembleDebug; fi",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: apk",
    "          path: \"**/build/outputs/apk/**/*.apk\"",
    "          retention-days: 14",
    "",
  ].join("\n");

  function xmlEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "\\'"); }

  // a website becomes a tiny WebView app: its files go to assets/www, index.html is the start page
  function wrapperFiles(pkg, label) {
    var kt = [
      "package __PKG__", "",
      "import android.annotation.SuppressLint", "import android.app.Activity", "import android.content.Intent",
      "import android.graphics.Color", "import android.os.Bundle", "import android.webkit.WebResourceRequest",
      "import android.webkit.WebResourceResponse", "import android.webkit.WebView", "import android.webkit.WebViewClient",
      "import androidx.webkit.WebViewAssetLoader", "",
      "class MainActivity : Activity() {",
      "    private lateinit var web: WebView", "",
      "    @SuppressLint(\"SetJavaScriptEnabled\")",
      "    override fun onCreate(savedInstanceState: Bundle?) {",
      "        super.onCreate(savedInstanceState)",
      "        web = WebView(this)",
      "        web.setBackgroundColor(Color.WHITE)",
      "        setContentView(web)",
      "        val s = web.settings",
      "        s.javaScriptEnabled = true",
      "        s.domStorageEnabled = true",
      "        s.allowFileAccess = false",
      "        s.allowContentAccess = false",
      "        s.mediaPlaybackRequiresUserGesture = false",
      "        val loader = WebViewAssetLoader.Builder()",
      "            .addPathHandler(\"/assets/\", WebViewAssetLoader.AssetsPathHandler(this))",
      "            .build()",
      "        web.webViewClient = object : WebViewClient() {",
      "            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {",
      "                val u = request?.url ?: return null",
      "                return loader.shouldInterceptRequest(u)",
      "            }",
      "            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {",
      "                val u = request?.url ?: return false",
      "                if (u.host == \"appassets.androidplatform.net\") return false",
      "                return try { startActivity(Intent(Intent.ACTION_VIEW, u)); true } catch (e: Exception) { false }",
      "            }",
      "        }",
      "        web.loadUrl(\"https://appassets.androidplatform.net/assets/www/index.html\")",
      "    }", "",
      "    @Deprecated(\"Deprecated in Java\")",
      "    override fun onBackPressed() {",
      "        if (web.canGoBack()) web.goBack() else super.onBackPressed()",
      "    }",
      "}", "",
    ].join("\n").replace(/__PKG__/g, pkg);
    var manifest = [
      "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
      "<manifest xmlns:android=\"http://schemas.android.com/apk/res/android\">",
      "    <uses-permission android:name=\"android.permission.INTERNET\" />",
      "    <application",
      "        android:allowBackup=\"false\"",
      "        android:hardwareAccelerated=\"true\"",
      "        android:icon=\"@android:drawable/sym_def_app_icon\"",
      "        android:label=\"" + xmlEsc(String(label).replace(/^[@?]+/, "")) + "\"",
      "        android:theme=\"@android:style/Theme.DeviceDefault.NoActionBar\">",
      "        <activity",
      "            android:name=\".MainActivity\"",
      "            android:exported=\"true\"",
      "            android:configChanges=\"orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden|keyboard|navigation|density|uiMode\">",
      "            <intent-filter>",
      "                <action android:name=\"android.intent.action.MAIN\" />",
      "                <category android:name=\"android.intent.category.LAUNCHER\" />",
      "            </intent-filter>",
      "        </activity>",
      "    </application>",
      "</manifest>", "",
    ].join("\n");
    var appGradle = [
      "plugins {", "    id(\"com.android.application\")", "    id(\"org.jetbrains.kotlin.android\")", "}", "",
      "android {", "    namespace = \"" + pkg + "\"", "    compileSdk = 34", "",
      "    defaultConfig {", "        applicationId = \"" + pkg + "\"", "        minSdk = 24", "        targetSdk = 34",
      "        versionCode = 1", "        versionName = \"1.0\"", "    }",
      "    compileOptions {", "        sourceCompatibility = JavaVersion.VERSION_17", "        targetCompatibility = JavaVersion.VERSION_17", "    }",
      "    kotlinOptions {", "        jvmTarget = \"17\"", "    }", "}", "",
      "dependencies {", "    implementation(\"androidx.webkit:webkit:1.11.0\")", "}", "",
    ].join("\n");
    return [
      { path: "settings.gradle.kts", text: "pluginManagement {\n    repositories {\n        google()\n        mavenCentral()\n        gradlePluginPortal()\n    }\n}\ndependencyResolutionManagement {\n    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\nrootProject.name = \"WebApp\"\ninclude(\":app\")\n" },
      { path: "build.gradle.kts", text: "plugins {\n    id(\"com.android.application\") version \"8.5.2\" apply false\n    id(\"org.jetbrains.kotlin.android\") version \"1.9.24\" apply false\n}\n" },
      { path: "gradle.properties", text: "org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\nandroid.useAndroidX=true\nkotlin.code.style=official\nandroid.nonTransitiveRClass=true\n" },
      { path: ".gitignore", text: ".gradle/\nbuild/\nlocal.properties\n*.apk\n" },
      { path: "app/build.gradle.kts", text: appGradle },
      { path: "app/src/main/AndroidManifest.xml", text: manifest },
      { path: "app/src/main/java/" + pkg.replace(/\./g, "/") + "/MainActivity.kt", text: kt },
    ];
  }
  function pkgFor(slug) {
    var s = P.ascii(slug).replace(/[^a-z0-9]/g, "");
    return "com.jarvis.built.a" + (s || now().toString(36));
  }
  function detect(rels) {
    if (rels.some(function (f) { return /^settings\.gradle(\.kts)?$/.test(f); })) return "gradle";
    if (B.entryOf(rels) === "index.html") return "web";
    return "unknown";
  }

  /* ------------------------------ GitHub Actions run ------------------------------ */
  async function waitForRun(b, repo, sha) {
    var t0 = now(), run = null;
    while (!run && now() - t0 < 150000) {
      await J.sleep(5000);
      var r = await gh("GET", repo.path + "/actions/runs?head_sha=" + sha + "&per_page=5");
      run = (r.workflow_runs || [])[0] || null;
    }
    if (!run) throw fail("GitHub did not start a build. Check that Actions are allowed on the repository: " + repo.url + "/actions");
    b.runId = run.id; b.runUrl = run.html_url; save(b);
    while (now() - t0 < 30 * 60000) {
      var cur = await gh("GET", repo.path + "/actions/runs/" + run.id);
      if (cur.status === "completed") return cur;
      await J.sleep(10000);
    }
    throw fail("The build took longer than 30 minutes.");
  }
  async function failureLog(repo, runId) {
    try {
      var jobs = await gh("GET", repo.path + "/actions/runs/" + runId + "/jobs");
      var list = jobs.jobs || [];
      var jb = list.filter(function (x) { return x.conclusion === "failure"; })[0] || list[0];
      if (!jb) return "";
      var step = (jb.steps || []).filter(function (s) { return s.conclusion === "failure"; })[0];
      var head = step ? "Failed step: " + step.name + "\n" : "";
      var r = await P.ghFetch(cfg().token, API + repo.path + "/actions/jobs/" + jb.id + "/logs", "text");
      if (!r.ok) return head;
      var text = String(r.text || "").replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, "").replace(/\x1b\[[0-9;]*m/g, "");
      var keep = text.split("\n").filter(function (l) { return /^e: |error:|\bFAILED\b|What went wrong|Caused by|Could not|Unresolved|not found|Execution failed/i.test(l); });
      var body = keep.length ? keep.slice(-60).join("\n") : text.slice(-4000);
      return head + body.slice(-5000);
    } catch (e) { return ""; }
  }

  /* ------------------------------ the APK pipeline ------------------------------ */
  function save(b) { try { J.ls.set(BKEY, b); } catch (e) {} }
  function setStatus(b, s) { b.status = s; save(b); J.emit("apk", b); }

  async function pipeline(b, o) {
    var slug = b.slug, meta = (await B.readMeta(slug)) || {};
    var owner = await whoami(), priv = cfg().priv;
    for (var attempt = 0; ; attempt++) {
      setStatus(b, "preparing");
      var rels = await B.visibleFiles(slug), kind = detect(rels);
      if (kind === "unknown") throw fail("This project has no index.html and no Gradle files, so it can't become an APK.");
      var files = await collect(slug);
      if (kind === "web") {
        var label = o.label || meta.name || slug, pkg = b.pkg || (b.pkg = pkgFor(slug));
        files = wrapperFiles(pkg, label).concat(files.map(function (f) { var c = {}; for (var k in f) c[k] = f[k]; c.path = "app/src/main/assets/www/" + f.path; return c; }));
      }
      if (!files.some(function (f) { return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f.path); })) files.push({ path: ".github/workflows/build-apk.yml", text: WORKFLOW });

      setStatus(b, "pushing");
      var repoName = "jarvis-" + P.ascii(meta.name || slug) + (kind === "web" ? "-apk" : "");
      var repo = await ensureRepo(owner, repoName, priv, false);
      b.repo = repo.owner + "/" + repo.name; b.repoUrl = repo.url; save(b);
      var sha = await pushFiles(repo, files, "StonicX build " + new Date().toISOString().slice(0, 16).replace("T", " "));

      setStatus(b, "building");
      var run = await waitForRun(b, repo, sha);
      if (run.conclusion === "success") {
        setStatus(b, "downloading");
        var arts = await gh("GET", repo.path + "/actions/runs/" + b.runId + "/artifacts");
        var art = (arts.artifacts || []).filter(function (x) { return !x.expired; })[0];
        if (!art) throw fail("The build finished but produced no APK.");
        var dl = await P.ghFetch(cfg().token, API + repo.path + "/actions/artifacts/" + art.id + "/zip", "file", slug + "/.jarvis/build/app.apk");
        if (!dl.ok) throw fail("Downloading the APK failed: " + dl.message);
        b.size = dl.size || 0; b.endedAt = now();
        await B.patchMeta(slug, { apkReady: true, apkAt: now(), apkSize: b.size, ghApkRepo: b.repo });
        setStatus(b, "done");
        return;
      }
      b.log = await failureLog(repo, b.runId); save(b);
      if (kind !== "gradle" || o.autofix === false || attempt >= 2) {
        throw fail("The build failed on GitHub" + (b.log ? ":\n" + b.log.slice(0, 600) : ".") + "\nDetails: " + b.runUrl);
      }
      setStatus(b, "fixing"); b.fixes = attempt + 1; save(b);
      var res = await B.runJobAndWait({ slug: slug, name: meta.name || slug, kind: "code", mode: "fix",
        brief: "The Gradle build on GitHub Actions failed. Fix the project so `gradle assembleDebug` succeeds, changing only what is needed. Relevant build log lines:\n" + (b.log || "(log unavailable)") });
      if (!res || res.status !== "done") throw fail("The build failed and the automatic fix did not finish. Details: " + b.runUrl);
    }
  }

  function statusOf(b) {
    if (!b) return "No APK build has been started yet.";
    var s = "APK build of '" + b.name + "': " + b.status.toUpperCase();
    if (b.status === "preparing" || b.status === "pushing") s += " (sending the code to GitHub)";
    if (b.status === "building") s += " (GitHub is compiling it, usually 4-10 minutes; running for " + Math.round((now() - b.startedAt) / 60000) + " minutes)";
    if (b.status === "fixing") s += " (the build failed and the coding engine is fixing the code, attempt " + (b.fixes || 1) + " of 2)";
    if (b.status === "downloading") s += " (downloading the APK)";
    if (b.status === "done") s += ". The APK is on the phone (" + Math.round((b.size || 0) / 1024 / 1024 * 10) / 10 + " MB). Offer install_apk.";
    if (b.status === "failed") s += ". " + (b.error || "");
    if (b.status === "interrupted") s += ". The app was closed while it ran; start build_apk again.";
    if (b.repoUrl && b.status !== "done") s += "\nRepository: " + b.repoUrl;
    return s;
  }

  var TOOLS = [
    fn("build_apk", "Build an installable Android APK from a project, using GitHub Actions (about 4-10 minutes, in the background). Works for website projects (wrapped in a WebView app) and Android Gradle projects, also imported ones. A failing Gradle build is fixed automatically up to twice. Needs a GitHub token in Settings → Builder.",
      { name: str("Project name"), app_name: str("Name under the app icon (optional)"), autofix: prop("boolean", "Fix build errors by itself, default true") }, ["name"]),
    fn("apk_status", "Progress of the running or the last APK build.", {}, []),
    fn("install_apk", "Open the Android installer for a project's built APK.", { name: str("Project name") }, ["name"]),
    fn("publish_to_github", "Push a project's files to a GitHub repository (private unless the user said public).", { name: str("Project name"), "private": prop("boolean", "default true") }, ["name"]),
    fn("deploy_website", "Publish a website online for free on GitHub Pages. The repository becomes PUBLIC: ask the user first, and set confirm=true only after they agree.",
      { name: str("Project name"), confirm: prop("boolean", "true only after the user agreed") }, ["name"]),
  ];
  var H = {};

  function noToken() {
    return "ERROR: no GitHub token is set. Tell the user to open Settings (the gear) → Builder and paste a GitHub token (a classic token with the 'repo' and 'workflow' scopes).";
  }

  H.build_apk = async function (a) {
    if (!cfg().token) return noToken();
    if (busy) return "ERROR: an APK build is already running. " + statusOf(build);
    if (B.running()) return "ERROR: a coding job is running right now; wait until it is finished.";
    var r = await B.resolve(a.name); if (r.error) return r.error;
    var rels = await B.visibleFiles(r.slug);
    if (!rels.length) return "ERROR: the project is empty.";
    if (detect(rels) === "unknown") return "ERROR: this project has no index.html and no Gradle files, so it can't become an APK.";
    var b = build = { slug: r.slug, name: r.meta.name || r.slug, status: "preparing", startedAt: now(), endedAt: 0, error: "", log: "", fixes: 0, runId: 0, runUrl: "", repo: "", repoUrl: "", size: 0 };
    save(b); busy = true; J.emit("apk", b);
    (async function () {
      try { await pipeline(b, { label: String(a.app_name || "").trim(), autofix: a.autofix !== false }); }
      catch (e) { b.error = (e && e.message) || String(e); b.endedAt = now(); setStatus(b, "failed"); }
      busy = false;
    })();
    return "STARTED: building the APK for '" + b.name + "' on GitHub. It takes about 4-10 minutes in the background and the app announces when it is ready. Tell the user in one short sentence; do not wait.";
  };
  H.apk_status = function () { return statusOf(build); };
  H.install_apk = async function (a) {
    var r = await B.resolve(a.name); if (r.error) return r.error;
    if (!r.meta.apkReady) return "ERROR: no APK has been built for '" + (r.meta.name || r.slug) + "' yet. Offer build_apk.";
    var res = P.installApk(r.slug + "/.jarvis/build/app.apk");
    if (res === "OK") return "OK: the Android installer is open; the user taps Install.";
    if (res === "NEEDS_PERMISSION") return "The phone must first allow StonicX to install apps: the settings screen 'Install unknown apps' is open. Ask the user to switch it on and come back, then call install_apk again.";
    return "ERROR: " + res;
  };
  H.publish_to_github = async function (a) {
    if (!cfg().token) return noToken();
    var r = await B.resolve(a.name); if (r.error) return r.error;
    var rels = await B.visibleFiles(r.slug);
    if (!rels.length) return "ERROR: the project is empty.";
    var owner = await whoami(), meta = r.meta;
    var repo = await ensureRepo(owner, "jarvis-" + P.ascii(meta.name || r.slug), a["private"] === false ? false : cfg().priv, false);
    await pushFiles(repo, await collect(r.slug), "StonicX: " + (meta.name || r.slug));
    await B.patchMeta(r.slug, { ghRepo: repo.owner + "/" + repo.name, ghUrl: repo.url });
    return "OK: pushed " + rels.length + " files to " + repo.url + (repo.existed ? " (replaced the earlier content)" : " (new repository)") + ".";
  };
  H.deploy_website = async function (a) {
    if (!cfg().token) return noToken();
    var r = await B.resolve(a.name); if (r.error) return r.error;
    var rels = await B.visibleFiles(r.slug);
    if (rels.indexOf("index.html") < 0) return "ERROR: GitHub Pages needs a file called index.html in the project.";
    if (a.confirm !== true) return "NOT PUBLISHED. The repository and the site will be public. Ask the user to agree, then call again with confirm=true.";
    var owner = await whoami(), meta = r.meta, name = "jarvis-" + P.ascii(meta.name || r.slug);
    var repo = await ensureRepo(owner, name, false, true);
    await pushFiles(repo, await collect(r.slug), "StonicX: " + (meta.name || r.slug));
    try { await gh("POST", repo.path + "/pages", { source: { branch: repo.branch, path: "/" } }); }
    catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
    var url = "https://" + owner.toLowerCase() + ".github.io/" + name + "/";
    await B.patchMeta(r.slug, { ghRepo: repo.owner + "/" + repo.name, ghUrl: repo.url, pages: url });
    return "OK: published. It goes live at " + url + " in about a minute. Do not read the address aloud; say the site is going live and offer to share it.";
  };

  B.register(TOOLS, H);

  J.gh = {
    token: function () { return cfg().token; },
    api: gh,
    whoami: whoami,
    // Settings → Builder "Test" button
    test: async function () { return await whoami(); },
    build: function () { return build; },
    busy: function () { return busy; },
    status: function () { return statusOf(build); },
  };
})();
