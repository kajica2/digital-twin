#!/usr/bin/env python3
"""mobile-serve.py — serve the twin over HTTPS for the phone (Twin Mobile).

Why HTTPS: iOS Safari / Chrome only expose the gyroscope (DeviceOrientation /
DeviceMotion) and the microphone (getUserMedia) to secure contexts. On plain
http://<lan-ip>:5173 the Twin Mobile page loads, but "Enable motion sensors" /
"Start microphone" are refused by the browser.

What it does:
  * serves the repo (static files) on https://<lan-ip>:8443/
  * reverse-proxies /evolver-api/*  ->  http://127.0.0.1:8765/*  so the page
    (loaded over https) can talk to the MIDI Evolver without mixed-content
    blocking: the page automatically uses location.origin + '/evolver-api'
    when its protocol is https.
  * self-signed certificate in ~/.kai/certs/mobile.{crt,key} (openssl), with
    SANs for localhost / 127.0.0.1 / the LAN IP. The phone shows a warning the
    first time — accept it once (or trust the cert).

usage:
  python3 scripts/mobile-serve.py [--port 8443] [--bind 0.0.0.0]
                                  [--evolver http://127.0.0.1:8765]
                                  [--cert-dir ~/.kai/certs] [--no-tls]

Pairing: open  https://<lan-ip>:8443/pair  on the computer → a QR code appears.
Scan it with the phone camera → the phone opens the paired Twin Mobile
(…/pages/mobile.html?pair=<token>) and remembers the pairing.

Then on the phone (same Wi-Fi):  https://<lan-ip>:8443/pages/mobile.html
"""
from __future__ import annotations

import argparse
import http.server
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request

PROXY_PREFIX = "/evolver-api"

# ---------------------------------------------------------------------------
# The static allowlist (2027-01-01 sweep) — the SAME rules as lib/serve-paths.js.
#
#   The mobile server answered ANY file under the served directory (a
#   SimpleHTTPRequestHandler): .git, data/credits.sqlite, the run-time state
#   — all of it — to anyone on the Wi-Fi. Now: dot segments refused, the
#   site's own roots allowed, lib/ one level deep + lib/render, and data/
#   limited to the catalog files the pages fetch. Everything else is a 404.
# ---------------------------------------------------------------------------

SITE_ROOTS = {"pages", "assets", "vendor", "docs", "twin-os"}
DATA_ALLOW = {
    "data/songs/catalog.json",
    "data/songs/catalog-jazz-solos.json",
    "data/flux/loops-catalog.json",
    "data/gallery/catalog.json",
    "data/jobs/catalog.json",
    "data/mj/index.json",
    "data/twin/state.json",
    "data/twin/media-manifest.json",
    "data/twin/toolset.json",
}
LIB_SUBDIRS = {"render"}
_ROOT_FILE = re.compile(r"^(?:[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|md)|favicon\.(?:ico|svg))$", re.I)
_LIB_FILE = re.compile(r"\.(?:js|mjs|json)$", re.I)


def servable_path(path: str) -> bool:
    """May the mobile server answer this static path?"""
    clean = str(path or "").split("?")[0].split("#")[0]
    if "\x00" in clean or "\\" in clean:
        return False
    segs = [s for s in clean.split("/") if s]
    if not segs:
        return True
    if any(s.startswith(".") for s in segs):
        return False
    first = segs[0]
    if first in SITE_ROOTS:
        return True
    if first == "lib":
        if len(segs) == 2:
            return bool(_LIB_FILE.search(segs[1]))
        return len(segs) >= 3 and segs[1] in LIB_SUBDIRS
    if first == "data":
        return "/".join(segs) in DATA_ALLOW
    if len(segs) == 1:
        return bool(_ROOT_FILE.match(first))
    return False

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import qrcodegen  # vendored, MIT (scripts/qrcodegen.py)
except Exception:  # pragma: no cover
    qrcodegen = None


def qr_svg(text: str, border: int = 4, scale: int = 7) -> str:
    """A self-contained SVG QR code (pure python, no deps)."""
    if qrcodegen is None:
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text x="1" y="5" font-size="1">qrcodegen missing</text></svg>'
    qr = qrcodegen.QrCode.encode_text(text, qrcodegen.QrCode.Ecc.MEDIUM)
    n = qr.get_size()
    size = (n + 2 * border) * scale
    rects = []
    for y in range(n):
        for x in range(n):
            if qr.get_module(x, y):
                rects.append(f'<rect x="{(x + border) * scale}" y="{(y + border) * scale}" width="{scale}" height="{scale}"/>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}" role="img" aria-label="Pairing QR code">'
            f'<rect width="{size}" height="{size}" fill="#ffffff"/><g fill="#111111">{"".join(rects)}</g></svg>')


