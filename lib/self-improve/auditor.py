#!/usr/bin/env python3
# lib/self-improve/auditor.py
# On-demand project quality auditor.
# Three axes: image quality, prompt structure, text freshness.
#
# Usage:
#   npm run self:audit                        # same as python3 lib/self-improve/auditor.py
#   python3 lib/self-improve/auditor.py [--days 14] [--clip vit-l]
#   python3 lib/self-improve/auditor.py --report-json
#
# Output: logs/self-improve/YYYY-MM-DD-report.{json,md}
#
# CHECKS FOLLOW THE REPO'S CURRENT RULES, NOT THE OCTOBER ONES
#
#   - Prompt text is sent AS-IS; MJ parameters (--ar, --s, --style) live in
#     lib/mj-config.json and are never demanded in a pack (prevention rules
#     PM-2026-10-17-mj-config-respect / send-as-is). FLUX packs carry no MJ
#     flags at all. So "missing --ar" is not a finding, and the old
#     shared-prefix-collapse rule only ever described the obsolete
#     position-based MJ matcher.
#   - the sprint log is split: the newest entries are in docs/sprints/, not
#     only in AGENTS.md — the freshness scan reads BOTH.
#   - the image scan does not police a fixed SD-era resolution allowlist;
#     a legitimately sized 1024x1024 render is not a defect. The one
#     image finding that stays is the <10 KB broken render.

import argparse, base64, json, os, re, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).parent.parent.parent.resolve()
LOG_DIR = REPO / "logs" / "self-improve"
CLIP_VENV = REPO / "lib" / "clip-interrogator" / ".venv" / "bin" / "python"
CLIP_MODULE = "clip_interrogator_app.cli"

TODAY = datetime.now(timezone.utc).date()
DAYS_DEFAULT = 14


# ─── 1. IMAGE QUALITY ───────────────────────────────────────────────────────────

