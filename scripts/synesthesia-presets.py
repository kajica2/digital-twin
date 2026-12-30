#!/usr/bin/env python3
"""synesthesia-presets.py — author Synesthesia presets for live performance from the shell.

Synesthesia keeps presets in (Synesthesia must be QUIT while they are edited — it rewrites
them on exit):
    ~/Library/Application Support/com.gravitycurrent.synesthesia/Data/presets.json
    ~/Library/Application Support/com.gravitycurrent.synesthesia/Data/favslots.json
A preset is a per-scene snapshot: sceneControlPreset = [{ID: <control NAME>, VALUES:[v]}]
(the scene's own knobs/sliders/toggles — Synesthesia stores VALUES NORMALISED 0..1 across
each control's MIN..MAX range), metaControlPreset (global colour / media look), mediaFile /
hasMedia, and a name. favslots.json gives each scene 10 recall slots: slot 0 = "default",
slots 1..9 = a preset name (or "uninitialized").

    synesthesia-presets.py list                       scenes · #controls · #presets · favslots
    synesthesia-presets.py show <scene>               controls (type, default, min..max, description) + presets
    synesthesia-presets.py add <scene> <name> [NAME=VALUE …] [--fav N] [--from PRESET]
    synesthesia-presets.py set <scene> <preset> NAME=VALUE …
    synesthesia-presets.py fav <scene> <preset> <slot 1..9> | --clear
    synesthesia-presets.py remove <scene> <preset>
    synesthesia-presets.py live                       create/refresh the starter LIVE pack

VALUES are given in the control's own units (see `show`), or a percentage of its range
(`radius=75%`); the tool converts them to the normalised 0..1 form Synesthesia stores in
presets.json. The tool quits Synesthesia, backs up presets.json + favslots.json to
~/.kai/backups/synesthesia/, edits, and relaunches the app.
"""
from __future__ import annotations

import argparse
import copy
import datetime
import json
import os
import shutil
import subprocess
import sys
import time

DATA = os.path.expanduser("~/Library/Application Support/com.gravitycurrent.synesthesia/Data")
PRESETS = os.path.join(DATA, "presets.json")
FAVSLOTS = os.path.join(DATA, "favslots.json")
VS = os.path.join(DATA, "vs.json")
BACKUP_DIR = os.path.expanduser("~/.kai/backups/synesthesia")
SYN = "Synesthesia"


# ------------------------------------------------------------------ app control
def syn_pid():
    try:
        return int(subprocess.run(["pgrep", "-f", "/Applications/Synesthesia.app/Contents/MacOS/Synesthesia"],
                                  capture_output=True, text=True, timeout=5).stdout.split()[0])
    except Exception:
        return None


def quit_syn():
    p = syn_pid()
    if not p:
        return False
    print("-> quitting Synesthesia (it rewrites presets.json / favslots.json on exit)…")
    subprocess.run(["osascript", "-e", 'tell application "Synesthesia" to quit'], capture_output=True, timeout=15)
    for _ in range(40):
        if not syn_pid():
            return True
        time.sleep(0.5)
    print("(!) Synesthesia did not exit — quit it by hand and rerun")
    sys.exit(1)


def start_syn():
    subprocess.run(["open", "-a", "/Applications/Synesthesia.app"], capture_output=True)
    for _ in range(30):
        if syn_pid():
            print("-> Synesthesia relaunched (pid %s)" % syn_pid())
            return
        time.sleep(0.5)
    print("(!) Synesthesia did not come back up")


def backup():
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    for p in (PRESETS, FAVSLOTS):
        if os.path.exists(p):
            shutil.copyfile(p, os.path.join(BACKUP_DIR, os.path.basename(p) + "." + stamp))
    print("-> backup → %s/*.%s" % (BACKUP_DIR, stamp))


# ------------------------------------------------------------------ data helpers
def load_all():
    with open(PRESETS, "r", encoding="utf-8") as fh:
        pre = json.load(fh)
    with open(FAVSLOTS, "r", encoding="utf-8") as fh:
        fav = json.load(fh)
    with open(VS, "r", encoding="utf-8") as fh:
        vs = json.load(fh)
    return pre, fav, vs


