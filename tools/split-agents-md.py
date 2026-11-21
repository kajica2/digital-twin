#!/usr/bin/env python3
"""
tools/split-agents-md.py — move the sprint log out of AGENTS.md.

WHY

    AGENTS.md is loaded into EVERY session in this repo, and Hermes caps
    a context file at `context_file_max_chars` (240,000 by default). The
    file was 885,000 chars — so every session was getting it head+tail
    truncated, and the middle (roughly sprints 0.20 to 0.99) never
    reached the model.

    The sprint log is the repo's measurement record. The rule is "measure,
    do not assert" — so the log cannot be summarised or rewritten. It is
    COPIED VERBATIM into `docs/sprints/`, and the pointer is left in
    AGENTS.md.

USAGE

    python3 tools/split-agents-md.py            # dry run: report the plan
    python3 tools/split-agents-md.py --apply    # do it

EXIT

    0 done (or dry run clean) · 2 bad input
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AGENTS = ROOT / "AGENTS.md"
ARCHIVE = ROOT / "docs" / "sprints"

# The most recent entries stay inline in AGENTS.md — a session should see
# the current state of the work without opening another file. How many is
# "recent" is a judgement call; five sprints is about where the recent
# work starts to feel like history.
KEEP_INLINE = 5

# The entries are grouped into archive files by month, so the archive is
# browsable without one file per sprint (which would be 180 files).
MONTH_RE = re.compile(r"^### (\d{4})-(\d{2})")

POINTER = """## Sprint log

The sprint log is the repo's measurement record — the numbers behind every
claim the twin makes. It is **archived, not deleted**: every entry is one
`grep` away.

    docs/sprints/ARCHIVE.md          — the index (one line per sprint)
    docs/sprints/<YYYY-MM>.md       — the entries, copied VERBATIM

The most recent entries are kept inline below. Older ones live in the
archive — they are history, not something about to change, and keeping
180 sprints in the context file meant the middle of the log never reached
the model at all.

**To find something in the log:**

```bash
grep -n "sprint 0.79" docs/sprints/*.md      # by sprint
grep -rn "duplicate --ar" docs/sprints/       # by subject
```

