"use strict";
// Reads Claude transcripts, prices them and adds them up. No page or file access here:
// the helper, the page and the tests all use this one file.
const Core = (() => {
  const VERSION = "1.1";
  // Dollars per million tokens: [input, output, cache read]. Cache writes are 1.25x input (5 min) and 2x (1 hour).
  // Anthropic list prices, checked 2026-12-27. Add a line here when a new model comes out.
  const PRICES = {
    "claude-fable-5-2": [8, 40, 0.2], "claude-mythos-5-2": [8, 40, 0.2],
    "claude-fable-5-1": [10, 50, 0.25], "claude-mythos-5-1": [10, 50, 0.25],
    "claude-fable-5": [10, 50, 1], "claude-mythos-5": [10, 50, 1],
    "claude-opus-5-6": [4, 20, 0.2], "claude-opus-5-5": [4, 20, 0.2], "claude-opus-5": [5, 25, 0.5],
    "claude-opus-4-8": [5, 25, 0.5], "claude-opus-4-7": [5, 25, 0.5], "claude-opus-4-6": [5, 25, 0.5], "claude-opus-4-5": [5, 25, 0.5],
    "claude-sonnet-5-6": [2, 10, 0.1], "claude-sonnet-5-5": [2, 10, 0.1], "claude-sonnet-5": [2, 10, 0.2],
    "claude-sonnet-4-6": [3, 15, 0.3], "claude-sonnet-4-5": [3, 15, 0.3],
    "claude-haiku-5-5": [0.1, 0.5, 0.01], "claude-haiku-4-5": [1, 5, 0.1],
  };
  const CHEAP = "claude-sonnet-5-6", SEARCH = 0.01, DAY = 864e5;

  const modelId = (m) => String(m || "").toLowerCase().replace(/\[.*?\]/g, "").replace(/-\d{8}$/, "").trim();
  function modelName(m) {
    const [family, ...v] = modelId(m).replace(/^claude-/, "").split("-");
    return family ? family[0].toUpperCase() + family.slice(1) + (v.length ? " " + v.join(".") : "") : "Unknown";
  }

  // u = [input, output, cache read, cache write 1h, cache write 5m, web searches].
  // Returns dollars per kind of token, or null when the model has no known price.
  function costParts(model, u, speed, size) {
    const id = modelId(model), p = PRICES[id];
    if (!p) return null;
    let k = speed === "fast" ? 2 : 1;
    if (id === "claude-haiku-5-5" && (size || u[0] + u[2] + u[3] + u[4]) > 1e5) k *= 5;
    k /= 1e6;
    return { input: u[0] * p[0] * k + (u[5] || 0) * SEARCH, output: u[1] * p[1] * k, read: u[2] * p[2] * k, write: (u[3] * 2 + u[4] * 1.25) * p[0] * k };
  }
  const sum = (o) => (o ? o.input + o.output + o.read + o.write : 0);
  const cost = (model, u, speed, size) => sum(costParts(model, u, speed, size));

  // Self-contained on purpose: its source text also runs inside macOS's own JavaScript (see scriptFor).
  // Records: ["a", id, ts, sid, side, model, speed, u, size] a reply; ["v", id, ts, sid, model, u] an advisor call;
  // ["p", ts, sid, text] a typed prompt; ["t", sid, title, rank]; ["d", sid, folder]; ["k", ts, skill].
  function parseTranscript(text) {
    const out = [], dirs = {}, n = (x) => Number(x) || 0;
    const usage = (u) => {
      const c = u.cache_creation || {}, all = n(u.cache_creation_input_tokens);
      const split = c.ephemeral_1h_input_tokens != null || c.ephemeral_5m_input_tokens != null;
      const w5 = n(c.ephemeral_5m_input_tokens), w1 = split ? n(c.ephemeral_1h_input_tokens) : 0;
      return [n(u.input_tokens), n(u.output_tokens), n(u.cache_read_input_tokens), w1, split ? w5 : all, n((u.server_tool_use || {}).web_search_requests)];
    };
    const context = (u) => u[0] + u[2] + u[3] + u[4];
    const typed = (content) => {
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
      if (blocks.some((b) => b && b.type === "tool_result")) return "";
      for (const b of blocks) {
        if (!b || b.type !== "text") continue;
        const raw = String(b.text || ""), cmd = raw.match(/<command-name>\s*([^<]+?)\s*<\/command-name>/);
        if (cmd) return (cmd[1] + " " + ((raw.match(/<command-args>([^<]*)</) || [])[1] || "")).trim();
        const t = raw.replace(/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/\s+/g, " ").trim();
        if (t && !/^(\[Request interrupted|Caveat:|Base directory for this skill|This session is being continued)/.test(t)) return t;
      }
      return "";
    };
    let at = 0;
    while (at < text.length) {
      let end = text.indexOf("\n", at); if (end < 0) end = text.length;
      const line = text.slice(at, end); at = end + 1;
      if (line.length < 20 || !(line.includes('"assistant"') || line.includes('"user"') || line.includes('-title"'))) continue;
      let o; try { o = JSON.parse(line); } catch (e) { continue; }
      const sid = o.sessionId || o.session_id || "", ts = Date.parse(o.timestamp || o._audit_timestamp || ""), m = o.message;
      if (o.type === "custom-title" && o.customTitle) { out.push(["t", sid, String(o.customTitle).slice(0, 160), 2]); continue; }
      if (o.type === "ai-title" && o.aiTitle) { out.push(["t", sid, String(o.aiTitle).slice(0, 160), 1]); continue; }
      if (!m || !ts) continue;
      if (o.cwd && !dirs[sid] && !o.isSidechain) { dirs[sid] = 1; out.push(["d", sid, o.cwd]); }
      if (o.type === "assistant") {
        for (const b of Array.isArray(m.content) ? m.content : []) if (b && b.type === "tool_use" && b.name === "Skill" && b.input && b.input.skill) out.push(["k", ts, String(b.input.skill)]);
        if (!m.usage || m.model === "<synthetic>") continue;
        const u = usage(m.usage), id = m.id || o.requestId || o.uuid || "", steps = Array.isArray(m.usage.iterations) ? m.usage.iterations : [];
        let size = 0;
        steps.forEach((s, i) => {
          if (!s) return; const su = usage(s);
          // An advisor is a second model with its own bill; the main numbers leave it out.
          if (s.type === "advisor_message") out.push(["v", id + ":" + i, ts, sid, s.model || "", su]); else size = Math.max(size, context(su));
        });
        out.push(["a", id, ts, sid, o.isSidechain ? 1 : 0, m.model || "", m.usage.speed || "", u, size || context(u)]);
      } else if (o.type === "user" && !o.isSidechain && !o.isMeta) {
        const t = typed(m.content);
        if (t[0] === "/") out.push(["k", ts, t.slice(1).split(" ")[0]]);
        if (t && !/^\/(model|effort|clear|config|fast|theme|status|usage|cost)\b/.test(t)) out.push(["p", ts, sid, t.slice(0, 300)]);
      }
    }
    return out;
  }

  // The same parser as a script for /usr/bin/osascript. It prints {p: path, r: records} per file, and an error row if a file can't be read.
  const scriptFor = () => `ObjC.import("Foundation");
const parse = ${parseTranscript.toString()};
function run(argv) {
  return argv.map((p) => {
    let s = $.NSString.stringWithContentsOfFileEncodingError(p, 4, null);
    if (s.isNil()) s = $.NSString.stringWithContentsOfFileEncodingError(p, 5, null);
    if (s.isNil()) return JSON.stringify({ p, bad: 1, r: [] });
    return JSON.stringify({ p, r: parse(s.js) });
  }).join("\\n");
}`;

  const dayStart = (d) => { d = new Date(d); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
  const addDays = (d, n) => { d = new Date(d); d.setDate(d.getDate() + n); return d; };
  const dayKey = (d) => { d = new Date(d); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
  const fromKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };

  // The calendar month of a day, as [start, end).
  const monthOf = (k) => { const d = fromKey(k); return [new Date(d.getFullYear(), d.getMonth(), 1), new Date(d.getFullYear(), d.getMonth() + 1, 1)]; };
  // A typed monthly fee: "$200", "1,000" or "89.50". Anything else is null.
  const feeOf = (t) => { const s = String(t).replace(/[$,\s]/g, ""), n = Number(s); return /^\d+(\.\d+)?$/.test(s) && n > 0 && n <= 1e5 ? n : null; };
  const times = (value, fee) => { const x = value / fee; return (x >= 10 ? Math.round(x) : x.toFixed(x < 0.1 && x > 0 ? 2 : 1)) + "×"; };

  // Claude Desktop notes how full the plan limits are in plan-usage-history.json, now and then. The file is its own and can change,
  // so anything unexpected gives null. A reading older than its window says nothing about now: percent is then null.
  const WINDOWS = { fh: ["5-hour limit", 5 / 24], sd: ["Weekly, all models", 7], so: ["Weekly, Opus", 7], sn: ["Weekly, Sonnet", 7], cw: ["Weekly, Cowork", 7] };
  function limitsOf(text, org, now) {
    let j; try { j = JSON.parse(text); } catch (e) { return null; }
    if (!j || j.version !== 2 || !Array.isArray(j.samples)) return null;
    const ok = j.samples.filter((s) => s && s.t > 0 && s.t <= now + 6e4 && s.u && typeof s.u === "object").sort((a, b) => b.t - a.t);
    const mine = ok.filter((s) => s.org === (org || ok[0].org)); if (!mine.length) return null;
    const windows = Object.entries(WINDOWS).flatMap(([k, [name, days]]) => {
      const s = mine.find((x) => Number.isFinite(x.u[k])); if (!s) return [];
      const fresh = now - s.t < days * DAY; return fresh || k === "fh" || k === "sd" ? [{ key: k, name, at: s.t, percent: fresh ? Math.max(0, Math.min(100, Math.round(s.u[k]))) : null }] : [];
    });
    return windows.length ? { at: mine[0].t, windows } : null;
  }

  // files: [{path, birth, recs}]. A reply is written several times while it streams, and forks copy old replies.
  // So each reply id counts once: the oldest file that has it wins, and in that file its last line.
  function collect(files) {
    const seen = new Map(), prompts = new Map(), titles = new Map(), dirs = new Map(), skills = new Map(), cowork = new Set();
    let anon = 0;
    files.slice().sort((a, b) => a.birth - b.birth || (a.path < b.path ? -1 : 1)).forEach((f, fi) => {
      const cw = (f.path.match(/local-agent-mode-sessions\/.*?(local_[^/]+)/) || [])[1];
      const own = (sid) => { const id = cw || sid || f.path; if (cw) cowork.add(cw); return id; };
      for (const r of f.recs) {
        if (r[0] === "a" || r[0] === "v") {
          const adv = r[0] === "v", key = r[0] + (r[1] || "?" + anon++), had = seen.get(key);
          if (had && had.fi !== fi) continue;
          seen.set(key, adv ? { fi, ts: r[2], sid: own(r[3]), who: "advisor", model: modelId(r[4]), speed: "", u: r[5], size: 0 }
            : { fi, ts: r[2], sid: own(r[3]), who: r[4] ? "agents" : "main", model: modelId(r[5]), speed: r[6], u: r[7], size: r[8] });
        } else if (r[0] === "p") prompts.set(r[1] + "|" + r[3], { ts: r[1], sid: own(r[2]), text: r[3], fi: prompts.get(r[1] + "|" + r[3])?.fi ?? fi });
        else if (r[0] === "t") { const id = own(r[1]), had = titles.get(id); if (!had || r[3] >= had.rank) titles.set(id, { text: r[2], rank: r[3] }); }
        else if (r[0] === "d") { if (!dirs.has(own(r[1]))) dirs.set(own(r[1]), r[2]); }
        else if (r[0] === "k") { const s = skills.get(r[2]) || { n: 0, last: 0 }; s.n++; s.last = Math.max(s.last, r[1]); skills.set(r[2], s); }
      }
    });
    const by = (a, b) => a.ts - b.ts, ps = new Map();
    for (const p of [...prompts.values()].sort(by)) ps.set(p.sid, (ps.get(p.sid) || []).concat(p));
    return { replies: [...seen.values()].sort(by), prompts: ps, titles, dirs, skills, cowork };
  }

  function summarize(data, from, to) {
    const S = { from: +from, to: +to, cost: 0, tokens: 0, replies: 0, kinds: { input: 0, output: 0, read: 0, write: 0 }, models: {}, flow: {}, unpriced: {}, grid: new Map(), chats: [], prompts: [] };
    const chats = new Map(), tasks = new Map();
    for (const r of data.replies) {
      if (r.ts < S.from || r.ts >= S.to) continue;
      const parts = costParts(r.model, r.u, r.speed, r.size), c = sum(parts), [i, o, read, w1, w5] = r.u, tokens = i + o + read + w1 + w5;
      S.cost += c; S.tokens += tokens;
      S.kinds.input += i; S.kinds.output += o; S.kinds.read += read; S.kinds.write += w1 + w5;
      if (!parts) S.unpriced[r.model] = (S.unpriced[r.model] || 0) + tokens;
      const m = S.models[r.model] || (S.models[r.model] = { cost: 0, tokens: 0, replies: 0 }); m.cost += c; m.tokens += tokens; m.replies++;
      const f = S.flow[r.who] || (S.flow[r.who] = { input: 0, output: 0, read: 0, write: 0 }); if (parts) for (const k in f) f[k] += parts[k];
      const d = new Date(r.ts), dk = dayKey(d); if (!S.grid.has(dk)) S.grid.set(dk, Array(24).fill(0)); S.grid.get(dk)[d.getHours()] += c;
      const ps = data.prompts.get(r.sid) || [];
      let x = chats.get(r.sid);
      if (!x) {
        const dir = data.dirs.get(r.sid) || "", first = ps[0];
        x = { sid: r.sid, title: data.titles.get(r.sid)?.text || first?.text || "Untitled chat", named: data.titles.has(r.sid), first: first?.text || "", dir, folder: data.cowork.has(r.sid) ? "Cowork" : dir.split("/").filter(Boolean).pop() || "Unknown folder",
          isNew: !!first && first.ts >= S.from, cost: 0, tokens: 0, replies: 0, out: 0, models: {}, start: r.ts, end: r.ts, sizes: [], base: 0, max: 0,
          mainCost: 0, mainAlt: 0, mainModels: {}, agentCost: 0, agentAlt: 0, agentReplies: 0, agentModels: {}, advisor: 0, rewrite: 0, rewrites: 0, prev: 0 };
        chats.set(r.sid, x);
      }
      x.cost += c; x.tokens += tokens; x.end = r.ts; x.models[r.model] = (x.models[r.model] || 0) + c;
      const alt = Math.min(c, cost(CHEAP, r.u, ""));
      if (r.who === "advisor") x.advisor += c;
      else {
        S.replies++; x.replies++; x.out += o;
        if (r.who === "agents") { x.agentCost += c; x.agentAlt += alt; x.agentReplies++; x.agentModels[r.model] = (x.agentModels[r.model] || 0) + c; }
        else {
          x.mainCost += c; x.mainAlt += alt; x.mainModels[r.model] = (x.mainModels[r.model] || 0) + c;
          if (!x.base && x.isNew) x.base = r.size;
          // The cache ran out: most of a big chat was stored again, not read. Count what that cost above a plain read.
          const w = w1 + w5;
          if (x.prev > 5e4 && w > 5e4 && w > r.size / 2 && parts) { x.rewrites++; x.rewrite += Math.max(0, parts.write - cost(r.model, [0, 0, w, 0, 0, 0], r.speed)); }
          x.prev = r.size; x.max = Math.max(x.max, r.size); x.sizes.push(r.size);
        }
      }
      // A reply belongs to the last prompt typed before it, sub-agent replies too.
      let p = null; for (let j = ps.length - 1; j >= 0; j--) if (ps[j].ts <= r.ts) { p = ps[j]; break; }
      const key = r.sid + "|" + (p ? p.ts : 0);
      let t = tasks.get(key); if (!t) tasks.set(key, t = { sid: r.sid, text: p ? p.text : "Before the first prompt", ts: p ? p.ts : r.ts, cost: 0, tokens: 0, replies: 0 });
      t.cost += c; t.tokens += tokens; t.replies++;
    }
    for (const x of chats.values()) if (x.sizes.length > 60) { const a = x.sizes; x.sizes = Array.from({ length: 60 }, (_, i) => a[Math.round((i * (a.length - 1)) / 59)]); }
    S.chats = [...chats.values()].sort((a, b) => b.cost - a.cost);
    S.prompts = [...tasks.values()].sort((a, b) => b.cost - a.cost);
    return S;
  }

  // Estimates from the numbers alone. Savings are the same tokens at Sonnet prices, so they are a guide and not a promise.
  const LONG = 25e4;
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const pricey = (m) => (PRICES[m]?.[0] || 0) > PRICES[CHEAP][0];
  function tips(S, efforts = new Map()) {
    const out = [];
    for (const c of S.chats) {
      const add = (kind, save, fact) => out.push({ kind, save, fact, sid: c.sid, title: c.title, cost: c.cost });
      const small = c.replies <= 20 && c.out < 1e4, main = top(c.mainModels), sub = top(c.agentModels), effort = efforts.get(c.sid);
      const swap = small && pricey(main) ? c.mainCost - c.mainAlt : 0;
      if (swap >= 0.1) add("model", swap, `${c.replies} replies on ${modelName(main)}`);
      else if (c.rewrite >= 0.1) add("rewrite", c.rewrite, `stored again ${c.rewrites} time${c.rewrites === 1 ? "" : "s"}`);
      if (pricey(sub) && c.agentCost - c.agentAlt >= 0.5) add("agents", c.agentCost - c.agentAlt, `${c.agentReplies} sub-agent replies on ${modelName(sub)}`);
      if (c.max > LONG) add("long", 0, `grew to ${Math.round(c.max / 1000)}K tokens`);
      if (small && /^(high|xhigh|max)$/.test(effort || "")) add("effort", 0, `${effort} effort, ${c.replies} replies`);
      if (c.advisor >= 1) add("advisor", 0, `$${c.advisor.toFixed(2)} on the advisor`);
    }
    return out.sort((a, b) => b.save - a.save || b.cost - a.cost);
  }

  return { VERSION, PRICES, CHEAP, DAY, LONG, modelId, modelName, costParts, cost, parseTranscript, scriptFor, dayStart, addDays, dayKey, fromKey, monthOf, feeOf, times, limitsOf, collect, summarize, tips };
})();
if (typeof module !== "undefined") module.exports = Core;
