# MIDI Evolver — the AGI that plays Synesthesia

A generative MIDI CC engine built on [mididings](https://github.com/mididings/mididings).
It continuously moves the CCs Synesthesia has mapped for `IAC Driver Bus 1` and shapes
their motion from five sliders + a bypass toggle, controllable over **HTTP** (the twin
page), **OSC** (the TouchOSC pad) and **MIDI CC** (any controller on the cable).

- Code: [`lib/midi-evolver/`](../lib/midi-evolver/README.md)
- Page: [`pages/midi-evolver.html`](../pages/midi-evolver.html)
- TouchOSC template: `lib/midi-evolver/touchosc/synesthesia_evolver.tosc` (16 buttons + 5 faders: moods, actions, glitch row)
- E2E: [`e2e/midi-evolver.spec.mjs`](../e2e/midi-evolver.spec.mjs)

## Controls

| Control | OSC (udp :9000) | MIDI CC (ch 16) | What it does |
|---|---|---|---|
| complexity | `/evolver/complexity` 0..1 | 70 | how much is awake: 25→100 % of the target CCs, 1 sine → 3 harmonics |
| speed | `/evolver/speed` 0..1 | 71 | evolution rate, 0.02 → 2.5 cycles/s (log-mapped) |
| depth | `/evolver/depth` 0..1 | 73 | amplitude of the swing around 64 (±5 → ±60) |
| chaos | `/evolver/chaos` 0..1 | 74 | one shared wave ↔ independent phases + drift noise |
| glide | `/evolver/glide` 0..1 | 75 | output smoothing, 0.03 s (snappy) → 1.43 s (soft) |
| bypass | `/evolver/bypass` 0/1 | 72 (≥64) | freeze: no messages; release resumes exactly where it stopped |

Mood presets (`/evolver/preset/1..5`, CC 80–83 + 87 = Meditate — also `/evolver/preset 2`):

| # | name | c | s | depth | chaos | glide |
|---|---|---|---|---|---|---|
| 1 | Calm | 0.20 | 0.15 | 0.25 | 0.00 | 0.90 |
| 2 | Flow | 0.50 | 0.40 | 0.45 | 0.30 | 0.50 |
| 3 | Restless | 0.75 | 0.75 | 0.60 | 0.65 | 0.35 |
| 4 | Storm | 0.95 | 0.90 | 0.90 | 0.90 | 0.10 |
| 5 | Meditate | 0.22 | 0.07 | 0.55 | 0.05 | 0.95 |

Actions: `/evolver/reseed` (CC 84) new random personalities, `/evolver/center` (CC 85)
park everything at 64 for a beat then resume, `/evolver/randomize` (CC 86) random point in
parameter space, `/evolver/reset` back to defaults. Momentary buttons send 1 on press and
0 on release — the release is ignored.

### Glitch / snap row — 8 momentary buttons (always eased, never jump-cut)

Each glitch is a short envelope (smoothstep attack → hold → smoothstep release) that
blends the targets toward a pose/transform, is snappier than `glide` allows (output τ
0.07 s while active) and is still clamped by the slew limiter. OSC `/evolver/glitch/<kind>`
(or `/evolver/glitch <kind>`), MIDI CC 90–97 on channel 16, HTTP `{"action":"glitch","value":"snap"}`.

| CC | kind | duration | what it does |
|---|---|---|---|
| 90 | `snap` | 0.40 s | every target jumps to a new random pose (0..1), holds a beat, eases back into the motion |
| 91 | `jump` | 0.40 s | offsets every target by a random ±0.4, eases back |
| 92 | `stutter` | 0.55 s | freezes all values where they are for ~0.35 s, then resumes |
| 93 | `chop` | 0.90 s | soft 7 Hz gate (tanh-shaped) chopping the motion to the centre (64) |
| 94 | `flicker` | 0.55 s | eased 11 Hz tremolo value ⇄ inverse (1 − v) around centre |
| 95 | `invert` | 0.70 s | mirrors everything around 64 for a beat, then back |
| 96 | `shuffle` | 0.40 s | swaps the current values across the targets (never the identity) |
| 97 | `crush` | 0.90 s | quantises the goal to 5 coarse levels, then releases back to smooth |

### Smoothness guarantees (always on)

1. **Smoothed followers** — every slider/CC/OSC value goes through a first-order follower
   (τ = 0.35 s): a jump in a control bends the motion, it doesn't snap it.
2. **Band-limited signal** — the generator is sines (shared wave + 3 harmonics) + OU drift
   noise, all continuous.
3. **Glide output filter** — exponential smoothing per target, τ 0.03→1.43 s (`glide`).
4. **Slew limiter** — hard cap: ≤ 480 CC units/s **and** ≤ 8 CC units per emitted message.
   A late/slow tick can never become a coarse jump (it just takes a few more ticks to
   catch up). Full-range travel takes ≥ 0.27 s.
5. **Eased glitches** — every glitch/snap/centre envelope uses smoothstep attack/release
   and goes through the same glide + slew stages.
6. **Bypass** — freezes the state; releasing resumes from the same value (no jump).

Measured on the live IAC loopback (60 Hz ticks, all 8 glitches fired back to back):
2,686 CC messages in 7.4 s, **max step 8 CC units, zero steps above 8**.

The ticker is driven on a monotonic 60 Hz grid (sleep slices + last ~0.7 ms busy-wait);
the launchd plist sets `ProcessType Interactive` — without it macOS coalesces a launchd
agent's timers to ~12.6 ticks/s (measured: 12.6/s → 59.7/s after).

Feedback: the evolver pushes `/evolver/complexity|speed|depth|chaos|glide <float>` and
`/evolver/bypass <int>` whenever a value changes from any source, so TouchOSC faders and
the bypass LED follow the twin page / MIDI controller. Targets come from
`~/.kai/run/midi-evolver.env` (`FEEDBACK="127.0.0.1:9001 192.168.1.42:9001"`).

## Signal path

```
 TouchOSC pad (iPad)        twin page (browser)         MIDI controller (USB)
   OSC → Mac:9000              HTTP :8765                 CoreMIDI in (ch 16)
        └────────────────────────────┼─────────────────────────────┘
                           ControlState (c, s, depth, chaos, glide, bypass)
                                     │ 60 Hz ticker
                          EvolutionCore.step(dt) → changed (ch, cc, 7-bit)
                                     │ mididings.engine.output_event()
              mididings (JACK backend) → jackd -X coremidi → system_midi:playback_3
                                     │
                 CoreMIDI → IAC Driver Bus 1 → Synesthesia (its MIDI mappings)
```

### Why it is built this way (macOS)

- **mididings only has ALSA and JACK backends.** On macOS the bridge to CoreMIDI is
  `jackd -X coremidi -d dummy`: the CoreMIDI slave driver exposes every CoreMIDI endpoint
  as a JACK MIDI port (`system_midi:capture_N` / `playback_N` with aliases like
  `coremidi:Bus 1:in3`). mididings' out port is wired to the alias matching
  `coremidi:Bus 1:in[0-9]+`; everything goes out with `engine.output_event()`.
- **mididings' JACK input receives nothing from jack2's CoreMIDI capture ports** (measured:
  a plain JACK client connected to `system_midi:capture_3` sees zero events while a
  CoreMIDI sniffer on IAC sees them). So parameter input is handled by the service:
  CoreMIDI read via ctypes (`coremidi.py`), HTTP, and OSC. The ctypes callback object is
  pinned for the life of the port — a freed `CFUNCTYPE` callback crashes inside
  `ffi_closure_SYSV` on the first message.
- **Targets** are auto-discovered from Synesthesia's `Data/midi_mappings.json`: every
  continuous (non-bang) CC mapped for device `IAC Driver Bus 1` → 19 CCs today
  (`0:1-4, 0:8, 0:21-32, 1:11, 1:23`). Fallback = the same list; override with
  `--targets "0:21-26,1:11"`.
- Everything is deterministic for a seed (same seed + same control timeline → same CCs).

## Install & run

```bash
lib/midi-evolver/scripts/install.sh          # brew deps, venv in ~/.kai/midi-evolver/venv,
                                             # launchd agent, pre-flight
```

`install.sh` needs Homebrew (`jack boost-python3 meson ninja`), uv and brew's python@3.15
(`boost-python3` builds against it, so mididings is compiled for that interpreter).
The runtime venv and the launcher live in `~/.kai/` (`~/.kai/midi-evolver/venv`,
`~/.kai/scripts/midi-evolver-service.sh`, `~/.kai/scripts/midi-evolver`,
`~/.kai/run/midi-evolver.{log,env}`, `~/.kai/run/midi-evolver.state.json`) — outside
`~/Documents`, because launchd agents cannot read TCC-protected folders.

```bash
~/.kai/scripts/midi-evolver-service.sh status|start|stop|restart
~/.kai/scripts/midi-evolver preflight          # 14 checks, exit 0 = OK
~/.kai/scripts/midi-evolver status | send complexity 0.7 | send preset 2
~/.kai/scripts/midi-evolver simulate --seconds 5    # headless maths, no MIDI
```

The launchd agent `com.kai.midi-evolver` (KeepAlive) runs the wrapper: it starts
`jackd -n kai-midi -X coremidi -d dummy -r 48000 -p 256` if needed and then the evolver.

## Pre-flight (16 checks)

mididings importable with jack · jackd process · JACK server reachable · JACK CoreMIDI
port for IAC Bus 1 matches the out pattern · CoreMIDI has IAC Bus 1 · Synesthesia running
(warn) · Synesthesia maps CCs for IAC (warn) · HTTP API answers · mididings engine active ·
evolver ticking · HTTP param round-trip · OSC round-trip · MIDI CC round-trip
(ch 16 CC 70/72 via CoreMIDI) · glitch action accepted (`snap`) · raw CC endpoint (`POST /api/cc`) ·
IAC loopback sniff sees CC traffic for 1 s. Pre-flight restores the controls it touches (including the preset).

The same checks run from the twin page (GET `/api/preflight`).

Quick-action URL: `GET /api/do?preset=3` · `?glitch=snap` · `?bypass=toggle` · `?reseed` · `?center` ·
`?randomize` · `?reset` · `?complexity=0.6&speed=0.5` — one URL per button for iOS/macOS Shortcuts,
bookmarks and the global hotkeys (`scripts/twin-hotkeys.swift`, ⌃⌥1-5/M/B/X/G/R/C/E).

Raw CC "media channels": `POST /api/cc` `{"channel":0,"cc":21,"value":64}` or `{"ccs":[…]}` sends
CCs straight through mididings (bypassing the 5 parameters); `raw_cc_sent` in `/api/state`.

## TouchOSC template

`lib/midi-evolver/tools/make-touchosc-template.py` generates
`touchosc/synesthesia_evolver.tosc` (TouchOSC `lexml` v6 XML, zlib-compressed): a
1024×860 landscape pad — 4 preset buttons (Calm / Flow / Restless / Storm), Bypass (toggle
button), Reseed / Recenter / Randomize, an 8-button **glitch row** (Snap, Jump, Stutter, Chop,
Flicker, Invert, Shuffle, Crush) and 5 vertical faders (complexity, speed, depth, chaos,
glide) with labels and a footer legend. 47 controls / 21 OSC messages. Re-run the generator
after editing it.

Setup on the pad: Connections → OSC → Connection 1 enabled, host = this Mac
(`192.168.1.37`), Send Port `9000`, Receive Port `9001`. On the Mac the feedback targets
are in `~/.kai/run/midi-evolver.env`. Verified against TouchOSC desktop 1.5.5 (control
mode): fader drag → `complexity 0.194`, preset press → preset applied, bypass toggle ⇄,
feedback moves the faders.

## The page

`pages/midi-evolver.html` (linked from the dashboard tools grid) — sliders with live
readouts, mood presets, bypass/reseed/recenter/randomize, the 8 glitch buttons (with an
active-glitch pill), live CC values, stats, a pre-flight runner. API base defaults to `http://127.0.0.1:8765` (editable, `?api=` works,
stored in localStorage). The API sends `Access-Control-Allow-Origin: *`.

## Tests

```bash
npm run test:midi-evolver        # 35 unit tests, stdlib only (maths, glitches, controls, OSC codec)
cd e2e && node midi-evolver.spec.mjs   # 25 checks, evolver API stubbed, no service needed
```
