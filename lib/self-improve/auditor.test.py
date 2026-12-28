#!/usr/bin/env python3
"""lib/self-improve/auditor.test.py — the self-improvement auditor, checked.

The auditor is the twin's own verdict on itself. It was written 2026-10-21
and then left alone while the repo moved: by 2026-12-28 it reported 286
"missing --ar" prompts (MJ parameters live in config and prompt text is
sent as-is), an 11-pack "shared prefix collapse" (the obsolete positional
MJ matcher), a "non-standard resolution" list (12 legitimate 1024x1024
renders against an SD-era allowlist), and "last sprint 15 days ago" (it
only read AGENTS.md; the sprint log is archived in docs/sprints/).

These checks pin the CORRECTED policy:

  1. prompt structure: duplicate --ar / duplicate "--style raw" / a prompt
     that starts with a flag are findings; a missing --ar is NOT;
  2. freshness reads AGENTS.md AND docs/sprints/*.md and takes the newest
     dated sprint heading;
  3. image audit keeps the <10 KB broken-render check and does NOT police
     resolution;
  4. the exit code is 1 only for a real high finding.

Pure local work — temp fixtures only, no network, no repo writes.
"""

import importlib.util
import sys
import tempfile
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("auditor", HERE / "auditor.py")
auditor = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(auditor)

passed = 0
failures = []


def check(cond, label):
    global passed
    if cond:
        print(f"  ok   {label}")
        passed += 1
    else:
        print(f"  FAIL {label}")
        failures.append(label)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# ---------------------------------------------------------------------------
print("\n[auditor: bullet extraction]")
# ---------------------------------------------------------------------------
text = "\n".join([
    "# A pack",
    "",
    "- first prompt",
    "  continues on an indented line",
    "- second prompt",
    "  also continues",
    "",
    "not a bullet",
])
bullets = auditor._extract_bullets(text)
check(len(bullets) == 2, f"two bullets extracted (got {len(bullets)})")
check(bullets[0] == "first prompt continues on an indented line",
      "an indented continuation joins its bullet")
check(bullets[1] == "second prompt also continues", "the second bullet joins too")

# ---------------------------------------------------------------------------
print("\n[auditor: prompt structure follows the config rule, not the old one]")
# ---------------------------------------------------------------------------
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    prompts = root / "assets" / "mural-prompts"
    prompts.mkdir(parents=True)

    # A FLUX pack: no MJ flags at all, shared opening word. This is the
    # pack shape that used to be reported as 286 missing --ar + 11 high.
    write(prompts / "flux-pack.md", "\n".join([
        "# flux pack",
        "- a cubist still life, morning light",
        "- a cubist street, evening rain",
        "- a cubist interior, one lamp",
    ]))
    result = auditor.audit_prompts(root)
    check(result["total_issues"] == 0,
          f"a FLUX pack with no --ar has no issues (got {result['total_issues']})")
    check("missing_ar" not in result["issue_types"],
          "missing_ar is not an issue type any more")
    check("shared_prefix_collapse" not in result["issue_types"],
          "shared_prefix_collapse is not an issue type any more")

    # A duplicated --ar IS a defect: the last value silently wins.
    write(prompts / "dup-ar.md", "- a river at dusk --ar 16:9 --ar 3:4")
    dup = auditor.audit_prompts(root)
    check(dup["issue_types"].get("duplicate_ar") == 1,
          "a duplicated --ar is still flagged")

    write(prompts / "dup-style.md", "- a river at dusk --style raw --style raw")
    dup_style = auditor.audit_prompts(root)
    check(dup_style["issue_types"].get("duplicate_style_raw") == 1,
          "a duplicated --style raw is flagged")

    write(prompts / "flag-first.md", "- --ar 16:9 a river at dusk")
    first = auditor.audit_prompts(root)
    check(first["issue_types"].get("subject_not_first") == 1,
          "a prompt that opens with a flag is flagged")

    # A missing directory is an error dict, not a crash.
    empty_root = root / "no-assets"
    empty_root.mkdir()
    err = auditor.audit_prompts(empty_root)
    check(isinstance(err, dict) and "error" in err,
          "a missing mural-prompts dir returns an error dict")

