/* Roamies memory, phone edition: facts, commitments/reminders, scheduled jobs, background-agent
 * records and focus blocks, kept in the app's local storage and mirrored to the vault at
 * Memory/Roamies.md. The date/repeat rules are ported from Roamies' store.mjs and jobs.mjs,
 * including its local-time handling and its 5-minute minimum on repeating reminders. */
(function () {
  "use strict";
  var J = window.J;

  var MEMKEY = "stonicx.memory.v1";
  var JOBKEY = "stonicx.jobs.v1";
  var AGKEY = "stonicx.agents.v1";
  var FOCUSKEY = "stonicx.focus.v1";
  var SETKEY = "stonicx.roamies.settings.v1";

  var MAX_JOBS = 30, MAX_COMMITMENTS = 200, MIN_REPEAT_MS = 5 * 6e4, DAY_STARTS = 4;
  var MAX_CHECKIN = 240, MIN_CHECKIN = 5;

  function uid(prefix) {
    var s = "";
    for (var i = 0; i < 6; i++) s += "0123456789abcdef"[Math.floor(Math.random() * 16)];
    return prefix + s;
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function fmtWhen(ms) {
    if (ms == null) return "no time";
    var d = new Date(ms), now = new Date();
    var t = pad(d.getHours()) + ":" + pad(d.getMinutes());
    var day0 = startOfDay(now.getTime()), day = startOfDay(ms);
    if (day === day0) return "today " + t;
    if (day === day0 + 864e5) return "tomorrow " + t;
    if (day === day0 - 864e5) return "yesterday " + t;
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return d.getDate() + " " + months[d.getMonth()] + (d.getFullYear() !== now.getFullYear() ? " " + d.getFullYear() : "") + " " + t;
  }

  /* ------------------------------ settings ------------------------------ */
  var DEFAULTS = { brief: true, todoist: false, focusCheck: true, distract: "", remindSpeak: true, mirror: true, sync: null };
  var settings = null;
  function loadSettings() {
    if (!settings) settings = Object.assign({}, DEFAULTS, J.ls.get(SETKEY, {}) || {});
    return settings;
  }
  function saveSettings(patch) {
    settings = Object.assign(loadSettings(), patch || {});
    J.ls.set(SETKEY, settings);
    return settings;
  }

  /* ------------------------------ memory ------------------------------ */
  var memory = null;
  function loadMemory() {
    if (memory) return memory;
    var m = J.ls.get(MEMKEY, null);
    memory = m && m.version === 1 && Array.isArray(m.commitments) ? m : { version: 1, commitments: [], facts: [] };
    if (!Array.isArray(memory.facts)) memory.facts = [];
    return memory;
  }
  var mirrorTimer = null;
  function mirror() {
    try {
      if (!loadSettings().mirror || !J.vault || !J.vault.write) return;
      clearTimeout(mirrorTimer);
      mirrorTimer = setTimeout(async function () {
        try {
          var m = loadMemory();
          var out = "# Roamies memory\n\nUpdated " + new Date().toISOString() + "\n\n## Facts\n" +
            (m.facts.length ? m.facts.map(function (f) { return "- [" + f.id + "] " + f.text; }).join("\n") : "(none)") +
            "\n\n## Commitments\n" +
            (m.commitments.filter(function (c) { return c.status === "open"; }).map(function (c) {
              return "- [" + c.id + "] " + c.text + (c.due ? " — due " + fmtWhen(c.due) : "") + (c.repeat ? " — repeats " + repeatLabel(c.repeat) : "");
            }).join("\n") || "(none)") + "\n";
          await J.vault.write("Memory/Roamies.md", out);
        } catch (e) {}
      }, 500);
    } catch (e) {}
  }
  function saveMemory() {
    memory.touchedAt = Date.now();
    J.ls.set(MEMKEY, memory);
    mirror();
    return memory;
  }

  /* ------------------------------ due times ------------------------------ */
  var UNIT = { s: 1e3, sec: 1e3, secs: 1e3, second: 1e3, seconds: 1e3, m: 6e4, min: 6e4, mins: 6e4, minute: 6e4, minutes: 6e4,
    h: 36e5, hr: 36e5, hrs: 36e5, hour: 36e5, hours: 36e5, d: 864e5, day: 864e5, days: 864e5 };
  function readClock(text) {
    var t = String(text == null ? "" : text).trim().replace(/^at\s+/, "");
    if (!t) return null;
    var m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
    if (!m) return null;
    var h = parseInt(m[1], 10), mi = m[2] ? parseInt(m[2], 10) : 0;
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    if (h > 23 || mi > 59) return null;
    return [h, mi];
  }
  function atClock(base, clock, fallbackH) {
    var d = new Date(base);
    d.setHours(clock ? clock[0] : fallbackH, clock ? clock[1] : 0, 0, 0);
    return d.getTime();
  }
  function parseDue(due, now) {
    if (due == null || due === "") return null;
    now = now || Date.now();
    var s = String(due).trim().toLowerCase().replace(/\s+/g, " ");
    var rel = /^(?:in\s+)?((?:\d+(?:\.\d+)?\s*[a-z]+\s*)+)$/.exec(s);
    if (rel && /^in\s/.test(s)) {
      var ms = 0, m;
      var re = /(\d+(?:\.\d+)?)\s*([a-z]+)/g;
      while ((m = re.exec(rel[1]))) {
        if (!UNIT[m[2]]) return undefined;
        ms += parseFloat(m[1]) * UNIT[m[2]];
      }
      return ms > 0 ? now + ms : undefined;
    }
    // Natural times the model and the user actually say: "tomorrow 8am", "tonight", "monday 9am", "at 5pm".
    var nat = /^(tomorrow|today|tonight)(?:\s+(.*))?$/.exec(s);
    if (nat) {
      var c = null;
      if (nat[2]) { c = readClock(nat[2]); if (!c) return undefined; }
      var base = new Date(now);
      if (nat[1] === "tomorrow") { base.setDate(base.getDate() + 1); return atClock(base, c, 9); }
      if (nat[1] === "tonight") {
        var t0 = atClock(base, c, 20);
        if (t0 <= now) t0 = atClock(new Date(now + 864e5), c, 20);
        return t0;
      }
      if (c) { var t1 = atClock(base, c, 9); if (t1 <= now) t1 = atClock(new Date(now + 864e5), c, 9); return t1; }
      return now + 36e5;
    }
    if (s === "noon" || s === "midday") { var tn = atClock(new Date(now), [12, 0], 12); return tn > now ? tn : tn + 864e5; }
    if (s === "midnight") { var tm = atClock(new Date(now), [0, 0], 0); return tm > now ? tm : tm + 864e5; }
    if (s === "next week") return atClock(new Date(new Date(now).getTime() + 7 * 864e5), null, 9);
    if (s === "next month") { var nm = new Date(now); nm.setMonth(nm.getMonth() + 1); return atClock(nm, null, 9); }
    var wd = /^(next |this |on |every )?(sun(?:day)?|mon(?:day)?|tue(?:sday|s)?|wed(?:nesday)?|thu(?:rsday|rs)?|fri(?:day)?|sat(?:urday)?)(?:\s+(.*))?$/.exec(s);
    if (wd) {
      var want = DAY_WORDS[wd[2]], cw = null;
      if (wd[3]) { cw = readClock(wd[3]); if (!cw) return undefined; }
      var ahead = (want - new Date(now).getDay() + 7) % 7;
      if (ahead === 0) ahead = 7;
      var when = new Date(now + ahead * 864e5);
      return atClock(when, cw, 9);
    }
    var clockOnly = readClock(s);
    if (clockOnly) {
      var tc = atClock(new Date(now), clockOnly, 9);
      return tc > now ? tc : tc + 864e5;
    }
    if (/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(s)) s = s.replace(" ", "T");
    var d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + "T10:00") : new Date(s);
    return isNaN(d.getTime()) ? undefined : d.getTime();
  }

  /* ------------------------------ repeats ------------------------------ */
  var DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  var DAY_WORDS = { sun: 0, sunday: 0, sundays: 0, mon: 1, monday: 1, mondays: 1, tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
    wed: 3, wednesday: 3, wednesdays: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4, fri: 5, friday: 5, fridays: 5,
    sat: 6, saturday: 6, saturdays: 6 };
  function parseRepeat(text) {
    if (text == null) return null;
    var s = String(text).trim().toLowerCase().replace(/\s+/g, " ").replace(/^(?:repeat(?:s|ing)?|recurring)\s+/, "");
    if (s === "" || s === "none" || s === "never" || s === "no" || s === "off") return null;
    var named = { daily: "daily", "every day": "daily", "each day": "daily", weekdays: "weekdays", "every weekday": "weekdays",
      "on weekdays": "weekdays", weekly: "weekly", "every week": "weekly", monthly: "monthly", "every month": "monthly",
      yearly: "yearly", annually: "yearly", "every year": "yearly", hourly: "every 1 hour", "every hour": "every 1 hour",
      weekends: "sat,sun", "every weekend": "sat,sun", "on weekends": "sat,sun", fortnightly: "every 2 weeks" };
    if (named[s]) s = named[s];
    if (s === "daily") return { spec: s, rule: { days: 1 } };
    if (s === "weekdays") return { spec: s, rule: { days: 1, on: [1, 2, 3, 4, 5] } };
    if (s === "weekly") return { spec: s, rule: { days: 7 } };
    if (s === "monthly") return { spec: s, rule: { months: 1 } };
    if (s === "yearly") return { spec: s, rule: { months: 12 } };
    var every = /^every (\d+) ?([a-z]+)$/.exec(s);
    if (every) {
      var n = parseInt(every[1], 10), u = every[2].replace(/s$/, "");
      if (!(n >= 1 && n <= 1000)) return undefined;
      var plural = function (w) { return "every " + n + " " + w + (n === 1 ? "" : "s"); };
      if (["m", "min", "minute", "h", "hr", "hour"].indexOf(u) >= 0) {
        var unit = u.charAt(0) === "h" ? "hour" : "minute", ms = n * (unit === "hour" ? 36e5 : 6e4);
        return ms < MIN_REPEAT_MS ? undefined : { spec: plural(unit), rule: { ms: ms } };
      }
      if (["d", "day"].indexOf(u) >= 0) return { spec: n === 1 ? "daily" : plural("day"), rule: { days: n } };
      if (["w", "wk", "week"].indexOf(u) >= 0) return { spec: n === 1 ? "weekly" : plural("week"), rule: { days: 7 * n } };
      if (["mo", "month"].indexOf(u) >= 0) return { spec: n === 1 ? "monthly" : plural("month"), rule: { months: n } };
      if (["y", "yr", "year"].indexOf(u) >= 0) return { spec: n === 1 ? "yearly" : plural("year"), rule: { months: 12 * n } };
      return undefined;
    }
    var words = s.replace(/^(?:every|on|each) /, "").split(/\s*(?:,|\band\b|&|\/|\s)\s*/).filter(Boolean);
    if (words.length && words.every(function (w) { return w in DAY_WORDS; })) {
      var on = Array.from(new Set(words.map(function (w) { return DAY_WORDS[w]; }))).sort(function (a, b) { return a - b; });
      if (on.length === 7) return { spec: "daily", rule: { days: 1 } };
      if (on.join() === "1,2,3,4,5") return { spec: "weekdays", rule: { days: 1, on: on } };
      return { spec: on.map(function (d) { return DAYS[d]; }).join(","), rule: { days: 1, on: on } };
    }
    return undefined;
  }
  function stepLocal(start, rule) {
    var s = new Date(start), days = rule.days || 0, months = rule.months || 0;
    if (months) {
      var y = s.getFullYear(), m = s.getMonth() + months, last = new Date(y, m + 1, 0).getDate();
      return new Date(y, m, Math.min(s.getDate(), last), s.getHours(), s.getMinutes(), s.getSeconds()).getTime();
    }
    return new Date(s.getFullYear(), s.getMonth(), s.getDate() + days, s.getHours(), s.getMinutes(), s.getSeconds()).getTime();
  }
  function nextOccurrence(rule, start, after) {
    if (rule.ms) return start > after ? start : start + (Math.floor((after - start) / rule.ms) + 1) * rule.ms;
    if (rule.months) {
      var a = new Date(after), s = new Date(start);
      var k = Math.max(0, (a.getFullYear() - s.getFullYear()) * 12 + a.getMonth() - s.getMonth() - 1);
      k -= k % rule.months;
      for (;; k += rule.months) { var t = stepLocal(start, { months: k }); if (t > after) return t; }
    }
    var k2 = Math.max(0, Math.round((startOfDay(after) - startOfDay(start)) / 864e5) - 1);
    k2 -= k2 % rule.days;
    for (var i = 0; i < 400; i++, k2 += rule.days) {
      var tt = stepLocal(start, { days: k2 });
      if (tt > after && (!rule.on || rule.on.indexOf(new Date(tt).getDay()) >= 0)) return tt;
    }
    return null;
  }
  function repeatLabel(spec) {
    if (!spec) return "";
    if (/^[a-z]{3}(,[a-z]{3})*$/.test(spec) && spec.split(",").every(function (d) { return DAYS.indexOf(d) >= 0; })) {
      return spec.split(",").map(function (d) { return d.charAt(0).toUpperCase() + d.slice(1); }).join(", ");
    }
    return spec;
  }

  /* ------------------------------ commitments ------------------------------ */
  function openCommitments() { return loadMemory().commitments.filter(function (c) { return c.status === "open"; }); }
  function getCommitment(id) {
    var c = loadMemory().commitments.filter(function (x) { return x.id === id; })[0];
    return c ? Object.assign({}, c) : null;
  }
  function newCommitId() {
    var m = loadMemory(), taken = {};
    m.commitments.concat(m.facts).forEach(function (x) { taken[x.id] = 1; });
    for (;;) { var id = uid("c"); if (!taken[id]) return id; }
  }
  function addCommitment(text, dueMs, kind, repeat, now) {
    now = now || Date.now();
    var c = { id: newCommitId(), text: String(text).trim().slice(0, 200), due: dueMs == null ? null : dueMs,
      createdAt: now, touchedAt: now, status: "open", remindedAt: null, kind: kind === "reminder" ? "reminder" : "commitment" };
    var r = repeat ? parseRepeat(repeat) : null;
    if (r && c.due != null) {
      c.repeat = r.spec; c.repeatFrom = c.due;
      if (r.rule.on && r.rule.on.indexOf(new Date(c.due).getDay()) < 0) c.due = c.repeatFrom = nextOccurrence(r.rule, c.due, c.due);
    }
    var m = loadMemory();
    m.commitments.push(c);
    var done = m.commitments.filter(function (x) { return x.status !== "open"; });
    if (m.commitments.length > MAX_COMMITMENTS) {
      var drop = {};
      done.sort(function (a, b) { return (a.doneAt || a.createdAt) - (b.doneAt || b.createdAt); })
        .slice(0, m.commitments.length - MAX_COMMITMENTS).forEach(function (x) { drop[x.id] = 1; });
      m.commitments = m.commitments.filter(function (x) { return !drop[x.id]; });
    }
    saveMemory();
    return c;
  }
  function advance(c, now) {
    var r = parseRepeat(c.repeat);
    var next = r && nextOccurrence(r.rule, c.repeatFrom != null ? c.repeatFrom : (c.due != null ? c.due : now), Math.max(now, c.due != null ? c.due : now));
    if (next == null) return false;
    c.due = next; c.remindedAt = null; c.status = "open";
    delete c.doneAt;
    c.touchedAt = now;
    return true;
  }
  function updateCommitment(id, patch, now) {
    now = now || Date.now();
    patch = patch || {};
    var c = loadMemory().commitments.filter(function (x) { return x.id === id; })[0];
    if (!c) return null;
    c.touchedAt = now;
    if (patch.dueMs !== undefined) { c.due = patch.dueMs; c.remindedAt = null; if (c.repeat && !patch.keepSeries) c.repeatFrom = patch.dueMs; }
    if (patch.repeat !== undefined) {
      var r = patch.repeat ? parseRepeat(patch.repeat) : null;
      if (r && c.due != null) { c.repeat = r.spec; c.repeatFrom = c.due; } else { delete c.repeat; delete c.repeatFrom; }
    }
    if (c.repeat && c.due == null) { delete c.repeat; delete c.repeatFrom; }
    var advanced = false;
    if (patch.status === "done" && c.repeat && c.status === "open") advanced = advance(c, now);
    if (advanced) { c.lastDoneAt = now; c.timesDone = (c.timesDone || 0) + 1; }
    if (patch.status && !advanced) { c.status = patch.status; if (patch.status !== "open") c.doneAt = now; else delete c.doneAt; }
    saveMemory();
    return { c: Object.assign({}, c), advanced: advanced };
  }
  function missedAt(c) {
    if (!c.repeat || !c.remindedAt || c.due == null || c.kind === "reminder") return null;
    var r = parseRepeat(c.repeat);
    return r ? nextOccurrence(r.rule, c.repeatFrom != null ? c.repeatFrom : c.due, c.due) : null;
  }
  function nextDue(now) {
    var t = openCommitments().map(function (c) { return c.due && !c.remindedAt ? c.due : missedAt(c); }).filter(Boolean);
    return t.length ? Math.min.apply(null, t) : null;
  }
  // Every open item whose time has come. A repeating one moves to its next occurrence; a plain
  // reminder is done once it has fired (snoozing brings it back); a commitment stays open.
  function fireDue(now) {
    now = now || Date.now();
    var out = [];
    loadMemory().commitments.forEach(function (c) {
      if (c.status !== "open" || !c.due || c.remindedAt || c.due > now) return;
      out.push(Object.assign({}, c));
      if (c.repeat) {
        var r = parseRepeat(c.repeat);
        var next = r && nextOccurrence(r.rule, c.repeatFrom != null ? c.repeatFrom : c.due, Math.max(now, c.due));
        if (next != null) { c.due = next; c.remindedAt = null; }
        else { c.remindedAt = now; }
      } else if (c.kind === "reminder") {
        c.status = "done"; c.doneAt = now; c.remindedAt = now;
      } else {
        c.remindedAt = now;
      }
      c.touchedAt = now;
    });
    if (out.length) saveMemory();
    return out;
  }
  function listItems(now) {
    now = now || Date.now();
    var today = startOfDay(now), tomorrow = startOfDay(today + 36 * 36e5);
    var shown = loadMemory().commitments.filter(function (c) {
      return c.status === "open" || (c.status === "done" && (c.doneAt || 0) >= today);
    });
    function item(c) {
      return { id: c.id, text: c.text, due: c.due, done: c.status === "done", overdue: c.status === "open" && !!c.due && c.due < now,
        kind: c.kind || "commitment", repeat: c.repeat || null, label: c.due ? fmtWhen(c.due) : (c.repeat ? repeatLabel(c.repeat) : "") };
    }
    function order(a, b) {
      return ((b.status === "done") - (a.status === "done")) || ((a.due != null ? a.due : Infinity) - (b.due != null ? b.due : Infinity)) || a.createdAt - b.createdAt;
    }
    function isToday(c) { return c.status === "done" ? (c.due == null || c.due < tomorrow) : c.due != null && c.due < tomorrow; }
    return { today: shown.filter(isToday).sort(order).map(item), later: shown.filter(function (c) { return !isToday(c); }).sort(order).map(item) };
  }
  function clearFinished(now) {
    now = now || Date.now();
    var today = startOfDay(now), m = loadMemory(), before = m.commitments.length;
    m.commitments = m.commitments.filter(function (c) { return c.status === "open" || (c.doneAt || c.createdAt) >= today; });
    if (m.commitments.length === before) return 0;
    saveMemory();
    return before - m.commitments.length;
  }
  function commitmentsText(now) {
    var items = listItems(now);
    function line(x) {
      return "- " + x.id + ": " + x.text + (x.done ? " [done]" : "") + (x.overdue ? " [overdue]" : "") +
        (x.due ? " — " + x.label : "") + (x.repeat ? " — repeats " + repeatLabel(x.repeat) : "") + (x.kind === "reminder" ? " (reminder)" : "");
    }
    var all = items.today.concat(items.later);
    return all.length ? all.map(line).join("\n") : "";
  }

  /* ------------------------------ facts ------------------------------ */
  function addFact(text) {
    var t = String(text || "").trim().slice(0, 500);
    if (!t) return null;
    var m = loadMemory();
    var same = m.facts.filter(function (f) { return f.text.toLowerCase() === t.toLowerCase(); })[0];
    if (same) return same;
    var f = { id: uid("f"), text: t, createdAt: Date.now(), touchedAt: Date.now() };
    m.facts.push(f);
    if (m.facts.length > 400) m.facts = m.facts.slice(-400);
    saveMemory();
    return f;
  }
  function forgetFact(id) {
    var m = loadMemory();
    var i = m.facts.map(function (f) { return f.id; }).indexOf(String(id));
    if (i < 0) return null;
    var f = m.facts.splice(i, 1)[0];
    saveMemory();
    return f;
  }
  function factsText() { return loadMemory().facts.map(function (f) { return "- " + f.id + ": " + f.text; }).join("\n"); }
  function allFacts() { return loadMemory().facts.slice(); }
  function allCommitments() { return loadMemory().commitments.slice(); }
  function importRecords(commitments, facts, now) {
    now = now || Date.now();
    var m = loadMemory(), added = 0;
    (facts || []).forEach(function (f) {
      if (!f || !f.text) return;
      var hit = m.facts.filter(function (x) { return x.text.toLowerCase() === String(f.text).toLowerCase(); })[0];
      if (hit) { if ((f.touchedAt || 0) > (hit.touchedAt || 0)) { hit.text = f.text; hit.touchedAt = f.touchedAt; } return; }
      m.facts.push({ id: f.id || uid("f"), text: String(f.text).slice(0, 500), createdAt: f.createdAt || now, touchedAt: f.touchedAt || now });
      added++;
    });
    (commitments || []).forEach(function (c) {
      if (!c || !c.text) return;
      var hit = m.commitments.filter(function (x) { return x.id === c.id; })[0];
      if (hit) {
        if ((c.touchedAt || 0) > (hit.touchedAt || 0)) Object.assign(hit, c);
        return;
      }
      m.commitments.push(Object.assign({ id: c.id || newCommitId(), status: "open", createdAt: c.createdAt || now }, c));
      added++;
    });
    if (added) saveMemory();
    return added;
  }

  /* ------------------------------ jobs ------------------------------ */
  var jobs = null;
  function loadJobs() {
    if (jobs) return jobs;
    var j = J.ls.get(JOBKEY, null);
    jobs = j && j.version === 1 && Array.isArray(j.jobs) ? j : { version: 1, jobs: [] };
    return jobs;
  }
  function saveJobs() { loadJobs().touchedAt = Date.now(); J.ls.set(JOBKEY, jobs); }
  function nextJobId() {
    var taken = {};
    loadJobs().jobs.forEach(function (j) { taken[j.id] = 1; });
    for (;;) { var id = uid("j"); if (!taken[id]) return id; }
  }
  function dueOf(due, now) {
    var ms = typeof due === "number" ? due : parseDue(due, now);
    if (ms === undefined) throw new Error('Couldn\'t read the time "' + due + '". Use "in 10m", YYYY-MM-DDTHH:mm or YYYY-MM-DD.');
    if (ms == null) throw new Error("A job needs due: the first time it should run.");
    return ms;
  }
  function repeatOf(repeat) {
    if (repeat == null || repeat === "") return null;
    var r = parseRepeat(repeat);
    if (r === undefined) throw new Error('Couldn\'t read the repeat "' + repeat + '". Use daily, weekdays, weekly, monthly, "every 2 hours" (5 minutes or more) or days like "mon,wed,fri".');
    return r;
  }
  function firstOn(r, due) { return r && r.rule.on && r.rule.on.indexOf(new Date(due).getDay()) < 0 ? nextOccurrence(r.rule, due, due) : due; }
  function addJob(args, now) {
    now = now || Date.now();
    args = args || {};
    var title = String(args.title || "").trim().slice(0, 60), brief = String(args.brief || "").trim();
    if (!title) throw new Error("A job needs a title: 2 to 5 words.");
    if (!brief) throw new Error("The brief is empty: say everything the agent needs each time it runs; it sees none of this conversation.");
    if (brief.length > 8000) throw new Error("Keep the brief under 8,000 characters.");
    if (["maker", "researcher", "organizer"].indexOf(args.type) < 0 && args.type != null) throw new Error("type must be maker, researcher or organizer.");
    if (args.returns != null && ["files", "answer"].indexOf(args.returns) < 0) throw new Error("returns must be files or answer.");
    if (loadJobs().jobs.length >= MAX_JOBS) throw new Error("There are already " + MAX_JOBS + " scheduled jobs, the most there can be. Remove one first.");
    var r = repeatOf(args.repeat), at = firstOn(r, dueOf(args.due, now));
    var j = { id: nextJobId(), title: title, brief: brief, type: args.type || "researcher", returns: args.returns || null,
      subagent: args.subagent ? String(args.subagent).slice(0, 40) : null, due: at, repeat: r ? r.spec : null, repeatFrom: r ? at : null,
      paused: false, createdAt: now, lastRunAt: null, lastAgentId: null, lastError: null, runs: 0 };
    loadJobs().jobs.push(j);
    saveJobs();
    return Object.assign({}, j);
  }
  function updateJob(id, patch, now) {
    now = now || Date.now();
    patch = patch || {};
    var j = loadJobs().jobs.filter(function (x) { return x.id === String(id); })[0];
    if (!j) return null;
    if (patch.title !== undefined && String(patch.title).trim()) j.title = String(patch.title).trim().slice(0, 60);
    if (patch.brief !== undefined && String(patch.brief).trim()) j.brief = String(patch.brief).trim().slice(0, 8000);
    if (patch.due !== undefined) { j.due = dueOf(patch.due, now); if (j.repeat) j.repeatFrom = j.due; }
    if (patch.repeat !== undefined) {
      var r = patch.repeat === "none" ? null : repeatOf(patch.repeat);
      if (r && j.due == null) j.due = now;
      j.repeat = r ? r.spec : null; j.repeatFrom = r ? j.due : null;
      if (r) j.due = j.repeatFrom = firstOn(r, j.due);
    }
    if (patch.paused !== undefined) {
      j.paused = !!patch.paused;
      if (!j.paused && j.repeat && j.due != null && j.due <= now) j.due = nextOccurrence(parseRepeat(j.repeat).rule, j.repeatFrom != null ? j.repeatFrom : j.due, now);
    }
    saveJobs();
    return Object.assign({}, j);
  }
  function removeJob(id) {
    var all = loadJobs().jobs, i = all.map(function (j) { return j.id; }).indexOf(String(id));
    if (i < 0) return null;
    var j = all.splice(i, 1)[0];
    saveJobs();
    return Object.assign({}, j);
  }
  function getJob(id) {
    var j = loadJobs().jobs.filter(function (x) { return x.id === String(id); })[0];
    return j ? Object.assign({}, j) : null;
  }
  function listJobs() {
    return loadJobs().jobs.map(function (j) { return Object.assign({}, j); }).sort(function (a, b) {
      return ((a.paused || a.due == null) - (b.paused || b.due == null)) || ((a.due != null ? a.due : Infinity) - (b.due != null ? b.due : Infinity)) || a.createdAt - b.createdAt;
    });
  }
  function nextJobDue() {
    var t = loadJobs().jobs.filter(function (j) { return !j.paused && j.due != null; }).map(function (j) { return j.due; });
    return t.length ? Math.min.apply(null, t) : null;
  }
  function takeDueJobs(now) {
    now = now || Date.now();
    var due = loadJobs().jobs.filter(function (j) { return !j.paused && j.due != null && j.due <= now; });
    if (!due.length) return [];
    var fired = due.map(function (j) { return Object.assign({}, j); });
    due.forEach(function (j) {
      var r = j.repeat ? parseRepeat(j.repeat) : null;
      j.due = r ? nextOccurrence(r.rule, j.repeatFrom != null ? j.repeatFrom : j.due, now) : null;
    });
    saveJobs();
    return fired;
  }
  function markRun(id, info, now) {
    now = now || Date.now();
    info = info || {};
    var j = loadJobs().jobs.filter(function (x) { return x.id === String(id); })[0];
    if (!j) return null;
    j.lastRunAt = now; j.runs = (j.runs || 0) + 1;
    if (info.agentId) j.lastAgentId = info.agentId;
    j.lastError = info.error ? String(info.error).slice(0, 200) : null;
    saveJobs();
    return Object.assign({}, j);
  }
  function jobsText() {
    var list = listJobs();
    return list.map(function (j) {
      return "- " + j.id + ": " + j.title + " (" + j.type + (j.subagent ? ", " + j.subagent : "") + ")" +
        (j.paused ? " [paused]" : j.due != null ? " next " + fmtWhen(j.due) : " [ran; no next time]") +
        (j.repeat ? " [repeats " + repeatLabel(j.repeat) + "]" : "") +
        (j.lastRunAt ? ", last ran " + fmtWhen(j.lastRunAt) + (j.lastAgentId ? " as agent " + j.lastAgentId : "") + (j.lastError ? " but didn't start: " + j.lastError : "") : "");
    }).join("\n");
  }
  function jobBrief(j) {
    return "This is a scheduled job Sudarshan set up (\"" + j.title + "\"" + (j.repeat ? ", runs " + repeatLabel(j.repeat) : "") +
      "). Nobody is waiting at the screen: do the work, then report.\n\n" + j.brief;
  }

  /* ------------------------------ agents ------------------------------ */
  var agents = null;
  function loadAgents() {
    if (agents) return agents;
    var a = J.ls.get(AGKEY, null);
    agents = a && a.version === 1 && Array.isArray(a.agents) ? a : { version: 1, agents: [] };
    return agents;
  }
  function saveAgents() {
    var now = Date.now();
    agents.agents = agents.agents.filter(function (a) {
      return a.state === "working" || a.state === "waiting" || !a.ended || now - a.ended < 7 * 864e5;
    }).slice(-40);
    J.ls.set(AGKEY, agents);
  }
  function agentFolder(title, taken) {
    var d = new Date(), t = String(title || "").replace(/[/\\:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").trim();
    if (t.length > 50) t = t.slice(0, 50);
    var base = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + (t || "Agent");
    var used = {};
    (taken || []).forEach(function (n) { used[String(n).toLowerCase()] = 1; });
    if (!used[base.toLowerCase()]) return base;
    for (var i = 2; ; i++) if (!used[(base + " " + i).toLowerCase()]) return base + " " + i;
  }
  function createAgent(args, parent) {
    args = args || {};
    var list = loadAgents().agents;
    var folder = agentFolder(args.title, list.map(function (a) { return a.folder; }));
    var a = { id: uid("a"), title: String(args.title || "Agent").slice(0, 60), type: ["maker", "researcher", "organizer"].indexOf(args.type) >= 0 ? args.type : "researcher",
      brief: String(args.brief || "").slice(0, 8000), returns: args.returns === "files" ? "files" : (args.returns === "answer" ? "answer" : (args.type === "maker" ? "files" : "answer")),
      subagent: args.subagent ? String(args.subagent).slice(0, 40) : null, state: "working", started: Date.now(), ended: null,
      folder: folder, told: true, parent: parent || null, queue: [], result: null, reason: null, ask: null };
    list.push(a);
    saveAgents();
    return Object.assign({}, a);
  }
  function getAgent(id) {
    var a = loadAgents().agents.filter(function (x) { return x.id === String(id); })[0];
    return a ? a : null;
  }
  function updateAgent(id, patch) {
    var a = getAgent(id);
    if (!a) return null;
    Object.assign(a, patch || {});
    if (a.state === "done" || a.state === "failed" || a.state === "stopped") { if (!a.ended) a.ended = Date.now(); }
    saveAgents();
    return a;
  }
  function listAgents() { return loadAgents().agents.slice().sort(function (a, b) { return (b.started || 0) - (a.started || 0); }); }
  function newsAgents() {
    return listAgents().filter(function (a) { return a.told === false && (a.state === "done" || a.state === "failed" || (a.state === "waiting" && a.ask)); })
      .sort(function (a, b) { return (b.ended || b.started || 0) - (a.ended || a.started || 0); });
  }
  function markTold(ids) {
    var set = {};
    (ids || []).forEach(function (id) { set[id] = 1; });
    loadAgents().agents.forEach(function (a) { if (set[a.id]) a.told = true; });
    saveAgents();
  }
  function agentsText() {
    var list = listAgents().filter(function (a) { return a.state === "working" || a.state === "waiting" || (a.ended && Date.now() - a.ended < 864e5); }).slice(0, 12);
    if (!list.length) return "";
    return list.map(function (a) {
      var head = "- " + a.id + " \"" + a.title + "\" (" + a.type + "): ";
      if (a.state === "working") return head + "working";
      if (a.state === "waiting") return head + "waiting for Sudarshan's yes: \"" + ((a.ask && a.ask.question) || "") + "\"";
      var at = a.ended ? " at " + fmtWhen(a.ended) : "";
      if (a.state === "done") {
        var r = a.result || {}, files = (r.files || []).slice(0, 6).join(", ");
        return head + "done" + at + ": " + (r.outcome || "") + (files ? " Files: " + files + "." : "") + (r.needs_you ? " Needs Sudarshan: " + r.needs_you : "");
      }
      if (a.state === "failed") return head + "couldn't finish" + at + ": " + (a.reason || "unknown");
      return head + "stopped" + at + (a.reason ? " (" + a.reason + ")" : "");
    }).join("\n");
  }

  /* ------------------------------ focus ------------------------------ */
  var DEFAULT_DISTRACTIONS = ["youtube.com", "YouTube", "reddit.com", "x.com", "twitter.com", "tiktok.com", "instagram.com",
    "facebook.com", "netflix.com", "Netflix", "twitch.tv", "Twitch", "Steam", "Epic Games", "Roblox", "Minecraft", "League of Legends",
    "Fortnite", "Valorant", "Counter-Strike", "Battle.net", "disneyplus.com", "primevideo.com", "9gag.com"];
  function parseDistractions(text) {
    var items = String(text == null ? "" : text).split(/[,;\n]/).map(function (s) {
      return s.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "");
    }).filter(function (s) { return s.length >= 2 && s.length <= 60; });
    var seen = {};
    return items.filter(function (s) { if (seen[s.toLowerCase()]) return false; seen[s.toLowerCase()] = 1; return true; }).slice(0, 60);
  }
  function hostOf(url) {
    try { return new URL(/^[a-z]+:/i.test(url) ? url : "https://" + url).hostname.replace(/^www\./, "").toLowerCase(); }
    catch (e) { return ""; }
  }
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function distraction(front, list) {
    if (!front || !front.app || /^stonicx$/i.test(front.app)) return null;
    list = list && list.length ? list : DEFAULT_DISTRACTIONS;
    var host = front.url ? hostOf(front.url) : "";
    var app = String(front.app).toLowerCase(), title = String(front.title || "");
    for (var i = 0; i < list.length; i++) {
      var entry = list[i], e = entry.toLowerCase();
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e)) {
        if (host && (host === e || host.slice(-(e.length + 1)) === "." + e)) return entry;
        if (!host && new RegExp("(^|[^a-z0-9])" + escRe(e) + "($|[^a-z0-9])", "i").test(title)) return entry;
      } else if (app.indexOf(e) >= 0) return entry;
      else if (!host && new RegExp("(^|[^\\p{L}\\p{N}])" + escRe(e) + "($|[^\\p{L}\\p{N}])", "iu").test(title)) return entry;
    }
    return null;
  }
  var CHECK_MS = 60e3, DRIFT_CHECKS = 2, NUDGE_GAP_MS = 3 * 6e4;
  function startBlock(minutes, task, now) {
    now = now || Date.now();
    var m = Math.round(Math.min(MAX_CHECKIN, Math.max(MIN_CHECKIN, Number(minutes) || 25)));
    return { startedAt: now, until: now + m * 6e4, minutes: m, task: String(task || "").trim().slice(0, 120), streak: 0, drifts: 0, nudgedAt: 0, on: null };
  }
  function checkFocus(block, front, list, now) {
    now = now || Date.now();
    if (now >= block.until) return { end: true };
    var hit = distraction(front, list);
    if (!hit) { block.streak = 0; block.on = null; return {}; }
    if (block.on !== hit) block.drifts++;
    block.on = hit;
    block.streak++;
    if (block.streak >= DRIFT_CHECKS && now - block.nudgedAt >= NUDGE_GAP_MS) { block.nudgedAt = now; return { nudge: hit }; }
    return {};
  }
  function loadFocus() {
    var b = J.ls.get(FOCUSKEY, null);
    if (!b || !b.until || b.until <= Date.now()) return null;
    return b;
  }
  function saveFocus(b) { if (b) J.ls.set(FOCUSKEY, b); else J.ls.set(FOCUSKEY, null); }
  function clearFocus() { J.ls.set(FOCUSKEY, null); }

  /* ------------------------------ snooze / briefing ------------------------------ */
  var SNOOZE_WINDOW_MS = 30 * 6e4;
  function snoozeUntil(until, due, now) {
    now = now || Date.now();
    var s = String(until == null ? "" : until).trim().toLowerCase(), t;
    if (s === "tomorrow" || s === "tomorrow same time" || s === "same time tomorrow") {
      var base = new Date(due != null ? due : now), d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(due != null ? base.getHours() : 9, due != null ? base.getMinutes() : 0, 0, 0);
      t = d.getTime();
    } else if (s === "tonight") {
      var d2 = new Date(now); d2.setHours(20, 0, 0, 0);
      if (d2.getTime() <= now) d2.setDate(d2.getDate() + 1);
      t = d2.getTime();
    } else {
      var rel = /^\d+(\.\d+)?\s*[a-z]+/.test(s) ? "in " + s : s;
      t = parseDue(rel, now);
    }
    return t != null && t > now ? t : undefined;
  }
  function snoozeTarget(id, fired, now) {
    if (id) return id;
    now = now || Date.now();
    var recent = (fired || []).filter(function (f) { return now - f.at <= SNOOZE_WINDOW_MS; }).sort(function (a, b) { return b.at - a.at; });
    return recent[0] ? recent[0].id : null;
  }
  function briefDay(ms) {
    var d = new Date((ms || Date.now()) - DAY_STARTS * 36e5);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  J.rstore = {
    MIN_REPEAT_MS: MIN_REPEAT_MS, MAX_JOBS: MAX_JOBS, DAY_STARTS: DAY_STARTS, CHECK_MS: CHECK_MS,
    NUDGE_GAP_MS: NUDGE_GAP_MS, DRIFT_CHECKS: DRIFT_CHECKS, DEFAULT_DISTRACTIONS: DEFAULT_DISTRACTIONS,
    settings: loadSettings, saveSettings: saveSettings,
    parseDue: parseDue, parseRepeat: parseRepeat, nextOccurrence: nextOccurrence, repeatLabel: repeatLabel,
    startOfDay: startOfDay, fmtWhen: fmtWhen, briefDay: briefDay,
    openCommitments: openCommitments, getCommitment: getCommitment, addCommitment: addCommitment,
    updateCommitment: updateCommitment, listItems: listItems, clearFinished: clearFinished, fireDue: fireDue,
    commitmentsText: commitmentsText, nextDue: nextDue, allCommitments: allCommitments,
    addFact: addFact, forgetFact: forgetFact, factsText: factsText, allFacts: allFacts, importRecords: importRecords,
    addJob: addJob, updateJob: updateJob, removeJob: removeJob, getJob: getJob, listJobs: listJobs,
    nextJobDue: nextJobDue, takeDueJobs: takeDueJobs, markRun: markRun, jobsText: jobsText, jobBrief: jobBrief,
    createAgent: createAgent, getAgent: getAgent, updateAgent: updateAgent, listAgents: listAgents,
    newsAgents: newsAgents, markTold: markTold, agentsText: agentsText,
    parseDistractions: parseDistractions, distraction: distraction, startBlock: startBlock, checkFocus: checkFocus,
    loadFocus: loadFocus, saveFocus: saveFocus, clearFocus: clearFocus,
    snoozeUntil: snoozeUntil, snoozeTarget: snoozeTarget,
  };
})();