def analyze_images(clip_model=None):
    """Audit rendered images: technical specs + optional CLIP interrogation.

    CLIP is opt-in (--clip flag) because it loads the model fresh per call
    (~60s overhead each time). Pass clip_model="vit-l" to enable.
    """
    flux2_dir = REPO / "assets" / "flux2"
    if not flux2_dir.exists():
        return {"error": f"assets/flux2/ not found at {flux2_dir}"}

    clip_available = CLIP_VENV.exists() if clip_model else False
    if clip_model and not clip_available:
        print("[auditor] CLIP venv not found — skipping visual quality check", file=sys.stderr)

    results = []
    for pack_dir in sorted(flux2_dir.iterdir()):
        if not pack_dir.is_dir() or pack_dir.name == "FLUX.2-klein-4B":
            continue
        pngs = sorted(pack_dir.glob("*.png"))
        if not pngs:
            continue

        # Sample: 1 representative image per pack (first), unless CLIP is on
        # in which case sample 3 so at least one is likely visually clean
        if clip_model:
            sample = pngs if len(pngs) <= 3 else [pngs[0], pngs[len(pngs)//2], pngs[-1]]
        else:
            sample = [pngs[0]] if pngs else []

        for png in pngs:
            sips = _sips_info(png)
            clip_desc = None
            if clip_available and png in sample:
                clip_desc = _clip_interrogate(png, model=clip_model)
            results.append({
                "path": str(png.relative_to(REPO)),
                "size_bytes": sips["size_bytes"],
                "width": sips["width"],
                "height": sips["height"],
                "color_space": sips["color_space"],
                "bit_depth": sips["bit_depth"],
                "clip_description": clip_desc,
                "_clip_sampled": png in sample,
            })

    return results


def _sips_info(png):
    try:
        out = subprocess.check_output(
            ["sips", "-g", "pixelWidth", "-g", "pixelHeight", "-g", "colorSpace", "-g", "depth", str(png)],
            stderr=subprocess.DEVNULL, text=True
        )
        info = {}
        for line in out.splitlines():
            if ": " in line:
                key, val = line.split(": ", 1)
                info[key.strip()] = val.strip()
        size = os.path.getsize(png)
        return {
            "width": int(info.get("pixelWidth", 0)),
            "height": int(info.get("pixelHeight", 0)),
            "color_space": info.get("colorSpace", "unknown"),
            "bit_depth": info.get("depth", "unknown"),
            "size_bytes": size,
        }
    except Exception as e:
        return {"width": 0, "height": 0, "color_space": "unknown", "bit_depth": "unknown", "size_bytes": 0, "error": str(e)}


def _clip_interrogate(png_path, model="vit-l", mode="best"):
    """Run CLIP Interrogator on one image, return description text."""
    if not CLIP_VENV.exists():
        return None  # CLIP not set up; skip silently

    try:
        result = subprocess.run(
            [str(CLIP_VENV), "-m", CLIP_MODULE, "interrogate",
             str(png_path), "--model", model, "--mode", mode, "--json"],
            capture_output=True, text=True, timeout=120, cwd=str(REPO)
        )
        if result.returncode == 0:
            # Banner prints to stderr; parse the last JSON object from stdout
            lines = [l for l in result.stdout.strip().splitlines() if l.startswith("{")]
            if lines:
                data = json.loads(lines[-1])
                # The prompt is the description
                return data.get("prompt", data.get("description", ""))[:500]
        return None
    except Exception:
        return None


# ─── 2. PROMPT STRUCTURAL AUDIT ────────────────────────────────────────────────

# Files that are reference/convention docs, not renderable prompt packs
_EXCLUDED_PACKS = {
    "PROMPT-EXPANSION-FORMAT.md",   # format spec, not prompts
    "STYLE-PRESETS.md",             # style reference list, not prompts
    "south-america-street-graffiti.md",  # zero bullets confirmed
}


def _extract_bullets(text):
    """Extract bullet lines from markdown, joining continuation lines.

    A bullet starts with '- '. Subsequent lines indented with 2+ spaces
    are continuations of the same bullet. Continuation lines do NOT start
    new bullets.
    """
    lines = text.splitlines()
    bullets = []
    current = []
    for line in lines:
        if line.startswith('- '):
            if current:
                bullets.append(' '.join(current))
            current = [line[len('- '):].strip()]
        elif line.startswith('  ') and current:
            # Continuation line (indented with spaces)
            current.append(line.strip())
        else:
            if current:
                bullets.append(' '.join(current))
                current = []
    if current:
        bullets.append(' '.join(current))
    return bullets


def audit_prompts(root=None):
    """Scan all .md prompt packs for structural issues.

    Structural only: duplicate --ar / "--style raw" and a prompt that opens
    with a flag instead of a subject. Missing --ar is NOT an issue — MJ
    parameters live in lib/mj-config.json and prompt text is sent as-is;
    FLUX packs carry no MJ flags at all.
    """
    base = Path(root) if root else REPO
    prompts_dir = base / "assets" / "mural-prompts"
    if not prompts_dir.exists():
        return {"error": f"mural-prompts/ not found at {prompts_dir}"}

    findings = []
    pack_summaries = []

    for pack in sorted(prompts_dir.glob("*.md")):
        if pack.name in _EXCLUDED_PACKS:
            continue
        text = pack.read_text(encoding="utf-8")
        # Strip frontmatter
        text = re.sub(r"^---.*?---\n", "", text, flags=re.DOTALL)
        bullets = _extract_bullets(text)
        if not bullets:
            continue

        pack_issues = []

        for i, bullet in enumerate(bullets, 1):
            # ---ar flag check: a duplicated flag is a defect (the last one
            # silently wins). Its ABSENCE is not — MJ params live in
            # lib/mj-config.json and FLUX packs carry none.
            ar_matches = re.findall(r"--ar\s+(\S+)", bullet)
            if len(ar_matches) > 1:
                pack_issues.append({
                    "bullet": i, "type": "duplicate_ar",
                    "detail": f"--ar appears {len(ar_matches)} times: {' '.join(ar_matches)}"
                })

            # Style flag checks
            style_raw_count = len(re.findall(r"--style\s+raw", bullet))
            if style_raw_count > 1:
                pack_issues.append({
                    "bullet": i, "type": "duplicate_style_raw",
                    "detail": f'"--style raw" appears {style_raw_count} times'
                })

        # Check for bare style clauses at subject position (style before subject)
        for i, bullet in enumerate(bullets, 1):
            stripped = bullet.strip()
            if stripped.startswith("--") or stripped.startswith(","):
                pack_issues.append({
                    "bullet": i, "type": "subject_not_first",
                    "detail": f"Prompt starts with a flag/separator, not a subject: {stripped[:50]}"
                })

        pack_summaries.append({
            "pack": pack.name,
            "bullet_count": len(bullets),
            "issues": pack_issues,
        })
        findings.extend(pack_issues)

    return {
        "total_issues": len(findings),
        "packs": pack_summaries,
        "issue_types": _count_by_type(findings),
    }


def _count_by_type(findings):
    counts = {}
    for f in findings:
        t = f["type"]
        counts[t] = counts.get(t, 0) + 1
    return counts


# ─── 3. TEXT FRESHNESS ─────────────────────────────────────────────────────────

def sprint_dates_in_text(text):
    """ISO dates that head sprint entries in a markdown file.

    Entries normally look like `### 2026-12-16 — sprint 0.134 (...)`, so the
    date is the first thing after the heading marker. `#` vs `###` and a
    hyphen vs an em dash are accepted so one malformed heading does not
    hide a sprint from the freshness scan.
    """
    return re.findall(r"(?m)^#{1,3}\s+(\d{4}-\d{2}-\d{2})\s+[—-]\s+[Ss]print\b", text)


def latest_sprint_date(root=None):
    """The newest sprint date across AGENTS.md and docs/sprints/*.md.

    The sprint log is split: AGENTS.md keeps the pointer and some recent
    entries, the archive month files hold the rest. Reading only AGENTS.md
    reported "last sprint 2026-12-13" while docs/sprints/ already had
    sprint 0.134 on 2026-12-16.
    """
    base = Path(root) if root else REPO
    dates = []
    agents = base / "AGENTS.md"
    if agents.exists():
        dates += sprint_dates_in_text(agents.read_text(encoding="utf-8", errors="replace"))
    sprints_dir = base / "docs" / "sprints"
    if sprints_dir.exists():
        for f in sorted(sprints_dir.glob("*.md")):
            dates += sprint_dates_in_text(f.read_text(encoding="utf-8", errors="replace"))
    return max(dates) if dates else None


def scan_freshness(days=14, root=None):
    """Scan docs for staleness; return changes since N days ago."""
    base = Path(root) if root else REPO
    cutoff = datetime.now(timezone.utc).timestamp() - (days * 86400)
    docs_dir = base / "docs"
    pages_dir = base / "pages"

    stale_docs = []
    recent_changes = []

    # Docs
    if docs_dir.exists():
        for doc in sorted(docs_dir.glob("*.md")):
            mtime = doc.stat().st_mtime
            age_days = (time.time() - mtime) / 86400
            if mtime < cutoff:
                stale_docs.append({
                    "path": str(doc.relative_to(base)),
                    "age_days": round(age_days, 1),
                    "mtime": datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat(),
                })

    # Pages HTML
    if pages_dir.exists():
        for page in sorted(pages_dir.glob("*.html")):
            mtime = page.stat().st_mtime
            age_days = (time.time() - mtime) / 86400
            if mtime < cutoff:
                stale_docs.append({
                    "path": str(page.relative_to(base)),
                    "age_days": round(age_days, 1),
                    "mtime": datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat(),
                })

    # Recent git commits (last N days)
    try:
        result = subprocess.run(
            ["git", "log", f"--since={days} days ago", "--oneline", "--stat=120"],
            capture_output=True, text=True, cwd=str(base), timeout=10
        )
        commit_lines = []
        for line in result.stdout.splitlines():
            if line.startswith("commit "):
                commit_lines = []
            commit_lines.append(line)
            if len(commit_lines) > 200:
                commit_lines = commit_lines[-200:]
        recent_git = result.stdout.strip()
    except Exception as e:
        recent_git = f"git log failed: {e}"

    # Sprint log check — AGENTS.md AND the archived month files.
    last_sprint_date = latest_sprint_date(base)

    return {
        "stale_docs_count": len(stale_docs),
        "stale_docs": stale_docs[:20],  # cap for readability
        "recent_git": recent_git[:3000],  # cap
        "last_sprint_date": last_sprint_date,
        "scan_date": TODAY.isoformat(),
        "days": days,
    }


# ─── 4. RECOMMENDATIONS ───────────────────────────────────────────────────────

def make_recommendations(images, prompts, freshness):
    """Turn raw findings into actionable recommendations."""
    recs = []

    # Image quality
    if isinstance(images, dict) and "error" in images:
        recs.append({"priority": "info", "area": "images", "text": f"Image scan skipped: {images['error']}"})
    elif isinstance(images, list):
        # Only the <10 KB broken-render check. Resolution is NOT policed
        # against a fixed allowlist: legitimately sized 1024x1024 Flux
        # renders were being flagged by Oct SD-era widths (832/624/416).
        bad_size = [r for r in images if r.get("size_bytes", 0) < 10_000]
        if bad_size:
            recs.append({
                "priority": "high",
                "area": "images",
                "text": f"{len(bad_size)} images are suspiciously small (<10 KB) — likely broken renders",
                "examples": [r["path"] for r in bad_size[:5]],
            })

    # Prompts — structural issues only (see audit_prompts docstring).
    pt = prompts.get("issue_types", {})
    total = sum(pt.values())
    if total > 0:
        recs.append({
            "priority": "high" if pt.get("duplicate_ar", 0) else "medium",
            "area": "prompts",
            "text": f"{total} prompt structural issues found across {len(prompts.get('packs', []))} packs",
            "breakdown": pt,
        })

    # Freshness
    if freshness.get("stale_docs_count", 0) > 0:
        recs.append({
            "priority": "low",
            "area": "freshness",
            "text": f"{freshness['stale_docs_count']} docs/pages older than {freshness['days']} days",
            "examples": [d["path"] for d in freshness.get("stale_docs", [])[:5]],
        })
    last_sprint = freshness.get("last_sprint_date")
    if last_sprint:
        days_since = (TODAY - datetime.fromisoformat(last_sprint).date()).days
        if days_since > 14:
            recs.append({
                "priority": "medium",
                "area": "freshness",
                "text": f"Last sprint logged {days_since} days ago ({last_sprint}) — sprint log may need updating",
            })

    return recs


def exit_code(recommendations):
    """1 only when there is a real high finding, else 0."""
    return 1 if any(r.get("priority") == "high" for r in recommendations) else 0


# ─── MAIN ──────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser(description="Project quality auditor — on demand")
    ap.add_argument("--days", type=int, default=DAYS_DEFAULT, help="Days for freshness scan")
    ap.add_argument("--clip", dest="clip_model", nargs="?", const="vit-l", default=None,
                    choices=["vit-l", "vit-h"],
                    help="Enable CLIP visual quality check (slow: loads model per call). "
                         "Defaults to vit-l. Use --clip vit-h for the higher-capacity model.")
    ap.add_argument("--report-json", action="store_true", help="Output JSON report path and exit")
    ap.add_argument("--report-md", action="store_true", help="Output markdown report and exit")
    args = ap.parse_args()

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    report_date = TODAY.isoformat()
    json_path = LOG_DIR / f"{report_date}-report.json"

    print(f"[auditor] scanning image quality …", file=sys.stderr)
    images = analyze_images(clip_model=args.clip_model)

    print(f"[auditor] auditing prompt structure …", file=sys.stderr)
    prompts = audit_prompts()

    print(f"[auditor] scanning text freshness ({args.days} days) …", file=sys.stderr)
    freshness = scan_freshness(args.days)

    print(f"[auditor] building recommendations …", file=sys.stderr)
    recommendations = make_recommendations(images, prompts, freshness)

    report = {
        "date": report_date,
        "days": args.days,
        "images": images,
        "prompts": prompts,
        "freshness": freshness,
        "recommendations": recommendations,
    }

    # Write JSON
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False, default=str)

    # Write markdown summary
    md_path = LOG_DIR / f"{report_date}-report.md"
    _write_markdown(report, md_path)

    if args.report_json:
        print(str(json_path))
        return 0
    if args.report_md:
        print(str(md_path))
        return 0

    # Human-readable summary
    print(f"\n=== Auditor report — {report_date} ===\n")
    for rec in recommendations:
        icon = {"high": "(!)", "medium": "(?)", "low": "(ok)", "info": "(--)"}.get(rec["priority"], "   ")
        print(f"{icon} [{rec['area']}] {rec['text']}")
        if "examples" in rec:
            for ex in rec["examples"]:
                print(f"       → {ex}")
        if "breakdown" in rec:
            for k, v in rec["breakdown"].items():
                print(f"       {k}: {v}")

    print(f"\nFull report: {json_path}")
    print(f"Markdown:     {md_path}")
    return exit_code(recommendations)


def _write_markdown(report, path):
    lines = [
        f"# Quality Auditor Report — {report['date']}",
        "",
        "## Recommendations",
        "",
    ]
    for rec in report.get("recommendations", []):
        icon = {"high": "⚠️", "medium": "❓", "low": "ℹ️", "info": "—"}.get(rec["priority"], "•")
        lines.append(f"### {icon} [{rec['area'].upper()}] {rec['text']}")
        if "examples" in rec:
            for ex in rec["examples"]:
                lines.append(f"- `{ex}`")
        if "breakdown" in rec:
            for k, v in rec["breakdown"].items():
                lines.append(f"  - `{k}`: {v}")
        lines.append("")

    images = report.get("images", [])
    if isinstance(images, list) and images:
        lines += ["## Image Summary", "", f"| Pack | File | Size | Res | Color |", "|---|---|---|---|---|"]
        for img in images[:30]:
            path_str = img.get("path", "")
            size_kb = img.get("size_bytes", 0) // 1024
            w, h = img.get("width", "?"), img.get("height", "?")
            cs = img.get("color_space", "?")
            lines.append(f"| {Path(path_str).parent.name} | {Path(path_str).name} | {size_kb}KB | {w}×{h} | {cs} |")

    freshness = report.get("freshness", {})
    if freshness.get("last_sprint_date"):
        lines += ["", "## Project State", "", f"- Last sprint logged: **{freshness['last_sprint_date']}**"]
    if freshness.get("stale_docs_count"):
        lines.append(f"- {freshness['stale_docs_count']} docs older than {freshness['days']} days")

    path.write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
