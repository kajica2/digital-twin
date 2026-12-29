#!/usr/bin/env python3
"""Generate the TouchOSC control template for the MIDI Evolver.

    python3 lib/midi-evolver/tools/make-touchosc-template.py
    → lib/midi-evolver/touchosc/synesthesia_evolver.tosc

The .tosc file is TouchOSC's `lexml` v6 XML, zlib-compressed. The layout is a
1024×768 landscape pad:

    ┌──────────────────────────────────────────────────────────────┐
    │  MIDI EVOLVER · Synesthesia            OSC → Mac:9000        │
    │  [ Calm ]      [ Flow ]     [ Restless ]     [ Storm ]       │   presets (momentary)
    │  [ Bypass ]    [ Reseed ]   [ Recenter ]     [ Randomize ]   │   bypass = toggle
    │   COMPLEXITY     SPEED        DEPTH          CHAOS     GLIDE  │
    │    ┃│┃            ┃┃            ┃┃             ┃┃      ┃┃    │   5 faders (vertical)
    │  OSC → 192.168.1.37 : 9000 · feedback ← : 9001               │
    └──────────────────────────────────────────────────────────────┘

OSC contract (see midi_evolver.osc):
    sliders → /evolver/{complexity,speed,depth,chaos,glide}   float 0..1
    bypass  → /evolver/bypass                                 float 0/1  (toggle button, receive feedback)
    presets → /evolver/preset/1 .. /evolver/preset/4          float 1 on press (momentary)
    actions → /evolver/reseed | /evolver/center | /evolver/randomize  float 1 on press

The same addresses are also what the evolver pushes as feedback (receive=1 on the
faders and the bypass button), so the pad follows the twin page and MIDI CC.
"""

from __future__ import annotations

import os
import uuid
import zlib

W, H = 1024, 860

# palette (r, g, b, a)
BG = (0.070, 0.075, 0.095, 1)
TXT = (0.93, 0.94, 0.96, 1)
TXT_DIM = (0.62, 0.66, 0.72, 1)
PRESET_COLORS = [
    (0.13, 0.40, 0.44, 1),   # Calm — teal
    (0.15, 0.45, 0.33, 1),   # Flow — green
    (0.62, 0.42, 0.14, 1),   # Restless — amber
    (0.55, 0.18, 0.18, 1),   # Storm — red
]
ACTION_COLORS = [
    (0.35, 0.36, 0.42, 1),   # Bypass (toggle) — slate
    (0.24, 0.26, 0.34, 1),   # Reseed
    (0.24, 0.26, 0.34, 1),   # Recenter
    (0.24, 0.26, 0.34, 1),   # Randomize
]
FADER_COLORS = [
    (0.16, 0.53, 0.50, 1),   # complexity — teal
    (0.33, 0.42, 0.72, 1),   # speed — blue
    (0.46, 0.34, 0.64, 1),   # depth — violet
    (0.68, 0.30, 0.50, 1),   # chaos — magenta
    (0.62, 0.48, 0.22, 1),   # glide — gold
]
FADER_BG = (0.14, 0.15, 0.19, 1)
GLITCH_COLORS = [
    (0.62, 0.16, 0.42, 1),   # snap — hot pink
    (0.70, 0.24, 0.16, 1),   # jump — red-orange
    (0.52, 0.20, 0.55, 1),   # stutter — purple
    (0.75, 0.38, 0.08, 1),   # chop — orange
    (0.18, 0.44, 0.62, 1),   # flicker — cyan
    (0.36, 0.52, 0.14, 1),   # invert — lime
    (0.60, 0.30, 0.30, 1),   # shuffle — brick
    (0.42, 0.24, 0.62, 1),   # crush — violet
]

# (name, osc path, default, colour)
SLIDERS = [
    ("complexity", "/evolver/complexity", 0.50, FADER_COLORS[0]),
    ("speed", "/evolver/speed", 0.40, FADER_COLORS[1]),
    ("depth", "/evolver/depth", 0.45, FADER_COLORS[2]),
    ("chaos", "/evolver/chaos", 0.30, FADER_COLORS[3]),
    ("glide", "/evolver/glide", 0.50, FADER_COLORS[4]),
]

