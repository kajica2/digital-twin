# Twin Mobile — the phone controller

`pages/mobile.html` is a mobile-first PWA (installable: manifest `mobile.webmanifest`, icon
`mobile-icon.svg`, app-shell cache `mobile-sw.js`) that puts the twin's tools in one thumb:

| tab | what it does |
|---|---|
| **Desk** | Synesthesia / MIDI Evolver: 4 mood chips (Calm · Flow · Restless · Storm), 5 sliders (complexity, speed, depth, chaos, glide), 8 glitch pads (Snap, Jump, Stutter, Chop, Flicker, Invert, Shuffle, Crush), Bypass, Reseed, Recenter, Randomize, sound card, evolver endpoint. Same HTTP API as `pages/midi-evolver.html`. |
| **Motion** | **The weather field** (3D + time + gust). Not two axes: gravity gives the wind a direction in 3D, movement gusts the intensity in and out, **breath waves** roll through the field like lungs — inhale to 0.62, a tiny recoil to 0.55, fill to 1.0, hold expanded, then a longer, slower exhale/contraction to 0 and a rest (`TwinMutation.breath`, one breath per cycle: inhale 40 %, hold 6 %, exhale 46 %, rest 8 %) — a new dimension wakes as the gust rises (dim 1→4), rain falls at the peaks. The five evolver controls are five points sampled from the same 3D field (`complexity, depth, chaos` from the field; `speed` from the gust; `glide` falls as the gust rises). **Drag on the field canvas to aim the wind by hand** — the angle you drag to is the angle the whole feel takes (Auto wind returns to gravity). **Gust** pulses the intensity, **Calm** settles it, **shake** fires a random glitch. **Media channels**: add extra Synesthesia CCs (the 19 mapped targets) with a look role — `grow` (breathing ratchet), `posterize` (4 steps), `outline` (pulses on the fast swings of the breath), `transparency` (fades out as the breath rises) or `free` — each taking **refresh-proportionate mutations** (refresh rate 0.4 + 9·gust² Hz, mutation step ∝ gust; flashing rows show the mutation). |
| **Audio** | Microphone as an audio-reactive sensor: `getUserMedia` → AnalyserNode RMS (smoothed) → drives the selected evolver control (depth / chaos / speed / complexity). Plus the links to the **auditory tools**: Audio Tagger, Loopable Video Segmenter, GarageBand Mixer, Audio Splitter, HeartMuLa, Audio Toolkit. |
| **Learn** | **Harmonic Study Engine** (`http://<mac>:5173` — its FastAPI backend also defaults to :8765, the evolver's port: run it with `BACKEND_PORT=8766` or stop the evolver), **SoloKit** (`solokit serve --port 8000`), and the twin guides (Playbook, How-to, MIDI Evolver desk). The URL fields are editable and remembered. |

API base: over `http://` the page calls `http://<same-host>:8765`; over `https://` it calls
`location.origin + '/evolver-api'`, which the HTTPS server below proxies to the evolver
(mixed content would be blocked otherwise). `?api=` or the Desk endpoint field overrides.

### Keyboard shortcuts (page open on a computer too)

`1`–`4` moods (Calm · Flow · Restless · Storm) · `5` / `M` **Meditate** (preset 5: c .22, s .07, d .55, k .05, g .95 — also CC 87 / `/evolver/preset 5`) · `G` gust · `C` calm · `B` bypass · `X` random glitch · `A` auto wind.

### Global hotkeys & Shortcuts — including the twin's persistent workers

Three launchd agents (installed by `lib/midi-evolver/scripts/install.sh`):

| agent | what | where |
|---|---|---|
| `com.kai.midi-evolver` | the MIDI Evolver (Synesthesia) | http://127.0.0.1:8765 |
| `com.kai.twin-hotkeys` | **global hotkeys** (Carbon `RegisterEventHotKey`, compiled from `scripts/twin-hotkeys.swift` → `~/.kai/bin/twin-hotkeys`) — caught in any app, no Accessibility permission, Synesthesia may be frontmost, behind, minimised or closed | calls the two APIs below |
| `com.kai.twin-tools` | **twin-tools** (`scripts/twin-tools.py` → `~/.kai/bin/twin-tools.py`): enable/disable the twin's persistent workers — the launchd agents `~/Library/LaunchAgents/com.kaidjuric.digital-twin.*` + `com.kai.midi-evolver` (chart-watcher, songs-watcher, reel-watcher, mj-watcher, social-worker, marketplace-hourly, daily-pipeline, daily-content, dashboard-tasks, gumroad-sync, auto-check-updates, log-rotate, boot, server, midi-evolver, …) | http://127.0.0.1:8766 |

**Hotkeys** (`twin-hotkeys`):

| keys | action |
|---|---|
| `⌃⌥1` … `⌃⌥4` | moods Calm · Flow · Restless · Storm (`/api/do?preset=N`) |
| `⌃⌥5` / `⌃⌥M` | Meditate (preset 5) |
| `⌃⌥B` | bypass toggle · `⌃⌥X` random glitch · `⌃⌥G` glitch snap |
| `⌃⌥R` | randomize · `⌃⌥C` recenter · `⌃⌥E` reseed |
| `⌃⌥⇧1` … `⌃⌥⇧9` | **toggle enable/disable of the twin's workers** (the first 9 from `/api/tools`, by name: auto-check-updates · chart-watcher · daily-content · daily-pipeline · dashboard-tasks · gumroad-sync · log-rotate · marketplace-hourly · mj-watcher) → `/api/do?toggle=<id>` |

**Twin-tools API** (`http://127.0.0.1:8766`, CORS `*`):
- `GET /api/tools` → `[{id,label,name,description,enabled,disabled,loaded,running,pid,plist}]`
- `GET /api/do?toggle=<id>` · `?enable=<id>` · `?disable=<id>` · `?kick=<id>` (run now / restart, state unchanged)
- `POST /api/tools/<id>/<toggle|enable|disable|kick>`
- toggle = `launchctl disable` + `bootout` (off) / `launchctl enable` + `bootstrap` (on). `twin-hotkeys`, `twin-tools` and foreign agents are never listed.

**Evolver quick-action URL** (`/api/do`, what the hotkeys call): `GET http://<mac>:8765/api/do?preset=3` · `?glitch=snap` · `?bypass=toggle` · `?reseed` · `?center` · `?randomize` · `?reset` · `?complexity=0.6&speed=0.5` — one URL per button, no body, no JSON.

**iPhone Shortcuts app** (and macOS Shortcuts): new Shortcut → action **Get Contents of URL** (GET) → e.g.
`http://192.168.1.37:8765/api/do?preset=4` (Storm) · `…?glitch=snap` · `…?bypass=toggle` · `http://192.168.1.37:8766/api/do?toggle=chart-watcher`
→ name it, add to the Home Screen / Back Tap / Action Button / Siri ("Hey Siri, Storm"). No body, no headers.

### QR pairing

`npm run mobile:serve` prints the pair URL and serves **`/pair`** on the computer: a page with a
pure-SVG QR code (vendored `scripts/qrcodegen.py`, MIT — Python ≥3.9) encoding
`…/pages/mobile.html?pair=<token>` (the token is kept in `~/.kai/certs/twin-mobile-pair.json`, 0600;
the URL follows whatever Host you opened `/pair` with, so localhost, the LAN IP or a tunnel domain all work).
Scan it with the phone camera → Twin Mobile opens with the **paired** pill and remembers the token in
`localStorage`; `/pair` polls `/api/pair/status` and flips to “Paired ✓”.

## Running it on the phone

```bash
npm run mobile:serve            # python3 scripts/mobile-serve.py  → https://<lan-ip>:8443/pages/mobile.html
```

`scripts/mobile-serve.py` serves the repo over **HTTPS** (self-signed cert in
`~/.kai/certs/mobile.{crt,key}`, SANs localhost / 127.0.0.1 / LAN IP) and reverse-proxies
`/evolver-api/*` → `http://127.0.0.1:8765/*`. HTTPS matters: iOS Safari and Chrome only
expose the gyroscope (`DeviceOrientation` / `DeviceMotion`) and the microphone to secure
contexts. Open the printed URL on the phone (same Wi-Fi), accept the certificate once,
then **Share → Add to Home Screen**.

On a plain static server (`npm run serve`, `http://<lan-ip>:5173/pages/mobile.html`) the
Desk still works over the evolver API; motion/mic buttons will report the browser refusal.

## The algorithm — `lib/twin-mutation.js` (programmatic, browser + Node)

The breathing field and refresh-proportionate mutation live in one module (`window.TwinMutation`
in the page, `require('./lib/twin-mutation.js')` in Node):

- `breath(u)` — lungs, expanding and contracting: inhale 0→0.62 (0..0.18), tiny recoil to 0.55 (0.18..0.25),
  fill to 1.0 (0.25..0.40), hold 1.0 (0.40..0.46), exhale/contract to 0 (0.46..0.92, longer and slower than the inhale), rest 0 (0.92..1.0)
- `refreshPerSecond(I) = 0.4 + 9·I²`, `refreshProbability(I, dt)`, `mutateStep(pose, I, rnd)`
  (step ±(0.15..0.70)·I), `applyMutations(channels, I, dt, rnd)`
- `roleValue(role, breath, I, edge)` for grow / posterize / outline / transparency,
  `breathEdge(u)`
- `frameFor(wind)`, `fieldAt(point, frame, I, phase)`, `spherePoint(rnd)`, `fieldPoints(n)`
- `paramsFromField(vals, I)`, `dimOf(I)`
- `createMediator({rnd})` — stateful: `.addChannel(ch, cc, role)`, `.step(dt, {intensity, wind, phase, rain})`
  → `{params:{complexity,speed,depth,chaos,glide}, cc:[{channel,cc,value}], mutations, dim}`

The page uses the module (`TM.*`) for every breath sample, role and mutation; the evolver takes the
media channels as raw CCs via **`POST /api/cc`** (`{"channel":0,"cc":21,"value":64}` or
`{"ccs":[…]}` → mididings out; `raw_cc_sent` in `/api/state`; pre-flight check 16). Tests:
`npm run test:twin-mutation` (36 checks, Node).

## Sound — `lib/ui-sound.js` (shared by every tool that can use it)

One module, included by the pages that have sliders:

- `pages/mobile.html` (Sound card: bar + "tone follows" select — complexity by default; the
  tone sweeps with the live value, tilt and mic included; glitch pads have their own
  gestures: snap = random blip, jump = chirp up, stutter = 3 blips, chop = gated blips,
  flicker = fast alternation, invert = chirp down, shuffle = 4 random notes, crush = square-wave steps)
- `pages/midi-evolver.html` (mounted in the top bar; buttons/chips/pads blip, dragging a slider sweeps)
- `pages/temple-of-control.html`, `pages/loopable-video-segmenter.html`,
  `pages/vhs-gif-maker.html`, `pages/email-watermark.html` (floating mini bar bottom-right)

What it does automatically: lazily creates an `AudioContext` on the first pointer/key
gesture; every `input[type=range]` blips at its normalised value and — while dragging —
sweeps a continuous tone (98 Hz G2 … 784 Hz G5, `98·2^(3v)`), fading ~0.5 s after release;
checkbox changes and button/chip/pad/link clicks blip; the bar offers **on/off · sine /
triangle / square · volume** (stored in `localStorage`: `twin-sound`, `twin-sound-wave`,
`twin-sound-vol`).

API: `TwinSound.blip(v, {dur, wave, gain})`, `TwinSound.chirp(v0, v1, dur, wave)`,
`TwinSound.follow(v)` / `TwinSound.setFollow(getter)`, `TwinSound.mount(el)`,
`TwinSound.state()` → `{on, wave, vol, freq, blips, hasCtx, following, log}`.
Opt a page out with `<html data-twin-sound="off">`; mount it yourself with `TwinSound.mount(el)`.

## Tests

```bash
cd e2e && node mobile.spec.mjs      # 50 checks — tabs, desk, weather field (synthetic motion + drag), channels, shortcuts, sound
cd e2e && node ui-sound.spec.mjs    # 37 checks — the shared sound module on all 6 wired pages
cd e2e && node mobile-pair.spec.mjs # 13 checks — QR pairing (/pair, token, paired pill, proxy)
cd e2e && node twin-tools.spec.mjs  # 16 checks — worker toggles (discovery, toggle/enable/disable/kick, errors)
npm run test:twin-mutation          # 36 checks — the mutation algorithm, Node
```
