"""Pre-flight: prove the whole evolver chain is alive, end to end.

Each check returns ``{id, name, ok, detail, fix?, warn?}``. ``warn`` checks do
not fail the run (e.g. Synesthesia not open), everything else does.

    1. python/mididings   mididings importable with the JACK backend
    2. jackd              jackd process is running
    3. jack_server        JACK server answers (client can connect)
    4. jack_route         JACK exposes the CoreMIDI port for IAC Bus 1 and the
                          evolver's out pattern matches it
    5. coremidi_iac       CoreMIDI has the IAC Driver Bus 1 source + destination
    6. synesthesia        Synesthesia is running (warn)
    7. syn_mappings       Synesthesia maps CCs for 'IAC Driver Bus 1' (warn)
    8. service_http       GET /api/state answers
    9. service_output     mididings engine is active / JACK client connected
   10. service_ticking    events_sent is increasing (unless bypass is on)
   11. param_http         POST complexity/speed round-trips through the API
   12. param_osc          OSC /evolver/speed round-trips
   13. param_midi         MIDI CC (ch 16) complexity + bypass round-trip via CoreMIDI
   13b. param_glitch      glitch action (snap) is accepted and recorded
   13c. raw_cc            POST /api/cc sends a raw CC (media channels path)
   13d. quick_action      GET /api/do?preset=2 (one-URL buttons for Shortcuts / hotkeys)
   14. output_loopback    CoreMIDI listener on IAC Bus 1 actually sees CC traffic
"""

from __future__ import annotations

import ctypes
import ctypes.util
import json
import os
import shutil
import socket
import subprocess
import time
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

DEFAULTS = {
    "base_url": "http://127.0.0.1:8765",
    "osc_port": 9000,
    "jack_server": "kai-midi",
    "out_pattern": r"coremidi:Bus 1:in[0-9]+",
    "device": "IAC Driver Bus 1",
    "cc_channel": 15,
    "cc_complexity": 70,
    "cc_speed": 71,
    "cc_bypass": 72,
    "mappings_path": os.path.expanduser(
        "~/Library/Application Support/com.gravitycurrent.synesthesia/Data/midi_mappings.json"
    ),
}

_JACK_INPUT, _JACK_OUTPUT = 0x1, 0x2
_JACK_MIDI_TYPE = b"8 bit raw midi"


# --------------------------------------------------------------------------- helpers
def _find_libjack() -> Optional[str]:
    for cand in ("/opt/homebrew/lib/libjack.dylib", "/usr/local/lib/libjack.dylib"):
        if os.path.exists(cand):
            return cand
    found = ctypes.util.find_library("jack")
    return found


def _check(cid: str, name: str, ok: bool, detail: str = "", fix: Optional[str] = None,
           warn: bool = False) -> Dict[str, Any]:
    d: Dict[str, Any] = {"id": cid, "name": name, "ok": bool(ok), "detail": detail}
    if warn:
        d["warn"] = True
    if not ok and fix:
        d["fix"] = fix
    return d


def _http_json(url: str, method: str = "GET", body: Optional[dict] = None, timeout: float = 1.5) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json"} if body is not None else {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _pgrep(pattern: str) -> Optional[str]:
    try:
        out = subprocess.run(["pgrep", "-fl", pattern], capture_output=True, text=True, timeout=3).stdout
        lines = [ln for ln in out.splitlines() if ln.strip()]
        return lines[0] if lines else None
    except Exception:
        return None


