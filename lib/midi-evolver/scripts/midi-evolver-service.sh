#!/bin/zsh
# midi-evolver-service.sh — run / start / stop / restart / status the MIDI evolver.
#
#   run      foreground mode for launchd: make sure jackd (CoreMIDI slave) is up,
#            then exec the evolver (logs to ~/.kai/run/midi-evolver.log)
#   start    launchd agent if installed, else nohup `run` in the background
#   stop     stop the evolver (jackd is left running)
#   restart  stop + start
#   status   health (jackd, process, HTTP state, launchd)
#   jack     only start jackd if it is not running
#
# The runtime venv lives at ~/.kai/midi-evolver/venv (installed by scripts/install.sh;
# outside ~/Documents so launchd's TCC rules don't block reading the code).
# If a repo-local .venv exists (dev), it is used instead — unless MIDI_EVOLVER_VENV is set.
#
# env file (optional): ~/.kai/run/midi-evolver.env   e.g.  FEEDBACK="127.0.0.1:9001 192.168.1.42:9001"
set -u

HERE=${0:A:h}
LIB=${HERE:h}
if [ -n "${MIDI_EVOLVER_VENV:-}" ]; then
  VENV="$MIDI_EVOLVER_VENV"
elif [ -x "$LIB/.venv/bin/python" ]; then
  VENV="$LIB/.venv"
else
  VENV="$HOME/.kai/midi-evolver/venv"
fi
PY="$VENV/bin/python"
LABEL="com.kai.midi-evolver"
JACKD="${JACKD:-/opt/homebrew/opt/jack/bin/jackd}"
JACK_SERVER="${JACK_SERVER:-kai-midi}"
RUN_DIR="${MIDI_EVOLVER_RUNDIR:-$HOME/.kai/run}"
LOG="$RUN_DIR/midi-evolver.log"
JACK_LOG="$RUN_DIR/jackd.log"
ENV_FILE="$RUN_DIR/midi-evolver.env"
PLIST_DST="$HOME/Library/LaunchAgents/$LABEL.plist"
HTTP="${MIDI_EVOLVER_HTTP:-http://127.0.0.1:8765}"

mkdir -p "$RUN_DIR"
FEEDBACK="${FEEDBACK:-}"
[ -f "$ENV_FILE" ] && source "$ENV_FILE"

jack_pid() { pgrep -f "jackd .*-n $JACK_SERVER" | head -1; }
evolver_pid() { pgrep -f "midi_evolver serve" | head -1; }

ensure_jack() {
  if [ -n "$(jack_pid)" ]; then
    return 0
  fi
  if [ ! -x "$JACKD" ]; then
    print -r -- "(!) jackd not found at $JACKD — install with: brew install jack"
    return 1
  fi
  print -r -- "-> starting jackd ($JACK_SERVER, CoreMIDI slave, dummy audio driver)"
  (nohup "$JACKD" -n "$JACK_SERVER" -X coremidi -d dummy -r 48000 -p 256 >> "$JACK_LOG" 2>&1 &)
  for i in {1..20}; do
    [ -n "$(jack_pid)" ] && break
    sleep 0.25
  done
  [ -n "$(jack_pid)" ] && print -r -- "   jackd pid $(jack_pid)" || print -r -- "(!) jackd did not start — see $JACK_LOG"
}

cmd_run() {
  ensure_jack || true
  if [ ! -x "$PY" ]; then
    print -r -- "(!) evolver venv missing at $VENV — run lib/midi-evolver/scripts/install.sh"
    exit 1
  fi
  local args=(-u -m midi_evolver serve)
  local slice
  for slice in ${=FEEDBACK}; do
    args+=(--feedback "$slice")
  done
  print -r -- "$(date '+%H:%M:%S') midi-evolver-service run: venv=${VENV} jack=${JACK_SERVER} feedback=[${FEEDBACK}]" >> "$LOG"
  cd "$HOME" || exit 1
  exec "$PY" "${args[@]}" >> "$LOG" 2>&1
}

launchd_loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

cmd_start() {
  if launchd_loaded; then
    print -r -- "-> launchd agent $LABEL is loaded — kickstarting it"
    launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1
  elif [ -f "$PLIST_DST" ]; then
    print -r -- "-> bootstrapping launchd agent $LABEL"
    launchctl bootstrap "gui/$(id -u)" "$PLIST_DST" 2>&1 | sed 's/^/   /'
    launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1
  else
    if [ -n "$(evolver_pid)" ]; then
      print -r -- "-> evolver already running (pid $(evolver_pid))"
      return 0
    fi
    print -r -- "-> starting evolver in the background (no launchd agent — run scripts/install.sh to install it)"
    (nohup /bin/zsh "$0" run >/dev/null 2>&1 &)
    sleep 0.4
  fi
  for i in {1..40}; do
    if curl -s --max-time 1 "$HTTP/api/health" 2>/dev/null | grep -q '"ok":true'; then
      print -r -- "-> evolver is up: pid $(evolver_pid) · $HTTP"
      return 0
    fi
    sleep 0.25
  done
  print -r -- "(!) evolver did not answer on $HTTP within 10 s — see $LOG"
  return 1
}

cmd_stop() {
  if launchd_loaded; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1
  fi
  local p; p=$(evolver_pid)
  if [ -n "$p" ]; then
    kill "$p" 2>/dev/null
    for i in {1..20}; do [ -z "$(evolver_pid)" ] && break; sleep 0.25; done
    [ -n "$(evolver_pid)" ] && kill -9 "$(evolver_pid)" 2>/dev/null
  fi
  print -r -- "-> evolver stopped (jackd pid $(jack_pid) left running)"
}

cmd_status() {
  local rj="" rp="" text
  rj=$(jack_pid); rp=$(evolver_pid)
  print -r -- "jackd:      ${rj:-not running} (server $JACK_SERVER)"
  print -r -- "evolver:    ${rp:-not running}  (venv ${VENV})"
  if text=$(curl -s --max-time 2 "$HTTP/api/state" 2>/dev/null); then
    print -r -- "$text" | "$PY" -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception as e:
    print("api:        unreadable", e); raise SystemExit
print("api:        v%s · bypass=%s · c=%.2f s=%.2f d=%.2f k=%.2f g=%.2f · %s targets · out=%s · events=%s" % (
    d.get("version"), d.get("bypass"), d.get("complexity", 0), d.get("speed", 0), d.get("depth", 0),
    d.get("chaos", 0), d.get("glide", 0), d.get("targets", {}).get("count"),
    "connected" if d.get("output", {}).get("connected") else "OFFLINE", d.get("events_sent")))
'
  else
    print -r -- "api:        not reachable at $HTTP"
  fi
  if launchd_loaded; then print -r -- "launchd:    $LABEL loaded"; else print -r -- "launchd:    agent not loaded"; fi
}

case "${1:-status}" in
  run)      cmd_run ;;
  start)    cmd_start ;;
  stop)     cmd_stop ;;
  restart)  cmd_stop; sleep 0.5; cmd_start ;;
  status)   cmd_status ;;
  jack)     ensure_jack ;;
  *)        print -r -- "usage: $0 run|start|stop|restart|status|jack"; exit 2 ;;
esac
