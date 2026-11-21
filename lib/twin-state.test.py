#!/usr/bin/env python3
"""lib/twin-state.test.py — the Twin panel's counters, checked.

The three counters on the Twin OS panel used to be typed into the HTML.
They now come from `data/twin/state.json`, which `tools/twin-state.py`
measures off the machine.

Two things have to hold, and each has broken before:

  1. The state file carries the SHAPE the panel reads. A field renamed
     in the tool and not in the page is a panel showing "—" forever.
  2. The tool measures, it does not invent. The agents count must be the
     number of launchd labels that are actually LOADED — an installed
     agent that is not running is not running.

And the rule that matters most:

  3. A missing source is UNKNOWN, not zero. The tool says so in the
     file (an `available` flag), and the page reads that flag. A
     counter that reads "0 agents running" because it could not look is
     lying, and a lie in a counter is worse than a blank.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "twin-state.py"

passed = 0
failures = []


def check(cond, msg):
    global passed
    if cond:
        print(f"  ✓ {msg}")
        passed += 1
    else:
        print(f"  ✗ {msg}")
        failures.append(msg)


print("\n[twin-state.test]")

# ── the tool runs, and writes the shape the page reads ───────────────────
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp) / "state.json"
    proc = subprocess.run(
        [sys.executable, str(TOOL), "--out", str(out)],
        capture_output=True, text=True, cwd=str(ROOT),
    )
    check(proc.returncode == 0, f"the tool exits 0 (got {proc.returncode})")

    if out.exists():
        state = json.loads(out.read_text(encoding="utf-8"))

        # 1. the shape
        for key in ("generatedAt", "agents", "events", "spend"):
            check(key in state, f"the state carries '{key}'")
        for section in ("agents", "events", "spend"):
            s = state.get(section, {})
            check(isinstance(s, dict), f"'{section}' is an object")
            check("source" in s, f"'{section}' names the source it was measured from")
            check("available" in s or "count" in s or "credits" in s,
                  f"'{section}' carries a value or an availability flag")

        # 2. the agents count is the LOADED count, not the installed one
        agents = state.get("agents", {})
        count = agents.get("count")
        names = agents.get("names", [])
        check(isinstance(count, int), f"the agent count is a number (got {count!r})")
        check(count == len(names),
              f"the agent count matches the names listed ({count} vs {len(names)})")
        if agents.get("available") is False:
            check(count == 0 and names == [],
                  "an unavailable source reports no agents rather than guessing")
        else:
            check(count >= 0, "the agent count is not negative")

        # 3. the spend is a sum, and it names its ledger
        spend = state.get("spend", {})
        check(isinstance(spend.get("credits"), int),
              f"the spend is an integer count of credits (got {spend.get('credits')!r})")
        check(spend.get("credits", 0) >= 0, "the spend is not negative")
        if spend.get("available") is False:
            check(spend.get("credits") == 0,
                  "an unavailable ledger reports no spend rather than guessing")

        # 4. the events count is a sum of its parts
        events = state.get("events", {})
        check(isinstance(events.get("count"), int),
              f"the event count is a number (got {events.get('count')!r})")
        commits = events.get("commits")
        boot = events.get("bootLines")
        if isinstance(commits, int) and isinstance(boot, int):
            check(events.get("count") == commits + boot,
                  f"the event count is its parts ({events.get('count')} vs {commits}+{boot})")
            check(commits >= 0 and boot >= 0, "the event parts are not negative")

        # 5. no absolute path leaks into the state — it is served
        raw = out.read_text(encoding="utf-8")
        check("/Users/" not in raw,
              "the state file carries no absolute home path (it is served to a browser)")

# ── the page reads what the tool writes ──────────────────────────────────
page = (ROOT / "pages" / "twin-os" / "index.html").read_text(encoding="utf-8")
check('data-stat-from="agents"' in page, "the panel names the agents state")
check('data-stat-from="events"' in page, "the panel names the events state")
check('data-stat-from="spend"' in page, "the panel names the spend state")
check("data/twin/state.json" in page, "the panel reads data/twin/state.json")
check("'—'" in page or '"—"' in page,
      "the panel has an unknown-value marker (the em-dash)")
# The hardcoded numbers must be GONE — they were the bug.
#
# The check looks at the MARKUP, not at the whole file: the JS comment
# that explains what the numbers used to be legitimately contains "$0.04",
# and a naive search for the string flags the explanation as the bug.
import re

# The markup a reader sees — the <body> WITHOUT its <script> blocks. A
# hardcoded number in a script is behaviour; a hardcoded number in the
# markup is the bug, and the comment explaining the old values lives in
# a script.
body = re.search(r"<body[^>]*>(.*)</body>", page, re.S)
markup_text = re.sub(r"<script[^>]*>.*?</script>", "", body.group(1) if body else "",
                     flags=re.S)
for old in (">3<", ">8<", "$0.04", "0.4¢"):
    check(old not in markup_text,
          f"the hardcoded value {old!r} is gone from the markup")
    if old in page and old not in markup_text:
        print(f"      (it survives only in a script comment — {page.count(old)}×)")

print(f"\n[twin-state.test] passed: {passed}, failed: {len(failures)}")
if failures:
    for f in failures:
        print(f"  FAILED: {f}", file=sys.stderr)
    sys.exit(1)
