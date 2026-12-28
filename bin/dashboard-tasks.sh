#!/bin/bash
# bin/dashboard-tasks.sh — LaunchAgent wrapper for lib/dashboard-tasks.js
#
# Keeps the chatgpt.site task dashboards populated: reads the KAI OS
# workspace (the live backlog) and mirrors any missing tasks into the
# Chief of Staff. Idempotent — a run with nothing new creates nothing.
#
# The network calls run in the user's signed-in Chrome through the
# `browse` relay, because the chatgpt.site session is an HttpOnly cookie
# that a plain Node fetch does not have. So this needs the browse relay
# (it starts on demand) and the connected browser. If the browser is not
# connected the run fails loudly and logs it — the next beat retries.
#
# Pair with com.kaidjuric.digital-twin.dashboard-tasks.plist (hourly).

set -e

REPO="$HOME/digital-twin"

NODE_BIN=""
for candidate in \
  "$HOME/.hermes/node/bin/node" \
  "$HOME/.nvm/versions/node/v22.22.3/bin/node" \
  /opt/homebrew/bin/node \
  /usr/local/bin/node \
  /usr/bin/node; do
  if [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
    break
  fi
done
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi
if [ -z "$NODE_BIN" ]; then
  echo "FATAL: no node binary found on PATH" >&2
  exit 1
fi

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

mkdir -p "$REPO/logs"

exec "$NODE_BIN" "$REPO/lib/dashboard-tasks.js" sync --json
