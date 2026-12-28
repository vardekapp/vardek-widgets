import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const WIDGET = path.dirname(fileURLToPath(import.meta.url));
const { view: show, dollars } = createRequire(import.meta.url)("./view.js");
const MAX = { plan: "Max, $100 a month" };
const view = (result, now, settings = MAX) => show(result, now, settings);

const NOW = new Date(2026, 11, 28, 14, 0).getTime();   // a Monday, local time
const MIN = 60e3, HOUR = 60 * MIN;
const data = (over) => ({ made: NOW - MIN, today: 12.4, week: [0, 3.1, 8.2, 0, 5.5, 9.9, 12.4], month: 168.2,
  unpriced: false,
  limits: { at: NOW - HOUR, windows: [{ key: "fh", name: "5-hour limit", at: NOW - HOUR, percent: 34 },
    { key: "sd", name: "Weekly, all models", at: NOW - HOUR, percent: 61 },
    { key: "so", name: "Weekly, Opus", at: NOW - HOUR, percent: 5 }] }, ...over });
const ok = (over) => ({ state: "ok", at: NOW, reason: null, data: data(over) });

test("states without numbers say what to do", () => {
  assert.match(view(null, NOW).message, /Reading/);
  assert.match(view({ state: "waiting", data: null }, NOW).message, /Reading/);
  assert.match(view({ state: "off", data: null }, NOW).message, /Needs Mac access/);
  assert.match(view({ state: "failed", data: null, reason: "exit" }, NOW).message, /try again/);
});

test("a plan fee leads with the ratio and API value wording", () => {
  const v = view(ok(), NOW);
  assert.deepEqual([v.title, v.ratio, v.today, v.week], ["Claude API value", "1.7×", { label: "today", value: "$12.40" }, "$39.10"]);
  assert.deepEqual([v.month, v.monthName], ["$168.20", "December"]);
  assert.equal(v.price, "$100");
  assert.deepEqual([v.warnings, v.note], [[], "At API prices, not your bill"]);
});

test("no plan fee: no ratio, no comparison, spend wording", () => {
  const v = view(ok(), NOW, {});
  assert.deepEqual([v.title, v.ratio, v.price], ["Claude spend", null, null]);
});

test("the plan chosen in Settings sets the price", () => {
  const { plan } = JSON.parse(fs.readFileSync(path.join(WIDGET, "manifest.json"), "utf8")).settingsSchema;
  const fee = (settings) => show(ok(), NOW, settings).price;
  assert.equal(plan.default, plan.values[0]);
  assert.deepEqual(plan.values.map((p) => fee({ plan: p, price: 45.5 })), [null, "$20", "$16.67", "$100", "$200",
    "$25", "$20", "$125", "$100", "$45.50", null]);
  assert.equal(fee(undefined), null);
  assert.equal(show(ok(), NOW, { plan: plan.values[3] }).ratio, "1.7×");
});

test("another price that is missing or not a price asks for one and shows no ratio", () => {
  for (const price of [undefined, null, "", 0, -5, 1e6, "abc"]) {
    const v = view(ok(), NOW, { plan: "Other price", price });
    assert.deepEqual([v.ratio, v.price, v.title], [null, null, "Claude API value"], String(price));
    assert.deepEqual(v.warnings, ["Set your plan's price in Settings"]);
  }
});

test("without any plan price the note says where to set it, unless there is no plan", () => {
  assert.match(view(ok(), NOW, {}).note, /Set your plan in Settings > Widgets/);
  const v = view(ok(), NOW, { plan: "No plan, I pay API prices" });
  assert.deepEqual([v.title, v.note, v.warnings], ["Claude spend", "At API prices", []]);
});

test("bars name the days and scale to the highest", () => {
  const { bars } = view(ok(), NOW);
  assert.deepEqual(bars.map((b) => b.day), ["Tu", "We", "Th", "Fr", "Sa", "Su", "Mo"]);
  assert.equal(bars[6].height, 100);
  assert.equal(bars[0].height, 0);
  assert.deepEqual(view(ok({ week: [0, 0, 0, 0, 0, 0, 0], today: 0 }), NOW).bars.map((b) => b.height), [0, 0, 0, 0, 0, 0, 0]);
});

