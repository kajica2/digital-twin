# Twin Mobile — the phone controller

`pages/mobile.html` is a mobile-first PWA (installable: manifest `mobile.webmanifest`, icon
`mobile-icon.svg`, app-shell cache `mobile-sw.js`) that puts the twin's tools in one thumb:

| tab | what it does |
|---|---|
| **Desk** | Synesthesia / MIDI Evolver: 4 mood chips (Calm · Flow · Restless · Storm), 5 sliders (complexity, speed, depth, chaos, glide), 8 glitch pads (Snap, Jump, Stutter, Chop, Flicker, Invert, Shuffle, Crush), Bypass, Reseed, Recenter, Randomize, sound card, evolver endpoint. Same HTTP API as `pages/midi-evolver.html`. |
| **Motion** | Gyroscope. **Enable motion sensors** (asks `DeviceOrientationEvent.requestPermission()` on iOS) → tilt left/right and forward/back drive two evolver controls (selects, default complexity + depth; 40° from the calibrated baseline = full range), a bubble shows the tilt, **Calibrate** sets the baseline to how you're holding the phone, **shake** (`devicemotion`, impulse > 11 m/s²) fires a random glitch (throttled 1.2 s). Everything goes through the same smoothed followers + slew limiter. |
| **Audio** | Microphone as an audio-reactive sensor: `getUserMedia` → AnalyserNode RMS (smoothed) → drives the selected evolver control (depth / chaos / speed / complexity). Plus the links to the **auditory tools**: Audio Tagger, Loopable Video Segmenter, GarageBand Mixer, Audio Splitter, HeartMuLa, Audio Toolkit. |
| **Learn** | **Harmonic Study Engine** (`http://<mac>:5173` — its FastAPI backend also defaults to :8765, the evolver's port: run it with `BACKEND_PORT=8766` or stop the evolver), **SoloKit** (`solokit serve --port 8000`), and the twin guides (Playbook, How-to, MIDI Evolver desk). The URL fields are editable and remembered. |

API base: over `http://` the page calls `http://<same-host>:8765`; over `https://` it calls
`location.origin + '/evolver-api'`, which the HTTPS server below proxies to the evolver
(mixed content would be blocked otherwise). `?api=` or the Desk endpoint field overrides.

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
cd e2e && node mobile.spec.mjs      # 35 checks — tabs, desk, tilt/shake (synthetic events), mic, learn, sound
cd e2e && node ui-sound.spec.mjs    # 37 checks — the shared sound module on all 6 wired pages
```