# (label, osc path, buttonType (0 momentary, 2 toggle press), colour, name)
BUTTONS_TOP = [
    ("CALM", "/evolver/preset/1", 0, PRESET_COLORS[0], "preset_calm"),
    ("FLOW", "/evolver/preset/2", 0, PRESET_COLORS[1], "preset_flow"),
    ("RESTLESS", "/evolver/preset/3", 0, PRESET_COLORS[2], "preset_restless"),
    ("STORM", "/evolver/preset/4", 0, PRESET_COLORS[3], "preset_storm"),
]
BUTTONS_BOTTOM = [
    ("BYPASS", "/evolver/bypass", 2, ACTION_COLORS[0], "bypass"),
    ("RESEED", "/evolver/reseed", 0, ACTION_COLORS[1], "reseed"),
    ("RECENTER", "/evolver/center", 0, ACTION_COLORS[2], "center"),
    ("RANDOMIZE", "/evolver/randomize", 0, ACTION_COLORS[3], "randomize"),
]
# the glitch row — momentary buttons, each fires one eased glitch/snap action
BUTTONS_GLITCH = [
    ("SNAP", "/evolver/glitch/snap", 0, GLITCH_COLORS[0], "glitch_snap"),
    ("JUMP", "/evolver/glitch/jump", 0, GLITCH_COLORS[1], "glitch_jump"),
    ("STUTTER", "/evolver/glitch/stutter", 0, GLITCH_COLORS[2], "glitch_stutter"),
    ("CHOP", "/evolver/glitch/chop", 0, GLITCH_COLORS[3], "glitch_chop"),
    ("FLICKER", "/evolver/glitch/flicker", 0, GLITCH_COLORS[4], "glitch_flicker"),
    ("INVERT", "/evolver/glitch/invert", 0, GLITCH_COLORS[5], "glitch_invert"),
    ("SHUFFLE", "/evolver/glitch/shuffle", 0, GLITCH_COLORS[6], "glitch_shuffle"),
    ("CRUSH", "/evolver/glitch/crush", 0, GLITCH_COLORS[7], "glitch_crush"),
]


# --------------------------------------------------------------------------- xml helpers
def cd(text: str) -> str:
    return "<![CDATA[" + str(text).replace("]]>", "]]]]><![CDATA[>") + "]]>"


def p_bool(key: str, value: bool) -> str:
    return f"<property type='b'><key>{cd(key)}</key><value>{1 if value else 0}</value></property>"


def p_int(key: str, value: int) -> str:
    return f"<property type='i'><key>{cd(key)}</key><value>{int(value)}</value></property>"


def p_float(key: str, value: float) -> str:
    return f"<property type='f'><key>{cd(key)}</key><value>{value}</value></property>"


def p_string(key: str, value: str) -> str:
    return f"<property type='s'><key>{cd(key)}</key><value>{cd(value)}</value></property>"


def p_color(key: str, rgba) -> str:
    r, g, b, a = rgba
    return (f"<property type='c'><key>{cd(key)}</key><value>"
            f"<r>{r}</r><g>{g}</g><b>{b}</b><a>{a}</a></value></property>")


def p_rect(key: str, x: float, y: float, w: float, h: float) -> str:
    return (f"<property type='r'><key>{cd(key)}</key><value>"
            f"<x>{x}</x><y>{y}</y><w>{w}</w><h>{h}</h></value></property>")


def value_entry(key: str, default: str, locked_default_current: int = 0) -> str:
    return (f"<value><key>{cd(key)}</key><locked>0</locked>"
            f"<lockedDefaultCurrent>{locked_default_current}</lockedDefaultCurrent>"
            f"<default>{cd(default)}</default><defaultPull>0</defaultPull></value>")


def osc_block(path: str, receive: int = 1, arg_type: str = "FLOAT") -> str:
    return (
        "<osc><enabled>1</enabled><send>1</send>"
        f"<receive>{receive}</receive><feedback>0</feedback><noDuplicates>0</noDuplicates>"
        "<connections>1111111111</connections>"
        "<triggers><trigger><var><![CDATA[x]]></var><condition>ANY</condition></trigger></triggers>"
        "<path><partial><type>CONSTANT</type><conversion>STRING</conversion>"
        f"<value>{cd(path)}</value><scaleMin>0</scaleMin><scaleMax>1</scaleMax></partial></path>"
        "<arguments><partial><type>VALUE</type>"
        f"<conversion>{arg_type}</conversion><value>{cd('x')}</value>"
        "<scaleMin>0</scaleMin><scaleMax>1</scaleMax></partial></arguments></osc>"
    )


# --------------------------------------------------------------------------- controls
def button(label: str, path: str, button_type: int, color, name: str, x: float, y: float, w: float, h: float) -> str:
    nid = str(uuid.uuid4())
    props = "".join([
        p_bool("background", True),
        p_int("buttonType", button_type),
        p_color("color", color),
        p_float("cornerRadius", 0.18),
        p_rect("frame", x, y, w, h),
        p_bool("grabFocus", True),
        p_int("interactive", 1),
        p_bool("locked", False),
        p_string("name", name),
        p_int("orientation", 0),
        p_bool("outline", True),
        p_int("outlineStyle", 1),
        p_int("pointerPriority", 0),
        p_bool("press", True),
        p_bool("release", True),
        p_int("shape", 1),
        p_bool("valuePosition", False),
        p_bool("visible", True),
    ])
    values = value_entry("x", "0", 1) + value_entry("touch", "false")
    messages = f"<messages>{osc_block(path, receive=1, arg_type='FLOAT')}</messages>"
    return f"<node ID='{nid}' type='BUTTON'><properties>{props}</properties><values>{values}</values>{messages}</node>"