test("limits: two windows, a warning from 80 and high from 95, dropped when null, old ones never shown", () => {
  assert.deepEqual(view(ok(), NOW).limits.rows.map((r) => [r.percent, r.level]), [[34, ""], [61, ""]]);
  assert.equal(view(ok({ limits: null }), NOW).limits, null);
  const at = NOW - 6 * HOUR;   // the helper said 34%, but that window has passed since
  const old = view(ok({ limits: { at, windows: [{ key: "fh", name: "5-hour limit", at, percent: 34 },
    { key: "sd", name: "Weekly, all models", at, percent: 80 }] } }), NOW).limits.rows;
  assert.deepEqual(old.map((r) => [r.percent, r.level]), [[null, ""], [80, "warn"]]);
  const levels = [79, 94, 95, 100].map((percent) => view(ok({ limits: { at: NOW, windows: [{ key: "fh", name: "x", at: NOW, percent }] } }), NOW).limits.rows[0].level);
  assert.deepEqual(levels, ["", "warn", "high", "high"]);
});

test("the user's own thresholds replace 80 and 95, and ones that make no sense do not", () => {
  const level = (percent, settings) => view(ok({ limits: { at: NOW, windows: [{ key: "fh", name: "x", at: NOW, percent }] } }), NOW, settings).limits.rows[0].level;
  assert.deepEqual([49, 50, 69, 70].map((p) => level(p, { warn: 50, warnHigh: 70 })), ["", "warn", "warn", "high"]);
  for (const bad of [0, -5, 101, "", null, "abc"]) assert.deepEqual([79, 80, 95].map((p) => level(p, { warn: bad, warnHigh: bad })), ["", "warn", "high"], String(bad));
  const schema = JSON.parse(fs.readFileSync(path.join(WIDGET, "manifest.json"), "utf8")).settingsSchema;
  assert.deepEqual([schema.warn.default, schema.warnHigh.default], [80, 95]);
});

test("a known reset time is shown, and ends the reading when it passes", () => {
  const row = (resets, now = NOW) => view(ok({ limits: { at: NOW, windows: [{ key: "fh", name: "x", at: NOW, percent: 34, resets }] } }), now).limits.rows[0];
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  assert.equal(row(NOW + HOUR).resets, "resets " + clock(NOW + HOUR));
  assert.equal(row(NOW + 48 * HOUR).resets, "resets Wed " + clock(NOW + 48 * HOUR));
  assert.equal(row(undefined).resets, "");
  assert.deepEqual([row(NOW + MIN, NOW + MIN).percent, row(NOW + MIN, NOW + MIN).resets], [null, ""]);
});

test("the chart adds the month up and marks when the plan's price was passed", () => {
  const days = Array(30).fill(6);
  const chart = (over, settings) => view(ok(more({ days, month: 168, ...over })), NOW, settings).chart;
  const c = chart();
  assert.equal(c.passed, "December 17");   // 16 days are $96, 17 are $102
  assert.deepEqual([c.under.length, c.over.length, c.plan.text], [18, 13, "Plan $100"]);
  assert.deepEqual(c.under[17], c.over[0]);
  assert.ok(Math.abs(c.over[0][1] - c.plan.y) < 1e-9);
  assert.ok(c.over[12][0] < 100 && c.over[12][0] > 90);   // day 28 of 31: the rest of the month stays empty
  assert.deepEqual([chart({}, { plan: "Ultra, $200 a month" }).passed, chart({}, { plan: "Ultra, $200 a month" }).over, chart({}, {}).plan], [null, [], null]);
  // On the 31st, 30 days do not reach the 1st. What is left of the month's total is the 1st's.
  const made = new Date(2026, 11, 31, 12).getTime();
  const last = view(ok(more({ days, month: 190, made })), made, { plan: "Other price", price: 5 }).chart;
  assert.equal(last.passed, "December 1");
  assert.doesNotMatch(JSON.stringify([c, last, chart({ month: 0, days: Array(30).fill(0) }, {})]), /null,null|NaN/);
});

