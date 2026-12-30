#!/usr/bin/env python3
"""twin-tools.py — enable/disable the twin's persistent workers (launchd agents) from anywhere.

The twin's tools/projects that run as persistent workers have a launchd agent:
    ~/Library/LaunchAgents/com.kaidjuric.digital-twin.<tool>.plist   (+ com.kai.midi-evolver)
"Toggle enable" = launchctl enable/disable + bootstrap/bootout for that agent.

This tiny local service exposes them over HTTP so keyboard shortcuts (twin-hotkeys
⌃⌥⇧1..9), the iOS Shortcuts app and any script can flip them:

    GET  /api/health
    GET  /api/tools                        → [{id, label, name, enabled, loaded, running, pid, description}]
    GET  /api/do?toggle=<id>               → flip enabled/disabled (loads/stops the agent now)
    GET  /api/do?enable=<id>  ?disable=<id>  ?kick=<id>  (kick = run now / restart, state unchanged)
    POST /api/tools/<id>/<toggle|enable|disable|kick>
    GET  /api/cues                          → live performance cues (id, name, hotkey, scene, preset, favslot, evolver, glitch)
    GET  /api/do?cue=<id>                   → apply a cue: POST the evolver look, schedule its glitch cues,
                                              and send Synesthesia OSC /scenes/<scene> "<preset>" (UDP 6000)

usage:
    python3 scripts/twin-tools.py [--port 8766] [--bind 127.0.0.1]
                                  [--agents-dir ~/Library/LaunchAgents]
                                  [--dry-run --state-file /tmp/tools-state.json]
Prefixes: com.kaidjuric.digital-twin.  and  com.kai.  (the hotkeys agent itself is never listed).
"""
from __future__ import annotations

import argparse
import glob
import http.server
import json
import os
import plistlib
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request

PREFIXES = ("com.kaidjuric.digital-twin.", "com.kai.")
HIDDEN = {"twin-hotkeys", "twin-tools"}       # never offer to disable the toggles themselves
NAMES = {
    "auto-check-updates": "Auto check updates", "boot": "Twin boot (boots the stack)", "chart-watcher": "Chart watcher",
    "daily-content": "Daily content", "daily-pipeline": "Daily pipeline", "dashboard-tasks": "Dashboard tasks",
    "gumroad-sync": "Gumroad sync", "log-rotate": "Log rotate", "marketplace-hourly": "Marketplace hourly",
    "mj-watcher": "Midjourney watcher", "reel-watcher": "Reel watcher", "server": "Twin server (pages + API)",
    "social-worker": "Social worker", "songs-watcher": "Songs watcher", "midi-evolver": "MIDI Evolver (Synesthesia)",
}
DESCRIPTIONS = {
    "chart-watcher": "watches charts-inbox → chart sheets", "songs-watcher": "watches songs + library",
    "reel-watcher": "watches reel-inbox → reels", "mj-watcher": "watches mj-inbox (Midjourney)",
    "social-worker": "social engine worker", "midi-evolver": "generative CC evolver for Synesthesia",
    "server": "the twin's local web server", "boot": "starts the twin stack at login",
}

_LOCK = threading.RLock()


def uid() -> int:
    return os.getuid()