def fader(name: str, path: str, default: float, color, x: float, y: float, w: float, h: float) -> str:
    nid = str(uuid.uuid4())
    props = "".join([
        p_bool("background", True),
        p_bool("bar", True),
        p_int("barDisplay", 2),
        p_bool("centered", False),
        p_color("color", color),                    # bar (filled part) colour
        p_float("cornerRadius", 0.25),
        p_bool("cursor", True),
        p_int("cursorDisplay", 1),
        p_rect("frame", x, y, w, h),
        p_bool("grabFocus", True),
        p_bool("grid", False),
        p_color("gridColor", (0, 0, 0, 0.25)),
        p_int("gridSteps", 13),
        p_bool("interactive", True),
        p_bool("locked", False),
        p_string("name", name),
        p_int("orientation", 0),                   # 0 = vertical fader
        p_bool("outline", True),
        p_int("outlineStyle", 1),
        p_int("pointerPriority", 0),
        p_int("response", 0),
        p_int("responseFactor", 100),
        p_int("shape", 1),
        p_bool("valuePosition", True),
        p_bool("visible", True),
    ])
    values = value_entry("x", f"{default:.3f}", 1) + value_entry("touch", "false")
    messages = f"<messages>{osc_block(path, receive=1, arg_type='FLOAT')}</messages>"
    return f"<node ID='{nid}' type='FADER'><properties>{props}</properties><values>{values}</values>{messages}</node>"


def label(text: str, x: float, y: float, w: float, h: float, size: int = 14, align_h: int = 1,
          color=TXT, name: str = "label", background: bool = False) -> str:
    nid = str(uuid.uuid4())
    props = "".join([
        p_bool("background", background),
        p_color("color", BG),
        p_float("cornerRadius", 0.15),
        p_int("font", 0),
        p_rect("frame", x, y, w, h),
        p_bool("grabFocus", True),
        p_bool("interactive", False),
        p_bool("locked", False),
        p_string("name", name),
        p_int("orientation", 0),
        p_bool("outline", False),
        p_int("outlineStyle", 1),
        p_int("pointerPriority", 0),
        p_int("shape", 1),
        p_int("textAlignH", align_h),
        p_int("textAlignV", 1),
        p_bool("textClip", True),
        p_color("textColor", color),
        p_int("textLength", 0),
        p_int("textSize", size),
        p_bool("visible", True),
    ])
    values = value_entry("text", text) + value_entry("touch", "false")
    return f"<node ID='{nid}' type='LABEL'><properties>{props}</properties><values>{values}</values></node>"


def group(children: str, name: str, comments: str, frame=(0, 0, W, H), color=BG) -> str:
    return (
        f"<node ID='{str(uuid.uuid4())}' type='GROUP'><includes></includes><properties>"
        + p_bool("background", True)
        + p_color("color", color)
        + p_float("cornerRadius", 0.0)
        + p_rect("frame", *frame)
        + p_bool("grabFocus", False)
        + p_bool("interactive", False)
        + p_bool("locked", False)
        + p_string("metaComments", comments)
        + p_string("metaCreator", "midi-evolver tools/make-touchosc-template.py")
        + p_string("name", name)
        + p_int("orientation", 0)
        + p_bool("outline", True)
        + p_int("outlineStyle", 0)
        + p_int("pointerPriority", 0)
        + p_int("shape", 1)
        + p_bool("visible", True)
        + "</properties><values>" + value_entry("touch", "false") + "</values>"
        + f"<children>{children}</children></node>"
    )


