#!/usr/bin/env python3
"""StonicX Code Engine: localhost bridge between the StonicX WebView and Termux.

Runs inside Termux (same UID), so it inherits every Termux package and permission:
opencode, git, node, python, pkg, storage, etc. Listens on 127.0.0.1 only.
API calls need the X-StonicX-Token header; /p/ preview files are open (localhost).
"""
import base64
import faulthandler
import json
import mimetypes
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
import uuid
import zipfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

HOME = os.path.expanduser("~")
PREFIX = os.environ.get("PREFIX") or os.path.join(HOME, "..", "usr")
BIN = os.path.join(PREFIX, "bin")
WORKSPACE = os.environ.get("STONICX_CODE_HOME") or os.path.join(HOME, "stonicx-code")
RUNS = os.path.join(HOME, ".stonicx-code", "runs")
SKILLS_HOME = os.path.join(HOME, ".stonicx-code", "skills")
OPENCODE_CONFIG_DIR = os.path.join(HOME, ".config", "opencode")
OPENCODE_SKILLS = os.path.join(OPENCODE_CONFIG_DIR, "skills")
USER_SKILLS = os.environ.get("STONICX_SKILLS_DIR") or "/storage/emulated/0/.aaaaa StonicX /skil"
OLD_USER_SKILLS = "/storage/emulated/0/. A Server LearnVault/. Skil"
HOST = "127.0.0.1"
PORT = int(os.environ.get("STONICX_CODE_PORT") or 47821)
TOKEN = os.environ.get("STONICX_CODE_TOKEN") or "stonicx-local-7f3c9b1e6a2d"
MAX_TEXT = 600000
RUN_JOBS = {}
JOBS_LOCK = threading.Lock()
STARTED = time.time()
VER_CACHE = {"opencode": "", "node": "", "at": 0.0, "pending": False}
MODEL_CACHE = {"models": [], "at": 0.0, "pending": False}
faulthandler.enable()
faulthandler.register(signal.SIGUSR1, all_threads=True)
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r")


def ensure_dirs():
    for p in (WORKSPACE, RUNS, SKILLS_HOME, OPENCODE_CONFIG_DIR, OPENCODE_SKILLS):
        os.makedirs(p, exist_ok=True)


def clean(s):
    s = ANSI.sub("", s or "")
    return s.replace("\x00", "")


def which(name):
    return shutil.which(name) or (os.path.join(BIN, name) if os.path.exists(os.path.join(BIN, name)) else None)


def slugify(s, fallback="item"):
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (s or "").strip().lower()).strip("-")
    return s[:60] or fallback


def env_for_termux():
    env = dict(os.environ)
    env["PATH"] = BIN + ":" + env.get("PATH", "/system/bin")
    env.setdefault("HOME", HOME)
    env.setdefault("PREFIX", PREFIX)
    env["NO_COLOR"] = "1"
    env["TERM"] = "dumb"
    env["CI"] = "1"
    env["OPENCODE_DISABLE_AUTOUPDATE"] = "1"
    try:
        coder = json.load(open(os.path.join(HOME, ".stonicx-code", "coder.json"), encoding="utf-8"))
        if isinstance(coder, dict):
            for k, v in coder.items():
                if isinstance(k, str) and isinstance(v, str):
                    env[k] = v
    except Exception:
        pass
    return env


def inside(root, path):
    try:
        root = os.path.realpath(root)
        path = os.path.realpath(path)
        return os.path.commonpath([root, path]) == root
    except Exception:
        return False


def workspace_path(rel):
    rel = (rel or "").strip().lstrip("/")
    p = os.path.realpath(os.path.join(WORKSPACE, rel))
    return p if inside(WORKSPACE, p) else None


def resolve_cwd(cwd):
    cwd = (cwd or "").strip()
    if not cwd:
        return WORKSPACE
    if cwd == "~":
        return HOME
    if cwd.startswith("~/"):
        cwd = os.path.join(HOME, cwd[2:])
    cwd = os.path.realpath(os.path.abspath(cwd))
    return cwd if os.path.isdir(cwd) else WORKSPACE


class Job:
    def __init__(self, kind, label, cwd):
        self.id = time.strftime("%y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        self.kind = kind
        self.label = (label or kind)[:180]
        self.cwd = cwd
        self.status = "running"
        self.exit = None
        self.started = time.time()
        self.ended = None
        self.text = ""
        self.base = 0
        self.proc = None
        self.lock = threading.Lock()
        self.out_file = os.path.join(RUNS, self.id + ".log")

    def feed(self, s):
        s = clean(s)
        if not s:
            return
        with self.lock:
            self.text += s
            try:
                with open(self.out_file, "a", encoding="utf-8", errors="replace") as f:
                    f.write(s)
            except Exception:
                pass
            if len(self.text) > MAX_TEXT:
                cut = len(self.text) - MAX_TEXT
                self.text = self.text[cut:]
                self.base += cut

    def snapshot(self, offset=0, limit=120000):
        with self.lock:
            try:
                offset = int(offset or 0)
            except Exception:
                offset = 0
            reset = offset < self.base
            if reset:
                offset = self.base
            rel = max(0, offset - self.base)
            chunk = self.text[rel:rel + limit]
            return {
                "id": self.id, "kind": self.kind, "label": self.label, "cwd": self.cwd,
                "status": self.status, "exit": self.exit,
                "startedAt": int(self.started * 1000), "endedAt": int(self.ended * 1000) if self.ended else None,
                "text": chunk, "offset": offset + len(chunk), "reset": reset,
                "more": rel + len(chunk) < len(self.text),
            }

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGTERM)
            except Exception:
                try:
                    self.proc.terminate()
                except Exception:
                    pass
            return True
        return False


def add_job(job):
    with JOBS_LOCK:
        RUN_JOBS[job.id] = job
        if len(RUN_JOBS) > 80:
            for j in sorted(RUN_JOBS.values(), key=lambda x: x.started)[:30]:
                if j.status != "running":
                    RUN_JOBS.pop(j.id, None)
    return job


def run_job(kind, argv, cwd, label, shell=False):
    job = add_job(Job(kind, label, cwd))
    env = env_for_termux()

    def worker():
        try:
            open(job.out_file, "w", encoding="utf-8").close()
            job.feed("$ " + (argv if shell else " ".join(argv)) + "\n\n")
            job.proc = subprocess.Popen(
                argv, cwd=cwd, env=env, shell=shell, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                start_new_session=True, bufsize=0,
            )
            while True:
                chunk = os.read(job.proc.stdout.fileno(), 8192)
                if not chunk:
                    break
                job.feed(chunk.decode("utf-8", "replace"))
            code = job.proc.wait()
            job.exit = code
            job.status = "done" if code == 0 else ("stopped" if job.status == "stopped" else "failed")
        except Exception as e:
            job.feed("\n[engine error] " + str(e) + "\n")
            job.status = "failed"
            job.exit = -1
        finally:
            job.ended = time.time()
            if job.status == "running":
                job.status = "done" if job.exit == 0 else "failed"
            job.feed("\n\n[exit %s]\n" % job.exit)
    threading.Thread(target=worker, daemon=True).start()
    return job


