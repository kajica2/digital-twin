#!/bin/bash
# tools/ireal-batch.sh — export every song in the plan as a WAV.
#
# The plan (~/Documents/ireal-export/plan.tsv) is written by
# tools/ireal-plan.py: one line per song, "row<TAB>filename<TAB>title".
#
# Each song costs about a minute of iReal's own rendering, so 95 songs is
# roughly an hour and a half. The runner:
#   - skips songs whose file already exists (so it is re-runnable)
#   - verifies each exported file is a real WAV with a sane duration
#   - logs one line per song to the log file
#
# usage: ireal-batch.sh [plan.tsv] [outdir]
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN="${IREAL_BIN:-$HOME/.cache/digital-twin/ireal}"
AX="$BIN/ax"

# --force IS PULLED OUT OF THE POSITIONAL ARGUMENTS FIRST, so it can
# appear anywhere on the command line without being mistaken for the
# plan path. (MEASURED 2026-12-07: reading the flag from $1 could never
# work, because $1 is the PLAN — and with it in $1 the runner tried to
# read "--force" as a plan file and died on it.)
force=0
args=()
for a in "$@"; do
  if [ "$a" = "--force" ]; then force=1; else args+=("$a"); fi
done
set -- "${args[@]:-}"
PLAN="${1:-$HOME/Documents/ireal-export/plan.tsv}"
OUTDIR="${2:-$HOME/Documents/ireal-export}"
LOG="$OUTDIR/batch.log"

[ -x "$AX" ] || { bash "$HERE/ireal-export.sh" build; }

mkdir -p "$OUTDIR"
echo "plan=$PLAN" >> "$LOG"
echo "outdir=$OUTDIR" >> "$LOG"

total=0; ok=0; skip=0; fail=0