# --------------------------------------------------------------------------- layout
def build_xml() -> str:
    children = []

    # header
    children.append(label("MIDI EVOLVER · Synesthesia", 28, 30, 560, 34, size=22, align_h=0, name="title"))
    children.append(label("OSC → Mac : 9000", 600, 34, 396, 28, size=12, align_h=2, color=TXT_DIM, name="hint"))

    # moods + actions — 2 rows of 4
    bx = [28, 272, 516, 760]
    bw, bh = 236, 64
    for i, (lab, path, btype, color, name) in enumerate(BUTTONS_TOP):
        children.append(button(lab, path, btype, color, name, bx[i], 82, bw, bh))
    for i, (lab, path, btype, color, name) in enumerate(BUTTONS_BOTTOM):
        children.append(button(lab, path, btype, color, name, bx[i], 156, bw, bh))
    # labels on top of the buttons (added after → drawn above)
    for i, (lab, *_rest) in enumerate(BUTTONS_TOP):
        children.append(label(lab, bx[i], 82, bw, bh, size=20, align_h=1, name=f"lbl_{_rest[-1]}"))
    for i, (lab, *_rest) in enumerate(BUTTONS_BOTTOM):
        children.append(label(lab, bx[i], 156, bw, bh, size=20, align_h=1, name=f"lbl_{_rest[-1]}"))

    # glitch row — 8 buttons that fire glitches / snaps (eased, slew-limited)
    gap = 8
    gw = (W - 2 * 28 - gap * (len(BUTTONS_GLITCH) - 1)) / len(BUTTONS_GLITCH)
    gy, gh = 232, 58
    for i, (lab, path, btype, color, name) in enumerate(BUTTONS_GLITCH):
        gx = 28 + i * (gw + gap)
        children.append(button(lab, path, btype, color, name, gx, gy, gw, gh))
    for i, (lab, *_rest) in enumerate(BUTTONS_GLITCH):
        gx = 28 + i * (gw + gap)
        children.append(label(lab, gx, gy, gw, gh, size=13, align_h=1, name=f"lbl_{_rest[-1]}"))

    # sliders — 5 vertical faders
    margin = 28
    col_w = (W - 2 * margin) / len(SLIDERS)
    fw, fy, fh = 104, 380, 396
    for i, (name, path, default, color) in enumerate(SLIDERS):
        cx = margin + i * col_w
        fx = cx + (col_w - fw) / 2
        children.append(label(name.upper(), cx, 342, col_w, 26, size=16, align_h=1, name=f"lbl_{name}"))
        children.append(fader(name, path, default, color, fx, fy, fw, fh))

    # footer
    children.append(label("feedback ← : 9001  ·  MIDI CC ch 16: 70 complexity · 71 speed · 73 depth · 74 chaos · 75 glide · 72 bypass",
                          28, 790, 968, 24, size=12, align_h=1, color=TXT_DIM, name="footer"))
    children.append(label("presets 80–83 · reseed 84 · recenter 85 · randomize 86 · glitch 90–97 (snap, jump, stutter, chop, flicker, invert, shuffle, crush)",
                          28, 816, 968, 24, size=12, align_h=1, color=TXT_DIM, name="footer2"))

    comments = (
        "MIDI EVOLVER — TouchOSC pad for the midi-evolver service (digital-twin/lib/midi-evolver).\n"
        "Setup:\n"
        " 1. TouchOSC → Connections → OSC → Connection 1 enabled, host = this Mac (e.g. 192.168.1.37)\n"
        "    Send Port = 9000 (evolver OSC in), Receive Port = 9001 (evolver feedback).\n"
        " 2. On the Mac the launchd agent com.kai.midi-evolver runs the evolver; feedback targets in\n"
        "    ~/.kai/run/midi-evolver.env (FEEDBACK=\"127.0.0.1:9001 192.168.1.42:9001\").\n"
        " 3. Sliders send /evolver/complexity|speed|depth|chaos|glide (float 0..1).\n"
        "    Presets send /evolver/preset/1..4 · bypass toggle sends /evolver/bypass 0|1\n"
        "    actions send /evolver/reseed | /evolver/center | /evolver/randomize\n"
        "    glitch row sends /evolver/glitch/snap|jump|stutter|chop|flicker|invert|shuffle|crush\n"
        " 4. Feedback pushes /evolver/complexity … (floats) and /evolver/bypass (int) back to the pad.\n"
        " 5. Motion is always smooth: every control is a smoothed follower, every glitch has an eased\n"
        "    envelope and the output is slew-limited to 480 CC units/s (8 per 60 Hz tick).\n"
        "Generated by lib/midi-evolver/tools/make-touchosc-template.py — edit that, not this file."
    )
    root = group("".join(children), "synesthesia_evolver", comments)
    return "<?xml version='1.0' encoding='UTF-8'?><lexml version='6'>" + root + "</lexml>"


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    pkg = os.path.dirname(here)
    out_dir = os.path.join(pkg, "touchosc")
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, "synesthesia_evolver.tosc")
    xml = build_xml()
    blob = zlib.compress(xml.encode("utf-8"), 9)
    with open(out, "wb") as fh:
        fh.write(blob)
    print(f"wrote {out} ({len(blob)} bytes compressed, {len(xml)} bytes XML)")
    print(f"  controls: {xml.count('<node ')} (1 group + {xml.count(chr(39) + 'BUTTON')} buttons + "
          f"{xml.count('FADER')} faders + labels)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