class Pair:
    """Persistent pairing token + 'has the phone opened the paired page' state."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.token = ""
        self.paired_at = 0.0
        self.paired_ua = ""
        self.load()

    def load(self) -> None:
        try:
            with open(self.path, "r", encoding="utf-8") as fh:
                d = json.load(fh)
            self.token = str(d.get("token") or "")
            self.paired_at = float(d.get("paired_at") or 0)
            self.paired_ua = str(d.get("paired_ua") or "")
        except Exception:
            pass
        if len(self.token) < 8:
            self.token = secrets.token_hex(16)         # 32 hex chars (was 8 — 32 bits, 2027-01-01)
            self.save()

    def save(self) -> None:
        try:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path, "w", encoding="utf-8") as fh:
                json.dump({"token": self.token, "paired_at": self.paired_at, "paired_ua": self.paired_ua}, fh)
            os.chmod(self.path, 0o600)
        except Exception:
            pass

    def mark_paired(self, ua: str = "") -> None:
        self.paired_at = time.time()
        if ua:
            self.paired_ua = ua[:200]
        self.save()


PAIR_PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair Twin Mobile</title>
<style>
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
       background:#14171e;color:#eef0f4;font-family:Inter,system-ui,sans-serif;text-align:center;padding:24px}
  h1{font-size:22px;margin:0 0 6px;font-weight:650}
  p{color:#9aa3b2;max-width:56ch;margin:6px 0;font-size:14px;line-height:1.5}
  .qr{background:#fff;padding:14px;border-radius:16px;margin:18px 0;box-shadow:0 6px 30px rgba(0,0,0,.4)}
  .qr svg{display:block;width:min(70vw,320px);height:auto}
  code{font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#c97b3f;word-break:break-all}
  .state{font-family:ui-monospace,Menlo,monospace;font-size:13px;padding:8px 14px;border-radius:999px;border:1px solid #3a4256;color:#9aa3b2}
  .state.ok{border-color:#2f6f5e;color:#8cc8b0}
  .state.off{border-color:#b45309;color:#fbbf24}
</style></head><body>
<h1>Pair Twin Mobile</h1>
<p>Open the <b>Camera</b> app on the phone and scan this code. The phone opens Twin Mobile already paired —
it remembers the computer and the token.</p>
<div class="qr">__QR__</div>
<p><code>__URL__</code></p>
<div id="state" class="state">waiting for the phone…</div>
<p>Same Wi-Fi network needed (the phone talks straight to this computer).</p>
<script>
  var t0 = Date.now();
  function poll() {
    fetch('/api/pair/status', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (s) {
      var el = document.getElementById('state');
      if (s.paired) {
        el.className = 'state ok';
        el.textContent = 'Paired ✓ — ' + (s.paired_ago != null ? Math.round(s.paired_ago) + 's ago' : 'just now') + ' · ' + (s.paired_ua || 'phone');
      } else {
        el.className = 'state';
        el.textContent = 'waiting for the phone… (' + Math.round((Date.now() - t0) / 1000) + 's)';
      }
    }).catch(function () {});
  }
  setInterval(poll, 900); poll();
</script>
</body></html>
"""