def save_all(pre, fav):
    tmp = PRESETS + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(pre, fh, separators=(",", ":"))
    os.replace(tmp, PRESETS)
    tmp = FAVSLOTS + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(fav, fh, separators=(",", ":"))
    os.replace(tmp, FAVSLOTS)


def scene_map(vs):
    return {s["ID"]: s for s in vs.get("scenes", [])}


def scene_controls(vs, sid):
    s = scene_map(vs).get(sid)
    if not s:
        return None
    out = []
    for c in s.get("CONTROLS") or []:
        out.append({"name": c.get("NAME"), "type": c.get("TYPE", ""), "default": c.get("DEFAULT", 0),
                    "min": c.get("MIN", 0), "max": c.get("MAX", 1), "description": c.get("DESCRIPTION", ""),
                    "group": c.get("UI_GROUP", "")})
    return out


def find_entry(pre, sid):
    for e in pre.get("ALL_PRESETS", []):
        if e.get("SCENE_ID") == sid:
            return e
    return None


def find_preset(entry, name):
    if not entry:
        return None
    for p in entry.get("PRESETS", []):
        if p.get("name") == name:
            return p
    return None


def to_norm(ctrl, value):
    """Control units → the normalised 0..1 value Synesthesia stores in presets.json."""
    lo, hi = float(ctrl["min"]), float(ctrl["max"])
    if hi == lo:
        return 0.0
    return max(0.0, min(1.0, (float(value) - lo) / (hi - lo)))


def to_units(ctrl, stored):
    """Normalised stored value → the control's own units (what Synesthesia displays)."""
    lo, hi = float(ctrl["min"]), float(ctrl["max"])
    return lo + float(stored) * (hi - lo)


def parse_value(ctrl, raw):
    """Normalised 0..1 from a value in the control's units or a percentage of its range."""
    s = str(raw).strip()
    lo, hi = float(ctrl["min"]), float(ctrl["max"])
    if s.endswith("%"):
        return max(0.0, min(1.0, float(s[:-1]) / 100.0))
    return to_norm(ctrl, float(s))


def apply_overrides(preset, controls, overrides, quiet=False):
    by_name = {c["name"]: c for c in controls}
    slist = preset.setdefault("sceneControlPreset", [])
    index = {e.get("ID"): e for e in slist}
    for name, raw in overrides.items():
        c = by_name.get(name)
        if not c:
            similar = [n for n in by_name if name.lower() in n.lower()]
            raise SystemExit("(!) scene has no control '%s'%s" % (name, (" — did you mean: " + ", ".join(similar)) if similar else ""))
        v = parse_value(c, raw)
        if name in index:
            index[name]["VALUES"] = [v]
        else:
            e = {"ID": name, "VALUES": [v]}
            slist.append(e)
            index[name] = e
    # make sure every scene control has an entry (fill from defaults, normalised)
    for c in controls:
        if c["name"] not in index:
            slist.append({"ID": c["name"], "VALUES": [to_norm(c, c["default"])]})
    return preset


def make_preset(pre, sid, name, controls, base=None):
    """Clone an existing preset for the scene (or synthesise from defaults) → new named preset."""
    if base is not None:
        p = copy.deepcopy(base)
    else:
        p = {
            "hasMedia": False, "hasMetaC": False, "hasSceneC": True, "mediaFile": None,
            "mediaIsMuted": False, "metaCIsMuted": True, "metaControlPreset": [],
            "sceneCIsMuted": False, "sceneControlPreset": [],
            "synVersionNum": pre.get("synVersionNum", "1.25.4.188"),
        }
    p["name"] = name
    p["parentScene"] = sid
    # complete/refresh the scene control list from the scene definition
    by_id = {e.get("ID"): e for e in p.get("sceneControlPreset", [])}
    full = []
    for c in controls:
        if c["name"] in by_id:
            full.append(by_id[c["name"]])
        else:
            full.append({"ID": c["name"], "VALUES": [to_norm(c, c["default"])]})
    for e in p.get("sceneControlPreset", []):
        if e.get("ID") not in {c["name"] for c in controls}:
            full.append(e)
    p["sceneControlPreset"] = full
    return p


