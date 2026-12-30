import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isReservedId, isSecretKey, isWidgetId, proxyOrigin, validateWidget } from "../validate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const rules = JSON.parse(fs.readFileSync(path.join(here, "widget-rules.json"), "utf8"));
const expand = (c) => (c.repeat !== undefined ? c.repeat.repeat(c.count) : c.value);

// ---- the cases shared with the Swift tests (Tests/Fixtures/widget-rules.json in vardek-app) ----

test("identifier cases match the shared fixture", () => {
  assert.ok(rules.identifier.length > 0);
  for (const c of rules.identifier) {
    const fn = c.kind === "widgetID" ? isWidgetId : isSecretKey;
    assert.equal(fn(expand(c)), c.valid, `${c.kind} ${JSON.stringify(expand(c))}`);
  }
});

test("reserved-prefix cases match the shared fixture", () => {
  for (const c of rules.reserved) assert.equal(isReservedId(c.value), c.reserved, c.value);
});

test("proxy permission cases match the shared fixture", () => {
  for (const c of rules.proxy) assert.equal(proxyOrigin(c.value) !== null, c.valid, c.value);
});

// ---- whole-folder checks ----

const GOOD = {
  id: "com.example.demo", name: "Demo", version: "1.0.0", entry: "index.html",
  sizes: [{ cols: 2, rows: 1 }], canvas: { width: 640, height: 320 },
};