def lan_ip() -> str:
    """Best-effort LAN IPv4 of this machine (the address the phone should use)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def ensure_cert(cert_dir: str, ip: str):
    os.makedirs(cert_dir, exist_ok=True)
    crt, key = os.path.join(cert_dir, "mobile.crt"), os.path.join(cert_dir, "mobile.key")
    if os.path.exists(crt) and os.path.exists(key):
        return crt, key
    san = f"subjectAltName=DNS:localhost,IP:127.0.0.1,IP:{ip}"
    subprocess.run([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", key, "-out", crt, "-days", "825",
        "-subj", "/CN=twin-mobile", "-addext", san,
    ], check=True, capture_output=True)
    os.chmod(key, 0o600)
    return crt, key


class Handler(http.server.SimpleHTTPRequestHandler):
    evolver = "http://127.0.0.1:8765"
    pair = None
    pair_url = ""
    scheme = "https"
    default_host = "127.0.0.1:8443"

    def pair_url_for_request(self):
        """The pair URL the server printed. NOT the Host header: reflecting
        Host let a caller pick the address the QR pointed at (2027-01-01)."""
        return self.pair_url

    def _is_local_client(self):
        """Is this request from the computer itself (loopback or its own IP)?"""
        addr = self.client_address[0] if self.client_address else ""
        if addr.startswith("::ffff:"):
            addr = addr[7:]
        if addr in ("127.0.0.1", "::1"):
            return True
        try:
            if addr == lan_ip():
                return True
        except Exception:
            pass
        try:
            if addr in socket.gethostbyname_ex(socket.gethostname())[2]:
                return True
        except Exception:
            pass
        return False

    def _local_only_denied(self):
        """403 for a LAN caller on a route that is for the computer only."""
        if self._is_local_client():
            return False
        self._send(403, json.dumps({"ok": False, "error": "local-only — open this on the computer running the twin"}))
        return True

    def log_message(self, fmt, *args):  # quieter: only proxy errors + page loads
        first = args[0] if args else ""
        if isinstance(first, str) and (" 4" in first or " 5" in first or "/evolver-api" in first):
            super().log_message(fmt, *args)

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, x-pair-token")

    def _proxy(self, method: str):
        # The proxy reaches the local MIDI evolver. It is on the LAN on
        # purpose (the phone is the client), so it is gated by the pair
        # token — which the paired page sends as x-pair-token (2027-01-01).
        tok = (self.headers.get("x-pair-token") or "").strip()
        expected = getattr(self.pair, "token", "") or ""
        if not expected or not secrets.compare_digest(tok, expected):
            return self._send(403, json.dumps({"ok": False,
                              "error": "missing or wrong pair token — open the paired page"}))
        target = self.evolver.rstrip("/") + self.path[len(PROXY_PREFIX):]
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        req = urllib.request.Request(target, data=body, method=method)
        if self.headers.get("Content-Type"):
            req.add_header("Content-Type", self.headers["Content-Type"])
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self._cors()
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as exc:
            data = exc.read() or b"{}"
            self.send_response(exc.code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self._cors()
            self.end_headers()
            self.wfile.write(data)
        except Exception as exc:  # evolver down → 502 with a readable message
            msg = ('{"ok":false,"error":"evolver not reachable at %s: %s"}' % (self.evolver, exc)).encode()
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(msg)))
            self._cors()
            self.end_headers()
            self.wfile.write(msg)

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _send(self, code, body, ctype="application/json"):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def _pair_status(self):
        p = self.pair
        return {"ok": True, "paired": p.paired_at > 0, "paired_at": p.paired_at or None,
                "paired_ago": (time.time() - p.paired_at) if p.paired_at else None,
                "paired_ua": p.paired_ua or None, "url": self.pair_url}

    def do_GET(self):  # noqa: N802
        path, _, query = self.path.partition("?")
        if path == "/pair" or path == "/pair/":
            # The pairing page shows the token in its QR: the computer only.
            if self._local_only_denied():
                return
            url = self.pair_url_for_request()
            html = PAIR_PAGE.replace("__QR__", qr_svg(url)).replace("__URL__", url)
            return self._send(200, html, "text/html; charset=utf-8")
        if path == "/api/pair/status":
            if self._local_only_denied():
                return
            return self._send(200, json.dumps(self._pair_status()))
        if path.endswith("/pages/mobile.html") and "pair=" in query and self.pair is not None:
            tok = query.split("pair=", 1)[1].split("&", 1)[0]
            if secrets.compare_digest(tok, self.pair.token):
                self.pair.mark_paired(self.headers.get("User-Agent", ""))
        if self.path.startswith(PROXY_PREFIX):
            return self._proxy("GET")
        # The static allowlist — the mobile server used to answer the whole
        # directory, dotfiles and runtime state included (2027-01-01).
        if not servable_path(path):
            return self.send_error(404, "Not Found")
        return super().do_GET()

    def do_POST(self):  # noqa: N802
        if self.path.startswith(PROXY_PREFIX):
            return self._proxy("POST")
        self.send_error(405)

    def end_headers(self):
        if not self.path.startswith(PROXY_PREFIX):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> int:
    ap = argparse.ArgumentParser(description="HTTPS server for Twin Mobile (static repo + evolver proxy)")
    ap.add_argument("--port", type=int, default=8443)
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--evolver", default="http://127.0.0.1:8765")
    ap.add_argument("--cert-dir", default=os.path.expanduser("~/.kai/certs"))
    ap.add_argument("--no-tls", action="store_true", help="plain http (no gyroscope/mic on the phone, useful for testing)")
    ap.add_argument("--pair-file", default=None, help="pairing token/state json (default: <cert-dir>/twin-mobile-pair.json)")
    ap.add_argument("--repo", default=None, help="directory to serve (default: the repo this script lives in; "
                                                  "the launchd agent serves ~/.kai/mobile-web — a copy, since launchd cannot read ~/Documents)")
    args = ap.parse_args()

    repo = os.path.expanduser(args.repo) if args.repo else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    Handler.evolver = args.evolver
    pair_file = os.path.expanduser(args.pair_file) if args.pair_file else os.path.join(os.path.expanduser(args.cert_dir), "twin-mobile-pair.json")
    Handler.pair = Pair(pair_file)

    def handler(*a, **kw):
        return Handler(*a, directory=repo, **kw)

    httpd = http.server.ThreadingHTTPServer((args.bind, args.port), handler)
    httpd.daemon_threads = True
    ip = lan_ip()
    scheme = "http"
    if not args.no_tls:
        crt, key = ensure_cert(os.path.expanduser(args.cert_dir), ip)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"
    Handler.scheme = scheme
    Handler.default_host = f"{ip}:{args.port}"
    Handler.pair_url = f"{scheme}://{ip}:{args.port}/pages/mobile.html?pair={Handler.pair.token}"
    print(f"twin mobile:  {scheme}://{ip}:{args.port}/pages/mobile.html", flush=True)
    print(f"pair (QR):    {scheme}://{ip}:{args.port}/pair   ← open on the computer, scan with the phone camera", flush=True)
    print(f"              → {Handler.pair_url}", flush=True)
    print(f"              (evolver proxy: {scheme}://{ip}:{args.port}/evolver-api  ->  {args.evolver})", flush=True)
    print("              the phone must be on the same Wi-Fi; accept the self-signed certificate once.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