test("the limits read time is the oldest reading shown with a percentage", () => {
  const older = NOW - 3 * HOUR, newer = NOW - HOUR, gone = NOW - 6 * HOUR;
  const read = (fhAt, sdAt) => view(ok({ limits: { at: newer, windows: [{ key: "fh", name: "5-hour limit", at: fhAt, percent: 34 },
    { key: "sd", name: "Weekly, all models", at: sdAt, percent: 61 }] } }), NOW).limits.read;
  const at = (t) => "Limits: all Claude use, read " + new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  assert.equal(read(newer, older), at(older));
  assert.equal(read(gone, newer), at(newer));   // a row with no percentage does not count
  const none = view(ok({ limits: { at: newer, windows: [{ key: "fh", name: "5-hour limit", at: gone, percent: 34 }] } }), NOW);
  assert.equal(none.limits.read, at(newer));
});

test("old, failed, unpriced and unread data say so", () => {
  const warnings = (result) => view(result, NOW).warnings;
  assert.deepEqual(warnings(ok({ made: NOW - 15 * MIN })), []);
  assert.match(warnings(ok({ made: NOW - 16 * MIN }))[0], /^Updated \d/);
  assert.match(warnings({ ...ok(), state: "failed" })[0], /^Updated/);
  assert.deepEqual(warnings(ok({ unpriced: true })), ["Total is too low: a model has no price yet"]);
  assert.deepEqual(warnings(ok({ unread: true })), ["Total is too low: a chat file couldn't be read"]);
});

