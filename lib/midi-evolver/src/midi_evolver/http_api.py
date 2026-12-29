"""Small HTTP API for the evolver — what the twin page (pages/midi-evolver.html) talks to.

    GET  /api/health      → {"ok": true}
    GET  /api/state       → full state (params, smoothed values, targets, counters…)
    GET  /api/preflight   → runs the pre-flight checks and returns {ok, checks:[…]}
    GET  /api/do?...      → one-line quick action (iOS/macOS Shortcuts, global hotkeys, browser bookmarks):
                            ?preset=1..5 · ?glitch=snap|jump|… · ?bypass=toggle|on|off ·
                            ?reseed · ?center · ?randomize · ?reset · ?complexity=0..1&speed=… (params too)
    POST /api/params      → {"complexity":0..1,"speed":0..1,"bypass":bool}  (any subset)
    POST /api/reset       → back to the defaults (0.5 / 0.4 / bypass off)
    POST /api/cc          → {"channel":0,"cc":21,"value":64} or {"ccs":[…]} — raw CC out ("media channels")

CORS is wide open (``*``) because the page may be served from GitHub Pages,
the local static server, or the Twin OS shell.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Optional
from urllib.parse import parse_qs, urlsplit


class _Handler(BaseHTTPRequestHandler):
    server_version = "midi-evolver/1.0"
    protocol_version = "HTTP/1.1"

    # --- plumbing -----------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:   # quiet by default
        app = getattr(self.server, "app", None)
        log = getattr(app, "log", None)
        if log:
            log("http: " + (fmt % args))

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")

    def _json(self, code: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> Dict[str, Any]:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        raw = self.rfile.read(min(n, 65536)) if n > 0 else b""
        if not raw:
            return {}
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("JSON body must be an object")
        return data

    # --- verbs --------------------------------------------------------------
    def do_OPTIONS(self) -> None:                       # noqa: N802
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:                           # noqa: N802
        app = self.server.app
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path == "/api/health":
            self._json(200, {"ok": True, "service": "midi-evolver"})
        elif path == "/api/state":
            self._json(200, app.state_json())
        elif path == "/api/preflight":
            try:
                self._json(200, app.preflight())
            except Exception as exc:                   # pragma: no cover
                self._json(500, {"ok": False, "error": str(exc)})
        elif path == "/api/do":
            try:
                self._json(200, self._quick_action(app, urlsplit(self.path).query))
            except Exception as exc:
                self._json(400, {"ok": False, "error": str(exc)})
        elif path == "/":
            self._json(200, {"service": "midi-evolver", "endpoints": ["/api/state", "/api/params", "/api/preflight"]})
        else:
            self._json(404, {"ok": False, "error": "not found"})

    def _quick_action(self, app: Any, query: str) -> Dict[str, Any]:
        """GET /api/do?preset=2 — one URL per button for Shortcuts / hotkeys."""
        flat = {k: v[-1] for k, v in parse_qs(query).items() if v}
        result: Dict[str, Any] = {}
        if "preset" in flat:
            result = app.do_action("preset", flat["preset"], source="http")
        elif "glitch" in flat:
            result = app.do_action("glitch", flat["glitch"], source="http")
        elif "reseed" in flat:
            result = app.do_action("reseed", None, source="http")
        elif "center" in flat:
            result = app.do_action("center", None, source="http")
        elif "randomize" in flat:
            result = app.do_action("randomize", None, source="http")
        elif "reset" in flat:
            result = app.do_action("reset", None, source="http")
        elif "bypass" in flat:
            b = str(flat["bypass"]).strip().lower()
            if b in ("toggle", "press", ""):
                val = not bool(app.state.raw()["bypass"])
            else:
                val = b in ("1", "on", "true", "yes")
            result = {"changed": app.set_params({"bypass": val}, source="http")}
        updates = {k: flat[k] for k in ("complexity", "speed", "depth", "chaos", "glide") if k in flat}
        changed = app.set_params(updates, source="http") if updates else {}
        state = app.state_json()
        return {"ok": "error" not in result, "result": result or None, "changed": changed,
                "preset": state.get("preset"), "preset_name": state.get("preset_name"),
                "bypass": state.get("bypass")}

    def do_POST(self) -> None:                          # noqa: N802
        app = self.server.app
        path = self.path.split("?", 1)[0].rstrip("/")
        try:
            if path == "/api/params":
                body = self._read_json()
                if "action" in body:
                    result = app.do_action(body["action"], body.get("value"), source="http")
                    self._json(200, {"ok": "error" not in result, "result": result, "state": app.state_json()})
                else:
                    changed = app.set_params(body, source="http")
                    self._json(200, {"ok": True, "changed": changed, "state": app.state_json()})
            elif path == "/api/cc":
                body = self._read_json()
                items = body.get("ccs") if isinstance(body.get("ccs"), list) else [body]
                sent = 0
                for it in items[:64]:
                    if not isinstance(it, dict) or "cc" not in it:
                        continue
                    if app.send_raw_cc(it.get("channel", 0), it["cc"], it.get("value", 0)):
                        sent += 1
                self._json(200, {"ok": True, "sent": sent})
            elif path == "/api/reset":
                app.reset_state(source="http")
                self._json(200, {"ok": True, "state": app.state_json()})
            else:
                self._json(404, {"ok": False, "error": "not found"})
        except Exception as exc:
            self._json(400, {"ok": False, "error": str(exc)})


class ControlServer:
    """Runs the ThreadingHTTPServer on a daemon thread."""

    def __init__(self, app: Any, host: str = "127.0.0.1", port: int = 8765) -> None:
        self.app = app
        self.host = host
        self.port = port
        self.httpd: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self.error: Optional[str] = None

    def start(self) -> "ControlServer":
        try:
            httpd = ThreadingHTTPServer((self.host, self.port), _Handler)
            httpd.daemon_threads = True
            httpd.app = self.app
            self.httpd = httpd
            self.port = httpd.server_address[1]
            self._thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.25},
                                             name="http-api", daemon=True)
            self._thread.start()
        except Exception as exc:
            self.error = str(exc)
        return self

    def stop(self) -> None:
        if self.httpd:
            try:
                self.httpd.shutdown()
                self.httpd.server_close()
            except Exception:
                pass
