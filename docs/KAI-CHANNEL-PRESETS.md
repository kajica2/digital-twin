# Kai's Channel Presets — Logic Pro

Original channel strip presets for the mood: **very atmospheric long delay,
ethereal quality** — built from the installed third-party AU/VST plugins
(FabFilter Timeless 3, FabFilter Pro-R 2) and saved from inside Logic Pro.

## What shipped

- **`Kai's Etheric Long Delay.cst`** — a Track channel strip setting at
  `~/Music/Audio Music Apps/Channel Strip Settings/Track/`.
- **`Kai's Channel Presets.logicx`** — a Logic project template at
  `~/Music/Audio Music Apps/Project Templates/`, holding an audio track
  with the preset chain loaded.

## The chain

```
Input → FabFilter Timeless 3 → FabFilter Pro-R 2 → Output
```

### FabFilter Timeless 3 (delay)

| Parameter | Value |
|---|---|
| Delay Time | 1.304 s |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L–R |
| Feedback | 75 % |
| Mix | 60 % |
| Diffuse | 35 % (On) |
| Pitch Shift | +10 semitones (On, Inside Feedback) |
| Filter 1 | High Pass, 200 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 10 201 Hz |
| Wet Level | 0.00 dB |

The pitch-shift-in-feedback plus diffusion is what gives the repeats the
shimmering, ethereal halo while the 1.3 s tape delay carries the long tail.

### FabFilter Pro-R 2 (reverb)

Saved in the channel strip setting:

| Parameter | Value |
|---|---|
| Space | 7.00 s |
| Decay Rate | 174.1 % |
| Distance | 70 % |
| Character | 40 % |
| Brightness | 12 % |
| Stereo Width | 100 % |
| Mix | 45 % |

The template carries a longer variant of the same reverb: Space 10.00 s,
Decay Rate 229.7 %, Mix 65 %, Brightness 20 %, Distance 76 % (a bigger
"glass cathedral" wash) — the same chain, so it can be re-saved as its own
channel strip setting if wanted.

## How to use

- **Channel strip**: select a track in Logic Pro → Inspector/Mixer
  **Setting** button → **User Channel Strip Settings** →
  **Kai's Etheric Long Delay**.
- **Template**: File → **New from Template…** → **My Templates** →
  **Kai's Channel Presets**.

## Files

- `~/Music/Audio Music Apps/Channel Strip Settings/Track/Kai's Etheric Long Delay.cst`
- `~/Music/Audio Music Apps/Project Templates/Kai's Channel Presets.logicx`

Both are Logic documents (not tracked in this repo — they live in the
user's Logic library).

## Trumpet presets

Ten trumpet channel-strip settings built from the Warm Room starting point
(Pro-Q 4 → Timeless 3 → Pro-R 2, plus two Pro-Q 4 → Pro-R 2-only strips)
are documented in [KAI-TRUMPET-PRESETS.md](KAI-TRUMPET-PRESETS.md).