test("one warning does not hide another", () => {
  const w = view(ok({ unpriced: true, unread: true, made: NOW - 16 * MIN }), NOW).warnings;
  assert.equal(w.length, 3);
  assert.match(w[0], /no price/);
  assert.match(w[1], /couldn't be read/);
  assert.match(w[2], /^Updated \d/);
});

test("after midnight, yesterday's number is not called today", () => {
  const made = new Date(2026, 11, 27, 23, 58).getTime(), now = new Date(2026, 11, 28, 0, 1).getTime();
  const v = view({ ...ok({ made }) }, now);
  assert.equal(v.today.label, "Sunday");
  assert.equal(v.bars[6].day, "Su");
  assert.match(v.warnings[0], /^Updated Sun /);
});

// ---- the full screen, 8×2 ----

const hours = Array.from({ length: 7 }, () => Array(24).fill(0));
hours[4][14] = 5.5;   // Saturday
hours[6][9] = 1.375;
const more = (over) => ({
  use: { today: [12.4, 15e6, 120, 3], week: [39.1, 1.2e9, 900, 14], month: [168.2, 5.25e9, 4100, 61] },
  days: Array.from({ length: 30 }, (_, i) => i), hours,
  models: [["claude-opus-5-6", 100, 3e9], ["claude-sonnet-5-6", 40, 1e9], ["claude-fable-5-2", 20, 1e8], ["claude-haiku-5-5", 5, 9e8], ["a", 2, 1], ["b", 1.2, 1]],
  tokens: { input: 1e6, output: 2e6, read: 4e6, write: 3e6 },
  who: { main: 126.15, agents: 42.05, advisor: 0 }, cowork: 0,
  waste: { model: [3, 4.5], rewrite: [2, 1.25], agents: [0, 0] }, long: 1, ...over });
const full = (over, settings) => view(ok(more(over)), NOW, settings).full;

test("full screen: use, tokens and models, with the rest as Other", () => {
  const f = full();
  assert.deepEqual(f.use, [["Today", "$12.40", "15.0M", "120", "3"], ["7 days", "$39.10", "1.20B", "900", "14"], ["Month", "$168.20", "5.25B", "4,100", "61"]]);
  assert.deepEqual(f.tokens, [["Read again", "4.0M"], ["Stored", "3.0M"], ["Answers", "2.0M"], ["New text", "1.0M"]]);
  assert.deepEqual(f.models, [["Opus 5.6", "$100.00"], ["Sonnet 5.6", "$40.00"], ["Fable 5.2", "$20.00"], ["Haiku 5.5", "$5.00"], ["Other", "$3.20"]]);
});

test("full screen: who did the work, leaving out what was not used", () => {
  assert.deepEqual([full().who, full().where], [[["Main chat", "$126.15", "75%"], ["Sub-agents", "$42.05", "25%"]], []]);
  const f = full({ who: { main: 100, agents: 0, advisor: 68.2 }, cowork: 68.2 });
  assert.deepEqual(f.who, [["Main chat", "$100.00", "59%"], ["Advisor", "$68.20", "41%"]]);
  assert.deepEqual(f.where, [["Claude Code", "$100.00", "59%"], ["Cowork", "$68.20", "41%"]]);
  assert.deepEqual(full({ cowork: 168.2 - 1e-9 }).where, [["Cowork", "$168.20", "100%"]]);   // rounding leftovers are not a row
  assert.equal(f.month, "December");
});

test("full screen: 30 days, each week dated, and the busiest hour", () => {
  const { days, hours: grid, busiest } = full();
  assert.equal(days.length, 30);
  assert.deepEqual([days[29].height, days[29].last, days[0].height], [100, true, 0]);
  assert.deepEqual(days.flatMap((d, i) => (d.day ? [[i, d.day]] : [])), [[1, "30"], [8, "7"], [15, "14"], [22, "21"], [29, "28"]]);
  assert.deepEqual(grid.map((r) => r.day), ["Tu", "We", "Th", "Fr", "Sa", "Su", "Mo"]);
  assert.deepEqual([grid[4].cells[14], grid[6].cells[9], grid[0].cells[0]], [1, 0.5, 0]);   // strength by square root
  assert.equal(busiest, "Busiest: Saturday 14:00 to 15:00, $5.50");
});

test("full screen: likely waste adds up, and is never more than was used", () => {
  const { waste } = full();
  assert.deepEqual([waste.title, waste.total], ["Avoidable usage", "$5.75"]);
  assert.deepEqual(waste.rows, [["Small jobs, costly model", "3", "$4.50"], ["Long chats stored again", "2", "$1.25"], ["Chats over 250K tokens", "1", ""]]);
  assert.equal(full({ waste: { model: [1, 500], rewrite: [0, 0], agents: [0, 0] } }).waste.total, "$168.20");
  assert.equal(full({}, { plan: "No plan, I pay API prices" }).waste.title, "Likely waste");
});

test("full screen: nothing used gives zeros, not NaN", () => {
  const f = full({ use: { today: [0, 0, 0, 0], week: [0, 0, 0, 0], month: [0, 0, 0, 0] }, days: Array(30).fill(0), hours: Array.from({ length: 7 }, () => Array(24).fill(0)),
    models: [], tokens: { input: 0, output: 0, read: 0, write: 0 }, who: { main: 0, agents: 0, advisor: 0 }, waste: { model: [0, 0], rewrite: [0, 0], agents: [0, 0] }, long: 0 });
  assert.doesNotMatch(JSON.stringify(f), /NaN|null/);
  assert.deepEqual([f.models, f.who, f.where, f.waste.rows, f.busiest], [[], [], [], [], ""]);
});

test("full screen: every limit is listed there, and only two elsewhere", () => {
  const v = view(ok(more()), NOW);
  assert.deepEqual(v.full.limits.rows.map((r) => r.name), ["5-hour limit", "Weekly, all models", "Weekly, Opus"]);
  assert.equal(v.limits.rows.length, 2);
});

test("dollars drop the cents from 1,000", () => {
  assert.deepEqual([0, 12.4, 999.99, 999.999, 1234.5].map(dollars), ["$0.00", "$12.40", "$999.99", "$1,000", "$1,235"]);
});

// ---- the helper, run for real on made-up files ----

const onMac = { skip: process.platform !== "darwin" && "needs osascript" };

function runHelper(home) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(WIDGET, "manifest.json"), "utf8")).permissions.helper;
  const program = ["const TEST_HOME = " + JSON.stringify(home) + ";",
    ...scripts.map((s) => fs.readFileSync(path.join(WIDGET, s), "utf8"))].join("\n");
  const r = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-"], { input: program, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test("the helper counts Claude Code and Cowork and prints nothing private", onMac, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  const now = new Date().toISOString(), desktop = "Library/Application Support/Claude/";
  const reply = (id, model) => JSON.stringify({ type: "assistant", timestamp: now, sessionId: "SECRET-" + id, cwd: "/SECRET-FOLDER",
    message: { id, model, usage: { input_tokens: 1e6, output_tokens: 0 } } });
  const prompt = JSON.stringify({ type: "user", timestamp: now, sessionId: "s", message: { content: "SECRET-PROMPT" } });
  put(".claude/projects/it's a $(dir)/a.jsonl", prompt + "\n" + reply("m1", "claude-opus-5-6") + "\n");
  put(desktop + "local-agent-mode-sessions/x/local_SECRET-TASK/b.jsonl", reply("m2", "claude-sonnet-5-6") + "\n" + reply("m3", "claude-unknown-9") + "\n");
  put(desktop + "config.json", '{"lastActiveOrgUuid":"SECRET-ORG"}');
  put(desktop + "plan-usage-history.json", JSON.stringify({ version: 2, samples: [{ t: Date.now() - 60000, org: "SECRET-ORG", u: { fh: 34, sd: 84 } }] }));
  const out = runHelper(home), d = JSON.parse(out);
  assert.doesNotMatch(out, /SECRET/);
  assert.deepEqual([d.today, d.week[6], d.month, d.unpriced, d.unread], [6, 6, 6, true, false]);
  assert.deepEqual(d.limits.windows.map((w) => w.percent), [34, 84]);
  assert.deepEqual([d.use.today, d.use.month], [[6, 3e6, 3, 2], [6, 3e6, 3, 2]]);   // one chat, one Cowork task
  assert.deepEqual([d.days.length, d.days[29], d.hours.length, d.hours[6][new Date(now).getHours()]], [30, 6, 7, 6]);
  assert.deepEqual(d.models, [["claude-opus-5-6", 4, 1e6], ["claude-sonnet-5-6", 2, 1e6], ["claude-unknown-9", 0, 1e6]]);
  assert.deepEqual([d.tokens, d.who], [{ input: 3e6, output: 0, read: 0, write: 0 }, { main: 6, agents: 0, advisor: 0 }]);
  assert.deepEqual([d.cowork, d.long], [2, 2]);
  assert.deepEqual(d.waste, { model: [1, 2], rewrite: [0, 0], agents: [0, 0] });   // Opus at $4 against Sonnet at $2
  assert.equal(view({ state: "ok", data: d }, Date.now(), { plan: "Other price", price: 3 }).ratio, "2.0×");
});