function widget(manifest, files = { "index.html": "<!doctype html><p>hi</p>" }, name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vw-"));
  const dir = path.join(root, name ?? (manifest && manifest.id) ?? "x");
  fs.mkdirSync(dir);
  if (manifest !== null) fs.writeFileSync(path.join(dir, "manifest.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
const errs = (dir) => validateWidget(dir).errors.join("\n");
const warns = (dir) => validateWidget(dir).warnings.join("\n");

test("a minimal widget is clean", () => {
  const r = validateWidget(widget(GOOD));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test("manifest problems are errors", () => {
  assert.match(errs(widget(null, { "index.html": "x" }, "x")), /manifest\.json is missing/);
  assert.match(errs(widget("{nope", { "index.html": "x" }, "x")), /not valid JSON/);
  assert.match(errs(widget("[]", { "index.html": "x" }, "x")), /must be a JSON object/);
  assert.match(errs(widget({ ...GOOD, id: ".hidden" }, undefined, ".hidden")), /id must be/);
  assert.match(errs(widget({ ...GOOD, id: "a\n" }, undefined, "a")), /id must be/);
  assert.match(errs(widget(GOOD, undefined, "other.name")), /must equal the manifest id/);
  assert.match(errs(widget({ ...GOOD, id: "Com.Vardek.mine" })), /reserved/);
  assert.match(errs(widget({ ...GOOD, name: "" })), /name is required/);
  assert.match(errs(widget({ ...GOOD, version: undefined })), /version is required/);
  assert.match(errs(widget({ ...GOOD, sizes: [] })), /sizes must list/);
  assert.match(errs(widget({ ...GOOD, sizes: [{ cols: 9, rows: 1 }] })), /cols 1-8/);
  assert.match(errs(widget({ ...GOOD, sizes: [{ cols: 1, rows: 3 }] })), /rows 1-2/);
  assert.match(errs(widget({ ...GOOD, canvas: { width: 0, height: 5 } })), /canvas/);
  assert.match(errs(widget({ ...GOOD, refreshInterval: 0 })), /refreshInterval/);
  assert.match(errs(widget({ ...GOOD, compat: "other" })), /compat/);
});

test("manifest bounds match the daemon", () => {
  assert.match(errs(widget({ ...GOOD, subscriptions: ["media"] })), /not a known channel/);
  assert.match(errs(widget({ ...GOOD, subscriptions: ["sensors", "sensors"] })), /more than once/);
  assert.deepEqual(validateWidget(widget({ ...GOOD, subscriptions: ["sensors", "config"] })).errors, []);
  assert.match(errs(widget({ ...GOOD, sizes: Array(65).fill({ cols: 1, rows: 1 }) })), /at most 64/);
  assert.deepEqual(validateWidget(widget({ ...GOOD, sizes: Array(64).fill({ cols: 1, rows: 1 }) })).errors, []);
  assert.match(errs(widget({ ...GOOD, refreshInterval: 86401 })), /1-86400/);
  assert.deepEqual(validateWidget(widget({ ...GOOD, refreshInterval: 86400 })).errors, []);
  assert.match(errs(widget({ ...GOOD, canvas: { width: 16385, height: 5 } })), /1-16384/);
  assert.match(errs(widget({ ...GOOD, canvas: { width: 5, height: 16385 } })), /1-16384/);
  assert.deepEqual(validateWidget(widget({ ...GOOD, canvas: { width: 16384, height: 16384 } })).errors, []);
});

test("entry must be a relative html file that exists", () => {
  assert.match(errs(widget({ ...GOOD, entry: "../x.html" })), /relative path/);
  assert.match(errs(widget({ ...GOOD, entry: "/etc/x.html" })), /relative path/);
  assert.match(errs(widget({ ...GOOD, entry: "a?b.html" })), /relative path/);
  assert.match(errs(widget({ ...GOOD, entry: "index.js" }, { "index.js": "1" })), /HTML document/);
  assert.match(errs(widget({ ...GOOD, entry: "gone.html" })), /does not exist/);
});

test("permissions are checked with the app's rules", () => {
  assert.match(errs(widget({ ...GOOD, permissions: { proxy: ["http://api.example.com/**"] } })), /https origin/);
  assert.match(errs(widget({ ...GOOD, permissions: { proxy: ["https://exa mple.com"] } })), /https origin/);
  assert.match(errs(widget({ ...GOOD, permissions: { secrets: ["bad-key"] } })), /A-Z a-z 0-9 _/);
  const keys = (n) => Array.from({ length: n }, (_, i) => `K${i}`);
  assert.match(errs(widget({ ...GOOD, permissions: { secrets: keys(65) } })), /at most 64/);
  assert.doesNotMatch(errs(widget({ ...GOOD, permissions: { secrets: keys(64) } })), /at most 64/);
  const ok = validateWidget(widget({ ...GOOD, permissions: { proxy: ["https://api.example.com/**"], secrets: ["MY_KEY"] } },
    { "index.html": "<p>error: offline</p><script>fetch('https://api.example.com/x', {headers:{k:'{{secret:MY_KEY}}'}})</script>" }));
  assert.deepEqual(ok.errors, []);
});

test("settingsSchema fields are checked", () => {
  const bad = (schema) => errs(widget({ ...GOOD, settingsSchema: schema }));
  assert.match(bad({ a: { type: "wat" } }), /must be one of/);
  assert.match(bad({ a: { type: "boolean", default: "yes", label: "A" } }), /true or false/);
  assert.match(bad({ a: { type: "enum", values: ["x"], default: "y", label: "A" } }), /not one of its values/);
  assert.match(bad({ a: { type: "enum", label: "A" } }), /values must list/);
  assert.match(bad({ a: { type: "color", default: "red", label: "A" } }), /#rrggbb/);
  assert.match(bad({ "bad-key": { type: "secret", label: "K" } }), /secret field's name/);
  assert.match(warns(widget({ ...GOOD, settingsSchema: { KEY: { type: "secret", label: "K" } } })), /not in permissions\.secrets/);
});

test("the sandbox rules: external module scripts are errors, inline ones are fine", () => {
  assert.match(errs(widget(GOOD, { "index.html": '<script type="module" src="app.js"></script>' })), /type="module" src/);
  assert.deepEqual(validateWidget(widget(GOOD, { "index.html": '<script type="module">const a = 1;</script>' })).errors, []);
});

test("runtime hazards are warnings", () => {
  assert.match(warns(widget(GOOD, { "index.html": "<script>localStorage.x = 1</script>" })), /no persistence/);
  assert.match(warns(widget(GOOD, { "index.html": "<script>eval('1')</script>" })), /CSP blocks/);
  assert.match(warns(widget({ ...GOOD, bogus: 1 })), /unknown manifest field/);
  assert.match(warns(widget(GOOD, { "index.html": "x", "helper.js": "export const a = 1;\n" })), /ES module syntax/);
});

// Vardek 1.0.27 plays .mp3 files from the widget's own folder after a tap, and nothing else.
test("sound: a playable mp3 is clean, everything that will not play is a warning", () => {
  const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0xc4, 0, 0, 0, 0]);
  const page = "<script>document.body.addEventListener('click', () => new Audio('ding.mp3').play())</script>";
  assert.deepEqual(validateWidget(widget(GOOD, { "index.html": page, "ding.mp3": mp3, "sounds/tag.mp3": Buffer.from("ID3\u0003") })).warnings, []);

  assert.match(warns(widget(GOOD, { "index.html": page, "my ding.mp3": mp3 })), /my ding\.mp3: will not play.*letters, digits/);
  assert.match(warns(widget(GOOD, { "index.html": page, "ding.mp3": "#EXTM3U\n" })), /ding\.mp3: will not play.*does not start like an MP3/);
  assert.match(warns(widget(GOOD, { "index.html": page, "ding.mp3": "" })), /ding\.mp3: will not play/);
  const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`s${i}.mp3`, mp3]));
  assert.match(warns(widget(GOOD, { "index.html": page, ...many })), /more than 32 \.mp3 files; none will play/);
  assert.match(warns(widget(GOOD, { "index.html": page, "ding.wav": "RIFF" })), /ding\.wav: only \.mp3 sounds play/);
  assert.match(warns(widget(GOOD, { "index.html": "<video src='clip.mp4'></video>", "clip.mp4": "x" })), /<video>.*only \.mp3 sounds/);
  assert.match(warns(widget(GOOD, { "index.html": "<audio autoplay src='ding.mp3'></audio>", "ding.mp3": mp3 })), /autoplay.*after the user taps/);
  assert.match(warns(widget({ ...GOOD, permissions: { proxy: ["https://cdn.example.com/**"], secrets: [] } },
    { "index.html": "<script>new Audio('https://cdn.example.com/a.mp3')</script>" })), /audio from the internet/);
});

test("hosts the markup loads from must be in permissions.proxy", () => {
  const m = { ...GOOD, permissions: { proxy: ["https://api.example.com/**", "https://*.cdn.example.net/**"] } };
  const page = (body) => widget(m, { "index.html": `<p>error</p>${body}` });
  assert.match(warns(page('<img src="https://img.example.org/a.png">')), /img\.example\.org/);
  assert.equal(warns(page('<img src="https://api.example.com/a.png">')), "");
  assert.equal(warns(page('<img src="https://x.cdn.example.net/a.png">')), "");
  assert.equal(warns(page('<a href="https://elsewhere.example.org">link</a>')), "", "plain links are not loads");
  assert.match(warns(widget({ ...GOOD, permissions: { proxy: ["https://api.example.com/**"] } }, { "index.html": "<p>hi</p>" })), /no error\/offline state/);
});

test("links, hard links and stray files are caught", () => {
  const dir = widget(GOOD, { "index.html": "x", ".DS_Store": "junk" });
  fs.symlinkSync("/etc/hosts", path.join(dir, "link.txt"));
  fs.linkSync(path.join(dir, "index.html"), path.join(dir, "twin.html"));
  const r = validateWidget(dir);
  assert.match(r.errors.join("\n"), /link\.txt: symbolic links/);
  assert.match(r.errors.join("\n"), /hard links/);
  assert.match(r.warnings.join("\n"), /\.DS_Store/);
  assert.match(errs(path.join(dir, "missing")), /no such folder/);
});

test("CLI exit status: errors fail, warnings fail only with --strict", () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(here, "..", "validate.mjs"), ...args], { encoding: "utf8" });
  const good = widget(GOOD);
  const warnOnly = widget(GOOD, { "index.html": "<script>localStorage.x=1</script>" });
  const bad = widget({ ...GOOD, sizes: [] });
  assert.equal(run(good).status, 0);
  assert.equal(run(warnOnly).status, 0);
  assert.equal(run("--strict", warnOnly).status, 1);
  assert.equal(run(bad).status, 1);
  assert.equal(run().status, 2);
});

