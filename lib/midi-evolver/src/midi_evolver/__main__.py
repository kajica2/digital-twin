"""CLI for the MIDI evolver.

    python -m midi_evolver serve       # run the service (mididings + HTTP + OSC + CoreMIDI in)
    python -m midi_evolver preflight   # end-to-end pre-flight test
    python -m midi_evolver status      # print the service state
    python -m midi_evolver simulate    # headless core maths (no MIDI), prints a trace
    python -m midi_evolver send complexity 0.7 | send preset 2 | send reseed | send bypass on
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
from typing import List, Optional

from . import (
    DEFAULT_CC_BYPASS,
    DEFAULT_CC_CENTER,
    DEFAULT_CC_CHANNEL,
    DEFAULT_CC_CHAOS,
    DEFAULT_CC_COMPLEXITY,
    DEFAULT_CC_DEPTH,
    DEFAULT_CC_GLIDE,
    DEFAULT_CC_RANDOMIZE,
    DEFAULT_CC_RESEED,
    DEFAULT_CC_SPEED,
    DEFAULT_HTTP_PORT,
    DEFAULT_JACK_OUT_PATTERN,
    DEFAULT_JACK_SERVER,
    DEFAULT_OSC_PORT,
    DEFAULT_STATE_FILE,
    DEFAULTS,
    PRESETS,
    __version__,
)
from .service import EvolverService, ServiceConfig


# --------------------------------------------------------------------------- http helpers
def _get(url: str, timeout: float = 2.0) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _post(url: str, body: dict, timeout: float = 2.0) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


# --------------------------------------------------------------------------- commands
def cmd_serve(args: argparse.Namespace) -> int:
    cfg = ServiceConfig(
        enable_http=not args.no_http,
        http_host=args.http_host,
        http_port=args.http_port,
        enable_osc=not args.no_osc,
        osc_host=args.osc_host,
        osc_port=args.osc_port,
        feedback=list(args.feedback or []),
        jack_server=args.jack_server,
        client_name=args.client_name,
        out_pattern=args.out_pattern,
        dry_run=args.dry_run,
        targets_spec=args.targets,
        include_bangs=args.include_bangs,
        mappings_path=args.mappings,
        device=args.device,
        seed=args.seed,
        tick_hz=args.tick_hz,
        state_path=(os.path.expanduser(args.state_file) if args.state_file else None),
        enable_midi_in=not args.no_midi_in,
        cc_channel=(None if str(args.cc_channel).lower() in ("any", "none") else int(args.cc_channel)),
        cc_complexity=args.cc_complexity,
        cc_speed=args.cc_speed,
        cc_bypass=args.cc_bypass,
        cc_depth=args.cc_depth,
        cc_chaos=args.cc_chaos,
        cc_glide=args.cc_glide,
        cc_reseed=args.cc_reseed,
        cc_center=args.cc_center,
        cc_randomize=args.cc_randomize,
    )
    svc = EvolverService(cfg)
    print(f"midi-evolver {__version__} · targets: {svc.targets_source}", flush=True)
    print(f"  {len(svc.targets)} CC targets: " + ", ".join(f"{ch}:{cc}" for ch, cc in svc.targets), flush=True)

    import signal

    def _sig(_signum, _frame):
        svc.stop()

    signal.signal(signal.SIGTERM, _sig)
    signal.signal(signal.SIGINT, _sig)
    try:
        svc.serve()
    except KeyboardInterrupt:
        svc.stop()
    return 0


def cmd_preflight(args: argparse.Namespace) -> int:
    from .preflight import format_report, run_checks
    res = run_checks(base_url=args.base_url, osc_port=args.osc_port, do_midi=not args.no_midi,
                     do_loopback=not args.no_loopback)
    if args.json:
        print(json.dumps(res, indent=2))
    else:
        print(format_report(res))
    return 0 if res.get("ok") else 1


def cmd_status(args: argparse.Namespace) -> int:
    base = args.base_url.rstrip("/")
    try:
        s = _get(base + "/api/state")
    except Exception as exc:
        print(f"evolver not reachable at {base}: {exc}")
        return 1
    print(f"midi-evolver {s.get('version')}  (uptime {s.get('uptime_s')}s)")
    print(f"  complexity {s['complexity']:.2f}  speed {s['speed']:.2f}  depth {s['depth']:.2f}  "
          f"chaos {s['chaos']:.2f}  glide {s['glide']:.2f}  bypass {'ON' if s['bypass'] else 'off'}"
          + (f"  preset {s.get('preset_name')}" if s.get("preset_name") else ""))
    sm = s.get("smoothed", {})
    print(f"  smoothed: rate {sm.get('rate_hz')} cyc/s · active {sm.get('active_fraction')} · amp {sm.get('amplitude')} · tau {sm.get('output_tau_s')}s")
    out = s.get("output", {})
    print(f"  output: {out.get('backend')} connected={out.get('connected')} events_sent={out.get('events_sent')} ticks={out.get('ticks')}")
    print(f"  targets: {s.get('targets', {}).get('count')} ({s.get('targets', {}).get('source')})")
    print(f"  inputs: {s.get('sources')}  last: {s.get('last_input')}")
    print(f"  midi_in sources: {s.get('midi_in', {}).get('connected_sources')}  osc: {s.get('osc')}")
    return 0


def cmd_send(args: argparse.Namespace) -> int:
    base = args.base_url.rstrip("/")
    name = args.name.lower()
    value = args.value
    actions = {"preset", "reseed", "center", "randomize", "reset", "glitch"}
    if name in DEFAULTS:
        body = {name: (value.lower() in ("1", "on", "true", "yes")) if name == "bypass" and value is not None and value.lower() in ("on", "off", "true", "false", "yes", "no") else value}
        try:
            r = _post(base + "/api/params", body)
        except Exception as exc:
            print(f"failed: {exc}")
            return 1
        print(json.dumps(r.get("changed", r), indent=2))
        return 0
    if name in actions:
        try:
            r = _post(base + "/api/params", {"action": name, "value": value})
        except Exception as exc:
            print(f"failed: {exc}")
            return 1
        print(json.dumps(r.get("changed", r), indent=2))
        return 0
    print(f"unknown name '{args.name}' (params: {sorted(DEFAULTS)}; actions: {sorted(actions)}; e.g. send glitch snap)")
    return 2


def cmd_simulate(args: argparse.Namespace) -> int:
    from .core import EvolutionCore
    from .targets import resolve_targets
    targets, src = resolve_targets(args.targets, include_bangs=False)
    core = EvolutionCore(targets, seed=args.seed, complexity=DEFAULTS["complexity"], speed=DEFAULTS["speed"],
                         depth=DEFAULTS["depth"], chaos=DEFAULTS["chaos"], glide=DEFAULTS["glide"])
    print(f"simulate {len(targets)} targets ({src}) seed={args.seed} for {args.seconds}s")
    dt = 1.0 / 60.0
    t = 0.0
    total = 0
    next_print = 0.0
    while t < args.seconds:
        changed = core.step(dt, args.complexity, args.speed, False, args.depth, args.chaos, args.glide)
        total += len(changed)
        t += dt
        if t >= next_print:
            vals = [v for _ch, _cc, v in core.values()]
            print(f"  t={t:4.1f}s  events+={len(changed):2d}  values min/mean/max = {min(vals)}/{sum(vals)//len(vals)}/{max(vals)}")
            next_print += 1.0
    print(f"done: {total} CC changes in {args.seconds}s")
    return 0


# --------------------------------------------------------------------------- argparse
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="midi-evolver", description="Generative MIDI CC evolver for Synesthesia (mididings)")
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("serve", help="run the evolver service")
    s.add_argument("--http-host", default="127.0.0.1")
    s.add_argument("--http-port", type=int, default=DEFAULT_HTTP_PORT)
    s.add_argument("--osc-host", default="0.0.0.0")
    s.add_argument("--osc-port", type=int, default=DEFAULT_OSC_PORT)
    s.add_argument("--feedback", action="append", metavar="HOST:PORT",
                   help="push parameter values here (TouchOSC OSC receive port), repeatable")
    s.add_argument("--jack-server", default=DEFAULT_JACK_SERVER)
    s.add_argument("--client-name", default="midi-evolver")
    s.add_argument("--out-pattern", default=DEFAULT_JACK_OUT_PATTERN)
    s.add_argument("--dry-run", action="store_true", help="no mididings output (maths + API only)")
    s.add_argument("--targets", default="auto", help="'auto' (Synesthesia mappings) or 'ch:cc-ch,ch:cc'")
    s.add_argument("--include-bangs", action="store_true")
    s.add_argument("--mappings", default=None)
    s.add_argument("--device", default="IAC Driver Bus 1")
    s.add_argument("--seed", type=int, default=1)
    s.add_argument("--tick-hz", type=float, default=60.0)
    s.add_argument("--state-file", default=DEFAULT_STATE_FILE)
    s.add_argument("--no-http", action="store_true")
    s.add_argument("--no-osc", action="store_true")
    s.add_argument("--no-midi-in", action="store_true")
    s.add_argument("--cc-channel", default=str(DEFAULT_CC_CHANNEL), help="MIDI channel 0-15 for the control CCs, or 'any'")
    s.add_argument("--cc-complexity", type=int, default=DEFAULT_CC_COMPLEXITY)
    s.add_argument("--cc-speed", type=int, default=DEFAULT_CC_SPEED)
    s.add_argument("--cc-bypass", type=int, default=DEFAULT_CC_BYPASS)
    s.add_argument("--cc-depth", type=int, default=DEFAULT_CC_DEPTH)
    s.add_argument("--cc-chaos", type=int, default=DEFAULT_CC_CHAOS)
    s.add_argument("--cc-glide", type=int, default=DEFAULT_CC_GLIDE)
    s.add_argument("--cc-reseed", type=int, default=DEFAULT_CC_RESEED)
    s.add_argument("--cc-center", type=int, default=DEFAULT_CC_CENTER)
    s.add_argument("--cc-randomize", type=int, default=DEFAULT_CC_RANDOMIZE)
    s.set_defaults(func=cmd_serve)

    pf = sub.add_parser("preflight", help="end-to-end pre-flight test")
    pf.add_argument("--base-url", default=f"http://127.0.0.1:{DEFAULT_HTTP_PORT}")
    pf.add_argument("--osc-port", type=int, default=DEFAULT_OSC_PORT)
    pf.add_argument("--no-midi", action="store_true")
    pf.add_argument("--no-loopback", action="store_true")
    pf.add_argument("--json", action="store_true")
    pf.set_defaults(func=cmd_preflight)

    st = sub.add_parser("status", help="print the service state")
    st.add_argument("--base-url", default=f"http://127.0.0.1:{DEFAULT_HTTP_PORT}")
    st.set_defaults(func=cmd_status)

    sd = sub.add_parser("send", help="send a parameter or action to a running service")
    sd.add_argument("name")
    sd.add_argument("value", nargs="?")
    sd.add_argument("--base-url", default=f"http://127.0.0.1:{DEFAULT_HTTP_PORT}")
    sd.set_defaults(func=cmd_send)

    sm = sub.add_parser("simulate", help="headless core simulation (no MIDI)")
    sm.add_argument("--seconds", type=float, default=5.0)
    sm.add_argument("--seed", type=int, default=1)
    sm.add_argument("--targets", default="auto")
    sm.add_argument("--complexity", type=float, default=DEFAULTS["complexity"])
    sm.add_argument("--speed", type=float, default=DEFAULTS["speed"])
    sm.add_argument("--depth", type=float, default=DEFAULTS["depth"])
    sm.add_argument("--chaos", type=float, default=DEFAULTS["chaos"])
    sm.add_argument("--glide", type=float, default=DEFAULTS["glide"])
    sm.set_defaults(func=cmd_simulate)

    return p


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    sys.exit(main())