test("the helper gives zeros when there are no files", onMac, () => {
  const d = JSON.parse(runHelper("/nonexistent"));
  assert.deepEqual([d.today, d.month, d.limits, d.unpriced, d.unread], [0, 0, null, false, false]);
});

test("the helper says when a transcript can't be read, and counts the rest", onMac, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const dir = path.join(home, ".claude/projects/p"), locked = path.join(dir, "SECRET-locked.jsonl");
  t.after(() => { fs.chmodSync(locked, 0o600); fs.rmSync(home, { recursive: true }); });
  fs.mkdirSync(dir, { recursive: true });
  const reply = (id) => JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), sessionId: id,
    message: { id, model: "claude-opus-5-6", usage: { input_tokens: 1e6, output_tokens: 0 } } }) + "\n";
  fs.writeFileSync(path.join(dir, "a.jsonl"), reply("m1"));
  fs.writeFileSync(locked, reply("m2"));
  fs.chmodSync(locked, 0);
  const out = runHelper(home), d = JSON.parse(out);
  assert.deepEqual([d.today, d.unread], [4, true]);
  assert.doesNotMatch(out, /SECRET/);
});

test("the helper says when a folder can't be listed", onMac, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const root = path.join(home, ".claude/projects"), locked = path.join(root, "SECRET-locked");
  t.after(() => { fs.chmodSync(root, 0o700); fs.chmodSync(locked, 0o700); fs.rmSync(home, { recursive: true }); });
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(root, "a.jsonl"), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), sessionId: "a",
    message: { id: "m1", model: "claude-opus-5-6", usage: { input_tokens: 1e6, output_tokens: 0 } } }) + "\n");
  fs.chmodSync(locked, 0);
  const out = runHelper(home), d = JSON.parse(out);
  assert.deepEqual([d.today, d.unread], [4, true], "unreadable subfolder");
  assert.doesNotMatch(out, /SECRET/);
  fs.chmodSync(locked, 0o700);
  fs.chmodSync(root, 0);
  const none = JSON.parse(runHelper(home));
  assert.deepEqual([none.today, none.unread], [0, true], "unreadable root");
});