class Tools:
    def __init__(self, agents_dir: str, dry_run: bool = False, state_file: str | None = None,
                 cues_file: str | None = None, evolver: str = "http://127.0.0.1:8765",
                 osc: str = "127.0.0.1:6000") -> None:
        self.agents_dir = os.path.expanduser(agents_dir)
        self.dry_run = dry_run
        self.state_file = os.path.expanduser(state_file) if state_file else None
        self.cues_file = os.path.expanduser(cues_file) if cues_file else os.path.expanduser("~/.kai/presets/live-cues.json")
        self.evolver = evolver.rstrip("/")
        # Synesthesia Pro OSC input (Settings → OSC → Input on, port 6000 by default)
        host, _, port = osc.rpartition(":")
        self.osc = (host or "127.0.0.1", int(port))
        self._over = self._load()
        self.last_cue = None

    # ---- live performance cues -----------------------------------------------------------------
    def cues(self) -> list:
        try:
            with open(self.cues_file, "r", encoding="utf-8") as fh:
                d = json.load(fh)
            return list(d.get("cues") or [])
        except Exception:
            return []

    def cue_list(self) -> list:
        return [{k: c.get(k) for k in ("id", "name", "hotkey", "scene", "preset", "favslot", "note")} for c in self.cues()]

    def _post(self, path: str, payload) -> bool:
        try:
            req = urllib.request.Request(self.evolver + path, data=json.dumps(payload).encode(),
                                         headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=3) as r:
                return r.status == 200
        except Exception:
            return False

    def _get(self, path: str) -> bool:
        try:
            with urllib.request.urlopen(self.evolver + path, timeout=3) as r:
                return r.status == 200
        except Exception:
            return False

    # ---- Synesthesia OSC (scene + preset recall) ----------------------------------------------
    @staticmethod
    def _osc_str(s: str) -> bytes:
        b = str(s).encode("utf-8") + b"\x00"
        return b + b"\x00" * ((4 - len(b) % 4) % 4)

    @classmethod
    def osc_message(cls, address: str, *args) -> bytes:
        types = "," + "".join("s" if isinstance(a, str) else "i" for a in args)
        out = cls._osc_str(address) + cls._osc_str(types)
        for a in args:
            out += cls._osc_str(a) if isinstance(a, str) else struct.pack(">i", a)
        return out

    @staticmethod
    def scene_address(scene: str) -> str:
        """OSC scene route: lowercase, no spaces/hyphens (underscores are kept — PRIMITIV_logik works)."""
        name = scene.strip().lower().replace(" ", "").replace("-", "")
        return "/scenes/" + name

    def send_osc(self, messages: list) -> bool:
        if not messages:
            return True
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            for m in messages:
                sock.sendto(m, self.osc)
            sock.close()
            return True
        except Exception:
            return False

    def cue_osc_messages(self, c: dict) -> list:
        scene, preset, slot = c.get("scene"), c.get("preset"), c.get("favslot")
        msgs = []
        if scene and preset:
            msgs.append(self.osc_message(self.scene_address(c.get("scene_osc") or scene), str(preset)))
        elif preset:
            msgs.append(self.osc_message("/presets", str(preset)))
        elif scene:
            msgs.append(self.osc_message(self.scene_address(c.get("scene_osc") or scene)))
        if not preset and slot is not None:
            # favslots.json index i is OSC position i+1 (position 1 is the gold default slot)
            msgs.append(self.osc_message("/favslots/%d" % (int(slot) + 1)))
        return msgs

    def apply_cue(self, cue_id: str) -> dict:
        c = next((x for x in self.cues() if x.get("id") == cue_id), None)
        if not c:
            return {"ok": False, "error": "unknown cue '%s'" % cue_id, "cues": [x.get("id") for x in self.cues()]}
        with _LOCK:
            ev = c.get("evolver") or {}
            sent = False
            if ev:
                sent = self._post("/api/params", ev)
            glitches = c.get("glitch") or []
            for g in glitches:
                kind = g.get("kind", "snap")
                after = float(g.get("after", 0) or 0)
                if after <= 0:
                    self._get("/api/do?glitch=" + urllib.parse.quote(kind))
                else:
                    threading.Timer(after, lambda k=kind: self._get("/api/do?glitch=" + urllib.parse.quote(k))).start()
            raw = c.get("raw_cc") or []
            if raw:
                self._post("/api/cc", {"ccs": raw})
            osc_msgs = self.cue_osc_messages(c)
            osc_sent = self.send_osc(osc_msgs)
            self.last_cue = {"id": cue_id, "at": time.time()}
            syn = {"scene": c.get("scene"), "preset": c.get("preset"), "favslot": c.get("favslot"),
                   "osc_sent": osc_sent, "osc_target": "%s:%d" % self.osc,
                   "osc_messages": [self.scene_address(c.get("scene_osc") or c.get("scene") or "") if (c.get("scene")) else "/presets",
                                    c.get("preset")] if c.get("preset") else [m.split(b"\x00")[0].decode("utf-8", "replace") for m in osc_msgs]}
            print("cue %s → evolver %s · glitches %d · Synesthesia OSC %s: scene %s → preset '%s' (favslot %s)" % (
                cue_id, "ok" if sent else "NOT REACHED", len(glitches), "ok" if osc_sent else "FAILED",
                syn["scene"], syn["preset"], syn["favslot"]), flush=True)
            return {"ok": (bool(sent) or not ev) and osc_sent, "cue": cue_id, "name": c.get("name"),
                    "evolver_sent": bool(sent), "glitches": glitches, "synesthesia": syn, "note": c.get("note")}

    # ---- dry-run persistence (used by tests) -------------------------------------------
    def _load(self) -> dict:
        if self.state_file and os.path.exists(self.state_file):
            try:
                with open(self.state_file, "r", encoding="utf-8") as fh:
                    return json.load(fh)
            except Exception:
                pass
        return {}

    def _save(self) -> None:
        if self.state_file:
            with open(self.state_file, "w", encoding="utf-8") as fh:
                json.dump(self._over, fh)

    # ---- launchctl ---------------------------------------------------------------------------
    def _lc(self, *args: str):
        if self.dry_run:
            return 0, ""
        try:
            r = subprocess.run(["launchctl", *args], capture_output=True, text=True, timeout=5)
            return r.returncode, r.stdout
        except Exception:
            return 1, ""

    def _disabled_labels(self) -> set:
        rc, out = self._lc("print-disabled", f"gui/{uid()}")
        off = set()
        for line in out.splitlines():
            line = line.strip()
            if "=> disabled" in line:
                label = line.split("=>")[0].strip().strip('"')
                if label:
                    off.add(label)
        return off

    def _loaded(self, label: str) -> bool:
        rc, _ = self._lc("print", f"gui/{uid()}/{label}")
        return rc == 0

    def _pid(self, label: str):
        rc, out = self._lc("print", f"gui/{uid()}/{label}")
        if rc != 0:
            return None
        for line in out.splitlines():
            s = line.strip()
            if s.startswith("pid = "):
                try:
                    return int(s.split("=", 1)[1].strip())
                except ValueError:
                    return None
        return None

    # ---- discovery ---------------------------------------------------------------------------
    def _plists(self) -> dict:
        found = {}
        for path in sorted(glob.glob(os.path.join(self.agents_dir, "*.plist"))):
            label = os.path.basename(path)[:-len(".plist")]
            if not label.startswith(PREFIXES):
                continue
            tid = label
            for p in PREFIXES:
                if label.startswith(p):
                    tid = label[len(p):]
                    break
            if tid in HIDDEN:
                continue
            name = label
            try:
                with open(path, "rb") as fh:
                    d = plistlib.load(fh)
                name = d.get("Label", label)
            except Exception:
                pass
            found[tid] = {"id": tid, "label": label, "name": NAMES.get(tid, tid.replace("-", " ").title()),
                          "description": DESCRIPTIONS.get(tid, ""), "plist": path}
        return found

    def list(self) -> list:
        with _LOCK:
            items = self._plists()
            disabled = self._disabled_labels()
            out = []
            for tid, t in items.items():
                label = t["label"]
                loaded = self._loaded(label)
                if self.dry_run:
                    dis = bool(self._over.get(tid, False))
                    pid = None
                else:
                    dis = label in disabled
                    pid = self._pid(label) if loaded else None
                out.append({**t, "disabled": dis, "enabled": not dis, "loaded": loaded,
                            "running": pid is not None, "pid": pid})
            out.sort(key=lambda x: (x["id"] == "midi-evolver", x["name"].lower()))
            return out

    def _find(self, tid: str):
        return self._plists().get(tid)

    # ---- actions -------------------------------------------------------------------------------
    def act(self, tid: str, action: str) -> dict:
        with _LOCK:
            t = self._find(tid)
            if not t:
                return {"ok": False, "error": f"unknown tool '{tid}'", "tools": [x["id"] for x in self.list()]}
            label = t["label"]
            if self.dry_run:
                cur = not bool(self._over.get(tid, False))           # enabled = not disabled
                if action == "enable":
                    self._over[tid] = False
                elif action == "disable":
                    self._over[tid] = True
                elif action == "toggle":
                    self._over[tid] = not self._over.get(tid, False)
                elif action == "kick":
                    pass
                else:
                    return {"ok": False, "error": f"unknown action '{action}'"}
                self._save()
                st = next((x for x in self.list() if x["id"] == tid), None)
                return {"ok": True, "id": tid, "action": action, "enabled": st["enabled"] if st else None,
                        "was_enabled": cur, "tool": st}
            # real launchctl
            if action in ("disable", "toggle") and not (label in self._disabled_labels()):
                self._lc("disable", f"gui/{uid()}/{label}")
                self._lc("bootout", f"gui/{uid()}/{label}")
                res = {"ok": True, "id": tid, "action": "disable"}
            elif action in ("enable", "toggle"):
                self._lc("enable", f"gui/{uid()}/{label}")
                if not self._loaded(label):
                    self._lc("bootstrap", f"gui/{uid()}", t["plist"])
                res = {"ok": True, "id": tid, "action": "enable"}
            elif action == "kick":
                self._lc("kickstart", "-k", f"gui/{uid()}/{label}")
                res = {"ok": True, "id": tid, "action": "kick"}
            else:
                return {"ok": False, "error": f"unknown action '{action}'"}
            st = next((x for x in self.list() if x["id"] == tid), None)
            res["tool"] = st
            return res