class _JackProbe:
    """Minimal libjack binding: open a client (no server start), list MIDI ports + aliases."""

    def __init__(self) -> None:
        self.error: Optional[str] = None
        self.lib = None
        try:
            path = _find_libjack()
            if not path:
                raise OSError("libjack not found")
            lib = ctypes.CDLL(path)
            lib.jack_client_open.restype = ctypes.c_void_p
            lib.jack_client_open.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.c_void_p]
            lib.jack_client_close.argtypes = [ctypes.c_void_p]
            lib.jack_get_ports.restype = ctypes.POINTER(ctypes.c_char_p)
            lib.jack_get_ports.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong]
            lib.jack_port_by_name.restype = ctypes.c_void_p
            lib.jack_port_by_name.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
            lib.jack_port_get_aliases.restype = ctypes.c_int
            lib.jack_port_get_aliases.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
            lib.jack_port_name_size.restype = ctypes.c_int
            lib.jack_port_flags.argtypes = [ctypes.c_void_p]
            lib.jack_port_flags.restype = ctypes.c_ulong
            lib.jack_free.argtypes = [ctypes.c_void_p]
            self.lib = lib
        except Exception as exc:
            self.error = str(exc)

    def ports(self, server: str) -> Tuple[Optional[List[dict]], Optional[str]]:
        if self.lib is None:
            return None, self.error or "libjack unavailable"
        os.environ["JACK_DEFAULT_SERVER"] = server
        st = ctypes.c_int(0)
        h = self.lib.jack_client_open(b"midi-evolver-preflight", 1, ctypes.byref(st), None)
        if not h:
            return None, f"cannot reach JACK server '{server}' (status {st.value})"
        try:
            # flags=0 → all ports; we filter MIDI (by type) and direction ourselves
            arr = self.lib.jack_get_ports(h, None, _JACK_MIDI_TYPE, 0)
            out: List[dict] = []
            sz = max(16, int(self.lib.jack_port_name_size()))
            i = 0
            while arr and arr[i]:
                name = arr[i].decode()
                p = self.lib.jack_port_by_name(h, arr[i])
                aliases: List[str] = []
                if p:
                    b1 = ctypes.create_string_buffer(sz)
                    b2 = ctypes.create_string_buffer(sz)
                    buf = (ctypes.c_void_p * 2)(ctypes.addressof(b1), ctypes.addressof(b2))
                    n = self.lib.jack_port_get_aliases(p, buf)
                    for b in (b1, b2)[: max(0, min(int(n), 2))]:
                        v = b.value.decode(errors="replace")
                        if v:
                            aliases.append(v)
                    flags = int(self.lib.jack_port_flags(p))
                else:
                    flags = 0
                out.append({"name": name, "flags": flags, "aliases": aliases,
                            "is_input": bool(flags & _JACK_INPUT), "is_output": bool(flags & _JACK_OUTPUT)})
                i += 1
            if arr:
                self.lib.jack_free(arr)
            return out, None
        finally:
            self.lib.jack_client_close(h)


def _alias_matches(port: dict, pattern: str) -> bool:
    import re
    rx = re.compile(pattern)
    for cand in [port["name"]] + port.get("aliases", []):
        if rx.fullmatch(cand) or rx.search(cand):
            return True
    return False


