# Claude Usage

Has your Claude plan paid for itself this month? This widget adds up what your
Claude Code and Cowork work on this Mac would have cost at API prices, compares
that with your plan's price, and shows how full your plan limits are.

![Claude Usage at 8×2, with made-up numbers](claude-usage-8x2.png)

**The dollars are an estimate, not a bill.** The numbers in the pictures are made up.

Not made, endorsed or supported by Anthropic. "Claude" is a trademark of Anthropic.

> [!WARNING]
> **This widget needs Mac access, which is outside Vardek's sandbox.** It includes a
> program, `core.js` and `helper.js`, that Vardek runs on your Mac every 5 minutes with
> your permissions. Vardek does not check or limit what such a program does, so read
> those two files first. What this one does is listed under [What it reads](#what-it-reads).

## Install

Needs **Vardek 1.0.28 or later**.

1. Install it: `./install-addon.sh app.vardek.claude-usage`
2. In Vardek, open **Admin** (⌘A) → **Widgets**, click **Rescan**, then **Approve**
   Claude Usage.
3. Click **Turn on Mac access…**, read the warning, and allow it if you agree.
4. Place the widget and choose your plan in its settings.

After every update of the widget you approve it and turn on Mac access again.

## Sizes

| Size | Shows |
|---|---|
| 8×2 | Everything: the ratio and month chart, plan limits, use, 30 days, busy hours, models, and an estimate of avoidable usage |
| 4×2 | Ratio, month chart, today, seven days, two plan limits |
| 2×2 | Ratio, today, seven day bars, two plan limits |
| 2×1 | Ratio and today |

![4×2](claude-usage-4x2.png) ![2×2](claude-usage-2x2.png)

8×2 needs about the width of the Xeneon Edge. On a narrower display it uses the 4×2
layout.

## Settings

| Setting | What it does |
|---|---|
| **Your Claude plan** | Pro, Max, Ultra, a Team seat, another price, or no plan. Until you choose, there is no comparison |
| **Dollars a month** | Your price, used only if you chose "Other price" |
| **Plan limits turn amber / red at** | 80 and 95 percent at first |

Enterprise usage is billed at API prices on top of the seat, so choose "No plan, I pay
API prices".

## What it reads

| On your Mac | For |
|---|---|
| `~/.claude/projects/` | Claude Code transcripts: token counts, models and times |
| `~/Library/Application Support/Claude/local-agent-mode-sessions/` | The same for Cowork |
| `~/Library/Application Support/Claude/plan-usage-history.json` | Plan limits that Claude Desktop noted |
| `~/Library/Application Support/Claude/config.json` | Which account is in use, to pick the right limits |
| `~/Library/Caches/claude-limits.json` | Reset times, if you set them up (below) |

- The program writes nothing, sends nothing anywhere, and does not read your Claude
  login.
- Only numbers and model names reach the widget. Chat titles, prompts, folder names and
  account ids do not.

## Reset times (optional)

Claude Code hands its
[status line](https://code.claude.com/docs/en/statusline) the 5-hour and weekly limits
and when they reset. `claude-limits.sh` saves them for the widget. It needs no login,
keeps only the percentages and times, and sends nothing.

1. Copy `claude-limits.sh` to `~/.claude/`.
2. If you have a status line script that starts with `input=$(cat)`, add this after that
   line:

   ```sh
   printf '%s' "$input" | bash "$HOME/.claude/claude-limits.sh"
   ```

   If you have none, add this to `~/.claude/settings.json`. It prints nothing.

   ```json
   "statusLine": { "type": "command", "command": "bash \"$HOME/.claude/claude-limits.sh\"" }
   ```

To undo it, remove what you added and delete `~/.claude/claude-limits.sh` and
`~/Library/Caches/claude-limits.json`. It needs `/usr/bin/jq`, which recent macOS
versions include.

## Limitations

**What it cannot see**

- Only Claude Code and Cowork on this Mac count in the dollars. Regular Claude chats,
  other computers, phones and the web are missing.
- It cannot tell accounts apart. All use on this Mac is added together and compared with
  one plan.
- Claude deletes old transcripts, by default after about 30 days, so older days can be
  too low.
- Calls that Claude Code does not write to its transcripts, and charges for extra usage,
  are missing.
- A model without a known price counts as $0. The widget says so.

**Plan limits are not live**

- Readings can be minutes to days old. The widget shows the time of the oldest one.
- Reset times need the setup above, a Pro, Max or Ultra plan, and Claude Code in a
  terminal. Sessions in the Claude desktop app do not seem to update them.
- Limits for a single model appear only at 8×2, only if Claude Desktop has noted them,
  and without a reset time.
- If your usage is lowered before a reset, the old percentage can stay until then.
- The colours are the only warning. There is no notification.

**What can break it**

- Claude's transcripts and its limits file are not public formats. An update can change
  them, and the dollars could then drop without a warning.
- Counting Cowork has been tested with made-up files only.

## How the numbers are made

- **Prices** are Anthropic's API list prices, checked on 2026-12-27, in `PRICES` in
  `core.js`. Storing text in the cache costs 1.25 times input for 5 minutes and 2 times
  for 1 hour. Fast mode costs 2 times as much. A web search costs $0.01.
- **Plan prices** come from [claude.com/pricing](https://claude.com/pricing), checked on
  2026-12-28, in US dollars before tax. The widget does not look prices up, so they go out
  of date until it is updated.
- **The ratio** is this month's value so far, divided by the plan's price for the whole
  calendar month. It starts near 0 each month. It is not money saved.
- **Each reply counts once,** also when a copied or continued chat repeats it.
- **A day** starts at local midnight. "7 days" is today and the six days before it.
- In a comparison with the costs Claude Code notes for some sessions, most totals were
  within about 5%.

**Avoidable usage** is a rough guess from token counts. Nothing reads what a chat was
about. The number in each row is how many chats it found.

| Row | Counted when | Dollars |
|---|---|---|
| Small jobs, costly model | At most 20 replies and under 10,000 output tokens, on a model that costs more than Sonnet | The difference with Sonnet 5.6 |
| Long chats stored again | A chat over 50,000 tokens had most of itself stored again | The cost of storing, less a plain read |
| Costly sub-agents | Sub-agents ran on a model that costs more than Sonnet | The difference with Sonnet 5.6 |
| Chats over 250K tokens | A chat grew past 250,000 tokens | None given |

## Tests

```sh
node --test app.vardek.claude-usage/claude-usage.test.mjs
```

The tests run the real program on made-up files, never on yours. On other systems than
macOS those are skipped.
