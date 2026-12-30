#!/bin/zsh
# install.sh — one-shot macOS install of the MIDI Evolver service (persists in ~/.kai/).
#
#   lib/midi-evolver/scripts/install.sh [--no-launchd] [--feedback "127.0.0.1:9001 192.168.1.42:9001"]
#
# What it does:
#   1. brew install jack boost-python3 meson ninja   (mididings builds against brew's python@3.15)
#   2. runtime venv at ~/.kai/midi-evolver/venv (python@3.15) with midi-evolver + mididings
#      installed there (NOT editable — the runtime lives outside ~/Documents so launchd's
#      TCC rules don't block reading the code). The repo stays the source of truth.
#   3. copies scripts/midi-evolver-service.sh → ~/.kai/scripts/, a CLI shim ~/.kai/scripts/midi-evolver,
#      writes FEEDBACK to ~/.kai/run/midi-evolver.env, renders the launchd plist into
#      ~/Library/LaunchAgents/com.kai.midi-evolver.plist and bootstraps it (KeepAlive).
#      The wrapper starts jackd (-X coremidi -d dummy) on demand and runs the evolver.
#   4. waits for the HTTP API and runs the pre-flight test.
set -u
HERE=${0:A:h}
LIB=${HERE:h}
RUNTIME="$HOME/.kai/midi-evolver"
VENV="$RUNTIME/venv"
LABEL="com.kai.midi-evolver"
RUN_DIR="$HOME/.kai/run"
ENV_FILE="$RUN_DIR/midi-evolver.env"
PLIST_DST="$HOME/Library/LaunchAgents/$LABEL.plist"
SERVICE_SCRIPT="$HOME/.kai/scripts/midi-evolver-service.sh"
NO_LAUNCHD=0
FEEDBACK_ARG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --no-launchd) NO_LAUNCHD=1 ;;
    --feedback) shift; FEEDBACK_ARG="${1:-}" ;;
    *) print -r -- "unknown option $1"; exit 2 ;;
  esac
  shift
done

say()  { print -r -- "-> $*" }
warn() { print -r -- "(!) $*" }

# ------------------------------------------------------------------ 1. brew deps
if ! command -v brew >/dev/null 2>&1; then
  warn "Homebrew is required (jack, boost-python3, meson, ninja)"; exit 1
fi
BREW_PREFIX="$(brew --prefix)"
for f in jack boost-python3 meson ninja; do
  if brew list --formula "$f" >/dev/null 2>&1; then
    say "brew: $f present"
  else
    say "brew install $f"
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install "$f" || { warn "brew install $f failed"; exit 1; }
  fi
done
command -v uv >/dev/null 2>&1 || { warn "uv is required (curl -LsSf https://astral.sh/uv/install.sh | sh)"; exit 1; }

# ------------------------------------------------------------------ 2. runtime venv + package
PYBIN="$(brew --prefix python@3.15)/bin/python3.15"
[ -x "$PYBIN" ] || { warn "python@3.15 not found (boost-python3 builds against it): brew install python@3.15"; exit 1; }
mkdir -p "$RUNTIME"
if [ ! -x "$VENV/bin/python" ]; then
  say "creating runtime venv $VENV ($PYBIN)"
  uv venv -p "$PYBIN" "$VENV" >/dev/null || { warn "uv venv failed"; exit 1; }
fi
if ! "$VENV/bin/python" -c "import _mididings; assert 'jack' in _mididings.available_backends()" 2>/dev/null; then
  say "installing mididings (PyPI sdist, JACK backend) into $VENV"
  CMAKE_PREFIX_PATH="$BREW_PREFIX" uv pip install --python "$VENV/bin/python" mididings 2>&1 | tail -2
fi
say "installing midi-evolver (from $LIB)"
uv pip install --python "$VENV/bin/python" --reinstall-package midi-evolver "$LIB" 2>&1 | tail -1
"$VENV/bin/python" -c "import midi_evolver, _mididings; print('   midi-evolver', midi_evolver.__version__, '· mididings backends', _mididings.available_backends(), '· from', midi_evolver.__file__)" || { warn "import check failed"; exit 1; }

