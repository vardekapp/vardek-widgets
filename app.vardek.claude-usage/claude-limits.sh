#!/bin/bash
# Saves the plan limits that Claude Code gives its status line, for the Claude Usage widget.
# Reads the status line's JSON on standard input and prints nothing. Called from a status line script:
#   printf '%s' "$input" | bash "$HOME/.claude/claude-limits.sh"
#
# Keeps each limit's percentage, its reset time and when that percentage was first seen; no other part
# of the input. An idle session is drawn again with old values, and nothing says how old. So the latest
# window wins, and inside a window the highest percentage, because use only grows until the reset.
# ponytail: no lock. Of two saves in the same instant one is lost until that session's next reply.
file="$HOME/Library/Caches/claude-limits.json"
[ ! -e "$file" ] || [ -f "$file" ] || exit 0
umask 077
old=$(/usr/bin/jq -cs '.[0] | objects' "$file" 2>/dev/null) || old=
new=$(/usr/bin/jq -ce --argjson old "${old:-"{}"}" '
  (now * 1000 | floor) as $now
  | def valid: objects | select((.percent | type) == "number" and (.resets | type) == "number" and .resets > $now);
    def window($name): (.rate_limits[$name]? | objects
        | {percent: .used_percentage, resets: (.resets_at | numbers * 1000), at: $now} | valid) // null;
    # A minute of slack, in case a reset time is not given exactly the same each time.
    def newer($was): if $was == null then . elif . == null then $was
      elif .resets > $was.resets + 60000 then . elif .resets < $was.resets - 60000 then $was
      elif .percent > $was.percent then . else $was end;
    . as $in
  | reduce ("five_hour", "seven_day") as $name ({};
      ($in | window($name) | newer(($old[$name]? | valid) // null)) as $w | if $w then .[$name] = $w else . end)
  | select(. != {})
' 2>/dev/null) || exit 0
printf '%s\n' "$new" 2>/dev/null > "$file.$$" && mv -f "$file.$$" "$file" 2>/dev/null
exit 0