def make_handler(tools: Tools):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            first = args[0] if args else ""
            if isinstance(first, str) and (" 4" in first or " 5" in first):
                sys.stderr.write("twin-tools: " + (fmt % args) + "\n")

        def _send(self, code, payload):
            body = json.dumps(payload, separators=(",", ":")).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            path, q = u.path.rstrip("/") or "/", {k: v[-1] for k, v in urllib.parse.parse_qs(u.query).items() if v}
            if path == "/api/health":
                return self._send(200, {"ok": True, "service": "twin-tools"})
            if path == "/api/tools":
                return self._send(200, {"ok": True, "tools": tools.list()})
            if path == "/api/cues":
                return self._send(200, {"ok": True, "cues": tools.cue_list()})
            if path == "/api/do":
                if "cue" in q:
                    r = tools.apply_cue(q["cue"])
                    return self._send(200 if r.get("ok") else 404, r)
                for action in ("toggle", "enable", "disable", "kick"):
                    if action in q:
                        r = tools.act(q[action], action)
                        return self._send(200 if r.get("ok") else 404, r)
                if "id" in q and "action" in q:
                    r = tools.act(q["id"], q["action"])
                    return self._send(200 if r.get("ok") else 404, r)
                return self._send(400, {"ok": False, "error": "use ?toggle=<id> | ?enable=<id> | ?disable=<id> | ?kick=<id>"})
            if path == "/":
                return self._send(200, {"service": "twin-tools", "endpoints": ["/api/tools", "/api/do?toggle=<id>"]})
            return self._send(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            u = urllib.parse.urlsplit(self.path)
            parts = [p for p in u.path.split("/") if p]
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "tools":
                r = tools.act(parts[2], parts[3])
                return self._send(200 if r.get("ok") else 404, r)
            return self._send(404, {"ok": False, "error": "not found"})

    return H


def main() -> int:
    ap = argparse.ArgumentParser(description="twin-tools — enable/disable the twin's launchd workers over HTTP")
    ap.add_argument("--port", type=int, default=8766)
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--agents-dir", default="~/Library/LaunchAgents")
    ap.add_argument("--dry-run", action="store_true", help="no launchctl calls; state kept in --state-file")
    ap.add_argument("--state-file", default=None)
    ap.add_argument("--cues", default=None, help="live performance cues JSON (default ~/.kai/presets/live-cues.json)")
    ap.add_argument("--evolver", default="http://127.0.0.1:8765")
    ap.add_argument("--osc", default="127.0.0.1:6000", help="Synesthesia OSC input host:port (Settings → OSC → Input)")
    a = ap.parse_args()
    tools = Tools(a.agents_dir, dry_run=a.dry_run, state_file=a.state_file, cues_file=a.cues, evolver=a.evolver, osc=a.osc)
    srv = http.server.ThreadingHTTPServer((a.bind, a.port), make_handler(tools))
    srv.daemon_threads = True
    print(f"twin-tools on http://{a.bind}:{a.port}  agents={os.path.expanduser(a.agents_dir)}  tools={len(tools.list())}  dry_run={a.dry_run}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
