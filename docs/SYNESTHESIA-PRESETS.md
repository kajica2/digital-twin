# Synesthesia presets — our own live-performance looks

Synesthesia stores presets per **scene**:

- `~/Library/Application Support/com.gravitycurrent.synesthesia/Data/presets.json`
  `ALL_PRESETS[] = {SCENE_ID, STARTUP_PRESET, PRESETS: [{name, parentScene, hasMedia, hasMetaC, hasSceneC, mediaFile,
  mediaIsMuted, metaCIsMuted, sceneCIsMuted, metaControlPreset: [{ID, VALUES}], sceneControlPreset: [{ID, VALUES}]}]}`
  — `sceneControlPreset` holds the scene's own controls (knob/slider/toggle names from `vs.json` → `CONTROLS`), values in the
  control's `MIN..MAX`; `metaControlPreset` is the global colour/media look (29 entries).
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
- `add` clones the scene's last preset (or `--from PRESET`) so the meta look/media stay consistent; a scene without presets is
  synthesised from its control defaults
- `--fav N` writes the preset into favslot `N` (1–9; `--fav 0` = next free)

## Starter LIVE pack (`live`) — scene `PRIMITIV_logik`

| favslot | preset | idea | key values (from → to) |
|---|---|---|---|
| 1 | **LIVE — Ink Bloom** | thick dispersing ink bloom | stroke .56 · radius 1.58 · dispersion amount .4 (max) · contrast .72 · brightness .16 · twitch .35 · fuzz .36 · high-hit fuzz .56 · mask .64 |
| 2 | **LIVE — Ghost Lines** | thin, bright, barely-there lines | stroke .14 · radius .92 · dispersion .1 · contrast .35 · brightness .9 · twitch 0 · fuzz .05 · high-hit fuzz .15 · mask .25 · shape doesn't affect media |
| 3 | **LIVE — Bass Tunnel** | huge tunnel that twitches on bass (no media overlay) | radius 1.92 · stroke .78 · twitch .9 · fuzz .52 · high-hit fuzz .82 · brightness .42 · media off |

All three keep the meta look + camera media of the existing PRIMITIV_logik preset (`metaControlPreset` 29 entries, `mediaFile` camera).

Verified: written while Synesthesia was quit → Synesthesia relaunched, read them, and on its next exit the presets + favslots were
still intact (4 presets: the original auto-saved one + the three LIVE looks; favslots `[default, Ink Bloom, Ghost Lines, Bass Tunnel, …]`).

## Live use

- Recall in Synesthesia from the scene's **favourite slots 1–3** (preset bar) — and pair them with the evolver: `⌃⌥1` Calm /
  `⌃⌥2` Flow / `⌃⌥3` Restless for the matching energy, `⌃⌥X` random glitch for transitions (`~/.kai/scripts/midi-evolver send …`).
- The evolver's 19 mapped CCs (`scene-slider-0..7`, `scene-knob-0..6`, `scene-xy-0..3` from the `MIDI_MAPPING` scene) are how the
  weather field / TouchOSC / media channels move the current scene live on top of a preset.

## Next steps

- more scenes: pick from `list --all` (e.g. Dark Twister, Bouncy Hexagons, Beats in 4D, Neon City by Night) and `add` looks
- a "performance" bundle: named preset + evolver params + media-channel roles + gust/glitch sequence, recalled from one hotkey
- back up the final `presets.json` into the twin repo once the set settles