// ---- plan limits from Claude Code's status line ----

const CAPTURE = path.join(WIDGET, "claude-limits.sh");
const needsJq = { skip: (process.platform !== "darwin" || !fs.existsSync("/usr/bin/jq")) && "needs osascript and /usr/bin/jq" };
const tempHome = (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  t.after(() => fs.rmSync(home, { recursive: true }));
  fs.mkdirSync(path.join(home, "Library/Caches"), { recursive: true });
  return home;
};
const saved = (home) => path.join(home, "Library/Caches/claude-limits.json");
const capture = (home, input) => {
  const r = spawnSync("/bin/bash", [CAPTURE], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  return fs.existsSync(saved(home)) ? JSON.parse(fs.readFileSync(saved(home), "utf8")) : null;
};
const soon = Math.floor(Date.now() / 1000) + 3600, nextWeek = soon + 5 * 86400;
const status = (id, five, seven) => ({ session_id: id, cwd: "/SECRET", rate_limits: {
  ...(five && { five_hour: { used_percentage: five, resets_at: soon } }), ...(seven && { seven_day: { used_percentage: seven, resets_at: nextWeek } }) } });

test("the status line capture saves limits only, and never breaks the status line", needsJq, (t) => {
  const home = tempHome(t);
  for (const nothing of ["", "not json", "[]", { session_id: "a" }, { session_id: "a", rate_limits: {} }, { rate_limits: { five_hour: { used_percentage: "x", resets_at: soon } }, session_id: "a" }]) {
    assert.ok(!Object.keys(capture(home, nothing) || {}).length, JSON.stringify(nothing));
  }
  const d = capture(home, status("SECRET-ID", 23.5, 41.2));
  assert.deepEqual([d.five_hour.percent, d.five_hour.resets, d.seven_day.percent], [23.5, soon * 1000, 41.2]);
  assert.doesNotMatch(JSON.stringify(d), /SECRET/);
  assert.equal(fs.statSync(saved(home)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(saved(home))), ["claude-limits.json"]);   // no temporary files left
  for (const broken of ["broken", '{"five_hour":5}', "{} {}", "[]", '{"five_hour":{"percent":"9","resets":9e15,"at":1}}']) {
    fs.writeFileSync(saved(home), broken);
    assert.equal(capture(home, status("a", 30)).five_hour.percent, 30, broken);
  }
  fs.rmSync(saved(home));
  fs.mkdirSync(saved(home));
  spawnSync("/bin/bash", [CAPTURE], { input: JSON.stringify(status("a", 30)), env: { HOME: home } });
  assert.deepEqual([fs.readdirSync(saved(home)), fs.readdirSync(path.dirname(saved(home))).length], [[], 1]);
});

test("an idle session with old values never replaces a newer reading", needsJq, (t) => {
  const home = tempHome(t);
  const put = (five_hour) => fs.writeFileSync(saved(home), JSON.stringify({ five_hour }));
  const after = (five, seven) => { const w = capture(home, status("x", five, seven)).five_hour; return [w.percent, w.at === 1000]; };
  put({ percent: 60, resets: soon * 1000, at: 1000 });
  assert.deepEqual(after(10), [60, true]);    // the idle one, drawn for the first time
  assert.deepEqual(after(60), [60, true]);
  assert.deepEqual(after(undefined, 20), [60, true]);   // a window that is absent keeps what is known
  assert.deepEqual(after(61), [61, false]);
  put({ percent: 60, resets: (soon + 3600) * 1000, at: 1000 });
  assert.deepEqual(after(90), [60, true]);    // from the window before this one
  put({ percent: 60, resets: (soon - 1800) * 1000, at: 1000 });
  assert.deepEqual(after(2), [2, false]);     // a new window starts low
  put({ percent: 60, resets: 2000, at: 1000 });
  assert.deepEqual(after(2), [2, false]);
});

test("the helper takes the newer reading of each limit and adds the reset times", needsJq, (t) => {
  const home = tempHome(t), now = Date.now(), dir = path.join(home, "Library/Application Support/Claude");
  const limits = () => { const l = JSON.parse(runHelper(home)).limits; return l && l.windows.map((w) => [w.key, w.percent, w.resets || 0]); };
  const write = (a) => fs.writeFileSync(saved(home), JSON.stringify(a));
  const w = (percent, at, resets) => ({ percent, at, resets });
  const note = (t, u) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "plan-usage-history.json"), JSON.stringify({ version: 2, samples: [{ t, org: "o", u }] })); };
  write({ five_hour: w(33.6, now - 5 * MIN, soon * 1000), seven_day: w(70, now - 9 * MIN, nextWeek * 1000) });
  assert.deepEqual(limits(), [["fh", 34, soon * 1000], ["sd", 70, nextWeek * 1000]]);   // Claude Desktop has noted nothing
  note(now - 20 * MIN, { fh: 1, sd: 80, so: 5 });
  assert.deepEqual(limits(), [["fh", 34, soon * 1000], ["sd", 80, nextWeek * 1000], ["so", 5, 0]]);   // the higher one is newer
  note(now - 4.5 * HOUR, { fh: 90 });   // before this window began, and without a weekly reading
  assert.deepEqual(limits(), [["fh", 34, soon * 1000], ["sd", 70, nextWeek * 1000]]);
  note(now - 20 * MIN, { sd: 80 });
  assert.deepEqual(limits().map((x) => x[0]), ["fh", "sd"]);
  note(now - 20 * MIN, { fh: 1, sd: 80 });
  for (const bad of [{ seven_day: "x" }, { five_hour: w(50, now + HOUR, now + 2 * HOUR), seven_day: w("9", now, nextWeek * 1000) }, null]) {
    write(bad);
    assert.deepEqual(limits(), [["fh", 1, 0], ["sd", 80, 0]]);   // malformed, or from the future
  }
});

test("a reset that has passed also ends Claude Desktop's reading from before it", needsJq, (t) => {
  const home = tempHome(t), now = Date.now(), dir = path.join(home, "Library/Application Support/Claude");
  const limits = () => { const l = JSON.parse(runHelper(home)).limits; return l && l.windows.map((w) => [w.key, w.percent, w.resets || 0]); };
  const note = (t) => fs.writeFileSync(path.join(dir, "plan-usage-history.json"), JSON.stringify({ version: 2, samples: [{ t, org: "o", u: { fh: 90, sd: 80 } }] }));
  const over = (resets) => ({ percent: 95, at: now - 3 * HOUR, resets });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(saved(home), JSON.stringify({ five_hour: over(now - HOUR), seven_day: over(now - HOUR) }));
  assert.equal(limits(), null);                                    // nothing else is known
  note(now - 2 * HOUR);
  assert.deepEqual(limits(), [["fh", null, 0], ["sd", null, 0]]);  // read before the reset
  note(now - 30 * MIN);
  assert.deepEqual(limits(), [["fh", 90, 0], ["sd", 80, 0]]);      // read after it
});