def mute_meta(p):
    """LIVE presets must not impose a meta look (colour correction/saturation) — leave meta
    controls as the user has them (a cloned gray meta look made every preset desaturate)."""
    p["hasMetaC"] = False
    p["metaCIsMuted"] = True
    p["metaControlPreset"] = []
    return p


def next_free_slot(fav, sid):
    slots = fav["ALL_FAVSLOTS"].setdefault(sid, ["default"] + ["uninitialized"] * 9)
    while len(slots) < 10:
        slots.append("uninitialized")
    for i in range(1, 10):
        if slots[i] in ("uninitialized", "", None):
            return i
    return None


def set_fav(fav, sid, name, slot):
    slots = fav["ALL_FAVSLOTS"].setdefault(sid, ["default"] + ["uninitialized"] * 9)
    while len(slots) < 10:
        slots.append("uninitialized")
    if slot is None:
        slot = next_free_slot(fav, sid)
        if slot is None:
            raise SystemExit("(!) all 9 fav slots are taken for '%s'" % sid)
    if not (1 <= slot <= 9):
        raise SystemExit("(!) fav slot must be 1..9")
    for i in range(1, 10):
        if i != slot and slots[i] == name:
            slots[i] = "uninitialized"
    slots[slot] = name
    return slot


# ------------------------------------------------------------------ commands
def cmd_list(args):
    pre, fav, vs = load_all()
    rows = []
    for s in vs.get("scenes", []):
        sid = s["ID"]
        e = find_entry(pre, sid)
        names = [p.get("name") for p in (e or {}).get("PRESETS", [])]
        slots = fav.get("ALL_FAVSLOTS", {}).get(sid, [])
        filled = [i for i in range(1, 10) if i < len(slots) and slots[i] not in ("uninitialized", "default")]
        rows.append((sid, len(s.get("CONTROLS") or []), names, filled))
    for sid, n, names, filled in sorted(rows, key=lambda r: (-len(r[2]), r[0])):
        if names or args.all:
            print("%-28s %2d controls · %d presets %s · favslots %s" % (sid, n, len(names), names, filled or "-"))
    print("\n%d scenes, %d with presets.  (list --all to see every scene)" % (len(rows), sum(1 for r in rows if r[2])))


def cmd_show(args):
    pre, fav, vs = load_all()
    ctrls = scene_controls(vs, args.scene)
    if ctrls is None:
        raise SystemExit("(!) no scene '%s'  (try: list --all)" % args.scene)
    print("== %s — %d controls" % (args.scene, len(ctrls)))
    for c in ctrls:
        d = c["description"]
        if len(d) > 66:
            d = d[:63] + "…"
        print("  %-24s %-13s def %-8.4g [%.3g .. %.3g]  %s" % (c["name"], c["type"], c["default"], c["min"], c["max"], d))
    e = find_entry(pre, args.scene)
    slots = fav.get("ALL_FAVSLOTS", {}).get(args.scene, [])
    print("\npresets: %s" % ([p.get("name") for p in (e or {}).get("PRESETS", [])] or "none"))
    print("favslots: %s" % ([(i, slots[i]) for i in range(1, min(10, len(slots))) if slots[i] not in ("uninitialized",)] or "none"))
    if e:
        for p in e.get("PRESETS", []):
            vals = {x["ID"]: x["VALUES"][0] if x.get("VALUES") else None for x in p.get("sceneControlPreset", [])}
            print("\n  preset '%s':" % p.get("name"))
            for c in ctrls:
                stored = vals.get(c["name"])
                if stored is None:
                    print("    %-24s  —" % c["name"])
                else:
                    print("    %-24s %-9.4g (stored %.3f)" % (c["name"], to_units(c, stored), stored))


def _with_edit(fn):
    """quit → backup → load fresh → fn(pre, fav, vs) → save → relaunch."""
    quit_syn()
    backup()
    pre, fav, vs = load_all()
    out = fn(pre, fav, vs)
    save_all(pre, fav)
    start_syn()
    return out