def run_sync(cmd, cwd=None, timeout=120, shell=False):
    try:
        r = subprocess.run(cmd, cwd=cwd or WORKSPACE, env=env_for_termux(), shell=shell,
                           capture_output=True, text=True, timeout=timeout)
        return {"ok": r.returncode == 0, "code": r.returncode,
                "stdout": clean(r.stdout)[:200000], "stderr": clean(r.stderr)[:200000]}
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": -9, "stdout": "", "stderr": "timed out after %ss" % timeout}
    except Exception as e:
        return {"ok": False, "code": -1, "stdout": "", "stderr": str(e)}


def refresh_versions():
    def work():
        try:
            VER_CACHE["opencode"] = version_of(["opencode", "--version"])
            VER_CACHE["node"] = version_of(["node", "--version"])
            VER_CACHE["at"] = time.time()
        finally:
            VER_CACHE["pending"] = False
    if not VER_CACHE["pending"]:
        VER_CACHE["pending"] = True
        threading.Thread(target=work, daemon=True).start()


def refresh_models():
    if MODEL_CACHE["pending"]:
        return
    MODEL_CACHE["pending"] = True
    def work():
        try:
            MODEL_CACHE["models"] = all_lines(["opencode", "models"])[:200]
            MODEL_CACHE["at"] = time.time()
        finally:
            MODEL_CACHE["pending"] = False
    threading.Thread(target=work, daemon=True).start()


def version_of(cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=20, env=env_for_termux())
        out = clean((r.stdout or "") + (r.stderr or "")).strip().splitlines()
        return out[0][:100] if out else ""
    except Exception:
        return ""


def all_lines(cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=40, env=env_for_termux())
        return clean((r.stdout or "") + (r.stderr or "")).splitlines()
    except Exception:
        return []


def list_projects():
    ensure_dirs()
    out = []
    for name in sorted(os.listdir(WORKSPACE)):
        p = os.path.join(WORKSPACE, name)
        if not os.path.isdir(p) or name.startswith("."):
            continue
        files = 0
        newest = 0
        for dp, dns, fns in os.walk(p):
            dns[:] = [d for d in dns if d not in (".git", "node_modules", ".next", "dist", "build")]
            files += len(fns)
            for f in fns[:50]:
                try:
                    newest = max(newest, os.path.getmtime(os.path.join(dp, f)))
                except Exception:
                    pass
            if files > 3000:
                break
        out.append({"name": name, "files": files, "updated": int(newest * 1000) if newest else 0,
                    "preview": "/p/%s/index.html" % urllib.parse.quote(name)})
    out.sort(key=lambda x: -x["updated"])
    return out


def ensure_project(name):
    s = slugify(name, "site")
    p = os.path.join(WORKSPACE, s)
    os.makedirs(p, exist_ok=True)
    return s, p


# ------------------------------- skills -------------------------------
def skill_roots():
    return [OPENCODE_SKILLS, USER_SKILLS, OLD_USER_SKILLS, SKILLS_HOME, os.path.join(WORKSPACE, "skills")]


def frontmatter(text):
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n", text or "", re.S)
    if not m:
        return {}, text
    meta = {}
    lines = m.group(1).splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        mm = re.match(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$", line)
        if not mm:
            i += 1
            continue
        key = mm.group(1).lower()
        val = mm.group(2).strip()
        if val[:1] in (">", "|"):
            block = []
            i += 1
            while i < len(lines):
                nxt = lines[i]
                if nxt.strip() and not nxt.startswith((" ", "\t")):
                    break
                block.append(nxt.strip())
                i += 1
            meta[key] = re.sub(r"\s+", " ", " ".join(x for x in block if x)).strip()
            continue
        meta[key] = val.strip().strip('"\'')
        i += 1
    return meta, text[m.end():]


def discover_skills():
    seen = {}
    for root in skill_roots():
        if not root or not os.path.isdir(root):
            continue
        for dp, dns, fns in os.walk(root):
            depth = dp[len(root):].count(os.sep)
            if depth > 6:
                dns[:] = []
                continue
            dns[:] = [d for d in dns if not d.startswith(".") and d not in ("node_modules", "__pycache__", ".git")]
            if "SKILL.md" in fns:
                path = os.path.join(dp, "SKILL.md")
                try:
                    raw = open(path, encoding="utf-8", errors="replace").read(12000)
                except Exception:
                    continue
                meta, body = frontmatter(raw)
                name = slugify(meta.get("name") or os.path.basename(dp))
                if not name or name in seen:
                    continue
                desc = meta.get("description") or re.sub(r"\s+", " ", body).strip()[:220]
                seen[name] = {"name": name, "description": desc, "path": path,
                              "source": root, "chars": len(body)}
                dns[:] = []
            elif depth == 0:
                for f in fns:
                    if f.lower().endswith(".md") and f.upper() != "README.MD":
                        name = slugify(os.path.splitext(f)[0])
                        if name and name not in seen:
                            path = os.path.join(dp, f)
                            try:
                                raw = open(path, encoding="utf-8", errors="replace").read(12000)
                            except Exception:
                                continue
                            meta, body = frontmatter(raw)
                            seen[name] = {"name": name,
                                          "description": meta.get("description") or re.sub(r"\s+", " ", body)[:220],
                                          "path": path, "source": root, "chars": len(body)}
    return sorted(seen.values(), key=lambda x: x["name"])


def source_stem(src):
    base = os.path.basename((src or "").rstrip("/"))
    if base.lower().endswith(".zip"):
        base = base[:-4]
    base = re.sub(r"-(main|master)$", "", base, flags=re.I)
    return slugify(base or "skill")


def write_wrapped_skill(name, desc, root_dir):
    name = slugify(name)
    d = os.path.join(OPENCODE_SKILLS, name)
    os.makedirs(d, exist_ok=True)
    body = ("---\nname: %s\ndescription: %s\n---\n\n# %s\n\n%s\n\n"
            "## How to use\n1. Read the source files in `references/` before starting.\n"
            "2. Apply the workflow to the user's task; adapt, don't blindly copy.\n"
            "3. When you finish, say which skill you used.\n") % (
        name, (desc or "Imported skill")[:1000].replace("\n", " "), name, desc or "")
    open(os.path.join(d, "SKILL.md"), "w", encoding="utf-8").write(body)
    ref = os.path.join(d, "references")
    os.makedirs(ref, exist_ok=True)
    copied = 0
    for dp, dns, fns in os.walk(root_dir):
        dns[:] = [x for x in dns if x not in (".git", "node_modules", "__pycache__", "venv", ".venv")]
        for f in fns:
            if not f.lower().endswith((".md", ".txt", ".json", ".yaml", ".yml", ".toml")):
                continue
            src = os.path.join(dp, f)
            try:
                if os.path.getsize(src) > 300000:
                    continue
                dst = os.path.join(ref, os.path.relpath(src, root_dir))
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)
                copied += 1
            except Exception:
                pass
            if copied >= 80:
                break
        if copied >= 80:
            break
    return name


