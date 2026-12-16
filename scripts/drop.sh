#!/usr/bin/env bash
# scripts/drop.sh — drop video files into the lib/story media library.
#
#   ./scripts/drop.sh clip1.mp4 clip2.mov        # ingest files
#   ./scripts/drop.sh ~/Downloads/reels/         # ingest a folder
#   ./scripts/drop.sh --move --dry-run ~/vids/   # preview, then move instead of copy
#
# What it does per file:
#   1. validates it's a real video (PyAV can open it)
#   2. sha256s it and skips duplicates already in the index (unless --force)
#   3. copies (or moves) it to $MEDIA_DIR with a collision-safe slug name
#   4. probes metadata with PyAV and writes <name>.json next to it
#   5. appends one line to $MEDIA_DIR/index.jsonl
#   6. prints a summary table
#
# Requires: bash 4+, uv, and lib/story synced (`uv sync --project lib/story`).

set -euo pipefail
shopt -s nullglob

STORY_ROOT="${STORY_ROOT:-lib/story}"
MEDIA_DIR="${MEDIA_DIR:-$STORY_ROOT/media/incoming}"
INDEX="$MEDIA_DIR/index.jsonl"

MOVE=0 DRY=0 FORCE=0
EXT_REGEX='\.(mp4|m4v|mov|mkv|webm|avi|mts|m2ts|ts)$'

usage() { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    -m|--move)  MOVE=1 ;;
    -n|--dry-run) DRY=1 ;;
    -f|--force) FORCE=1 ;;
    -d|--dest)  MEDIA_DIR="$2"; INDEX="$MEDIA_DIR/index.jsonl"; shift ;;
    -h|--help)  usage 0 ;;
    --) shift; break ;;
    -*) echo "unknown flag: $1" >&2; usage 1 ;;
    *)  break ;;
  esac
  shift
done

[[ $# -gt 0 ]] || { echo "error: no input given" >&2; usage 1; }
command -v uv >/dev/null || { echo "error: uv not on PATH" >&2; exit 1; }
[[ -d "$STORY_ROOT" ]] || { echo "error: $STORY_ROOT not found (set STORY_ROOT)" >&2; exit 1; }

# Resolve inputs to absolute paths; expand directories.
inputs=()
for arg in "$@"; do
  if [[ -d "$arg" ]]; then
    for f in "$arg"/*; do
      [[ -f "$f" && "${f,,}" =~ $EXT_REGEX ]] && inputs+=("$(cd "$(dirname "$f")" && pwd)/$(basename "$f")")
    done
  elif [[ -f "$arg" ]]; then
    inputs+=("$(cd "$(dirname "$arg")" && pwd)/$(basename "$arg")")
  else
    echo "skip: not found: $arg" >&2
  fi
done
[[ ${#inputs[@]} -gt 0 ]] || { echo "error: no video files matched" >&2; exit 1; }

mkdir -p "$MEDIA_DIR"
touch "$INDEX"

# The python comes from a FILE, not from stdin: a heredoc on `python -`
# replaces stdin, so the pipe carrying the file list was read as source
# and the script ingested nothing at all.
PY_FILE="$(mktemp -t drop-python).py"
trap 'rm -f "$PY_FILE"' EXIT

cat > "$PY_FILE" <<'PYTHON'
import hashlib, json, os, re, shutil, sys, datetime as dt
from pathlib import Path

media_dir, index_path = Path(sys.argv[1]), Path(sys.argv[2])
move, dry, force = (a == "1" for a in sys.argv[3:6])
paths = [Path(p) for p in sys.stdin.read().splitlines() if p.strip()]

try:
    import av
except ImportError:
    sys.exit("error: PyAV missing — run: uv sync --project lib/story")

def sha256(p, buf=1 << 20):
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(buf), b""):
            h.update(chunk)
    return h.hexdigest()

def probe(p):
    """Container + first video/audio stream metadata. Frame-accurate, no full decode."""
    with av.open(str(p)) as c:
        v = next((s for s in c.streams if s.type == "video"), None)
        a = next((s for s in c.streams if s.type == "audio"), None)
        if v is None:
            raise ValueError("no video stream")
        dur = (c.duration or 0) / 1_000_000 or float(v.duration * v.time_base) if v.duration else 0.0
        meta = {
            "duration_s": round(dur, 3),
            "width": v.codec_context.width,
            "height": v.codec_context.height,
            "fps": round(float(v.average_rate), 3) if v.average_rate else None,
            "v_codec": v.codec_context.name,
            "frames": v.frames or None,
            "audio": None,
        }
        if a is not None:
            meta["audio"] = {
                "codec": a.codec_context.name,
                "sample_rate": a.codec_context.sample_rate,
                "channels": a.codec_context.channels,
            }
        return meta

def slug(p):
    stem = re.sub(r"[^a-z0-9]+", "-", p.stem.lower()).strip("-")[:60] or "clip"
    return f"{stem}-{dt.date.today():%Y%m%d}"

seen = set()
if not force and index_path.exists():
    for line in index_path.read_text().splitlines():
        try: seen.add(json.loads(line)["sha256"])
        except Exception: pass

rows, added, skipped, failed = [], 0, 0, 0
for src in paths:
    try:
        digest = sha256(src)
        if digest in seen and not force:
            rows.append((src.name, "-", "duplicate", "-")); skipped += 1; continue
        meta = probe(src)                       # fail fast before touching disk
    except Exception as e:
        rows.append((src.name, "-", f"FAILED: {type(e).__name__}", str(e)[:40])); failed += 1; continue

    name, n = slug(src) + src.suffix.lower(), 1
    while (media_dir / name).exists() and not force:
        name = f"{slug(src)}-{n}{src.suffix.lower()}"; n += 1
    dst = media_dir / name

    if dry:
        rows.append((src.name, dst.name, "would ingest", f"{meta['duration_s']}s")); continue

    if move: shutil.move(src, dst)
    else:    shutil.copy2(src, dst)

    record = {
        "file": dst.name,
        "sha256": digest,
        "bytes": dst.stat().st_size,
        "source": str(src),
        "ingested_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        **meta,
    }
    dst.with_suffix(dst.suffix + ".json").write_text(json.dumps(record, indent=2))
    with index_path.open("a") as fh:
        fh.write(json.dumps(record) + "\n")

    seen.add(digest); added += 1
    rows.append((src.name, dst.name, "ingested", f"{meta['duration_s']}s {meta['width']}x{meta['height']}"))

w = max((len(r[0]) for r in rows), default=4)
for src, dst, status, info in rows:
    print(f"  {src[:w]:<{w}}  {dst:<34}  {status:<22}  {info}")
print(f"\n  {added} ingested · {skipped} duplicate · {failed} failed"
      f"{'  (dry run)' if dry else ''}  ->  {media_dir}")
sys.exit(1 if failed and not added else 0)
PYTHON

printf '%s\n' "${inputs[@]}" | uv run --quiet --project "$STORY_ROOT" python "$PY_FILE" \
  "$MEDIA_DIR" "$INDEX" "$MOVE" "$DRY" "$FORCE"
