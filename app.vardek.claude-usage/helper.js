// Runs outside the widget, in macOS's own JavaScript, after core.js (see permissions.helper).
// Prints numbers and model ids only: no titles, prompts, folders or account ids. Writes nothing.
ObjC.import("Foundation");

function run() {
  const home = typeof TEST_HOME === "string" ? TEST_HOME : $.NSHomeDirectory().js;
  const desktop = home + "/Library/Application Support/Claude";
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
  const text = (p) => { const s = $.NSString.stringWithContentsOfFileEncodingError(p, 4, null); return s.isNil() ? "" : s.js; };
  const json = (p) => { try { return JSON.parse(text(p)) || {}; } catch (e) { return {}; } };
  // grep keeps only the replies. Reading whole transcripts here took 2.3 GB of memory instead of 0.2.
  // grep's status 1 is "no match". Anything higher throws, and a file that is still there then went uncounted.
  let unread = false;
  const replies = (p) => {
    try { return app.doShellScript("/usr/bin/grep -aF '\"type\":\"assistant\"' " + quote(p) + "; [ $? -le 1 ]", { alteringLineEndings: false }); }
    catch (e) { if ($.NSFileManager.defaultManager.fileExistsAtPath(p)) unread = true; return ""; }
  };

  const now = Date.now(), today = Core.dayStart(now), [monthStart, monthEnd] = Core.monthOf(Core.dayKey(today));
  const since = Math.min(+monthStart, +Core.addDays(today, -29));
  const files = [], fm = $.NSFileManager.defaultManager;
  for (const root of [home + "/.claude/projects", desktop + "/local-agent-mode-sessions"]) {
    // A root that is not there is no data; one that cannot be listed is missing data.
    if (fm.fileExistsAtPath(root) && !fm.isReadableFileAtPath(root)) unread = true;
    const list = fm.enumeratorAtPath(root);
    if (list.isNil()) continue;
    for (let name = list.nextObject; !name.isNil(); name = list.nextObject) {
      const about = list.fileAttributes;
      // The enumerator passes over a folder it cannot list without saying so.
      if (about.objectForKey("NSFileType").js === "NSFileTypeDirectory") {
        if (!fm.isReadableFileAtPath(root + "/" + name.js)) unread = true;
        continue;
      }
      if (!name.js.endsWith(".jsonl")) continue;
      const ms = (key) => about.objectForKey(key).timeIntervalSince1970 * 1000;
      if (ms("NSFileModificationDate") < since) continue;
      const path = root + "/" + name.js;
      files.push({ path, birth: ms("NSFileCreationDate"), recs: Core.parseTranscript(replies(path)) });
    }
  }

  const data = Core.collect(files), value = (a, b) => Core.summarize(data, a, b).cost;
  const month = Core.summarize(data, monthStart, monthEnd);
  const tomorrow = Core.addDays(today, 1), weekStart = Core.addDays(today, -6);
  const week = Core.summarize(data, weekStart, tomorrow), grid = Core.summarize(data, new Date(since), tomorrow).grid;
  const hoursOf = (ago) => grid.get(Core.dayKey(Core.addDays(today, -ago))) || Array(24).fill(0);
  const add = (list) => list.reduce((a, b) => a + b, 0);
  const useOf = (s) => [s.cost, s.tokens, s.replies, s.chats.length];
  const who = (name) => add(Object.values(month.flow[name] || {}));
  // Counts and dollars only. A tip also holds the chat's title, which must not leave here.
  const tips = Core.tips(month), tipsOf = (kind) => tips.filter((t) => t.kind === kind);
  const waste = (kind) => [tipsOf(kind).length, add(tipsOf(kind).map((t) => t.save))];
  // Claude Desktop's own readings are rare and have no reset times. Claude Code's status line has both,
  // if the user lets claude-limits.sh save them. Inside one window use only grows, so the higher one is newer.
  let limits = Core.limitsOf(text(desktop + "/plan-usage-history.json"), json(desktop + "/config.json").lastActiveOrgUuid || "", now);
  const captured = json(home + "/Library/Caches/claude-limits.json");
  for (const [key, field, name, length] of [["fh", "five_hour", "5-hour limit", 5 / 24], ["sd", "seven_day", "Weekly, all models", 7]]) {
    const w = captured[field];
    if (!w || ![w.percent, w.at, w.resets].every(Number.isFinite) || w.at > now + 6e4) continue;
    let row = limits && limits.windows.find((x) => x.key === key);
    if (w.resets <= now) {   // that window is over, and so is any reading from it
      if (row && row.at < w.resets) row.percent = null;
      continue;
    }
    limits = limits || { at: 0, windows: [] };
    if (!row) limits.windows.push(row = { key, name, at: 0, percent: null });
    const percent = Math.max(0, Math.min(100, Math.round(w.percent))), sameWindow = row.at > w.resets - length * Core.DAY;
    if (row.percent === null || !sameWindow || percent > row.percent) Object.assign(row, { at: w.at, percent });
    row.resets = w.resets;
    limits.at = Math.max(limits.at, row.at);
  }
  const order = ["fh", "sd", "so", "sn", "cw"];
  if (limits) limits.windows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return JSON.stringify({
    made: now,
    today: value(today, Core.addDays(today, 1)),
    week: Array.from({ length: 7 }, (_, i) => value(Core.addDays(today, i - 6), Core.addDays(today, i - 5))),
    month: month.cost,
    limits,
    // The week too: early in a month its seven days reach into the last one.
    unpriced: Object.keys(month.unpriced).length + Object.keys(week.unpriced).length > 0,
    unread,
    // The rest is for the full screen. All of it covers this month, apart from `days` and `hours`.
    use: { today: useOf(Core.summarize(data, today, tomorrow)), week: useOf(week), month: useOf(month) },
    days: Array.from({ length: 30 }, (_, i) => add(hoursOf(29 - i))),
    hours: Array.from({ length: 7 }, (_, i) => hoursOf(6 - i)),
    models: Object.entries(month.models).map(([id, m]) => [id, m.cost, m.tokens]).sort((a, b) => b[1] - a[1]),
    tokens: month.kinds,
    who: { main: who("main"), agents: who("agents"), advisor: who("advisor") },
    cowork: add(month.chats.filter((c) => data.cowork.has(c.sid)).map((c) => c.cost)),
    waste: { model: waste("model"), rewrite: waste("rewrite"), agents: waste("agents") },
    long: tipsOf("long").length,
  });
}
