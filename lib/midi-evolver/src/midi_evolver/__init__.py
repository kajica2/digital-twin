"""midi_evolver — a generative MIDI CC evolver for Synesthesia, built on mididings.

The evolver continuously moves a set of mapped CCs (the "targets") and shapes
their motion from five continuous controls plus a bypass toggle:

    complexity  0..1   how much of the machine is awake (active targets) and how
                       rich each one is (one sine -> three harmonics)
    speed       0..1   how fast the patterns evolve
    depth       0..1   amplitude of the swing around centre (0.5)
    chaos       0..1   coherent shared wave  <->  independent phases + drift noise
    glide       0..1   output smoothing time constant (snappy -> laggy/soft)
    bypass      on/off hold everything where it is (no messages are sent)

Controls can arrive over HTTP (the twin page), OSC (TouchOSC) or MIDI CC.
Generation goes through mididings' JACK backend; JACK's CoreMIDI slave driver
carries the events to the IAC Driver Bus 1 loopback that Synesthesia listens on.
"""

__version__ = "1.1.0"

DEFAULT_COMPLEXITY = 0.5
DEFAULT_SPEED = 0.4
DEFAULT_DEPTH = 0.45
DEFAULT_CHAOS = 0.3
DEFAULT_GLIDE = 0.5
DEFAULT_BYPASS = False

CONTINUOUS_PARAMS = ("complexity", "speed", "depth", "chaos", "glide")
ALL_PARAMS = CONTINUOUS_PARAMS + ("bypass",)

DEFAULTS = {
    "complexity": DEFAULT_COMPLEXITY,
    "speed": DEFAULT_SPEED,
    "depth": DEFAULT_DEPTH,
    "chaos": DEFAULT_CHAOS,
    "glide": DEFAULT_GLIDE,
    "bypass": DEFAULT_BYPASS,
}

# Preset "moods" — index 1..4 (what the TouchOSC preset buttons send).
PRESETS = {
    1: {"name": "Calm", "complexity": 0.20, "speed": 0.15, "depth": 0.25, "chaos": 0.00, "glide": 0.90},
    2: {"name": "Flow", "complexity": 0.50, "speed": 0.40, "depth": 0.45, "chaos": 0.30, "glide": 0.50},
    3: {"name": "Restless", "complexity": 0.75, "speed": 0.75, "depth": 0.60, "chaos": 0.65, "glide": 0.35},
    4: {"name": "Storm", "complexity": 0.95, "speed": 0.90, "depth": 0.90, "chaos": 0.90, "glide": 0.10},
    5: {"name": "Meditate", "complexity": 0.22, "speed": 0.07, "depth": 0.55, "chaos": 0.05, "glide": 0.95},
}

# MIDI CC contract for the controls (channel 15 = 16th channel, so the evolver's
# own output on channels 0-1 never collides with them).
DEFAULT_CC_CHANNEL = 15
DEFAULT_CC_COMPLEXITY = 70
DEFAULT_CC_SPEED = 71
DEFAULT_CC_BYPASS = 72
DEFAULT_CC_DEPTH = 73
DEFAULT_CC_CHAOS = 74
DEFAULT_CC_GLIDE = 75
# Buttons (momentary/toggle) — value >= 64 = press.
DEFAULT_CC_PRESET_1 = 80
DEFAULT_CC_PRESET_2 = 81
DEFAULT_CC_PRESET_3 = 82
DEFAULT_CC_PRESET_4 = 83
DEFAULT_CC_RESEED = 84
DEFAULT_CC_PRESET_5 = 87   # Meditate (after the 84-86 actions, before the 90-97 glitches)
DEFAULT_CC_CENTER = 85
DEFAULT_CC_RANDOMIZE = 86
# Glitch / snap buttons — CC = DEFAULT_CC_GLITCH_BASE + index in GLITCH_KINDS:
# 90 snap, 91 jump, 92 stutter, 93 chop, 94 flicker, 95 invert, 96 shuffle, 97 crush
DEFAULT_CC_GLITCH_BASE = 90

from .core import GLITCH_KINDS  # noqa: E402  (tuple of the 8 glitch kinds, in CC order)


DEFAULT_HTTP_PORT = 8765
DEFAULT_OSC_PORT = 9000
DEFAULT_OSC_FEEDBACK_PORT = 9001   # where TouchOSC listens (its OSC receive port)
DEFAULT_JACK_SERVER = "kai-midi"
DEFAULT_JACK_OUT_PATTERN = r"coremidi:Bus 1:in[0-9]+"
DEFAULT_IAC_NAME = "IAC Driver Bus 1"
DEFAULT_DEVICE_NAME = "IAC Driver Bus 1"
DEFAULT_STATE_FILE = "~/.kai/run/midi-evolver.state.json"
DEFAULT_SYNESTHESIA_MAPPINGS = (
    "~/Library/Application Support/com.gravitycurrent.synesthesia/Data/midi_mappings.json"
)