# ---------------------------------------------------------------------------
print("\n[auditor: the last sprint is read from BOTH AGENTS.md and the archive]")
# ---------------------------------------------------------------------------
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root / "docs" / "sprints").mkdir(parents=True)
    write(root / "AGENTS.md", "### 2026-01-05 — sprint 0.1 (old inline)\n")
    write(root / "docs" / "sprints" / "2026-02.md", "\n".join([
        "# sprint log",
        "### 2026-02-01 — sprint 0.2 (archived entry)",
        "body",
    ]))
    check(auditor.latest_sprint_date(root) == "2026-02-01",
          "the archive date beats the older inline AGENTS.md date")

    # The malformed historical heading (no date) must not hide real dates.
    write(root / "docs" / "sprints" / "2026-03.md",
          "# Sprint 0.3 — no date on this one\n")
    check(auditor.latest_sprint_date(root) == "2026-02-01",
          "an undated heading is ignored, not treated as newest")

    # Hyphen or em dash, # / ## / ### : any heading level counts.
    write(root / "docs" / "sprints" / "2026-04.md",
          "## 2026-04-10 - sprint 0.4 (hyphen, level 2)\n")
    check(auditor.latest_sprint_date(root) == "2026-04-10",
          "a hyphen-separated level-2 heading is accepted")
    check(auditor.latest_sprint_date(root / "missing") is None,
          "no sprint log anywhere returns None, not a crash")

# ---------------------------------------------------------------------------
print("\n[auditor: images — broken size yes, resolution no]")
# ---------------------------------------------------------------------------
normal_1024 = [{"path": "assets/flux2/face-styles-cinematic/01.png",
                "width": 1024, "height": 1024, "size_bytes": 2_000_000}]
recs = auditor.make_recommendations(normal_1024, {"issue_types": {}, "packs": []},
                                    {"stale_docs_count": 0, "days": 14})
check(not any(r["area"] == "images" for r in recs),
      "a 1024x1024 render is not flagged as non-standard resolution")

tiny = [{"path": "assets/flux2/pack/broken.png", "width": 1024, "height": 1024,
         "size_bytes": 512}]
recs = auditor.make_recommendations(tiny, {"issue_types": {}, "packs": []},
                                    {"stale_docs_count": 0, "days": 14})
img_recs = [r for r in recs if r["area"] == "images"]
check(len(img_recs) == 1 and img_recs[0]["priority"] == "high",
      "a <10 KB image is a high finding")
check(auditor.exit_code(recs) == 1,
      "a real high finding makes the exit code 1")

# A missing assets dir becomes an info note, not a finding.
recs = auditor.make_recommendations({"error": "no such dir"},
                                    {"issue_types": {}, "packs": []},
                                    {"stale_docs_count": 0, "days": 14})
check(recs and recs[0]["priority"] == "info",
      "an image scan error is info, not high")
check(auditor.exit_code(recs) == 0, "an info-only report exits 0")

# ---------------------------------------------------------------------------
print("\n[auditor: prompt findings and priorities]")
# ---------------------------------------------------------------------------
recs = auditor.make_recommendations(
    [],
    {"issue_types": {"duplicate_ar": 1}, "packs": [{"pack": "x.md", "issues": []}]},
    {"stale_docs_count": 0, "days": 14},
)
check(any(r["area"] == "prompts" and r["priority"] == "high" for r in recs),
      "a duplicate --ar prompt finding is high")
check(auditor.exit_code(recs) == 1, "a high prompt finding exits 1")

recs = auditor.make_recommendations(
    [],
    {"issue_types": {"subject_not_first": 2}, "packs": [{"pack": "x.md", "issues": []}]},
    {"stale_docs_count": 0, "days": 14},
)
check(any(r["area"] == "prompts" and r["priority"] == "medium" for r in recs),
      "a non-duplicate-ar prompt finding is medium")
check(auditor.exit_code(recs) == 0, "a medium-only prompt finding exits 0")

# ---------------------------------------------------------------------------
print("\n[auditor: sprint-log freshness]")
# ---------------------------------------------------------------------------
today = auditor.TODAY


def fresh_report(last, days_ago):
    dated = auditor.TODAY - __import__("datetime").timedelta(days=days_ago)
    recs = auditor.make_recommendations(
        [],
        {"issue_types": {}, "packs": []},
        {"stale_docs_count": 0, "last_sprint_date": dated.isoformat(), "days": 14},
    )
    return [r for r in recs if r["area"] == "freshness"]


check(fresh_report(None, 5) == [],
      "a sprint logged 5 days ago raises no freshness warning")
late = fresh_report(None, 20)
check(any(r["priority"] == "medium" and "20 days ago" in r["text"] for r in late),
      "a sprint logged 20 days ago raises the medium warning")

# ---------------------------------------------------------------------------
print(f"\n[auditor.test] passed: {passed}, failed: {len(failures)}")
if failures:
    for f in failures:
        print(f"  FAILED: {f}")
    sys.exit(1)
sys.exit(0)