def write_flat_skill(src_md, requested_name=None):
    try:
        raw = open(src_md, encoding="utf-8", errors="replace").read(200000)
    except Exception:
        return None
    meta, body = frontmatter(raw)
    name = slugify(requested_name or meta.get("name") or os.path.splitext(os.path.basename(src_md))[0])
    if not name:
        return None
    desc = meta.get("description") or ""
    if not desc:
        for line in body.splitlines():
            line = re.sub(r"^[#>*\-\s]+", "", line).strip()
            if line and not line.startswith(("```", "|", "!")):
                desc = line
                break
    desc = re.sub(r"\s+", " ", desc).strip()[:500] or "Imported skill"
    d = os.path.join(OPENCODE_SKILLS, name)
    os.makedirs(d, exist_ok=True)
    header = "---\nname: %s\ndescription: %s\n---\n\n" % (name, desc.replace("\n", " "))
    open(os.path.join(d, "SKILL.md"), "w", encoding="utf-8").write(header + body)
    try:
        shutil.copy2(src_md, os.path.join(d, "SOURCE.md"))
    except Exception:
        pass
    return name


def github_zip_candidates(url):
    m = re.match(r"^https?://github\.com/([^/]+)/([^/#?]+)(?:/.*)?$", url, re.I)
    if m and not re.search(r"\.zip(?:$|\?)", url, re.I):
        owner, repo = m.group(1), re.sub(r"\.git$", "", m.group(2), flags=re.I)
        return [
            "https://github.com/%s/%s/archive/refs/heads/main.zip" % (owner, repo),
            "https://github.com/%s/%s/archive/refs/heads/master.zip" % (owner, repo),
        ]
    return [url]


def download_file(url, dest):
    last = None
    if shutil.which("curl"):
        try:
            r = subprocess.run(["curl", "-L", "--fail", "--max-time", "90", "-A", "StonicX-Code/1.0", "-o", dest, url],
                               capture_output=True, text=True, timeout=110)
            if r.returncode == 0 and os.path.isfile(dest) and os.path.getsize(dest) > 0:
                return dest
            last = (r.stderr or r.stdout or "curl failed").strip()[:300]
        except Exception as e:
            last = str(e)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "StonicX-Code/1.0",
                                                   "Accept": "application/zip,application/octet-stream,text/plain,*/*"})
        with urllib.request.urlopen(req, timeout=90) as r, open(dest, "wb") as f:
            shutil.copyfileobj(r, f)
        return dest
    except Exception as e:
        raise ValueError(last or str(e))


def install_skill_source(src, requested_name=None, fallback_name=None):
    ensure_dirs()
    tmp = os.path.join("/data/data/com.termux/files/usr/tmp", "stonicx-skill-" + uuid.uuid4().hex[:8])
    os.makedirs(tmp, exist_ok=True)
    root = None
    try:
        if os.path.isdir(src):
            root = src
        elif os.path.isfile(src) and src.lower().endswith(".md"):
            name = write_flat_skill(src, requested_name)
            return {"ok": True, "installed": [name] if name else []}
        elif os.path.isfile(src) and src.lower().endswith(".zip"):
            with zipfile.ZipFile(src) as z:
                z.extractall(tmp)
            root = tmp
        elif re.match(r"^https?://", src, re.I):
            if re.search(r"\.md(?:$|\?)", src, re.I):
                path = os.path.join(tmp, "skill.md")
                download_file(src, path)
                name = write_flat_skill(path, requested_name)
                return {"ok": True, "installed": [name] if name else []}
            path = os.path.join(tmp, "download.zip")
            last = None
            for cand in github_zip_candidates(src):
                try:
                    download_file(cand, path)
                    if zipfile.is_zipfile(path):
                        break
                    last = "URL did not return a zip file (it may be a web page, not a download link)"
                except Exception as e:
                    last = str(e)
            if not zipfile.is_zipfile(path):
                raise ValueError(last or "URL is not a zip file")
            with zipfile.ZipFile(path) as z:
                z.extractall(os.path.join(tmp, "unzipped"))
            root = os.path.join(tmp, "unzipped")
        else:
            raise ValueError("unknown skill source")

        candidates = []
        seen_names = set()
        for dp, dns, fns in os.walk(root):
            dns[:] = [d for d in dns if d not in (".git", "node_modules", "__pycache__", "venv", ".venv")]
            if "SKILL.md" in fns:
                raw = open(os.path.join(dp, "SKILL.md"), encoding="utf-8", errors="replace").read(20000)
                meta, body = frontmatter(raw)
                name = slugify(meta.get("name") or os.path.basename(dp))
                if name and name not in seen_names:
                    seen_names.add(name)
                    candidates.append((dp, name, meta, body))
                    dns[:] = []
        found = []
        rename_single = requested_name if (requested_name and len(candidates) == 1) else None
        for dp, name, meta, body in candidates:
            name = slugify(rename_single or name)
            dest = os.path.join(OPENCODE_SKILLS, name)
            shutil.copytree(dp, dest, dirs_exist_ok=True,
                            ignore=shutil.ignore_patterns(".git", "node_modules", "__pycache__", "*.zip"))
            sf = os.path.join(dest, "SKILL.md")
            txt = open(sf, encoding="utf-8", errors="replace").read()
            dm, db = frontmatter(txt)
            header = "---\nname: %s\ndescription: %s\n---\n\n" % (
                name, (dm.get("description") or meta.get("description") or re.sub(r"\s+", " ", db)[:300]).replace("\n", " "))
            open(sf, "w", encoding="utf-8").write(header + db)
            found.append(name)

        if not found:
            flat = []
            for dp, dns, fns in os.walk(root):
                dns[:] = [d for d in dns if d not in (".git", "node_modules", "__pycache__", "venv", ".venv", "references")]
                if os.path.basename(dp).lower() not in ("skills", "skill"):
                    continue
                for f in sorted(fns):
                    if f.lower().endswith(".md") and f.upper() not in ("README.MD", "SKILL.MD"):
                        flat.append(os.path.join(dp, f))
            for fp in flat:
                name = write_flat_skill(fp)
                if name:
                    found.append(name)

        if not found:
            base = requested_name or fallback_name or source_stem(src) or os.path.basename(root.rstrip("/")) or "skill"
            readme = None
            best_depth = 99
            for cand in ("README.md", "readme.md", "README.txt"):
                for dp, dns, fns in os.walk(root):
                    depth = dp[len(root):].count(os.sep)
                    if depth >= best_depth or depth > 3:
                        dns[:] = []
                        continue
                    if cand in fns:
                        readme = os.path.join(dp, cand)
                        best_depth = depth
                        break
                if readme:
                    break
            desc = "Imported source: " + base
            if readme:
                try:
                    raw = open(readme, encoding="utf-8", errors="replace").read(5000)
                    raw = re.sub(r"```.*?```", " ", raw, flags=re.S)
                    raw = re.sub(r"<[^>]+>", " ", raw)
                    raw = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", raw)
                    raw = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", raw)
                    lines2 = []
                    for ln in raw.splitlines():
                        clean_ln = ln.strip()
                        if not clean_ln or clean_ln.startswith(("#", "|", "![", "[!", "---")):
                            if lines2:
                                break
                            continue
                        lines2.append(clean_ln)
                        if len(" ".join(lines2)) > 300:
                            break
                    desc = re.sub(r"\s+", " ", " ".join(lines2)).strip()[:500] or desc
                except Exception:
                    pass
            found.append(write_wrapped_skill(base, desc, root))
        return {"ok": True, "installed": found}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def skill_pack_kind(src):
    """Return 'dir', 'skill', 'flat' or '' for a real skill source.

    A random application repository is not a skill. We accept a SKILL.md pack or
    a flat ``skills/*.md`` pack (the mobile-maya layout)."""
    if os.path.isdir(src):
        if os.path.isfile(os.path.join(src, "SKILL.md")):
            return "skill"
        for dp, dns, fns in os.walk(src):
            dns[:] = [d for d in dns if d not in (".git", "node_modules", "__pycache__", "venv", ".venv")]
            if "SKILL.md" in fns:
                return "skill"
            if os.path.basename(dp).lower() in ("skills", "skill"):
                if any(f.lower().endswith(".md") and f.upper() not in ("README.MD", "SKILL.MD") for f in fns):
                    return "flat"
        return ""
    if os.path.isfile(src) and src.lower().endswith(".md"):
        return "flat"
    if os.path.isfile(src) and src.lower().endswith(".zip"):
        with zipfile.ZipFile(src) as z:
            names = z.namelist()
            if any(n.endswith("/SKILL.md") or n == "SKILL.md" for n in names):
                return "skill"
            if any(re.search(r"(^|/)skills?/[^/]+\.md$", n, re.I) for n in names):
                return "flat"
    return ""


