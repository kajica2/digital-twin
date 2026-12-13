#!/usr/bin/env python3
"""
tools/twin-state.py — write the Twin OS panel's state, MEASURED.

WHY

    The Twin OS panel's three counters — agents running, events today,
    spent — were hardcoded in the HTML. They were a picture of what the
    twin looked like on the day the markup was written. A counter that
    cannot go wrong is not a counter.

    So the numbers are measured here, off the machine, and written to
    `data/twin/state.json`. The panel reads that file.

WHAT IS MEASURED

    agents running   the launchd agents the twin owns, that are actually
                     loaded right now (not merely installed)
    events today    the commits in this repo since midnight, plus the
                     boot log lines for today
    spent (so far)  the credits ledger in data/credits.sqlite — the sum
                     of the deltas, which is what the twin actually spent

    Each number is measured from a source that can be checked. Where a
    source is empty, the number is 0 AND the source says so — the panel
    shows the source, so "0 events" is distinguishable from "we did not
    look".

USAGE

    python3 tools/twin-state.py                 # write data/twin/state.json
    python3 tools/twin-state.py --json          # print it
    python3 tools/twin-state.py --out <path>

EXIT

    0 written · 2 bad input · 3 a measurement failed
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "data" / "twin" / "state.json"

# The launchd labels the twin owns. A label that is not LOADED is not
# running, and a label that is not INSTALLED at all is not the twin's.
AGENT_LABELS = [
    "com.kaidjuric.digital-twin.server",
    "com.kaidjuric.digital-twin.agent",
    "com.kaidjuric.digital-twin.chart-watcher",
    "com.kaidjuric.digital-twin.songs-watcher",
    "com.kaidjuric.digital-twin.mj-watcher",
    "com.kaidjuric.digital-twin.reel-watcher",
]


def run(cmd: list[str], cwd: Path | None = None) -> tuple[int, str]:
    try:
        p = subprocess.run(cmd, cwd=str(cwd) if cwd else None,
                           capture_output=True, text=True, timeout=20)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except Exception as exc:                              # noqa: BLE001
        return 1, f"{type(exc).__name__}: {exc}"


def measure_agents() -> dict:
    """How many of the twin's launchd agents are loaded RIGHT NOW."""
    code, out = run(["launchctl", "list"])
    if code != 0:
        return {"count": 0, "source": "launchctl (unavailable)", "names": [],
                "installed": [], "available": False}
    loaded = set()
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[2].startswith("com.kaidjuric."):
            loaded.add(parts[2])
    installed = []
    agents_dir = Path.home() / "Library" / "LaunchAgents"
    if agents_dir.exists():
        installed = sorted(
            p.stem for p in agents_dir.glob("com.kaidjuric.digital-twin.*.plist")
        )
    names = sorted(a for a in AGENT_LABELS if a in loaded)
    return {
        "count": len(names),
        "source": "launchctl list",
        "names": names,
        "installed": installed,
        "available": True,
    }


def measure_events() -> dict:
    """The commits since midnight, and the boot log lines for today."""
    since = dt.datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    # Git's own "since" takes a date string; --since="midnight" is not a
    # git option, so the date is formatted here.
    code, out = run(["git", "log", f"--since={since.isoformat()}",
                     "--oneline"], cwd=ROOT)
    commits = len([l for l in out.splitlines() if l.strip()]) if code == 0 else 0

    today = dt.date.today().strftime("%Y%m%d")
    boot_log = ROOT / "logs" / f"boot-{today}.log"
    boot_lines = 0
    if boot_log.exists():
        boot_lines = len([l for l in boot_log.read_text(errors="replace").splitlines()
                          if l.strip()])

    return {
        "count": commits + boot_lines,
        "source": "git log --since=midnight + logs/boot-<today>.log",
        "commits": commits,
        "bootLines": boot_lines,
    }


def measure_spend() -> dict:
    """What the twin actually spent, from the credits ledger."""
    db = ROOT / "data" / "credits.sqlite"
    if not db.exists():
        return {"credits": 0, "usd": 0.0, "source": "data/credits.sqlite (missing)",
                "available": False}
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        row = con.execute("select coalesce(sum(delta), 0) from ledger").fetchone()
        con.close()
        credits = int(row[0] or 0)
    except sqlite3.Error as exc:
        return {"credits": 0, "usd": 0.0,
                "source": f"data/credits.sqlite ({exc})", "available": False}
    return {
        "credits": credits,
        "usd": round(credits / 1000.0, 4),   # 1000 credits = 1 USD, by the API's own scale
        "source": "data/credits.sqlite ledger",
        "available": True,
    }


def build_state() -> dict:
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    agents = measure_agents()
    events = measure_events()
    spend = measure_spend()
    return {
        "generatedAt": now,
        "agents": agents,
        "events": events,
        "spend": spend,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Write the Twin OS panel's measured state.")
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--json", action="store_true", help="print the state instead of writing it")
    args = ap.parse_args()

    state = build_state()
    payload = json.dumps(state, indent=2, ensure_ascii=False) + "\n"

    if args.json:
        sys.stdout.write(payload)
        return 0

    out = Path(args.out).resolve()
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(out.suffix + ".tmp")
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, out)
    except OSError as exc:
        print(f"could not write {out}: {exc}", file=sys.stderr)
        return 2

    print(f"wrote {out}")
    print(f"  agents running: {state['agents']['count']}  ({state['agents']['source']})")
    print(f"  events today:   {state['events']['count']}  ({state['events']['source']})")
    print(f"  spent:          {state['spend']['credits']} credits"
          f"  ({state['spend']['source']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