def run_checks(
    service: Any = None,
    base_url: Optional[str] = None,
    osc_port: Optional[int] = None,
    do_midi: bool = True,
    do_loopback: bool = True,
) -> Dict[str, Any]:
    """Run the full pre-flight; returns ``{ok, passed, failed, warned, checks:[...]}``."""
    checks: List[Dict[str, Any]] = []
    d = dict(DEFAULTS)

    if service is not None:
        cfg = service.cfg
        d["jack_server"] = cfg.jack_server
        d["out_pattern"] = cfg.out_pattern
        d["device"] = cfg.device
        d["cc_channel"] = cfg.cc_channel if cfg.cc_channel is not None else 15
        d["cc_complexity"] = cfg.cc_complexity
        d["cc_speed"] = cfg.cc_speed
        d["cc_bypass"] = cfg.cc_bypass
        d["mappings_path"] = os.path.expanduser(cfg.mappings_path) if cfg.mappings_path else d["mappings_path"]
        if base_url is None and cfg.enable_http and service.http is not None and service.http.port:
            base_url = f"http://127.0.0.1:{service.http.port}"
        if osc_port is None and cfg.enable_osc and service.osc is not None:
            osc_port = service.osc.port
    base_url = (base_url or d["base_url"]).rstrip("/")
    osc_port = int(osc_port if osc_port is not None else d["osc_port"])

    # 1. mididings ---------------------------------------------------------
    try:
        import _mididings  # type: ignore
        import mididings  # type: ignore  # noqa: F401
        backends = list(_mididings.available_backends())
        ok = "jack" in backends
        checks.append(_check("mididings", "mididings installed (JACK backend)", ok,
                             f"backends={backends}",
                             "run lib/midi-evolver/scripts/install.sh (brew jack boost-python3 meson ninja + pip install mididings)"))
    except Exception as exc:
        checks.append(_check("mididings", "mididings installed (JACK backend)", False, f"import failed: {exc}",
                             "run lib/midi-evolver/scripts/install.sh"))

    # 2. jackd process -----------------------------------------------------
    line = _pgrep("jackd")
    checks.append(_check("jackd", "jackd process running", bool(line), (line or "not running")[:110],
                         "lib/midi-evolver/scripts/midi-evolver-service.sh start  (starts jackd -X coremidi -d dummy)"))

    # 3+4. JACK server + route --------------------------------------------
    probe = _JackProbe()
    ports, err = probe.ports(d["jack_server"])
    checks.append(_check("jack_server", f"JACK server '{d['jack_server']}' reachable", ports is not None,
                         f"{len(ports)} MIDI ports" if ports is not None else (err or "unreachable"),
                         "start jackd: /opt/homebrew/opt/jack/bin/jackd -n kai-midi -X coremidi -d dummy -r 48000 -p 256"))
    if ports is not None:
        matches = [p for p in ports if p["is_input"] and _alias_matches(p, d["out_pattern"])]
        checks.append(_check("jack_route", "JACK coremidi port for IAC Bus 1 matches the out pattern",
                             bool(matches),
                             f"{matches[0]['name']} ({', '.join(matches[0]['aliases'])})" if matches else
                             f"no JACK input port alias matching /{d['out_pattern']}/",
                             "start jackd with -X coremidi (CoreMIDI slave driver) and enable IAC Driver Bus 1"))
    else:
        checks.append(_check("jack_route", "JACK coremidi port for IAC Bus 1 matches the out pattern", False,
                             "JACK server unreachable", "start jackd first"))

    # 5. CoreMIDI IAC --------------------------------------------------------
    try:
        from . import coremidi
        if coremidi.available():
            srcs = coremidi.list_sources()
            dsts = coremidi.list_destinations()
            has_s = any(d["device"].lower() in s.lower() for s in srcs)
            has_d = any(d["device"].lower() in s.lower() for s in dsts)
            checks.append(_check("coremidi_iac", f"CoreMIDI has '{d['device']}' source + destination", has_s and has_d,
                                 f"sources={srcs} destinations={dsts}",
                                 "Audio MIDI Setup → MIDI Studio → IAC Driver → enable 'Device is online' / add Bus 1"))
        else:
            checks.append(_check("coremidi_iac", "CoreMIDI available", False, "not macOS / CoreMIDI missing"))
    except Exception as exc:
        checks.append(_check("coremidi_iac", "CoreMIDI available", False, str(exc)))
    srcs_names: List[str] = []
    try:
        from . import coremidi as _cm
        srcs_names = _cm.list_sources() if _cm.available() else []
    except Exception:
        pass

    # 6. Synesthesia running (warn) -----------------------------------------
    syn = _pgrep("/Applications/Synesthesia.app/Contents/MacOS/Synesthesia")
    checks.append(_check("synesthesia", "Synesthesia is running", bool(syn), (syn or "not running")[:110],
                         "open -a Synesthesia", warn=True))

    # 7. Synesthesia mappings (warn) ---------------------------------------
    try:
        with open(d["mappings_path"], "r", encoding="utf-8") as fh:
            mm = json.load(fh)
        n_cc = sum(1 for m in mm.get("MIDI_MAPPINGS", [])
                   if m.get("MSG", {}).get("deviceName") == d["device"] and m.get("MSG", {}).get("msgType") == "cc")
        checks.append(_check("syn_mappings", f"Synesthesia maps CCs for '{d['device']}'", n_cc > 0,
                             f"{n_cc} CC mappings" if n_cc else "no CC mappings for that device name",
                             "run ~/.kai/scripts/midi-tweak-synesthesia.sh patch (mirrors the iPad CCs to IAC)", warn=True))
    except Exception as exc:
        checks.append(_check("syn_mappings", "Synesthesia MIDI mappings readable", False, str(exc),
                             "run ~/.kai/scripts/midi-tweak-synesthesia.sh patch", warn=True))

    # 8. service HTTP --------------------------------------------------------
    state: Optional[dict] = None
    try:
        state = _http_json(base_url + "/api/state", timeout=4.0)
        checks.append(_check("service_http", "evolver HTTP API answers", bool(state.get("ok")),
                             f"v{state.get('version')} · targets={state.get('targets', {}).get('count')} · "
                             f"uptime={state.get('uptime_s')}s"))
    except Exception as exc:
        checks.append(_check("service_http", "evolver HTTP API answers", False, f"{base_url}: {exc}",
                             "start it: lib/midi-evolver/scripts/midi-evolver-service.sh start"))

    # 9. output connected -----------------------------------------------------
    if state is not None:
        out = state.get("output", {})
        checks.append(_check("service_output", "mididings engine active (JACK out connected)", bool(out.get("connected")),
                             f"backend={out.get('backend')} client={out.get('client')} pattern={out.get('port_pattern')}",
                             "check the service log: ~/.kai/run/midi-evolver.log"))

    # 10. ticking ---------------------------------------------------------------
    if state is not None:
        if state.get("bypass"):
            checks.append(_check("service_ticking", "evolver is emitting CCs", True,
                                 "bypass is ON — output intentionally held"))
        else:
            e0 = int(state.get("events_sent", 0))
            k0 = int(state.get("output", {}).get("ticks", 0))
            rate = float(state.get("smoothed", {}).get("rate_hz", 0.0) or 0.0)
            window = 2.0
            time.sleep(window)
            try:
                s1 = _http_json(base_url + "/api/state", timeout=4.0)
                e1 = int(s1.get("events_sent", 0))
                k1 = int(s1.get("output", {}).get("ticks", 0))
                d_ev, d_ticks = e1 - e0, k1 - k0
                # A slow/gentle setting can legitimately take >2 s to move one 7-bit step:
                # the engine cycle counter (ticks) is the sign of life, events are the payload.
                ok = d_ticks > 0 and (d_ev > 0 or rate < 0.08)
                detail = f"+{d_ev} CC events in {window:.0f} s (+{d_ticks} engine ticks, total {e1})"
                if d_ev == 0 and rate < 0.08:
                    detail += " — slow settings (rate %.3f cyc/s): engine alive, no 7-bit step yet" % rate
                checks.append(_check("service_ticking", "evolver is ticking (engine alive, CCs moving)", ok, detail,
                                     "is the engine connected? see service_output / log"))
            except Exception as exc:
                checks.append(_check("service_ticking", "evolver is ticking (engine alive, CCs moving)", False, str(exc)))

    # 11-14 need a live service
    if state is None:
        return _summarise(checks)

    saved = {k: state.get(k) for k in ("complexity", "speed", "bypass", "preset")}

    # 11. HTTP param round-trip -------------------------------------------------
    try:
        _http_json(base_url + "/api/params", "POST", {"complexity": 0.42, "speed": 0.37})
        time.sleep(0.15)
        s1 = _http_json(base_url + "/api/state")
        okp = abs(s1["complexity"] - 0.42) < 0.01 and abs(s1["speed"] - 0.37) < 0.01
        checks.append(_check("param_http", "HTTP params round-trip (complexity, speed)", okp,
                             f"→ complexity={s1['complexity']} speed={s1['speed']}"))
    except Exception as exc:
        checks.append(_check("param_http", "HTTP params round-trip (complexity, speed)", False, str(exc)))
    finally:
        try:
            _http_json(base_url + "/api/params", "POST", {"complexity": saved["complexity"], "speed": saved["speed"]})
        except Exception:
            pass

    # 12. OSC round-trip ------------------------------------------------------------
    try:
        from .osc import encode_osc_float
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.sendto(encode_osc_float("/evolver/speed", 0.33), ("127.0.0.1", osc_port))
        sock.close()
        time.sleep(0.2)
        s2 = _http_json(base_url + "/api/state")
        okosc = abs(s2["speed"] - 0.33) < 0.01
        checks.append(_check("param_osc", f"OSC /evolver/speed round-trip (udp {osc_port})", okosc,
                             f"→ speed={s2['speed']}",
                             "is anything else using the OSC port? see service osc listener log"))
    except Exception as exc:
        checks.append(_check("param_osc", f"OSC /evolver/speed round-trip (udp {osc_port})", False, str(exc)))
    finally:
        try:
            _http_json(base_url + "/api/params", "POST", {"speed": saved["speed"]})
        except Exception:
            pass

    # 13. MIDI CC round-trip ---------------------------------------------------------
    if do_midi:
        try:
            from . import coremidi
            if coremidi.available() and any(d["device"].lower() in s.lower() for s in coremidi.list_sources()):
                sender = coremidi.MidiSender(d["device"]).open()
                if not sender.ok:
                    raise RuntimeError(sender.error or "cannot open CoreMIDI output")
                ch = int(d["cc_channel"])
                # complexity: send 100 (-> 0.787), verify
                sender.send_cc(ch, d["cc_complexity"], 100)
                time.sleep(0.25)
                s3 = _http_json(base_url + "/api/state")
                okc = abs(s3["complexity"] - 100 / 127.0) < 0.01
                # bypass: on then off
                sender.send_cc(ch, d["cc_bypass"], 127)
                time.sleep(0.25)
                s4 = _http_json(base_url + "/api/state")
                sender.send_cc(ch, d["cc_bypass"], 0)
                time.sleep(0.25)
                s5 = _http_json(base_url + "/api/state")
                okb = bool(s4["bypass"]) and not bool(s5["bypass"])
                sender.close()
                checks.append(_check("param_midi", f"MIDI CC round-trip (ch {ch + 1}, CC {d['cc_complexity']} + {d['cc_bypass']})",
                                     okc and okb,
                                     f"complexity={s3['complexity']} (want 0.787) · bypass {s4['bypass']}→{s5['bypass']}",
                                     "is the evolver listening to CoreMIDI? see midi_in.connected_sources in /api/state"))
            else:
                checks.append(_check("param_midi", "MIDI CC round-trip", False, f"CoreMIDI source '{d['device']}' not found",
                                     "check Audio MIDI Setup / the IAC driver", warn=True))
        except Exception as exc:
            checks.append(_check("param_midi", "MIDI CC round-trip", False, str(exc), warn=True))
        finally:
            try:
                _http_json(base_url + "/api/params", "POST",
                           {"complexity": saved["complexity"], "bypass": saved["bypass"]})
            except Exception:
                pass

    # 13b. glitch action round-trip ------------------------------------------------------
    try:
        r = _http_json(base_url + "/api/params", "POST", {"action": "glitch", "value": "snap"})
        time.sleep(0.15)
        s6 = _http_json(base_url + "/api/state")
        last = s6.get("last_input") or {}
        okg = bool(r.get("ok")) and (last.get("action") == "glitch:snap" or (r.get("result") or {}).get("glitch") == "snap")
        checks.append(_check("param_glitch", "glitch button (snap) accepted", okg,
                             f"last action={last.get('action')} · glitches_fired={s6.get('glitches_fired')}",
                             "is the service running the current midi-evolver? see ~/.kai/run/midi-evolver.log"))
    except Exception as exc:
        checks.append(_check("param_glitch", "glitch button (snap) accepted", False, str(exc)))

    # 13c. raw CC ("media channels") endpoint -----------------------------------------------
    try:
        s0 = _http_json(base_url + "/api/state")
        r = _http_json(base_url + "/api/cc", "POST", {"channel": 0, "cc": 21, "value": 64})
        time.sleep(0.12)
        s1 = _http_json(base_url + "/api/state")
        okraw = bool(r.get("ok")) and int(s1.get("raw_cc_sent", 0)) > int(s0.get("raw_cc_sent", 0))
        checks.append(_check("raw_cc", "raw CC endpoint (media channels) POST /api/cc", okraw,
                             f"raw_cc_sent {s0.get('raw_cc_sent')} → {s1.get('raw_cc_sent')}",
                             "is the service running the current midi-evolver? see ~/.kai/run/midi-evolver.log"))
    except Exception as exc:
        checks.append(_check("raw_cc", "raw CC endpoint (media channels) POST /api/cc", False, str(exc)))

    # 13d. quick action endpoint (/api/do — iOS/macOS Shortcuts, global hotkeys) ---------------
    try:
        r = _http_json(base_url + "/api/do?preset=2")
        time.sleep(0.12)
        s7 = _http_json(base_url + "/api/state")
        okq = bool(r.get("ok")) and s7.get("preset") == 2
        checks.append(_check("quick_action", "GET /api/do quick action (preset=2 — Shortcuts / hotkeys)", okq,
                             f"preset → {s7.get('preset')} ({s7.get('preset_name')})",
                             "is the service running the current midi-evolver? see ~/.kai/run/midi-evolver.log"))
    except Exception as exc:
        checks.append(_check("quick_action", "GET /api/do quick action (preset=2 — Shortcuts / hotkeys)", False, str(exc)))

    # 14. IAC loopback sniff -----------------------------------------------------------
    if do_loopback:
        try:
            from . import coremidi
            if coremidi.available() and any(d["device"].lower() in s.lower() for s in coremidi.list_sources()):
                s_now = _http_json(base_url + "/api/state")
                if s_now.get("bypass"):
                    checks.append(_check("output_loopback", "IAC Bus 1 carries evolver CC traffic", True,
                                         "bypass is ON — output held; loopback not sampled"))
                else:
                    seen: List[bytes] = []

                    def _on_msg(data: bytes) -> None:
                        seen.append(bytes(data))

                    mi = coremidi.MidiInput(_on_msg, source_filter=d["device"], client_name="midi-evolver-preflight-in",
                                            on_sources=lambda _n: None).start()
                    time.sleep(1.0)
                    mi.stop()
                    ccs = 0
                    for chunk in seen:
                        for st, _d1, _d2, _raw in coremidi.parse_messages(chunk):
                            if (st & 0xF0) == 0xB0:
                                ccs += 1
                    checks.append(_check("output_loopback", "IAC Bus 1 carries evolver CC traffic", ccs > 0,
                                         f"{ccs} CC messages sniffed on '{d['device']}' in 1.0 s",
                                         "JACK→CoreMIDI route broken? check jackd -X coremidi and the service output log"))
            else:
                checks.append(_check("output_loopback", "IAC Bus 1 carries evolver CC traffic", False,
                                     f"CoreMIDI source '{d['device']}' not found", warn=True))
        except Exception as exc:
            checks.append(_check("output_loopback", "IAC Bus 1 carries evolver CC traffic", False, str(exc), warn=True))

    # leave the engine exactly as we found it (the round-trips above restore the
    # three values they touch; the preset tag has to be re-applied last)
    try:
        if saved.get("preset"):
            _http_json(base_url + "/api/params", "POST", {"action": "preset", "value": saved["preset"]})
        else:
            _http_json(base_url + "/api/params", "POST", {"complexity": saved["complexity"], "speed": saved["speed"]})
    except Exception:
        pass

    return _summarise(checks)


def _summarise(checks: List[Dict[str, Any]]) -> Dict[str, Any]:
    passed = [c for c in checks if c["ok"]]
    warned = [c for c in checks if not c["ok"] and c.get("warn")]
    failed = [c for c in checks if not c["ok"] and not c.get("warn")]
    return {
        "ok": len(failed) == 0,
        "passed": len(passed),
        "failed": len(failed),
        "warned": len(warned),
        "checks": checks,
        "at": time.time(),
    }


def format_report(result: Dict[str, Any]) -> str:
    out = []
    for c in result.get("checks", []):
        mark = "PASS" if c["ok"] else ("WARN" if c.get("warn") else "FAIL")
        out.append(f"[{mark}] {c['name']}")
        if c.get("detail"):
            out.append(f"       {c['detail']}")
        if c.get("fix") and not c["ok"]:
            out.append(f"       fix: {c['fix']}")
    verdict = "PRE-FLIGHT OK" if result.get("ok") else "PRE-FLIGHT FAILED"
    out.append("")
    out.append(f"{verdict} — {result.get('passed', 0)} passed, {result.get('failed', 0)} failed, "
               f"{result.get('warned', 0)} warnings")
    return "\n".join(out)