def import_known_skills(paths=None):
    ensure_dirs()
    done = []
    seen = set()
    folders = []
    for x in list(paths or []) + [USER_SKILLS, OLD_USER_SKILLS]:
        if x and x not in folders:
            folders.append(x)
    for folder in folders:
        if not os.path.isdir(folder):
            continue
        for f in sorted(os.listdir(folder)):
            src = os.path.join(folder, f)
            if src in seen:
                continue
            seen.add(src)
            try:
                kind = skill_pack_kind(src)
                if not kind:
                    if f.lower().endswith(".zip"):
                        done.append("SKIP " + f + ": no skill pack")
                    continue
                if os.path.isfile(src) and f.lower().endswith(".md"):
                    name = write_flat_skill(src)
                    if name:
                        done.append(name)
                    continue
                r = install_skill_source(src, fallback_name=source_stem(f))
                done += r.get("installed", [])
            except Exception as e:
                done.append("ERR " + f + ": " + str(e)[:80])
    return done


# ------------------------------- opencode config -------------------------------
def config_paths():
    return [os.path.join(OPENCODE_CONFIG_DIR, "opencode.jsonc"),
            os.path.join(OPENCODE_CONFIG_DIR, "opencode.json")]


def load_config():
    for p in config_paths():
        if os.path.exists(p):
            try:
                return json.loads(open(p, encoding="utf-8").read()), p
            except Exception:
                pass
    return {"$schema": "https://opencode.ai/config.json"}, config_paths()[0]


