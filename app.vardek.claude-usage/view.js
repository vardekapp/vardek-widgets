// What to show for a helper result, at a given time, with the user's settings. Pure, so it is tested
// without a page. Needs core.js first.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.UsageView = factory(Core);
})(typeof self !== "undefined" ? self : this, function (Core) {
  "use strict";
  const HOUR = 3600e3, OLD = 15 * 60e3;
  const WEEK = 7 * 24 * HOUR;
  const LIMITS = { fh: 5 * HOUR, sd: WEEK }, ALL_LIMITS = { ...LIMITS, so: WEEK, sn: WEEK, cw: WEEK };

  const dollars = (v) => Math.round(v * 100) >= 100000
    ? "$" + Math.round(v).toLocaleString("en-US") : "$" + v.toFixed(2);
  const dayOf = (t) => new Date(t).toDateString();
  const weekday = (t, style) => new Date(t).toLocaleDateString("en-US", { weekday: style });
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const when = (t, now) => (dayOf(t) === dayOf(now) ? "" : weekday(t, "short") + " ") + time(t);
  const daysBefore = (t, n) => { const d = new Date(t); d.setDate(d.getDate() - n); return d; };

  const threshold = (v, normal) => (Number(v) > 0 && Number(v) <= 100 ? Number(v) : normal);

  function limitsView(limits, now, wanted, settings) {
    if (!limits) return null;
    const warn = threshold(settings && settings.warn, 80), high = threshold(settings && settings.warnHigh, 95);
    const rows = limits.windows.filter((w) => wanted[w.key]).map((w) => {
      // Once its window has ended or reset, a reading says nothing about now.
      const percent = w.percent === null || now - w.at > wanted[w.key] || w.resets <= now ? null : Math.round(w.percent);
      return { name: w.name, percent, level: percent === null ? "" : percent >= high ? "high" : percent >= warn ? "warn" : "",
               resets: w.resets > now ? "resets " + when(w.resets, now) : "" };
    });
    // The time shown is that of the oldest percentage on screen, not of the newest sample.
    const shown = limits.windows.filter((w) => rows.some((r) => r.name === w.name && r.percent !== null)).map((w) => w.at);
    const at = shown.length ? Math.min(...shown) : limits.at;
    return rows.length ? { rows, read: "Limits: all Claude use, read " + when(at, now) } : null;
  }

  const tokens = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n));
  const count = (n) => (n >= 1e4 ? tokens(n) : n.toLocaleString("en-US"));
  const share = (v, whole) => (whole > 0 ? v / whole * 100 : 0);

  // The month's value adding up, day by day, against the plan's price. Points are percentages of
  // the box: x over the whole month, y from the top. `days` holds 30 days, so the first day of a
  // 31-day month comes from the month's total.
  function chartView(d, fee) {
    const made = new Date(d.made), today = made.getDate();
    const length = new Date(made.getFullYear(), made.getMonth() + 1, 0).getDate();
    const sums = Array(today + 1).fill(0);   // sums[n] is the value at the end of day n
    for (let n = today, left = d.month; n > 0; n--) { sums[n] = Math.max(0, left); left -= d.days[29 - (today - n)] || 0; }
    const top = Math.max(d.month, fee || 0, 0.01) * 1.12;
    const x = (n) => n / length * 100, y = (v) => 100 - v / top * 100;
    const points = sums.map((v, n) => [x(n), y(v)]), day = fee ? sums.findIndex((v) => v >= fee) : -1;
    const chart = { under: points, over: [], plan: fee ? { y: y(fee), text: "Plan " + dollars(fee).replace(".00", "") } : null, passed: null,
                    ticks: [1, 8, 15, 22, 29].filter((n) => n <= length).map((n) => ({ x: x(n - 0.5), text: String(n) })) };
    if (day > 0) {
      const at = [x(day - 1 + (fee - sums[day - 1]) / (sums[day] - sums[day - 1])), y(fee)];
      chart.under = points.slice(0, day).concat([at]);
      chart.over = [at].concat(points.slice(day));
      chart.passed = new Date(made.getFullYear(), made.getMonth(), day).toLocaleDateString("en-US", { month: "long", day: "numeric" });
    }
    return chart;
  }

  // What only the full screen shows.
  function fullView(d, now, plan, settings) {
    const month = d.use.month[0], topDay = Math.max(...d.days), topHour = Math.max(...d.hours.flat());
    const line = (name, [cost, tok, replies, chats]) => [name, dollars(cost), tokens(tok), count(replies), count(chats)];
    const models = d.models.slice(0, 4).map(([id, cost]) => [Core.modelName(id), cost]);
    if (d.models.length > 4) models.push(["Other", d.models.slice(4).reduce((a, m) => a + m[1], 0)]);
    // Under half a cent is nothing, or what is left of a sum that should have been 0.
    const parts = (rows) => rows.filter((r) => r[1] >= 0.005).map(([name, v]) => [name, dollars(v), Math.round(share(v, month)) + "%"]);
    const busyDay = d.hours.findIndex((r) => r.includes(topHour)), busyHour = d.hours[busyDay].indexOf(topHour);
    const clock = (h) => String(h % 24).padStart(2, "0") + ":00";
    const wasted = (name, [n, save]) => (n ? [[name, count(n), dollars(save)]] : []);
    return {
      month: new Date(d.made).toLocaleDateString("en-US", { month: "long" }),   // not "this month": the data can be old
      use: [line(dayOf(d.made) === dayOf(now) ? "Today" : weekday(d.made, "long"), d.use.today), line("7 days", d.use.week), line("Month", d.use.month)],
      tokens: [["Read again", tokens(d.tokens.read)], ["Stored", tokens(d.tokens.write)], ["Answers", tokens(d.tokens.output)], ["New text", tokens(d.tokens.input)]],
      models: models.map(([name, v]) => [name, dollars(v)]),
      who: parts([["Main chat", d.who.main], ["Sub-agents", d.who.agents], ["Advisor", d.who.advisor]]),
      where: d.cowork > 0 ? parts([["Claude Code", month - d.cowork], ["Cowork", d.cowork]]) : [],
      // A date under today and each seventh day before it. There is no room for all thirty.
      days: d.days.map((v, i) => ({ height: share(v, topDay), last: i === 29, day: (29 - i) % 7 ? "" : String(daysBefore(d.made, 29 - i).getDate()) })),
      hours: d.hours.map((r, i) => ({ day: weekday(daysBefore(d.made, 6 - i), "short").slice(0, 2), cells: r.map((v) => (topHour > 0 ? Math.sqrt(v / topHour) : 0)) })),
      busiest: topHour > 0 ? "Busiest: " + weekday(daysBefore(d.made, 6 - busyDay), "long") + " " + clock(busyHour) + " to " + clock(busyHour + 1) + ", " + dollars(topHour) : "",
      waste: {
        title: plan ? "Avoidable usage" : "Likely waste",
        total: dollars(Math.min(month, d.waste.model[1] + d.waste.rewrite[1] + d.waste.agents[1])),
        rows: [...wasted("Small jobs, costly model", d.waste.model), ...wasted("Long chats stored again", d.waste.rewrite),
               ...wasted("Costly sub-agents", d.waste.agents), ...(d.long ? [["Chats over 250K tokens", count(d.long), ""]] : [])],
      },
      limits: limitsView(d.limits, now, ALL_LIMITS, settings),
    };
  }

  // Dollars a month, 0 for no plan or none chosen yet, or null when "Other price" has no usable price. A listed plan's
  // price is read from its name in manifest.json, so each price is written in one place only.
  function planFee(settings) {
    const plan = String((settings && settings.plan) || ""), listed = /\$([\d.,]+) a month$/.exec(plan);
    if (listed) return Core.feeOf(listed[1]);
    if (plan === "Other price") return Core.feeOf(settings.price);
    return 0;
  }

  function view(result, now, settings) {
    if (!result || result.state === "waiting") return { message: "Reading usage…" };
    if (result.state === "off") return { message: "Needs Mac access. Turn it on in Settings > Widgets" };
    const d = result.data;
    if (!d) return { message: "Couldn't read usage. Vardek will try again" };

    const fee = planFee(settings), plan = fee !== 0, sameDay = dayOf(d.made) === dayOf(now);
    const unset = !plan && !String((settings && settings.plan) || "").startsWith("No plan");
    const top = Math.max(...d.week);
    const warnings = [];
    if (fee === null) warnings.push("Set your plan's price in Settings");
    if (d.unpriced) warnings.push("Total is too low: a model has no price yet");
    if (d.unread) warnings.push("Total is too low: a chat file couldn't be read");
    if (result.state === "failed" || !sameDay || now - d.made > OLD) warnings.push("Updated " + when(d.made, now));
    return {
      title: plan ? "Claude API value" : "Claude spend",
      ratio: fee ? Core.times(d.month, fee) : null,
      today: { label: sameDay ? "today" : weekday(d.made, "long"), value: dollars(d.today) },
      week: dollars(d.week.reduce((a, b) => a + b, 0)),
      month: dollars(d.month),
      monthName: new Date(d.made).toLocaleDateString("en-US", { month: "long" }),
      price: fee ? dollars(fee).replace(".00", "") : null,
      chart: d.days ? chartView(d, fee) : null,
      bars: d.week.map((v, i) => ({ day: weekday(daysBefore(d.made, 6 - i), "short").slice(0, 2),
                                    height: top > 0 ? v / top * 100 : 0, last: i === 6 })),
      limits: limitsView(d.limits, now, LIMITS, settings),
      full: d.use ? fullView(d, now, plan, settings) : null,
      warnings,
      note: plan ? "At API prices, not your bill" : unset ? "At API prices. Set your plan in Settings > Widgets" : "At API prices",
    };
  }
  return { view, dollars };
});
