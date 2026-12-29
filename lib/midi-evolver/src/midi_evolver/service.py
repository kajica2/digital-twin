"""The evolver service: wires the evolution core to mididings, HTTP, OSC and MIDI.

    ┌─ twin page (browser) ─┐   ┌─ TouchOSC / OSC ─┐   ┌─ MIDI controller ─┐
    │ HTTP 127.0.0.1:8765  │   │ UDP :9000        │   │ CoreMIDI (USB)    │
    └──────────┬───────────┘   └────────┬─────────┘   └─────────┬─────────┘
               └──────────────┬─────────┴───────────────────────┘
                      ControlState (complexity, speed, depth, chaos, glide, bypass)
                                │  60 Hz ticker
                          EvolutionCore.step(dt) → changed (ch, cc, 7-bit)
                                │  mididings engine.output_event()
                 mididings (JACK backend) → jackd -X coremidi → system_midi:playback
                                │
                     CoreMIDI → IAC Driver Bus 1 → Synesthesia
"""

from __future__ import annotations

import os
import signal
import socket
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from . import (
    DEFAULT_CC_BYPASS,
    DEFAULT_CC_CENTER,
    DEFAULT_CC_CHANNEL,
    DEFAULT_CC_CHAOS,
    DEFAULT_CC_COMPLEXITY,
    DEFAULT_CC_DEPTH,
    DEFAULT_CC_GLIDE,
    DEFAULT_CC_GLITCH_BASE,
    DEFAULT_CC_PRESET_1,
    DEFAULT_CC_PRESET_2,
    DEFAULT_CC_PRESET_3,
    DEFAULT_CC_PRESET_4,
    DEFAULT_CC_PRESET_5,
    DEFAULT_CC_RANDOMIZE,
    DEFAULT_CC_RESEED,
    DEFAULT_CC_SPEED,
    DEFAULT_HTTP_PORT,
    DEFAULT_JACK_OUT_PATTERN,
    DEFAULT_JACK_SERVER,
    DEFAULT_OSC_PORT,
    DEFAULT_STATE_FILE,
    GLITCH_KINDS,
    PRESETS,
    __version__,
)
from .controls import ControlState
from .core import EvolutionCore
from .http_api import ControlServer
from .osc import OscServer, encode_osc_float, encode_osc_int
from .targets import resolve_targets

PRESET_CCS = {
    DEFAULT_CC_PRESET_1: 1,
    DEFAULT_CC_PRESET_2: 2,
    DEFAULT_CC_PRESET_3: 3,
    DEFAULT_CC_PRESET_4: 4,
    DEFAULT_CC_PRESET_5: 5,
}


@dataclass
class ServiceConfig:
    # servers
    enable_http: bool = True
    http_host: str = "127.0.0.1"
    http_port: int = DEFAULT_HTTP_PORT
    enable_osc: bool = True
    osc_host: str = "0.0.0.0"
    osc_port: int = DEFAULT_OSC_PORT
    # feedback: "host:port" list where the evolver pushes parameter values (TouchOSC)
    feedback: List[str] = field(default_factory=list)
    # output
    jack_server: str = DEFAULT_JACK_SERVER
    client_name: str = "midi-evolver"
    out_pattern: str = DEFAULT_JACK_OUT_PATTERN
    dry_run: bool = False
    # targets
    targets_spec: str = "auto"
    include_bangs: bool = False
    mappings_path: Optional[str] = None
    device: str = "IAC Driver Bus 1"
    # engine
    seed: int = 1
    tick_hz: float = 60.0
    state_path: Optional[str] = DEFAULT_STATE_FILE
    # midi input
    enable_midi_in: bool = True
    cc_channel: Optional[int] = DEFAULT_CC_CHANNEL
    cc_complexity: int = DEFAULT_CC_COMPLEXITY
    cc_speed: int = DEFAULT_CC_SPEED
    cc_bypass: int = DEFAULT_CC_BYPASS
    cc_depth: int = DEFAULT_CC_DEPTH
    cc_chaos: int = DEFAULT_CC_CHAOS
    cc_glide: int = DEFAULT_CC_GLIDE
    cc_reseed: int = DEFAULT_CC_RESEED
    cc_center: int = DEFAULT_CC_CENTER
    cc_randomize: int = DEFAULT_CC_RANDOMIZE
    cc_glitch_base: int = DEFAULT_CC_GLITCH_BASE