def save_config(cfg):
    p = config_paths()[0]
    os.makedirs(os.path.dirname(p), exist_ok=True)
    if os.path.exists(p):
        try:
            shutil.copy2(p, p + ".stonicx-backup")
        except Exception:
            pass
    with open(p, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    return p


def default_mcps():
    npx = which("npx") or "npx"
    py = which("python3") or "python3"
    return {
        "filesystem": {"type": "local", "enabled": True,
                       "command": [npx, "-y", "@modelcontextprotocol/server-filesystem", "/storage/emulated/0", WORKSPACE]},
        "memory": {"type": "local", "enabled": True,
                   "command": [npx, "-y", "@modelcontextprotocol/server-memory"]},
        "sequential-thinking": {"type": "local", "enabled": True,
                                "command": [npx, "-y", "@modelcontextprotocol/server-sequential-thinking"]},
        "fetch": {"type": "local", "enabled": True,
                  "command": ["sh", "-c", "pip install --quiet mcp-server-fetch >/dev/null 2>&1; exec mcp-server-fetch"]},
        "git": {"type": "local", "enabled": True,
                "command": ["sh", "-c", "pip install --quiet mcp-server-git >/dev/null 2>&1; exec mcp-server-git --repository /storage/emulated/0"]},
    }


def apply_coder_config(cfg, coder):
    if not isinstance(coder, dict):
        return
    keys = coder.get("keys")
    if not isinstance(keys, list):
        keys = [keys] if keys else []
    keys = [str(x).strip() for x in keys if str(x).strip()]
    base = str(coder.get("base") or "").strip().rstrip("/")
    model = str(coder.get("model") or "").strip()
    if not keys or not base:
        return
    if not model:
        model = "gpt-4o-mini"
    provider = cfg.get("provider") or {}
    provider["stonicx"] = {
        "npm": "@ai-sdk/openai-compatible",
        "name": "StonicX Coder",
        "options": {"baseURL": base, "apiKey": keys[0]},
        "models": {model: {"name": model}},
    }
    cfg["provider"] = provider
    cfg["model"] = "stonicx/" + model.lstrip("/")


def config_setup(opts):
    ensure_dirs()
    cfg, path = load_config()
    cfg.setdefault("$schema", "https://opencode.ai/config.json")
    skills = cfg.get("skills")
    if isinstance(skills, dict):
        paths = skills.get("paths") or []
    elif isinstance(skills, list):
        paths = skills
    else:
        paths = []
    for p in (OPENCODE_SKILLS, USER_SKILLS, SKILLS_HOME):
        if p and p not in paths:
            paths.append(p)
    cfg["skills"] = paths
    mcp = cfg.get("mcp") or {}
    for k, v in default_mcps().items():
        mcp.setdefault(k, v)
    gh = (opts.get("githubToken") or "").strip()
    if gh:
        mcp["github"] = {"type": "local", "enabled": True,
                         "command": [which("npx") or "npx", "-y", "@modelcontextprotocol/server-github"],
                         "environment": {"GITHUB_PERSONAL_ACCESS_TOKEN": gh}}
    cfg["mcp"] = mcp
    perm = cfg.get("permission") or {}
    if isinstance(perm, dict):
        perm.setdefault("edit", "allow")
        perm.setdefault("bash", "allow")
        perm.setdefault("webfetch", "allow")
        perm.setdefault("skill", "allow")
        cfg["permission"] = perm
    apply_coder_config(cfg, opts.get("coder"))
    save_config(cfg)
    return {"config": path, "mcp": list(mcp.keys()), "skills": paths, "model": cfg.get("model") or ""}


def setup_env(opts):
    lines = ["# StonicX Code environment", 'export PATH="%s:$PATH"' % BIN]
    coder_env = {}
    coder = opts.get("coder")
    if isinstance(coder, dict):
        keys = coder.get("keys")
        if not isinstance(keys, list):
            keys = [keys] if keys else []
        keys = [str(x).strip() for x in keys if str(x).strip()]
        if keys:
            provider = str(coder.get("provider") or "").lower()
            names = {
                "openrouter": "OPENROUTER_API_KEY", "openai": "OPENAI_API_KEY",
                "groq": "GROQ_API_KEY", "gemini": "GEMINI_API_KEY",
                "anthropic": "ANTHROPIC_API_KEY", "custom": "STONICX_CODER_API_KEY",
            }
            env_name = names.get(provider, "STONICX_CODER_API_KEY")
            coder_env[env_name] = keys[0]
            if provider == "gemini":
                coder_env["GOOGLE_GENERATIVE_AI_API_KEY"] = keys[0]
    if coder_env:
        os.makedirs(os.path.join(HOME, ".stonicx-code"), exist_ok=True)
        with open(os.path.join(HOME, ".stonicx-code", "coder.json"), "w", encoding="utf-8") as f:
            json.dump(coder_env, f)
        for k, v in coder_env.items():
            lines.append('export %s="%s"' % (k, v.replace('"', "")))
    if opts.get("githubToken"):
        lines.append('export GITHUB_PERSONAL_ACCESS_TOKEN="%s"' % str(opts["githubToken"]).replace('"', ""))
    open(os.path.join(HOME, ".stonicx-code", "env.sh"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    if opts.get("githubToken"):
        tok = str(opts["githubToken"]).replace('"', "").strip()
        cred = os.path.join(HOME, ".git-credentials")
        line = "https://x-access-token:%s@github.com\n" % urllib.parse.quote(tok, safe="")
        old = open(cred, encoding="utf-8").read() if os.path.exists(cred) else ""
        if "github.com" not in old:
            with open(cred, "a", encoding="utf-8") as f:
                f.write(line)
            os.chmod(cred, 0o600)
        run_sync(["git", "config", "--global", "credential.helper", "store"], cwd=HOME)
    return True


SETUP_SCRIPT = r"""
set -u
cd "$HOME"
mkdir -p stonicx-code .stonicx-code/runs .config/opencode/skills
echo "StonicX Code Setup"
echo "-----------------"
echo "device: $(getprop ro.product.model 2>/dev/null)  android: $(getprop ro.build.version.release 2>/dev/null)"
echo
need=""
for p in python node npm git curl unzip tar jq rg openssh; do
  if command -v "$p" >/dev/null 2>&1; then echo "OK   $p"; else echo "MISS $p"; need="$need $p"; fi
done
if [ -n "$need" ]; then
  echo
  echo "Installing:$need"
  pkg install -y $need || echo "WARN: pkg install failed (check network/mirrors)"
fi
echo
if ! command -v opencode >/dev/null 2>&1; then
  echo "Installing OpenCode (npm)..."
  npm install -g opencode-ai || echo "ERROR: npm install opencode-ai failed"
else
  echo "OK   opencode $(timeout 10 opencode --version 2>/dev/null | head -1)"
fi
if command -v termux-wake-lock >/dev/null 2>&1; then termux-wake-lock; echo "OK   wake lock acquired"; fi
echo
echo "OpenCode models (first 12):"
timeout 20 opencode models 2>/dev/null | head -12 || true
echo
echo "Done. Engine workspace: $HOME/stonicx-code"
"""


def setup_job(opts):
    return run_job("setup", ["/data/data/com.termux/files/usr/bin/bash", "-lc", SETUP_SCRIPT], HOME, "Code Setup")



# ------------------------------- open shell + whole-filesystem tools -------------------------------
# These two are what lets StonicX work like a person sitting in Termux: any folder, any command, no workspace sandbox.
# Same localhost + token protection as every other route. Paths: "~" is the Termux home, "/sdcard" is shared storage
# (needs `termux-setup-storage` once), relative paths are resolved against the given cwd (default: the Termux home).
CWD_MARK = "__STONICX_CWD__"
PROTECTED = {"/", "/system", "/data", "/storage", "/storage/emulated", "/storage/emulated/0", "/sdcard", "/vendor", "/proc", "/dev"}


def expand_path(p, cwd=None):
    p = (p or "").strip()
    if not p or p == "~":
        return cwd or HOME
    if p.startswith("~/"):
        return os.path.normpath(os.path.join(HOME, p[2:]))
    if os.path.isabs(p):
        return os.path.normpath(p)
    return os.path.normpath(os.path.join(cwd or HOME, p))


def shell_binary():
    return which("bash") or "/system/bin/sh"


def clip_middle(s, limit=60000):
    if len(s) <= limit:
        return s
    h = int(limit * 0.6)
    return s[:h] + "\n…[%d chars cut]…\n" % (len(s) - limit) + s[-(limit - h):]


def exec_command(cmd, cwd=None, timeout=60):
    """Run one command to the end and hand back its output and the directory it ended in."""
    cmd = str(cmd or "")
    if not cmd.strip():
        return {"ok": False, "error": "empty command"}
    start = expand_path(cwd or "", HOME)
    if not os.path.isdir(start):
        return {"ok": False, "error": "no such folder: " + start}
    try:
        timeout = max(1, min(int(timeout or 60), 900))
    except Exception:
        timeout = 60
    script = cmd + "\n__sx_rc=$?; printf '\\n" + CWD_MARK + "%s\\n' \"$PWD\"; exit $__sx_rc"
    t0 = time.time()
    try:
        proc = subprocess.Popen([shell_binary(), "-lc", script], cwd=start, env=env_for_termux(),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                start_new_session=True)
        try:
            out, _ = proc.communicate(timeout=timeout)
            timed_out = False
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                proc.kill()
            out, _ = proc.communicate()
            timed_out = True
    except Exception as e:
        return {"ok": False, "error": str(e)}
    text = clean(out.decode("utf-8", "replace"))
    end = start
    i = text.rfind(CWD_MARK)
    if i >= 0:
        end = text[i + len(CWD_MARK):].strip().splitlines()[0] if text[i + len(CWD_MARK):].strip() else start
        text = text[:i].rstrip("\n")
    return {"ok": (not timed_out) and proc.returncode == 0, "code": -9 if timed_out else proc.returncode,
            "timedOut": timed_out, "output": clip_middle(text), "cwd": end, "seconds": round(time.time() - t0, 1)}


def is_probably_text(raw):
    return b"\x00" not in raw[:4096]


def fs_entry(path, name=None):
    st = os.lstat(path)
    return {"name": name or os.path.basename(path), "dir": os.path.isdir(path), "link": os.path.islink(path),
            "size": 0 if os.path.isdir(path) else st.st_size, "modified": int(st.st_mtime * 1000)}


def fs_op(b):
    op = str(b.get("op") or "")
    cwd = expand_path(b.get("cwd") or "", HOME)
    path = expand_path(b.get("path") or "", cwd)
    if op == "list":
        if not os.path.isdir(path):
            return {"ok": False, "error": "not a folder: " + path}
        show_hidden = bool(b.get("hidden"))
        items = []
        for n in sorted(os.listdir(path), key=lambda x: (not os.path.isdir(os.path.join(path, x)), x.lower())):
            if n.startswith(".") and not show_hidden:
                continue
            try:
                items.append(fs_entry(os.path.join(path, n), n))
            except Exception:
                pass
            if len(items) >= 1000:
                break
        return {"ok": True, "path": path, "items": items, "truncated": len(items) >= 1000}
    if op == "stat":
        if not os.path.lexists(path):
            return {"ok": False, "error": "not found: " + path}
        e = fs_entry(path)
        e.update({"ok": True, "path": path})
        return e
    if op == "read":
        if not os.path.isfile(path):
            return {"ok": False, "error": "not a file: " + path}
        size = os.path.getsize(path)
        offset = max(0, int(b.get("offset") or 0))
        limit = max(1, min(int(b.get("limit") or 200000), 1000000))
        with open(path, "rb") as f:
            f.seek(offset)
            raw = f.read(limit)
        if not is_probably_text(raw):
            return {"ok": False, "error": "binary file (%d bytes); use run_command to inspect it" % size, "size": size}
        text = raw.decode("utf-8", "replace")
        lines_from = None
        if b.get("lines"):
            ls = text.splitlines()
            a = max(1, int(b.get("from") or 1))
            n = max(1, min(int(b.get("lines")), 2000))
            text = "\n".join("%d\t%s" % (a + i, l) for i, l in enumerate(ls[a - 1:a - 1 + n]))
            lines_from = a
        return {"ok": True, "path": path, "size": size, "offset": offset, "text": text,
                "more": offset + len(raw) < size, "from": lines_from}
    if op == "write":
        content = b.get("content")
        if not isinstance(content, str):
            return {"ok": False, "error": "content must be text"}
        d = os.path.dirname(path)
        if d and not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        with open(path, "a" if b.get("append") else "w", encoding="utf-8", newline="") as f:
            f.write(content)
        return {"ok": True, "path": path, "chars": len(content), "appended": bool(b.get("append"))}
    if op == "edit":
        old, new = b.get("old"), b.get("new")
        if not isinstance(old, str) or not isinstance(new, str) or old == "":
            return {"ok": False, "error": "old and new text are required (old must not be empty)"}
        if not os.path.isfile(path):
            return {"ok": False, "error": "not a file: " + path}
        text = open(path, encoding="utf-8", errors="replace", newline="").read()
        n = text.count(old)
        if n == 0:
            return {"ok": False, "error": "the old text was not found; read the file again and copy it exactly"}
        if n > 1 and not b.get("all"):
            return {"ok": False, "error": "the old text appears %d times; add more surrounding lines or set all=true" % n}
        open(path, "w", encoding="utf-8", newline="").write(text.replace(old, new) if b.get("all") else text.replace(old, new, 1))
        return {"ok": True, "path": path, "replaced": n if b.get("all") else 1}
    if op == "mkdir":
        os.makedirs(path, exist_ok=True)
        return {"ok": True, "path": path}
    if op == "delete":
        if path in PROTECTED or path == HOME or os.path.dirname(path) == "/":
            return {"ok": False, "error": "refusing to delete a protected folder: " + path}
        if not os.path.lexists(path):
            return {"ok": False, "error": "not found: " + path}
        if os.path.isdir(path) and not os.path.islink(path):
            if not b.get("recursive") and os.listdir(path):
                return {"ok": False, "error": "folder is not empty; set recursive=true to delete it with everything inside"}
            shutil.rmtree(path)
        else:
            os.remove(path)
        return {"ok": True, "path": path}
    if op in ("move", "copy"):
        dst = expand_path(b.get("to") or "", cwd)
        if not b.get("to"):
            return {"ok": False, "error": "to is required"}
        if not os.path.lexists(path):
            return {"ok": False, "error": "not found: " + path}
        if os.path.isdir(dst):
            dst = os.path.join(dst, os.path.basename(path))
        d = os.path.dirname(dst)
        if d and not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        if os.path.lexists(dst) and not b.get("overwrite"):
            return {"ok": False, "error": "target exists: " + dst + " (set overwrite=true)"}
        if op == "move":
            shutil.move(path, dst)
        elif os.path.isdir(path):
            shutil.copytree(path, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(path, dst)
        return {"ok": True, "from": path, "to": dst}
    if op == "search":
        if not os.path.isdir(path):
            return {"ok": False, "error": "not a folder: " + path}
        name = str(b.get("name") or "").lower()
        text = str(b.get("text") or "")
        if not name and not text:
            return {"ok": False, "error": "give name and/or text to search for"}
        limit = max(1, min(int(b.get("max") or 60), 300))
        skip = {".git", "node_modules", "__pycache__", ".cache", "Android"}
        hits = []
        for root, dirs, files in os.walk(path):
            dirs[:] = [d for d in dirs if d not in skip]
            for fn in files:
                fp = os.path.join(root, fn)
                if name and name not in fn.lower():
                    continue
                if not text:
                    hits.append({"path": fp}); 
                else:
                    try:
                        if os.path.getsize(fp) > 2000000:
                            continue
                        with open(fp, "rb") as f:
                            raw = f.read()
                        if not is_probably_text(raw):
                            continue
                        for i, line in enumerate(raw.decode("utf-8", "replace").splitlines(), 1):
                            if text in line:
                                hits.append({"path": fp, "line": i, "text": line.strip()[:200]})
                                if len(hits) >= limit:
                                    break
                    except Exception:
                        continue
                if len(hits) >= limit:
                    break
            if len(hits) >= limit:
                break
        return {"ok": True, "path": path, "hits": hits[:limit], "partial": len(hits) >= limit}
    return {"ok": False, "error": "unknown op '%s'" % op}


# ------------------------------- HTTP -------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "StonicXCode/1.0"

    def log_message(self, fmt, *args):
        pass

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-StonicX-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")

    def send_json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.cors()
        self.end_headers()
        self.wfile.write(data)

    def send_text(self, text, code=200, ctype="text/plain; charset=utf-8"):
        data = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.cors()
        self.end_headers()
        self.wfile.write(data)

    def body_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(min(n, 32 * 1024 * 1024)) if n else b"{}"
            return json.loads(raw.decode("utf-8", "replace") or "{}")
        except Exception:
            return {}

    def allowed(self):
        if self.headers.get("X-StonicX-Token") == TOKEN:
            return True
        self.send_json({"error": "bad token"}, 403)
        return False

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_GET(self):
        try:
            self.route_get()
        except Exception as e:
            traceback.print_exc()
            try:
                self.send_json({"error": str(e)}, 500)
            except Exception:
                pass

    def do_POST(self):
        try:
            self.route_post()
        except Exception as e:
            traceback.print_exc()
            try:
                self.send_json({"error": str(e)}, 500)
            except Exception:
                pass

    def do_DELETE(self):
        try:
            self.route_delete()
        except Exception as e:
            self.send_json({"error": str(e)}, 500)

    def serve_preview(self, path):
        rel = urllib.parse.unquote(path[3:])
        fp = workspace_path(rel)
        if not fp or not inside(WORKSPACE, fp) or not os.path.exists(fp):
            self.send_text("Not found", 404)
            return
        if os.path.isdir(fp):
            fp = os.path.join(fp, "index.html")
        if not os.path.isfile(fp):
            self.send_text("Not found", 404)
            return
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        try:
            data = open(fp, "rb").read()
        except Exception as e:
            self.send_text(str(e), 500)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.cors()
        self.end_headers()
        self.wfile.write(data)

    def route_get(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path
        q = urllib.parse.parse_qs(u.query)
        if path == "/health":
            cfg, cfgp = load_config()
            if not VER_CACHE["opencode"] or time.time() - VER_CACHE["at"] > 90:
                refresh_versions()
            with JOBS_LOCK:
                running = [j.snapshot(0, 500) for j in RUN_JOBS.values() if j.status == "running"]
            self.send_json({
                "ok": True, "app": "stonicx-code", "version": 1,
                "uptime": int(time.time() - STARTED), "home": HOME, "workspace": WORKSPACE,
                "engine": True, "exec": True, "fsx": True, "termux": bool(which("pkg")), "opencode": bool(which("opencode")),
                "node": VER_CACHE["node"], "opencodeVersion": VER_CACHE["opencode"],
                "python": sys.version.split()[0], "git": bool(which("git")),
                "projects": len(list_projects()), "skills": len(discover_skills()),
                "config": cfgp, "mcps": list((cfg.get("mcp") or {}).keys()),
                "running": running[:5],
            })
            return
        if path.startswith("/p/"):
            self.serve_preview(path)
            return
        if not self.allowed():
            return
        if path == "/projects":
            self.send_json({"projects": list_projects()})
            return
        if path == "/jobs":
            with JOBS_LOCK:
                jobs = sorted(RUN_JOBS.values(), key=lambda j: -j.started)
            self.send_json({"jobs": [j.snapshot(0, 3000) for j in jobs[:30]]})
            return
        if path.startswith("/job/"):
            jid = path.split("/", 2)[2]
            job = RUN_JOBS.get(jid)
            if not job:
                self.send_json({"error": "no such job"}, 404)
                return
            self.send_json(job.snapshot(q.get("offset", ["0"])[0]))
            return
        if path == "/fs":
            rel = q.get("dir", [""])[0]
            d = workspace_path(rel)
            if not d or not os.path.isdir(d):
                self.send_json({"error": "bad dir"}, 400)
                return
            items = []
            for n in sorted(os.listdir(d))[:500]:
                if n in (".git", "node_modules", "__pycache__", ".next"):
                    continue
                p = os.path.join(d, n)
                try:
                    items.append({"name": n, "dir": os.path.isdir(p),
                                  "size": os.path.getsize(p) if os.path.isfile(p) else 0,
                                  "updated": int(os.path.getmtime(p) * 1000)})
                except Exception:
                    pass
            self.send_json({"dir": rel, "items": items})
            return
        if path == "/file":
            rel = q.get("path", [""])[0]
            fp = workspace_path(rel)
            if not fp or not os.path.isfile(fp):
                self.send_json({"error": "no file"}, 404)
                return
            if os.path.getsize(fp) > 1200000:
                self.send_json({"error": "file too large"}, 413)
                return
            try:
                text = open(fp, encoding="utf-8", errors="replace").read()
            except Exception as e:
                self.send_json({"error": str(e)}, 500)
                return
            self.send_json({"path": rel, "content": text})
            return
        if path == "/skills":
            self.send_json({"skills": discover_skills(), "source": USER_SKILLS,
                            "zips": sorted([x for x in os.listdir(USER_SKILLS) if x.lower().endswith(".zip")])
                            if os.path.isdir(USER_SKILLS) else []})
            return
        if path == "/skills/search":
            self.send_json({"results": web_search(q.get("q", [""])[0])})
            return
        if path == "/mcp":
            cfg, _ = load_config()
            self.send_json({"mcp": cfg.get("mcp") or {}})
            return
        if path == "/providers":
            cfg, _ = load_config()
            if not MODEL_CACHE["models"] or time.time() - MODEL_CACHE["at"] > 300:
                refresh_models()
            self.send_json({"providers": cfg.get("provider") or {},
                            "models": MODEL_CACHE["models"], "refreshing": MODEL_CACHE["pending"]})
            return
        self.send_json({"error": "not found"}, 404)

    def route_post(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path
        if not self.allowed():
            return
        b = self.body_json()
        if path == "/exec":
            self.send_json(exec_command(b.get("cmd"), b.get("cwd"), b.get("timeout")))
            return
        if path == "/fsx":
            try:
                self.send_json(fs_op(b))
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)})
            return
        if path == "/run":
            cmd = str(b.get("cmd") or "").strip()
            if not cmd:
                self.send_json({"error": "empty command"}, 400)
                return
            cwd = resolve_cwd(b.get("cwd"))
            job = run_job("shell", ["/data/data/com.termux/files/usr/bin/bash", "-lc", cmd], cwd, b.get("label") or cmd[:80])
            self.send_json(job.snapshot(0, 1000))
            return
        if path == "/agent":
            prompt = str(b.get("prompt") or "").strip()
            if not prompt:
                self.send_json({"error": "empty prompt"}, 400)
                return
            # Coding rule: search the installed skills first and use the relevant one.
            # This is injected for every agent run, including runs started by the phone's AI.
            try:
                skills = discover_skills()
            except Exception:
                skills = []
            if skills:
                names = ", ".join(x["name"] for x in skills[:40])
                preflight = ("MANDATORY SKILL PREFLIGHT: before writing code, inspect the installed skills at "
                             "~/.config/opencode/skills/. Available skills: " + names + ". "
                             "If any skill matches the task (web, app, video, transcript, summary, marketing, design, documents), "
                             "read its SKILL.md first and follow it. If a required skill is missing, install it from a trusted source, "
                             "then use it. Mention which skill(s) you used in your final answer.\n\n")
            else:
                preflight = ("MANDATORY SKILL PREFLIGHT: check ~/.config/opencode/skills/ before writing code. "
                             "If the task needs a skill (video, transcript, summary, web, design, docs) and it is missing, "
                             "install a trusted skill first, then follow it. Mention which skill(s) you used.\n\n")
            prompt = preflight + "USER TASK:\n" + prompt
            coder = b.get("coder")
            if isinstance(coder, dict):
                try:
                    cfg, _ = load_config()
                    apply_coder_config(cfg, coder)
                    save_config(cfg)
                except Exception:
                    pass
            cwd = resolve_cwd(b.get("cwd"))
            oc = which("opencode")
            if not oc:
                self.send_json({"error": "opencode is not installed — run Code Setup"}, 400)
                return
            args = [oc, "run", "--format", "default"]
            if b.get("auto", True):
                args.append("--auto")
            if b.get("model"):
                args += ["--model", str(b["model"])]
            if b.get("agent"):
                args += ["--agent", str(b["agent"])]
            if b.get("variant"):
                args += ["--variant", str(b["variant"])]
            if b.get("title"):
                args += ["--title", str(b["title"])[:120]]
            if b.get("continue"):
                args.append("--continue")
            args.append(prompt)
            job = run_job("agent", args, cwd, b.get("label") or ("opencode · " + os.path.basename(cwd)))
            self.send_json(job.snapshot(0, 1000))
            return
        if path.startswith("/job/") and path.endswith("/stop"):
            jid = path.split("/")[2]
            job = RUN_JOBS.get(jid)
            if not job:
                self.send_json({"error": "no such job"}, 404)
                return
            job.status = "stopped"
            self.send_json({"ok": job.stop(), "id": jid})
            return
        if path == "/file":
            rel = str(b.get("path") or "").strip()
            content = b.get("content")
            if not rel or not isinstance(content, str):
                self.send_json({"error": "path and content required"}, 400)
                return
            fp = workspace_path(rel)
            if not fp:
                self.send_json({"error": "bad path"}, 400)
                return
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            open(fp, "w", encoding="utf-8").write(content)
            self.send_json({"ok": True, "path": rel, "chars": len(content)})
            return
        if path == "/project":
            name, p = ensure_project(str(b.get("name") or "site"))
            self.send_json({"ok": True, "name": name, "path": p})
            return
        if path == "/skills/import":
            paths = b.get("paths") if isinstance(b.get("paths"), list) else None
            self.send_json({"ok": True, "installed": import_known_skills(paths)})
            return
        if path == "/skills/install":
            src = str(b.get("url") or b.get("path") or "").strip()
            if not src:
                self.send_json({"error": "url/path required"}, 400)
                return
            try:
                self.send_json(install_skill_source(src, b.get("name")))
            except Exception as e:
                self.send_json({"error": str(e)[:500]}, 400)
            return
        if path == "/skills/upload":
            raw = str(b.get("data") or "")
            filename = os.path.basename(str(b.get("filename") or "skill.zip"))
            if not raw:
                self.send_json({"error": "file data required"}, 400)
                return
            tmp = os.path.join("/data/data/com.termux/files/usr/tmp", "stonicx-upload-" + uuid.uuid4().hex[:8])
            os.makedirs(tmp, exist_ok=True)
            try:
                data = base64.b64decode(raw.split(",")[-1], validate=False)
                fp = os.path.join(tmp, filename)
                open(fp, "wb").write(data)
                if filename.lower().endswith(".md"):
                    name = write_flat_skill(fp, b.get("name"))
                    self.send_json({"ok": True, "installed": [name] if name else []})
                elif filename.lower().endswith(".zip") or zipfile.is_zipfile(fp):
                    self.send_json(install_skill_source(fp, b.get("name")))
                else:
                    self.send_json({"error": "choose a .zip or .md skill file"}, 400)
            except Exception as e:
                self.send_json({"error": str(e)[:500]}, 400)
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
            return
        if path == "/mcp":
            name = slugify(str(b.get("name") or ""))
            conf = b.get("config")
            if not name or not isinstance(conf, dict):
                self.send_json({"error": "name and config required"}, 400)
                return
            cfg, _ = load_config()
            mcp = cfg.get("mcp") or {}
            mcp[name] = conf
            cfg["mcp"] = mcp
            save_config(cfg)
            self.send_json({"ok": True, "name": name})
            return
        if path == "/setup":
            st = config_setup(b)
            setup_env(b)
            job = setup_job(b)
            st.update(job.snapshot(0, 1000))
            self.send_json(st)
            return
        if path == "/skills/sync":
            paths = b.get("paths") if isinstance(b.get("paths"), list) else None
            self.send_json({"installed": import_known_skills(paths), "skills": discover_skills()})
            return
        if path == "/websearch":
            self.send_json({"results": web_search(str(b.get("q") or ""))})
            return
        self.send_json({"error": "not found"}, 404)

    def route_delete(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if not self.allowed():
            return
        if u.path == "/mcp":
            name = q.get("name", [""])[0]
            cfg, _ = load_config()
            mcp = cfg.get("mcp") or {}
            if name in mcp:
                mcp.pop(name, None)
                cfg["mcp"] = mcp
                save_config(cfg)
                self.send_json({"ok": True})
                return
            self.send_json({"error": "not found"}, 404)
            return
        if u.path == "/file":
            rel = q.get("path", [""])[0]
            fp = workspace_path(rel)
            if fp and os.path.isfile(fp):
                os.remove(fp)
                self.send_json({"ok": True})
                return
            self.send_json({"error": "not found"}, 404)
            return
        self.send_json({"error": "not found"}, 404)


def web_search(q):
    q = (q or "").strip()
    if not q:
        return []
    url = "https://html.duckduckgo.com/html/?q=" + urllib.parse.quote(q)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 StonicX-Code"})
        html = urllib.request.urlopen(req, timeout=25).read().decode("utf-8", "replace")
    except Exception as e:
        return [{"title": "search failed", "url": "", "snippet": str(e)}]
    out = []
    for m in re.finditer(r'<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>(.*?)</a>', html, re.S):
        href = m.group(1).replace("&amp;", "&")
        if "uddg=" in href:
            try:
                href = urllib.parse.unquote(urllib.parse.parse_qs(urllib.parse.urlparse(href).query)["uddg"][0])
            except Exception:
                pass
        title = re.sub(r"<[^>]+>", "", m.group(2)).strip()
        out.append({"title": title, "url": href, "snippet": ""})
        if len(out) >= 8:
            break
    return out


def main():
    ensure_dirs()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print("StonicX Code Engine on http://%s:%s  workspace=%s" % (HOST, PORT, WORKSPACE), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