# ------------------------------------------------------------------ 3. ~/.kai scripts + env + launchd
mkdir -p "$RUN_DIR" "$HOME/.kai/scripts" "$HOME/Library/LaunchAgents" "$HOME/.kai/backups/midi-evolver"
cp "$LIB/scripts/midi-evolver-service.sh" "$SERVICE_SCRIPT"
chmod +x "$SERVICE_SCRIPT"
cat > "$HOME/.kai/scripts/midi-evolver" <<EOF
#!/bin/zsh
# CLI shim for the MIDI Evolver service runtime (~/.kai/midi-evolver/venv)
exec "$VENV/bin/python" -m midi_evolver "\$@"
EOF
chmod +x "$HOME/.kai/scripts/midi-evolver"

# feedback targets: --feedback wins, else the existing env file, else the default
FEEDBACK_VALUE="$FEEDBACK_ARG"
if [ -z "$FEEDBACK_VALUE" ] && [ -f "$ENV_FILE" ]; then
  FEEDBACK_VALUE="$(sed -n 's/^FEEDBACK="\(.*\)"$/\1/p' "$ENV_FILE" | head -1)"
fi
[ -z "$FEEDBACK_VALUE" ] && FEEDBACK_VALUE="127.0.0.1:9001"
if [ -f "$ENV_FILE" ]; then
  cp "$ENV_FILE" "$HOME/.kai/backups/midi-evolver/midi-evolver.env.$(date +%Y%m%d-%H%M%S)"
fi
print -r -- "FEEDBACK=\"$FEEDBACK_VALUE\"" > "$ENV_FILE"
say "feedback targets → $ENV_FILE: $FEEDBACK_VALUE"