test("a helper follows the app's rules and passes --strict only when reviewed", () => {
  const files = { "index.html": "x", "a.js": "1" };
  const w = (helper) => widget({ ...GOOD, permissions: { proxy: [], secrets: [], helper } }, files);
  assert.equal(errs(w({ scripts: ["a.js"], every: 300 })), "");
  assert.match(warns(w({ scripts: ["a.js"], every: 300 })), /outside the sandbox; this repository accepts it only after a review/);
  const reviewed = { ...GOOD, id: "app.vardek.claude-usage", permissions: { helper: { scripts: ["a.js"], every: 300 } } };
  assert.equal(warns(widget(reviewed, files)), "");
  assert.match(errs(widget({ ...reviewed, permissions: { helper: { scripts: ["b.js"], every: 300 } } }, files)), /helper\.scripts/);
  for (const scripts of [[], ["b.js"], ["./a.js"], ["index.html"], ["a.js", "a.js"], "a.js", undefined]) {
    assert.match(errs(w({ scripts, every: 300 })), /helper\.scripts/, JSON.stringify(scripts));
  }
  for (const every of [59, 86401, 300.5, "300", undefined]) assert.match(errs(w({ scripts: ["a.js"], every })), /helper\.every/);
  for (const every of [60, 86400]) assert.equal(errs(w({ scripts: ["a.js"], every })), "");
  const nine = Array.from({ length: 9 }, (_, i) => `s${i}.js`);
  const many = { "index.html": "x", ...Object.fromEntries(nine.map((s) => [s, "1"])) };
  const scripted = (scripts) => errs(widget({ ...GOOD, permissions: { helper: { scripts, every: 300 } } }, many));
  assert.equal(scripted(nine.slice(0, 8)), "");
  assert.match(scripted(nine), /helper\.scripts/);
});

test("a widget with a helper needs a short, plain name", () => {
  const files = { "index.html": "x", "a.js": "1" };
  const named = (name) => errs(widget({ ...GOOD, name, permissions: { helper: { scripts: ["a.js"], every: 300 } } }, files));
  const rule = /a widget with permissions\.helper needs a name of at most 64 characters without control characters or double quotes/;
  for (const name of ["x".repeat(65), "a" + "\u0301".repeat(64), "a\nb", "a\u202Eb", "a\u2028b", "a\u2029b", "a\u0085b", 'a"b', "a\u201Cb", "a\u201Db"]) {
    assert.match(named(name), rule, JSON.stringify(name));
  }
  assert.equal(named("x".repeat(64)), "");
  assert.equal(named("\u{1F600}".repeat(64)), "");   // code points, not UTF-16 units
  assert.equal(errs(widget({ ...GOOD, name: "x".repeat(65) })), "");
});