def cmd_add(args):
    def do(pre, fav, vs):
        ctrls = scene_controls(vs, args.scene)
        if ctrls is None:
            raise SystemExit("(!) no scene '%s'" % args.scene)
        e = find_entry(pre, args.scene)
        existing = (e or {}).get("PRESETS", [])
        if find_preset(e, args.name) and not args.force:
            raise SystemExit("(!) preset '%s' already exists on '%s' (use --force to replace)" % (args.name, args.scene))
        base_preset = None
        if args.base:
            base_preset = find_preset(e, args.base)
            if not base_preset:
                raise SystemExit("(!) no base preset '%s' on '%s'" % (args.base, args.scene))
        elif existing:
            base_preset = existing[-1]
        p = make_preset(pre, args.scene, args.name, ctrls, base=base_preset)
        if not args.meta:
            mute_meta(p)
        apply_overrides(p, ctrls, args.overrides)
        if e is None:
            e = {"PRESETS": [p], "SCENE_ID": args.scene, "STARTUP_PRESET": "default"}
            pre.setdefault("ALL_PRESETS", []).append(e)
        else:
            e["PRESETS"] = [x for x in e.get("PRESETS", []) if x.get("name") != args.name] + [p]
        slot = None
        if args.fav is not None:
            slot = set_fav(fav, args.scene, args.name, None if args.fav == 0 else args.fav)
        return slot

    slot = _with_edit(do)
    print("-> added preset '%s' on '%s'%s" % (args.name, args.scene, (" · favslot %d" % slot) if slot else ""))


def cmd_set(args):
    def do(pre, fav, vs):
        ctrls = scene_controls(vs, args.scene)
        e = find_entry(pre, args.scene)
        p = find_preset(e, args.preset)
        if not p:
            raise SystemExit("(!) no preset '%s' on '%s'" % (args.preset, args.scene))
        apply_overrides(p, ctrls, args.overrides)
        return p

    _with_edit(do)
    print("-> updated preset '%s' on '%s' (%s)" % (args.preset, args.scene, ", ".join(args.overrides)))


def cmd_fav(args):
    def do(pre, fav, vs):
        e = find_entry(pre, args.scene)
        if not find_preset(e, args.preset):
            raise SystemExit("(!) no preset '%s' on '%s'" % (args.preset, args.scene))
        slots = fav["ALL_FAVSLOTS"].setdefault(args.scene, ["default"] + ["uninitialized"] * 9)
        while len(slots) < 10:
            slots.append("uninitialized")
        if args.clear:
            for i in range(1, 10):
                if slots[i] == args.preset:
                    slots[i] = "uninitialized"
            return None
        if args.slot is None:
            raise SystemExit("(!) give a slot 1..9 or --clear")
        return set_fav(fav, args.scene, args.preset, args.slot)

    slot = _with_edit(do)
    print("-> favslot %s for '%s' on '%s'" % (slot, args.preset, args.scene) if slot else "-> cleared")


def cmd_remove(args):
    def do(pre, fav, vs):
        e = find_entry(pre, args.scene)
        if not e or not find_preset(e, args.preset):
            raise SystemExit("(!) no preset '%s' on '%s'" % (args.preset, args.scene))
        e["PRESETS"] = [x for x in e.get("PRESETS", []) if x.get("name") != args.preset]
        if not e["PRESETS"]:
            pre["ALL_PRESETS"] = [x for x in pre["ALL_PRESETS"] if x.get("SCENE_ID") != args.scene]
        slots = fav.get("ALL_FAVSLOTS", {}).get(args.scene, [])
        for i in range(1, len(slots)):
            if slots[i] == args.preset:
                slots[i] = "uninitialized"
        return True

    _with_edit(do)
    print("-> removed preset '%s' from '%s'" % (args.preset, args.scene))