if [ "$NO_LAUNCHD" = "0" ]; then
  sed -e "s|__SERVICE_SCRIPT__|$SERVICE_SCRIPT|g" -e "s|__HOME__|$HOME|g" -e "s|__FEEDBACK__|$FEEDBACK_VALUE|g" \
      "$LIB/launchd/com.kai.midi-evolver.plist" > "$PLIST_DST"
  say "installed launchd agent: $PLIST_DST"
  launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1
  pkill -f "midi_evolver serve" 2>/dev/null
  sleep 1
  launchctl bootstrap "gui/$(id -u)" "$PLIST_DST" 2>&1 | sed 's/^/   /'
  launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1

  # ---- global hotkeys agent (Carbon RegisterEventHotKey → works in any app, Synesthesia in front or hidden)
  mkdir -p "$HOME/.kai/bin"
  HOTKEYS_SRC="$LIB/../../scripts/twin-hotkeys.swift"
  if command -v swiftc >/dev/null 2>&1 && [ -f "$HOTKEYS_SRC" ]; then
    swiftc -O "$HOTKEYS_SRC" -o "$HOME/.kai/bin/twin-hotkeys" 2>/dev/null && say "compiled ~/.kai/bin/twin-hotkeys" || warn "twin-hotkeys compile failed"
    if [ -x "$HOME/.kai/bin/twin-hotkeys" ]; then
      sed -e "s|__HOTKEYS_BIN__|$HOME/.kai/bin/twin-hotkeys|g" -e "s|__HOME__|$HOME|g" \
          "$LIB/launchd/com.kai.twin-hotkeys.plist" > "$HOME/Library/LaunchAgents/com.kai.twin-hotkeys.plist"
      launchctl bootout "gui/$(id -u)/com.kai.twin-hotkeys" >/dev/null 2>&1
      launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.kai.twin-hotkeys.plist" 2>&1 | sed 's/^/   /'
      launchctl kickstart -k "gui/$(id -u)/com.kai.twin-hotkeys" >/dev/null 2>&1
      say "global hotkeys: ⌃⌥1-5 / ⌃⌥M moods · ⌃⌥B bypass · ⌃⌥X random glitch · ⌃⌥G snap · ⌃⌥R randomize · ⌃⌥C recenter · ⌃⌥E reseed"
    fi
  else
    warn "swiftc not found — skipping the global hotkeys agent"
  fi

  # ---- twin-tools: enable/disable the twin's persistent workers (launchd agents) over HTTP :8766
  TOOLS_SRC="$LIB/../../scripts/twin-tools.py"
  if [ -f "$TOOLS_SRC" ]; then
    cp "$TOOLS_SRC" "$HOME/.kai/bin/twin-tools.py"
    sed -e "s|__HOME__|$HOME|g" "$LIB/launchd/com.kai.twin-tools.plist" > "$HOME/Library/LaunchAgents/com.kai.twin-tools.plist"
    launchctl bootout "gui/$(id -u)/com.kai.twin-tools" >/dev/null 2>&1
    launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.kai.twin-tools.plist" 2>&1 | sed 's/^/   /'
    launchctl kickstart -k "gui/$(id -u)/com.kai.twin-tools" >/dev/null 2>&1
    # restart the hotkeys agent so it picks up the fresh binary + the worker list (⌃⌥⇧1..9 toggles)
    for i in {1..24}; do
      curl -s --max-time 1 http://127.0.0.1:8766/api/health 2>/dev/null | grep -q '"ok":true' && break
      sleep 0.25
    done
    launchctl kickstart -k "gui/$(id -u)/com.kai.twin-hotkeys" >/dev/null 2>&1
    say "twin-tools on http://127.0.0.1:8766 — toggle a worker: /api/do?toggle=<id>  (⌃⌥⇧1..9 in twin-hotkeys)"
  fi

  # ---- twin-mobile: HTTPS server for the phone (Twin Mobile PWA + /pair QR + /evolver-api proxy)
  REPO="$LIB/../.."
  if [ -f "$REPO/scripts/mobile-serve.py" ] && [ -f "$REPO/scripts/qrcodegen.py" ]; then
    cp "$REPO/scripts/mobile-serve.py" "$HOME/.kai/bin/mobile-serve.py"
    cp "$REPO/scripts/qrcodegen.py" "$HOME/.kai/bin/qrcodegen.py"
    # launchd cannot read ~/Documents (TCC) → serve a copy of the pages the phone needs from ~/.kai/mobile-web
    WEB="$HOME/.kai/mobile-web"
    rm -rf "$WEB"; mkdir -p "$WEB/assets" "$WEB/lib"
    cp -R "$REPO/pages" "$WEB/pages"
    cp -R "$REPO/assets/skins" "$WEB/assets/skins"
    cp -R "$REPO/docs" "$WEB/docs"
    cp "$REPO"/lib/*.js "$WEB/lib/" 2>/dev/null
    say "mobile web copy → $WEB ($(du -sh "$WEB" | awk '{print $1}'))"
    sed -e "s|__HOME__|$HOME|g" "$LIB/launchd/com.kai.twin-mobile.plist" > "$HOME/Library/LaunchAgents/com.kai.twin-mobile.plist"
    launchctl bootout "gui/$(id -u)/com.kai.twin-mobile" >/dev/null 2>&1
    launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.kai.twin-mobile.plist" 2>&1 | sed 's/^/   /'
    launchctl kickstart -k "gui/$(id -u)/com.kai.twin-mobile" >/dev/null 2>&1
    for i in {1..48}; do
      curl -sk --max-time 2 https://127.0.0.1:8443/api/pair/status 2>/dev/null | grep -q '"ok":true' && break
      sleep 0.25
    done
    if curl -sk --max-time 2 https://127.0.0.1:8443/api/pair/status 2>/dev/null | grep -q '"ok":true'; then
      say "twin-mobile on https://<lan-ip>:8443 — open /pair on the computer and scan the QR with the phone"
    else
      warn "twin-mobile did not answer on https://127.0.0.1:8443 — see $RUN_DIR/twin-mobile.log"
    fi
  fi
else
  say "skipping launchd (--no-launchd); start manually: ~/.kai/scripts/midi-evolver-service.sh start"
fi

# ------------------------------------------------------------------ 4. wait + preflight
for i in {1..60}; do
  curl -s --max-time 1 "http://127.0.0.1:8765/api/health" 2>/dev/null | grep -q '"ok":true' && break
  sleep 0.25
done
if curl -s --max-time 2 "http://127.0.0.1:8765/api/health" 2>/dev/null | grep -q '"ok":true'; then
  say "evolver is up on http://127.0.0.1:8765"
else
  warn "evolver did not answer on :8765 — see $RUN_DIR/midi-evolver.log and $RUN_DIR/midi-evolver.launchd.log"
  exit 1
fi
say "running pre-flight"
"$VENV/bin/python" -m midi_evolver preflight 2>/dev/null | tail -20