**To add a sprint:** append it to AGENTS.md inline (as always), and when
the archive is next regenerated the older entries move out. The archive is
never edited by hand — it is copied, so the two never disagree.
"""


def main() -> int:
    ap = argparse.ArgumentParser(description="Split the sprint log out of AGENTS.md.")
    ap.add_argument("--apply", action="store_true", help="actually do it")
    args = ap.parse_args()

    if not AGENTS.exists():
        print(f"no AGENTS.md at {AGENTS}", file=sys.stderr)
        return 2

    text = AGENTS.read_text(encoding="utf-8")
    lines = text.split("\n")

    try:
        hdr = next(i for i, l in enumerate(lines) if l.strip() == "## Sprint log")
    except StopIteration:
        print("AGENTS.md has no '## Sprint log' header — nothing to split", file=sys.stderr)
        return 2

    # The entries, in order, each with its header line and its body.
    entry_starts = [i for i in range(hdr + 1, len(lines))
                    if lines[i].startswith("### ")]
    if not entry_starts:
        print("the sprint log has no entries", file=sys.stderr)
        return 2

    # Everything from the sprint-log header to the end of the file is the
    # log. Anything after the last entry is trailing prose that belongs
    # with the log too.
    head = lines[:hdr]
    entries = []
    for n, start in enumerate(entry_starts):
        end = entry_starts[n + 1] if n + 1 < len(entry_starts) else len(lines)
        entries.append((start, end, lines[start:end]))

    keep = entries[-KEEP_INLINE:]
    archive = entries[:-KEEP_INLINE]

    # The contract (everything before the sprint-log header).
    head_text = "\n".join(head)
    print(f"AGENTS.md: {len(text):,} chars")
    print(f"  contract (before the log): {len(head_text):,} chars")
    print(f"  sprint entries: {len(entries)}")
    print(f"  → inline (kept): {len(keep)}")
    print(f"  → archive: {len(archive)}")

    # Group the archive by month.
    by_month: dict[str, list] = {}
    for start, end, body in archive:
        m = MONTH_RE.match(body[0])
        key = f"{m.group(1)}-{m.group(2)}" if m else "undated"
        by_month.setdefault(key, []).append((start, end, body))

    print(f"  archive files: {len(by_month)}")
    for key in sorted(by_month):
        print(f"    docs/sprints/{key}.md  ({len(by_month[key])} entries)")

    if not args.apply:
        print("\ndry run — pass --apply to write")
        return 0

    ARCHIVE.mkdir(parents=True, exist_ok=True)

    # 1. The archive files, entries copied verbatim.
    for key, group in by_month.items():
        out = ARCHIVE / f"{key}.md"
        body = ["# Kišna soba / digital_twin — sprint log, %s\n" % key,
                "Copied verbatim from `AGENTS.md`. Do not edit by hand.\n"]
        for _, _, entry in group:
            body.extend(entry)
        out.write_text("\n".join(body).rstrip() + "\n", encoding="utf-8")

    # 2. The index.
    #
    # The header is "### YYYY-MM-DD — title". The title is what is left
    # after the date, and the date is kept in its own column — so the
    # title column must not lose a character to a careless slice. (It
    # did: an earlier version stripped "2026-08-03 —" and then stripped
    # the date again by prefix-length, which ate "-03 —" and left the
    # row reading "-03 — sprint 0".)
    #
    # NOTE the sprint NUMBER is not the key. Nineteen sprint numbers are
    # used by more than one entry — "sprint 0.45" names six different
    # entries — because the merge brought two numbering series together.
    # So the index keys on the DATE and the TITLE, which are unique, and
    # prints the number as a label. A reader looking for "sprint 0.45"
    # gets all six; a reader looking for a date gets one.
    index = ["# The sprint log — index\n",
             "Every sprint the twin has shipped. The entries are copied\n"
             "verbatim from `AGENTS.md` into the files below — nothing is\n"
             "summarised, because the log is the repo's measurement record.\n",
             "**The sprint number is not unique.** Nineteen numbers are used\n"
             "by more than one entry — the merge brought two numbering\n"
             "series together. Search on the date or the title.\n",
             "| date | title | sprint | file |",
             "|---|---|---|---|"]
    for _, _, entry in entries:
        header = entry[0]
        m = MONTH_RE.match(header)
        date = f"{m.group(1)}-{m.group(2)}" if m else ""
        # Strip the leading "### " and the date and the em-dash, and keep
        # the rest as the title.
        title = header[4:].strip()
        sprint_label = ""
        sm = re.search(r"sprints?\s+([0-9][0-9.]*[a-z]?)", title)
        if sm:
            sprint_label = sm.group(1)
        if m:
            title = title[len(m.group(0)):].strip(" —-")
        title = title.strip()
        # The file the entry now lives in.
        target = "AGENTS.md"
        for key, group in by_month.items():
            if any(e[2] is entry for e in group):
                target = f"docs/sprints/{key}.md"
                break
        else:
            target = "AGENTS.md"
        index.append(f"| {date} | {title or '(entry)'} | {sprint_label} | `{target}` |")
    (ARCHIVE / "ARCHIVE.md").write_text("\n".join(index) + "\n", encoding="utf-8")

    # 3. AGENTS.md: the pointer, then the entries kept inline.
    new_lines = head + POINTER.split("\n")
    for _, _, entry in keep:
        new_lines.extend(entry)
    new_text = "\n".join(new_lines).rstrip() + "\n"
    AGENTS.write_text(new_text, encoding="utf-8")

    print(f"\nAGENTS.md: {len(text):,} → {len(new_text):,} chars")
    print(f"archive: {len(archive)} entries in {len(by_month)} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