# ------------------------------------------------------------------ starter live pack
LIVE_PACK = [
    # (scene, name, favslot, {control: value IN CONTROL UNITS — normalised on write})
    ("PRIMITIV_logik", "LIVE — Ink Bloom", 1, {
        "TOGGLE_ON_BEAT": 0, "bass_rotate": 1, "extra_noise": 1, "dispersion_amount": 0.34, "dispersion_contrast": 0.72,
        "extra_brightness": 0.32, "bass_twitcher": 0.35, "stroke_thickness": 0.56, "radius": 1.58, "fuzz_shape": 0.36,
        "fuzz_high_hits": 0.56, "media_on": 1, "mask_shape": 0.64, "shape_affect_media": 1, "media_affect_dispersion": 1,
    }),
    ("PRIMITIV_logik", "LIVE — Ghost Lines", 2, {
        "TOGGLE_ON_BEAT": 0, "bass_rotate": 1, "extra_noise": 0.2, "dispersion_amount": 0.08, "dispersion_contrast": 0.35,
        "extra_brightness": 1.1, "bass_twitcher": 0.0, "stroke_thickness": 0.14, "radius": 0.92, "fuzz_shape": 0.05,
        "fuzz_high_hits": 0.15, "media_on": 1, "mask_shape": 0.25, "shape_affect_media": 0, "media_affect_dispersion": 1,
    }),
    ("PRIMITIV_logik", "LIVE — Bass Tunnel", 3, {
        "TOGGLE_ON_BEAT": 0, "bass_rotate": 1, "extra_noise": 1, "dispersion_amount": 0.38, "dispersion_contrast": 0.6,
        "extra_brightness": 0.84, "bass_twitcher": 0.9, "stroke_thickness": 0.78, "radius": 1.92, "fuzz_shape": 0.52,
        "fuzz_high_hits": 0.82, "media_on": 0, "mask_shape": 0.5, "shape_affect_media": 1, "media_affect_dispersion": 1,
    }),
]


def cmd_live(args):
    def do(pre, fav, vs):
        done = []
        for scene, name, slot, vals in LIVE_PACK:
            ctrls = scene_controls(vs, scene)
            if not ctrls:
                print("(!) scene '%s' not found — skipped" % scene)
                continue
            e = find_entry(pre, scene)
            existing = (e or {}).get("PRESETS", [])
            base = find_preset(e, name) or (existing[0] if existing else None)
            p = make_preset(pre, scene, name, ctrls, base=base)
            mute_meta(p)
            apply_overrides(p, ctrls, vals)
            if e is None:
                e = {"PRESETS": [p], "SCENE_ID": scene, "STARTUP_PRESET": "default"}
                pre.setdefault("ALL_PRESETS", []).append(e)
            else:
                e["PRESETS"] = [x for x in e.get("PRESETS", []) if x.get("name") != name] + [p]
            set_fav(fav, scene, name, slot)
            done.append((scene, name, slot))
        return done

    done = _with_edit(do)
    for scene, name, slot in done:
        print("  %-18s %-22s favslot %d" % (scene, name, slot))
    print("-> LIVE pack: %d presets written" % len(done))


# ------------------------------------------------------------------ cli
def _kv(items):
    out = {}
    for it in items or []:
        if "=" not in it:
            raise SystemExit("(!) expected NAME=VALUE, got '%s'" % it)
        k, v = it.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="synesthesia-presets", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("list"); p.add_argument("--all", action="store_true"); p.set_defaults(fn=cmd_list)
    p = sub.add_parser("show"); p.add_argument("scene"); p.set_defaults(fn=cmd_show)

    p = sub.add_parser("add")
    p.add_argument("scene"); p.add_argument("name"); p.add_argument("overrides", nargs="*")
    p.add_argument("--fav", type=int, default=None, help="favslot 1..9 (0 = next free)")
    p.add_argument("--from", dest="base", default=None, help="existing preset to clone")
    p.add_argument("--force", action="store_true")
    p.add_argument("--meta", action="store_true", help="also store the cloned meta look (default: meta muted, left as-is)")
    p.set_defaults(fn=cmd_add)

    p = sub.add_parser("set"); p.add_argument("scene"); p.add_argument("preset"); p.add_argument("overrides", nargs="+"); p.set_defaults(fn=cmd_set)

    p = sub.add_parser("fav")
    p.add_argument("scene"); p.add_argument("preset"); p.add_argument("slot", nargs="?", type=int, default=None)
    p.add_argument("--clear", action="store_true"); p.set_defaults(fn=cmd_fav)

    p = sub.add_parser("remove"); p.add_argument("scene"); p.add_argument("preset"); p.set_defaults(fn=cmd_remove)
    p = sub.add_parser("live"); p.set_defaults(fn=cmd_live)

    a = ap.parse_args(argv)
    a.overrides = _kv(getattr(a, "overrides", []))
    a.fn(a)
    return 0


if __name__ == "__main__":
    sys.exit(main())
