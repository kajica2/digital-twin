# Synesthesia presets — our own live-performance looks

Synesthesia stores presets per **scene**:

- `~/Library/Application Support/com.gravitycurrent.synesthesia/Data/presets.json`
  `ALL_PRESETS[] = {SCENE_ID, STARTUP_PRESET, PRESETS: [{name, parentScene, hasMedia, hasMetaC, hasSceneC, mediaFile,
  mediaIsMuted, metaCIsMuted, sceneCIsMuted, metaControlPreset: [{ID, VALUES}], sceneControlPreset: [{ID, VALUES}]}]}`
  — `sceneControlPreset` holds the scene's own controls (knob/slider/toggle names from `vs.json` → `CONTROLS`). **Synesthesia
  stores VALUES normalised 0..1 across each control's `MIN..MAX`** (e.g. `dispersion_amount` min −0.4 max 0.4, stored 0.925 =
  0.34); the tool accepts control units or `%` and converts. `metaControlPreset` is the global colour/media look (29 entries);
  `hasMetaC` / `metaCIsMuted` decide whether a preset touches it.
- `…/Data/favslots.json` — `ALL_FAVSLOTS[scene] = ["default", slot1 … slot9]` (10 recall slots; `"uninitialized"` = empty)

**Synesthesia must be quit while these files are edited** (it rewrites them on exit) — the tool does that, backs both files up to
`~/.kai/backups/synesthesia/` first, edits, and relaunches the app.

## Tool — `scripts/synesthesia-presets.py` (`npm run syn:presets -- <cmd>`)

```bash
python3 scripts/synesthesia-presets.py list [--all]        # scenes · #controls · presets · favslots
python3 scripts/synesthesia-presets.py show PRIMITIV_logik # controls (type, default, range, description) + preset values
python3 scripts/synesthesia-presets.py add PRIMITIV_logik "LIVE — New Look" radius=1.8 stroke_thickness=60% --fav 4
python3 scripts/synesthesia-presets.py set PRIMITIV_logik "LIVE — New Look" fuzz_shape=0.2
python3 scripts/synesthesia-presets.py fav PRIMITIV_logik "LIVE — New Look" 4 | --clear
python3 scripts/synesthesia-presets.py remove PRIMITIV_logik "LIVE — New Look"
python3 scripts/synesthesia-presets.py live                 # (re)create the starter LIVE pack below
```

- values are in the control's units (see `show`) or a percentage of its range (`radius=75%`); out-of-range values clamp
- `add` clones the scene's last preset (or `--from PRESET`) for media, but **mutes meta** (`hasMetaC:false`, `metaCIsMuted:true`,
  empty `metaControlPreset`) so the preset only sets scene controls and never drags the colour look with it; pass `--meta` to
  store the cloned meta look too. A scene without presets is synthesised from its control defaults (normalised)
- `--fav N` writes the preset into favslot `N` (1–9; `--fav 0` = next free)
- `show` prints each preset's values in the control's own units (plus the raw stored 0..1 value)

## Starter LIVE pack (`live`) — scene `PRIMITIV_logik`

| favslot | preset | idea | key values (control units) |
|---|---|---|---|
| 1 | **LIVE — Ink Bloom** | thick dispersing ink bloom | stroke .56 · radius 1.58 · dispersion .34 (strong) · contrast .72 · brightness .32 · twitch .35 · fuzz .36 · high-hit fuzz .56 · mask .64 |
| 2 | **LIVE — Ghost Lines** | thin, bright, specular lines | stroke .14 · radius .92 · dispersion .06 · contrast .35 · brightness .75 · twitch 0 · fuzz .03 · high-hit fuzz .10 · mask .25 · extra noise .1 · shape doesn't affect media |
| 3 | **LIVE — Bass Tunnel** | huge tunnel that twitches on bass (no media overlay) | radius 1.92 · stroke .78 · twitch .9 · dispersion .38 · contrast .5 · brightness .28 · fuzz .52 · high-hit fuzz .38 · media off |

All three keep the camera media (`mediaFile` camera) and **mute the meta channel** (`hasMetaC:false`, `metaCIsMuted:true`) so they
don't touch the global colour look. (The original auto-saved preset `12.29.26 06:30:17` carried a meta look with saturation 0 /
contrast ~0.08 — cloning that meta made every preset render grey; LIVE presets no longer include it. If a scene looks washed
out or grey, check the meta controls: saturation 1, brightness ~0.55, contrast ~0.55.)