class EvolverService:
    def __init__(self, cfg: Optional[ServiceConfig] = None) -> None:
        self.cfg = cfg or ServiceConfig()
        self.state = ControlState(state_path=self.cfg.state_path)
        self.log_lines: List[str] = []
        self.targets, self.targets_source = resolve_targets(
            self.cfg.targets_spec,
            include_bangs=self.cfg.include_bangs,
            mappings_path=self.cfg.mappings_path,
            device=self.cfg.device,
        )
        raw = self.state.raw()
        self.core = EvolutionCore(
            self.targets,
            seed=self.cfg.seed,
            complexity=raw["complexity"],
            speed=raw["speed"],
            depth=raw["depth"],
            chaos=raw["chaos"],
            glide=raw["glide"],
        )
        self.counters = {"events_sent": 0, "ticks": 0, "midi_cc_in": 0, "midi_messages": 0, "raw_cc_sent": 0}
        self.started_at = time.time()
        self.midi_sources: List[str] = []
        self.midi_in = None
        self.http: Optional[ControlServer] = None
        self.osc: Optional[OscServer] = None
        self.out = None
        self._ticker_thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self._fb_sock: Optional[socket.socket] = None
        self._fb_targets: List[Tuple[str, int]] = []
        self._fb_last: Optional[Dict[str, Any]] = None
        self._fb_primed = False

    # ------------------------------------------------------------------ logging
    def log(self, msg: str) -> None:
        line = f"{time.strftime('%H:%M:%S')} {msg}"
        self.log_lines.append(line)
        if len(self.log_lines) > 400:
            del self.log_lines[:-300]
        try:
            print(line, flush=True)
        except Exception:
            pass

    # ------------------------------------------------------------------ controls
    def set_params(self, updates: Dict[str, Any], source: str = "http") -> Dict[str, Any]:
        if isinstance(updates, dict) and updates.get("action") and "value" in updates and len(updates) <= 2:
            self.do_action(updates["action"], updates.get("value"), source=source)
            return {}
        changed = self.state.apply(updates, source=source)
        if changed.get("bypass") is False:
            self.core.force_emit()      # re-send everything when leaving bypass
        return changed

    def send_raw_cc(self, channel: int, cc: int, value) -> bool:
        """Send one raw CC through the mididings output — the "media channels" path.

        Bypasses the 5 evolver parameters (used by the phone's media channels that drive
        Synesthesia's own mapped CCs directly). Integer 0..127, or a float in 0..1
        (normalised) scaled to 0..127.
        """
        try:
            ch = int(channel) & 0x0F
            c = int(cc) & 0x7F
            if isinstance(value, float) and 0.0 <= value <= 1.0:
                v = int(round(value * 127.0))
            else:
                v = int(round(float(value)))
            v = max(0, min(127, v))
            if self.out is not None and self.out.active():
                ok = self.out.send_cc(ch, c, v)
                if ok:
                    self.counters["raw_cc_sent"] += 1
                return bool(ok)
            return False
        except Exception:
            return False

    def reset_state(self, source: str = "http") -> None:
        self.state.reset(source=source)
        self.core.force_emit()

    def do_action(self, action: str, value: Any = None, source: str = "osc") -> Dict[str, Any]:
        """One-shot actions: preset N | reseed | center | randomize | reset."""
        action = str(action).lower()
        # momentary buttons send a press (1) and a release (0): ignore the release
        if action in ("reseed", "center", "randomize", "reset") and isinstance(value, (int, float)) \
                and not isinstance(value, bool) and float(value) < 0.5:
            return {"ignored": "release"}
        try:
            if action == "preset":
                number = int(round(float(value))) if value is not None else 0
                if number not in PRESETS:
                    return {"ignored": f"preset {value!r}"}
                changed = self.state.apply_preset(number, source=source)
                self.log(f"preset → {number} {PRESETS.get(number, {}).get('name', '?')} ({source})")
                return {"preset": number, "changed": changed}
            if action == "reseed":
                seed = self.core.reseed()
                self.state.note_action("reseed", source)
                self.log(f"reseed → {seed} ({source})")
                return {"seed": seed}
            if action == "center":
                self.core.center()
                self.state.note_action("center", source)
                self.log(f"center ({source})")
                return {"center": True}
            if action == "randomize":
                changed = self.state.randomize(source=source)
                self.log(f"randomize ({source}) {changed}")
                return {"changed": changed}
            if action == "reset":
                self.state.reset(source=source)
                return {"reset": True}
            if action == "glitch":
                if value is None or (isinstance(value, (int, float)) and not isinstance(value, bool)
                                     and float(value) < 0.5):
                    return {"ignored": "glitch release"}
                kind = str(value).lower()
                if kind not in GLITCH_KINDS:
                    return {"error": f"unknown glitch {value!r} (valid: {', '.join(GLITCH_KINDS)})"}
                self.core.glitch(kind)
                self.state.note_action("glitch:" + kind, source)
                self.log(f"glitch {kind} ({source})")
                return {"glitch": kind}
        except Exception as exc:
            self.log(f"action {action} failed: {exc}")
            return {"error": str(exc)}
        return {"error": f"unknown action {action}"}

    # ------------------------------------------------------------------ midi in
    def _on_midi_sources(self, names: List[str]) -> None:
        self.midi_sources = list(names)

    def _on_midi_message(self, data: bytes) -> None:
        self.counters["midi_messages"] += 1
        from .coremidi import parse_messages
        for st, d1, d2, _raw in parse_messages(data):
            if (st & 0xF0) != 0xB0:
                continue                                # only CC for now
            ch = st & 0x0F
            if self.cfg.cc_channel is not None and ch != self.cfg.cc_channel:
                continue
            handled = True
            if d1 == self.cfg.cc_complexity:
                self.set_params({"complexity": d2 / 127.0}, "midi")
            elif d1 == self.cfg.cc_speed:
                self.set_params({"speed": d2 / 127.0}, "midi")
            elif d1 == self.cfg.cc_depth:
                self.set_params({"depth": d2 / 127.0}, "midi")
            elif d1 == self.cfg.cc_chaos:
                self.set_params({"chaos": d2 / 127.0}, "midi")
            elif d1 == self.cfg.cc_glide:
                self.set_params({"glide": d2 / 127.0}, "midi")
            elif d1 == self.cfg.cc_bypass:
                self.set_params({"bypass": d2 >= 64}, "midi")
            elif d1 in PRESET_CCS and d2 >= 64:
                self.do_action("preset", PRESET_CCS[d1], "midi")
            elif d1 == self.cfg.cc_reseed and d2 >= 64:
                self.do_action("reseed", None, "midi")
            elif d1 == self.cfg.cc_center and d2 >= 64:
                self.do_action("center", None, "midi")
            elif d1 == self.cfg.cc_randomize and d2 >= 64:
                self.do_action("randomize", None, "midi")
            elif self.cfg.cc_glitch_base <= d1 < self.cfg.cc_glitch_base + len(GLITCH_KINDS) and d2 >= 64:
                self.do_action("glitch", GLITCH_KINDS[d1 - self.cfg.cc_glitch_base], "midi")
            else:
                handled = False
            if handled:
                self.counters["midi_cc_in"] += 1

    def _on_osc_action(self, action: str, value: Any) -> None:
        self.do_action(action, value, "osc")

    def _on_osc_change(self, _source: str) -> None:
        pass

    # ------------------------------------------------------------------ feedback
    def _setup_feedback(self) -> None:
        self._fb_targets = []
        for item in self.cfg.feedback or []:
            try:
                host, _, port = str(item).rpartition(":")
                if not host:
                    host, port = item, "9001"
                self._fb_targets.append((host, int(port)))
            except Exception:
                self.log(f"ignoring bad feedback target {item!r}")
        if self._fb_targets:
            try:
                self._fb_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            except Exception as exc:
                self.log(f"feedback socket failed: {exc}")
        self._fb_last = None
        self._fb_primed = False

    def _push_feedback(self) -> None:
        if not self._fb_targets or self._fb_sock is None:
            return
        raw = self.state.raw()
        sig = {k: round(float(raw[k]), 4) for k in ("complexity", "speed", "depth", "chaos", "glide")}
        sig["bypass"] = 1 if raw["bypass"] else 0
        sig["preset"] = int(raw["preset"] or 0)
        if self._fb_primed and sig == self._fb_last:
            return
        self._fb_primed = True
        self._fb_last = sig
        msgs = [encode_osc_float(f"/evolver/{k}", sig[k]) for k in ("complexity", "speed", "depth", "chaos", "glide")]
        msgs += [encode_osc_int("/evolver/bypass", sig["bypass"]), encode_osc_int("/evolver/preset", sig["preset"])]
        for host, port in self._fb_targets:
            for m in msgs:
                try:
                    self._fb_sock.sendto(m, (host, port))
                except Exception:
                    pass

    # ------------------------------------------------------------------ state
    def state_json(self) -> Dict[str, Any]:
        raw = self.state.raw()
        snap = self.state.snapshot()
        core = self.core.snapshot()
        preset = raw.get("preset")
        out_active = bool(self.out.active()) if self.out is not None else False
        return {
            "ok": True,
            "service": "midi-evolver",
            "version": __version__,
            "complexity": round(raw["complexity"], 4),
            "speed": round(raw["speed"], 4),
            "depth": round(raw["depth"], 4),
            "chaos": round(raw["chaos"], 4),
            "glide": round(raw["glide"], 4),
            "bypass": bool(raw["bypass"]),
            "preset": preset,
            "preset_name": PRESETS.get(preset, {}).get("name") if preset else None,
            "params": {k: raw[k] for k in ("complexity", "speed", "depth", "chaos", "glide", "bypass")},
            "smoothed": {
                "complexity": core["complexity"], "speed": core["speed"], "depth": core["depth"],
                "chaos": core["chaos"], "glide": core["glide"], "rate_hz": core["rate_hz"],
                "active_fraction": core["active_fraction"], "amplitude": core["amplitude"],
                "output_tau_s": core["output_tau_s"], "seed": self.core.seed,
            },
            "glitch": core.get("glitch"),
            "glitches_fired": core.get("glitches_fired", 0),
            "glitch_kinds": list(GLITCH_KINDS),
            "targets": {
                "count": len(self.targets),
                "source": self.targets_source,
                "pairs": [[ch, cc] for ch, cc in self.targets],
                "values": [[ch, cc, v] for ch, cc, v in self.core.values()],
                "detail": core["targets"],
            },
            "output": {
                "backend": "dry-run" if self.cfg.dry_run else "mididings/jack",
                "client": self.cfg.client_name,
                "port_pattern": self.cfg.out_pattern,
                "connected": out_active,
                "events_sent": self.counters["events_sent"],
                "ticks": self.counters["ticks"],
            },
            "events_sent": self.counters["events_sent"],
            "raw_cc_sent": self.counters["raw_cc_sent"],
            "ticks": self.counters["ticks"],
            "uptime_s": round(time.time() - self.started_at, 1),
            "sources": snap["sources"],
            "last_input": snap["last_input"],
            "midi_in": {
                "connected_sources": self.midi_sources,
                "channel": self.cfg.cc_channel,
                "cc": {
                    "complexity": self.cfg.cc_complexity, "speed": self.cfg.cc_speed,
                    "depth": self.cfg.cc_depth, "chaos": self.cfg.cc_chaos, "glide": self.cfg.cc_glide,
                    "bypass": self.cfg.cc_bypass, "presets": PRESET_CCS,
                    "reseed": self.cfg.cc_reseed, "center": self.cfg.cc_center,
                    "randomize": self.cfg.cc_randomize,
                    "glitch": {kind: self.cfg.cc_glitch_base + i for i, kind in enumerate(GLITCH_KINDS)},
                },
                "messages": self.counters["midi_messages"],
                "cc_accepted": self.counters["midi_cc_in"],
            },
            "osc": {"port": self.osc.port if self.osc else None,
                    "received": self.osc.received if self.osc else 0},
            "http": {"port": self.http.port if self.http else None},
            "feedback": [f"{h}:{p}" for h, p in self._fb_targets],
            "state_path": self.state.state_path,
            "dry_run": self.cfg.dry_run,
        }

    def preflight(self) -> Dict[str, Any]:
        from .preflight import run_checks
        return run_checks(service=self)

    # ------------------------------------------------------------------ ticker
    def _wait_until(self, target: float) -> bool:
        """Sleep until *target* (monotonic seconds); False if stopped.

        macOS rounds a plain Event.wait(16.7 ms) up to ~20 ms (50 Hz). So sleep in
        slices while far from the target and busy-wait the last ~0.7 ms: the tick
        lands within ~0.1 ms of the 60 Hz grid, which keeps the CC stream fine-grained.
        """
        while True:
            if self._stop.is_set():
                return False
            remaining = target - time.monotonic()
            if remaining <= 0:
                return True
            if remaining > 0.003:
                self._stop.wait(remaining - 0.002)
            elif remaining > 0.0007:
                self._stop.wait(0.0006)
            else:
                while time.monotonic() < target:
                    pass
                return True

    def _tick_loop(self) -> None:
        period = 1.0 / max(1.0, float(self.cfg.tick_hz))
        last = time.monotonic()
        next_t = last + period
        while not self._stop.is_set():
            if not self._wait_until(next_t):
                break
            now = time.monotonic()
            dt = now - last
            last = now
            next_t += period
            if next_t < now:                # fell behind (suspend / stall): resync, keep dt honest
                next_t = now + period
            self._push_feedback()
            raw = self.state.raw()
            changed = self.core.step(
                dt,
                complexity=raw["complexity"],
                speed=raw["speed"],
                bypass=raw["bypass"],
                depth=raw["depth"],
                chaos=raw["chaos"],
                glide=raw["glide"],
            )
            if self.out is not None and self.out.active():
                if changed:
                    for ch, cc, val in changed:
                        self.out.send_cc(ch, cc, val)
                    self.counters["events_sent"] += len(changed)
                self.counters["ticks"] += 1
            elif self.cfg.dry_run:
                if changed:
                    self.counters["events_sent"] += len(changed)
                self.counters["ticks"] += 1

    # ------------------------------------------------------------------ start / stop
    def start_servers(self) -> None:
        if self.cfg.enable_http:
            self.http = ControlServer(self, self.cfg.http_host, self.cfg.http_port).start()
            if self.http.error:
                self.log(f"http server failed: {self.http.error}")
            else:
                self.log(f"http api on http://{self.cfg.http_host}:{self.http.port}")
        if self.cfg.enable_osc:
            self.osc = OscServer(self.state, host=self.cfg.osc_host, port=self.cfg.osc_port,
                                 on_change=self._on_osc_change, on_state=self.state_json,
                                 on_action=self._on_osc_action, log=self.log).start()
            if self.osc.error:
                self.log(f"osc listener failed: {self.osc.error}")
            else:
                self.log(f"osc listener on udp {self.cfg.osc_host}:{self.osc.port}")
        self._setup_feedback()
        if self.cfg.enable_midi_in and not self.cfg.dry_run:
            try:
                from .coremidi import MidiInput, available
                if available():
                    self.midi_in = MidiInput(self._on_midi_message, client_name=self.cfg.client_name + "-in",
                                             on_sources=self._on_midi_sources).start()
                    if self.midi_in.error:
                        self.log(f"coremidi input failed: {self.midi_in.error}")
                    else:
                        self.log(f"coremidi input listening: {self.midi_sources}")
                else:
                    self.log("coremidi not available (not macOS) — midi input disabled")
            except Exception as exc:
                self.log(f"coremidi input error: {exc}")
        self._ticker_thread = threading.Thread(target=self._tick_loop, name="evolver-ticker", daemon=True)
        self._ticker_thread.start()

    def stop(self) -> None:
        if self._stop.is_set():
            return
        self._stop.set()
        try:
            if self.out is not None:
                self.out.quit()
        except Exception:
            pass
        if self.http is not None:
            self.http.stop()
        if self.osc is not None:
            self.osc.stop()

    def serve(self) -> None:
        """Run until stopped: servers + ticker threads, mididings engine on this thread."""
        self.start_servers()
        if self.cfg.dry_run:
            self.log("dry-run mode (no mididings output) — Ctrl-C to stop")
            try:
                while not self._stop.wait(0.5):
                    pass
            except KeyboardInterrupt:
                pass
            finally:
                self.stop()
            return
        from .midi_out import MididingsOut, MidiOutError
        self.out = MididingsOut(self.cfg.jack_server, self.cfg.client_name, self.cfg.out_pattern)
        self.log(f"starting mididings (jack server '{self.cfg.jack_server}', out pattern '{self.cfg.out_pattern}')")
        try:
            self.out.run()
        except MidiOutError as exc:
            self.log(f"mididings error: {exc}")
            self.stop()
            raise
        finally:
            self._stop.set()
            if self.http is not None:
                self.http.stop()
            if self.osc is not None:
                self.osc.stop()


def run_service(cfg: Optional[ServiceConfig] = None) -> int:
    svc = EvolverService(cfg)

    def _sig(_signum, _frame):
        svc.stop()

    try:
        signal.signal(signal.SIGTERM, _sig)
        signal.signal(signal.SIGINT, _sig)
    except Exception:
        pass
    try:
        svc.serve()
    except KeyboardInterrupt:
        svc.stop()
    return 0
