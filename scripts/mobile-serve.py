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

Then on the phone (same Wi-Fi):  https://<lan-ip>:8443/pages/mobile.html
"""
from __future__ import annotations

import argparse
import http.server
import os
import socket
import ssl
import subprocess
import sys
import urllib.error
import urllib.request

PROXY_PREFIX = "/evolver-api"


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

    def log_message(self, fmt, *args):  # quieter: only proxy errors + page loads
        first = args[0] if args else ""
        if isinstance(first, str) and (" 4" in first or " 5" in first or "/evolver-api" in first):
            super().log_message(fmt, *args)

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _proxy(self, method: str):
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

    def do_GET(self):  # noqa: N802
        if self.path.startswith(PROXY_PREFIX):
            return self._proxy("GET")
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
    args = ap.parse_args()

    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    Handler.evolver = args.evolver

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
    print(f"twin mobile:  {scheme}://{ip}:{args.port}/pages/mobile.html", flush=True)
    print(f"              (evolver proxy: {scheme}://{ip}:{args.port}/evolver-api  ->  {args.evolver})", flush=True)
    print("              the phone must be on the same Wi-Fi; accept the self-signed certificate once.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