Verified: written while Synesthesia was quit → Synesthesia relaunched, read them, and on its next exit the presets + favslots were
still intact (4 presets: the original auto-saved one + the three LIVE looks; favslots `[default, Ink Bloom, Ghost Lines, Bass Tunnel, …]`).

## Live performance cues (the "performance bundle")

A **cue** ties everything into one keypress: the Synesthesia scene + preset (recalled over OSC), the evolver's five
parameters, and an optional glitch sequence timed after the press. Cues live in
`lib/synesthesia-presets/live-cues.json` and are installed to `~/.kai/presets/live-cues.json`.

| hotkey | cue | Synesthesia scene → preset | evolver (complexity / speed / depth / chaos / glide) | glitches |
|---|---|---|---|---|
| `⌃⌥⌘1` | **ink-bloom** | `PRIMITIV_logik` → LIVE — Ink Bloom | .55 / .35 / .55 / .35 / .55 | snap @ 0.6 s |
| `⌃⌥⌘2` | **ghost-lines** | `PRIMITIV_logik` → LIVE — Ghost Lines | .30 / .20 / .35 / .15 / .85 | — |
| `⌃⌥⌘3` | **bass-tunnel** | `PRIMITIV_logik` → LIVE — Bass Tunnel | .85 / .60 / .75 / .60 / .30 | snap @ 0.5 s, chop @ 2.2 s |
| `⌃⌥⌘4` | **meditate** | `PRIMITIV_logik` → LIVE — Ghost Lines | .22 / .07 / .50 / .05 / .95 | — |

How it works (`scripts/twin-tools.py`, service on `:8766`):

- `GET /api/cues` — list cues (id, name, hotkey, scene, preset, favslot, note)
- `GET /api/do?cue=<id>` — `POST :8765/api/params` with the evolver look, schedule the cue's `glitch` events
  (`/api/do?glitch=<kind>` after `after` seconds), then send Synesthesia OSC
  `/scenes/<scene-lowercased> "<preset>"` over UDP `127.0.0.1:6000` (Synesthesia Pro → Settings → OSC → Input on;
  the port is `preferences.json` → `OSC_INPUT_PORT`). A cue without a `preset` launches the scene and sends
  `/favslots/<slot+1>` (OSC favslot positions start at 1 = the gold default slot, so `favslots.json` index + 1).
- Works from the phone/iOS Shortcuts too: `http://<mac>:8766/api/do?cue=bass-tunnel` (LAN) or from the Mac's browser.
- `⌃⌥⌘1..4` are registered globally by `twin-hotkeys` (works with Synesthesia front, background, or hidden).

```bash
curl -s "http://127.0.0.1:8766/api/do?cue=bass-tunnel"
curl -s "http://127.0.0.1:8766/api/cues"
```

To add a cue: append an object to `lib/synesthesia-presets/live-cues.json` (and copy to `~/.kai/presets/live-cues.json`):

```json
{ "id": "afterglow", "name": "LIVE — Afterglow", "hotkey": "⌃⌥⌘5",
  "scene": "PRIMITIV_logik", "preset": "LIVE — Afterglow", "favslot": 4,
  "evolver": { "complexity": 0.45, "speed": 0.25, "depth": 0.5, "chaos": 0.2, "glide": 0.7, "bypass": false },
  "glitch": [ { "kind": "flicker", "after": 1.2 } ] }
```

## Live use

- **One key = whole look**: `⌃⌥⌘1..4` above. For manual control: `⌃⌥1` Calm / `⌃⌥2` Flow / `⌃⌥3` Restless (evolver
  moods), `⌃⌥X` random glitch for transitions, `⌃⌥B` bypass.
- Recall directly in Synesthesia from the scene's **favourite slots 1–3** (preset bar), or over OSC:
  `send /scenes/primitiv_logik "LIVE — Bass Tunnel"` to UDP `127.0.0.1:6000`.
- The evolver's 19 mapped CCs (`scene-slider-0..7`, `scene-knob-0..6`, `scene-xy-0..3` from the `MIDI_MAPPING` scene) are how the
  weather field / TouchOSC / media channels move the current scene live on top of a preset.

## Next steps

- more scenes: pick from `list --all` (e.g. Dark Twister, Bouncy Hexagons, Beats in 4D, Neon City by Night) and `add` looks
  (confirm the OSC scene address for names with spaces: lowercase, no spaces; `scene_osc` in a cue overrides it)
- more LIVE looks for `PRIMITIV_logik` + matching cues (favslot 4…9)
- back up the final `presets.json` into the twin repo once the set settles
