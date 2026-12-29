# midi-evolver — the AGI that plays Synesthesia's CCs

A generative MIDI CC evolver built on [mididings](https://github.com/mididings/mididings).
It continuously moves the CCs Synesthesia has mapped for `IAC Driver Bus 1` and shapes
their motion from five sliders + a bypass toggle, controllable three ways:

- **Web page** — [`pages/midi-evolver.html`](../../pages/midi-evolver.html) (HTTP `127.0.0.1:8765`)
- **OSC** — UDP `:9000` (TouchOSC template `touchosc/synesthesia_evolver.tosc`: 16 buttons + 5 faders)
- **MIDI CC** — CoreMIDI input (USB cable / IAC), channel 16, CC 70–75 + 80–86

```
 TouchOSC (iPad)          twin page (browser)          MIDI controller (USB)
   OSC :9000                HTTP :8765                   CoreMIDI in (ch 16)
        └────────────────────────┼──────────────────────────────┘
                         ControlState  (complexity, speed, depth, chaos, glide, bypass)
                                  │  60 Hz
                        EvolutionCore.step(dt) → changed (channel, cc, 7-bit)
                                  │  mididings.engine.output_event()
            mididings (JACK backend) → jackd -X coremidi → system_midi:playback_3
                                  │
              CoreMIDI → IAC Driver Bus 1 → Synesthesia
```

## Controls

| Control | OSC | MIDI CC (ch 16) | Range | Meaning |
|---|---|---|---|---|
| complexity | `/evolver/complexity` | 70 | 0..1 | how much is awake: 25→100 % of targets, 1 → 3 harmonics |
| speed | `/evolver/speed` | 71 | 0..1 | evolution rate, 0.02 → 2.5 cycles/s (log) |
| depth | `/evolver/depth` | 73 | 0..1 | amplitude of the swing around 64 |
| chaos | `/evolver/chaos` | 74 | 0..1 | one shared wave ↔ independent phases + drift noise |
| glide | `/evolver/glide` | 75 | 0..1 | output smoothing, 0.03 s (snappy) → 1.43 s (soft) |
| bypass | `/evolver/bypass` | 72 (≥64) | 0/1 | freeze: no messages, resume exactly where it stopped |

Buttons / actions (OSC value, or MIDI CC ≥64):

| Action | OSC | MIDI CC | Effect |
|---|---|---|---|
| preset 1 Calm | `/evolver/preset 1` | 80 | c .20 s .15 d .25 k .00 g .90 |
| preset 2 Flow | `/evolver/preset 2` | 81 | c .50 s .40 d .45 k .30 g .50 |
| preset 3 Restless | `/evolver/preset 3` | 82 | c .75 s .75 d .60 k .65 g .35 |
| preset 4 Storm | `/evolver/preset 4` | 83 | c .95 s .90 d .90 k .90 g .10 |
| reseed | `/evolver/reseed` | 84 | new random personalities (phases/harmonics/ranks) |
| center | `/evolver/center` | 85 | park everything at 64 for a beat, then resume |
| randomize | `/evolver/randomize` | 86 | jump to a random point in parameter space |
| reset | `/evolver/reset` | — | back to defaults |
| preset 5 Meditate | `/evolver/preset 5` | 87 | c .22 s .07 d .55 k .05 g .95 |
| glitch: snap | `/evolver/glitch/snap` | 90 | random pose for all targets, eased in/out (0.40 s) |
| glitch: jump | `/evolver/glitch/jump` | 91 | ±0.4 random offset on every target (0.40 s) |
| glitch: stutter | `/evolver/glitch/stutter` | 92 | hold the current values ~0.35 s, then resume (0.55 s) |
| glitch: chop | `/evolver/glitch/chop` | 93 | soft 7 Hz gate to the centre (0.90 s) |
| glitch: flicker | `/evolver/glitch/flicker` | 94 | eased 11 Hz tremolo value ⇄ inverse (0.55 s) |
| glitch: invert | `/evolver/glitch/invert` | 95 | mirror around 64 for a beat (0.70 s) |
| glitch: shuffle | `/evolver/glitch/shuffle` | 96 | swap the values across targets (0.40 s) |
| glitch: crush | `/evolver/glitch/crush` | 97 | quantise to 5 coarse levels (0.90 s) |

Glitches are momentary: each is an eased envelope (smoothstep attack → hold → release) that
blends the goal toward a pose/transform, uses a snappier output τ (0.07 s) while active and
is still clamped by the slew limiter. HTTP: `{"action":"glitch","value":"snap"}`.

Smoothness is always on: smoothed control followers (τ 0.35 s) → sine/harmonic signal →
glide filter (τ 0.03–1.43 s) → slew limiter (≤ 480 CC units/s and ≤ 8 CC units per message).
Measured on the IAC loopback with all 8 glitches fired: max step 8 CC units, none above.
Feedback: pass `--feedback 192.168.1.42:9001` (or add to the service script `FEEDBACK`) and the
evolver pushes `/evolver/complexity|speed|depth|chaos|glide <f>`, `/evolver/bypass <i>` and
`/evolver/preset <i>` whenever a value changes from any source, so TouchOSC faders and
preset LEDs follow whichever control moved.

## HTTP API (`http://127.0.0.1:8765`, CORS `*`)

- `GET /api/state` — params, smoothed values, targets + values, counters, sources
- `POST /api/params` — `{"complexity":0..1,"speed":0..1,"depth":0..1,"chaos":0..1,"glide":0..1,"bypass":bool}` (any subset)
  or `{"action":"preset","value":2}` / `{"action":"reseed"}` / `{"action":"center"}` / `{"action":"randomize"}`
- `GET /api/preflight` — runs the pre-flight checks, returns `{ok, passed, failed, warned, checks:[…]}`
- `POST /api/cc` — raw CC out ("media channels"): `{"channel":0,"cc":21,"value":64}` or `{"ccs":[…]}` → mididings; `raw_cc_sent` in `/api/state`
- `POST /api/reset`, `GET /api/health`

## Commands

```bash
lib/midi-evolver/scripts/install.sh             # brew deps, runtime venv in ~/.kai/midi-evolver/venv,
                                                # midi-evolver + mididings, launchd agent, pre-flight
~/.kai/scripts/midi-evolver-service.sh status|start|stop|restart
~/.kai/scripts/midi-evolver preflight           # 16-check end-to-end pre-flight test
~/.kai/scripts/midi-evolver status
~/.kai/scripts/midi-evolver send complexity 0.7   # or: send preset 2 · send bypass on · send reseed
~/.kai/scripts/midi-evolver simulate --seconds 5  # headless maths (no MIDI)
python3 lib/midi-evolver/tests/test_core.py     # 35 unit tests (stdlib only)

# dev (repo-local venv, same interpreter):
uv venv -p /opt/homebrew/bin/python3.15 .venv && uv pip install --python .venv/bin/python -e . \
  && CMAKE_PREFIX_PATH=/opt/homebrew uv pip install --python .venv/bin/python mididings
.venv/bin/python -m midi_evolver status | preflight | simulate | serve
```

Runtime state lives in `~/.kai/`: `midi-evolver/venv` (installed package — not editable;
launchd cannot read `~/Documents` because of TCC), `scripts/midi-evolver-service.sh`,
`scripts/midi-evolver` (CLI shim), `run/midi-evolver.log`, `run/jackd.log`,
`run/midi-evolver.env` (`FEEDBACK="127.0.0.1:9001 192.168.1.42:9001"` — edit + restart to
change feedback targets), `run/midi-evolver.state.json` (persisted controls).

## macOS requirements (what install.sh sets up)

- `brew install jack boost-python3 meson ninja` (mididings builds from the PyPI sdist against
  brew's python@3.15 — that is why the venv is python3.15)
- `jackd -n kai-midi -X coremidi -d dummy -r 48000 -p 256` — JACK's CoreMIDI slave driver
  exposes every CoreMIDI endpoint as a JACK MIDI port; the service connects its `out` port to
  the one whose alias matches `coremidi:Bus 1:in<digits>` (IAC Driver Bus 1 playback).
- Synesthesia: OSC input on, MIDI mappings for device `IAC Driver Bus 1` (run
  `~/.kai/scripts/midi-tweak-synesthesia.sh patch` if missing).
- CoreMIDI **input** is read directly via ctypes (`coremidi.py`) because mididings' JACK input
  on macOS receives nothing from jack2's CoreMIDI capture ports; the ctypes callback stays
  referenced for the life of the port (a freed callback crashes inside `ffi_closure_SYSV`).

## Files

| File | Role |
|---|---|
| `src/midi_evolver/core.py` | pure maths: signals, smoothing, activation, presets support |
| `src/midi_evolver/controls.py` | thread-safe parameter store + presets + persistence |
| `src/midi_evolver/targets.py` | discover target CCs from Synesthesia's `midi_mappings.json` |
| `src/midi_evolver/coremidi.py` | CoreMIDI input (ctypes) + CC sender for tests |
| `src/midi_evolver/osc.py` | OSC listener + encoders (feedback) |
| `src/midi_evolver/http_api.py` | JSON HTTP API for the twin page |
| `src/midi_evolver/midi_out.py` | mididings/JACK output stage |
| `src/midi_evolver/service.py` | wiring, ticker, feedback, actions, state |
| `src/midi_evolver/preflight.py` | the 16 end-to-end checks |
| `src/midi_evolver/__main__.py` | CLI (serve / preflight / status / send / simulate) |
| `tools/make-touchosc-template.py` | generates `touchosc/synesthesia_evolver.tosc` (16 buttons + 5 faders, OSC) |
| `touchosc/synesthesia_evolver.tosc` | the TouchOSC pad (generated — edit the generator) |
| `scripts/install.sh` | one-shot macOS install → `~/.kai/` runtime + launchd agent + pre-flight |
| `scripts/midi-evolver-service.sh` | run / start / stop / restart / status (also copied to `~/.kai/scripts/`) |
| `launchd/com.kai.midi-evolver.plist` | launchd agent template (`com.kai.midi-evolver`, KeepAlive) |
| `tests/test_core.py` | 35 unit tests (stdlib) |
| `../../e2e/midi-evolver.spec.mjs` | 25 hermetic browser checks for `pages/midi-evolver.html` |
| `../../docs/MIDI-EVOLVER.md` | operator reference |