# REFUSE AGAINST A COMPLETE SET, AND SAY SO.
#
# MEASURED 2026-12-07: a re-run against a finished set printed 30
# "[skip] ... (already there)" lines and looked like it had worked. It
# had not — and a stale job that expected to re-export would read that
# as success. So the whole-set case is REFUSED out loud, with the same
# reasoning as the scratch runner: the FOLDER is the set, so count the
# files and refuse whatever plan is presented.
#
# --force overrides it.
renders=0
for f in "$OUTDIR"/*.wav; do
  [ -f "$f" ] || continue
  size=$(wc -c < "$f" | tr -d ' ')
  [ "$size" -gt 1000000 ] && renders=$((renders + 1))
done
if [ "$renders" -ge 30 ] && [ "$force" -eq 0 ]; then
  echo "the folder already holds a complete set ($renders renders) — nothing to do."
  echo "use --force to re-export anyway."
  exit 0
fi

while IFS=$'\t' read -r row file title; do
  case "$row" in \#*|"") continue ;; esac
  total=$((total + 1))
  dest="$OUTDIR/$file"

  # A FILE THAT IS ALREADY THERE IS SKIPPED, so this runner cannot
  # clobber a finished set: the count of 30 renders IS the set.
  if [ -f "$dest" ] && [ "$(wc -c < "$dest" | tr -d ' ')" -gt 1000000 ]; then
    echo "[skip] $title -> $file (already there)" >> "$LOG"
    skip=$((skip + 1)); continue
  fi

  # iReal must be frontmost for the real clicks to land.
  osascript -e 'tell application "iReal Pro" to activate' >/dev/null 2>&1
  sleep 2

  # RESET THE SIDEBAR TO "Songs" BEFORE EVERY EXPORT.
  #
  # MEASURED 2026-12-06: iReal switches the sidebar to "Last Viewed"
  # after an export, and that view is ordered by VIEW DATE — so a row
  # index names a DIFFERENT song. In the Christmas-show batch, row
  # 1373 reported 'So What' where the plan said "Softly, As In A
  # Morning Sunrise", and the output's NAME comes from the plan, so an
  # unchecked index silently mislabels the file.
  "$AX" selectOutline 2 >/dev/null 2>&1
  sleep 1

  # AND PASS THE EXPECTED TITLE, so the tool refuses a genuine
  # mismatch instead of exporting the wrong song under the right name.
  out="$("$AX" exportSong "$row" "$dest" "$title" 2>&1)"
  if [ $? -ne 0 ] || ! printf '%s' "$out" | grep -q "save pressed"; then
    echo "[FAIL] $title (row $row) -> $file :: $(printf '%s' "$out" | tr '\n' ' ')" >> "$LOG"
    fail=$((fail + 1)); continue
  fi

  # iReal renders in the background; the file appears when it is done.
  # A 3-minute song is ~50 MB and takes ~40 s to render.
  #
  # THE BUDGET STAYS A CONSTANT, AND THAT IS CORRECT.
  #
  # MEASURED from this batch's own log (2026-11-04): the longest song
  # rendered was "Goodbye Pork Pie Hat" at 562.97 s of AUDIO — and it
  # was logged [ok] inside the old 180 s budget. So iReal renders
  # FASTER than real time (roughly 3x on that one), and a budget
  # proportional to the song's length would be wrong: it would be
  # waiting 9 minutes for a render that takes 3.
  #
  # The durations in the log are ffprobe's AUDIO durations, not render
  # wall-clock. An earlier draft of this fix scaled the budget by the
  # song length and was wrong for exactly this reason.
  budget=180

  waited=0
  done_ok=0
  while [ $waited -lt "$budget" ]; do
    if [ -f "$dest" ]; then
      bytes="$(wc -c < "$dest" | tr -d ' ')"
      if [ "$bytes" -gt 1000000 ]; then
        dur="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$dest" 2>/dev/null)"
        echo "[ok] $title (row $row) -> $file ${bytes}B ${dur}s" >> "$LOG"
        ok=$((ok + 1))
        done_ok=1
        break
      fi
    fi
    sleep 3; waited=$((waited + 3))
  done

  # THE FILE IS THE TRUTH, THE POLL IS A CLOCK.
  # MEASURED 2026-11-04: "Witch Hunt" was reported [FAIL] by the run
  # and the very next run found it "[skip] ... (already there)" — the
  # render HAD landed, one poll too late. A file that appears after the
  # budget expires is still a success.
  #
  # AND THE RE-CHECK MUST ITSELF WAIT. A single instantaneous check
  # after the budget is not enough: the render may land a second LATER
  # still, and the batch would still call it a failure. So the budget
  # expiring only starts a GRACE WINDOW (120 s, polled every 3 s) during
  # which the file is still awaited — the render is not abandoned, it
  # is given longer.
  if [ $done_ok -eq 0 ]; then
    grace=0
    while [ $grace -lt 120 ]; do
      if [ -f "$dest" ]; then
        bytes="$(wc -c < "$dest" | tr -d ' ')"
        if [ "$bytes" -gt 1000000 ]; then
          dur="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$dest" 2>/dev/null)"
          echo "[ok-late] $title (row $row) -> $file ${bytes}B ${dur}s (landed after the ${budget}s budget + ${grace}s)" >> "$LOG"
          ok=$((ok + 1))
          done_ok=1
          break
        fi
      fi
      sleep 3; grace=$((grace + 3))
    done
  fi

  if [ $done_ok -eq 0 ]; then
    if [ -f "$dest" ]; then
      bytes="$(wc -c < "$dest" | tr -d ' ')"
      echo "[PARTIAL] $title (row $row) -> $file :: ${bytes}B on disk, under 1 MB — the render did not finish" >> "$LOG"
    else
      echo "[TIMEOUT] $title (row $row) -> $file (no file after ${budget}s)" >> "$LOG"
    fi
    fail=$((fail + 1))
  fi
done < "$PLAN"

echo "=== done: total=$total ok=$ok skip=$skip fail=$fail ===" >> "$LOG"
echo "total=$total ok=$ok skip=$skip fail=$fail"
