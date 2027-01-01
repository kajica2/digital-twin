# Kai's Trumpet Presets — Logic Pro

Ten Track channel-strip settings for trumpet, built from the **Warm Room** starting point. Every preset uses FabFilter Pro-Q 4 and FabFilter Pro-R 2; most add FabFilter Timeless 3 between them.

They are saved as Logic **User Channel Strip Settings**:

`~/Music/Audio Music Apps/Channel Strip Settings/Track/`

Load one on a track: **Inspector → Setting → User Channel Strip Settings → Kai's Trumpet — …**. The `.cst` files live in the Logic library, not in this repo.

Every value below was **read back from Logic after saving**: each preset was reloaded from disk and its plugin state checked on 2026-12-31. This is a parameter verification, not an audio audition.

| Preset | Character | Chain |
|---|---|---|
| **Warm Room** | The starting point — close, warm, small-room brass. Intimate and dry enough to sit on a solo take. | Pro-Q 4 → Pro-R 2 |
| **Velvet Night** | Dark, slow and lush. Rolled-off top, warm low-mids, a dark tape echo feeding a four-and-a-half second hall. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Ethereal Horn** | Octave-up shimmer inside the delay feedback feeding an eight second cathedral tail. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Blue Ballad** | Round, soft ballad voice. A gentle 320 ms echo and a full three-second hall — a torch-song trumpet. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Lead Bell** | Bright, present lead sound. Presence lift at 3.2 kHz, air shelf at 10 kHz, short slap and a tiny room. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Smoke Club** | Late-night club horn: warm low-mids, dark top, thick diffused tape smear with 35 % drive, and a small dark room. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Muted Whisper** | Nasal, band-limited muted-trumpet character: 24 dB/oct low cut at 200 Hz, +5 dB nasal peak at 1.4 kHz, and a very short room. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Horn Section** | Wide doubling from a diffused 110 ms ping-pong delay, 115 % reverb width, and a medium hall. | Pro-Q 4 → Timeless 3 → Pro-R 2 |
| **Studio Brass** | Clean, dry studio sound. Light corrective EQ with a tight 843 ms room at 8 % mix. | Pro-Q 4 → Pro-R 2 |
| **Cathedral Horn** | The biggest space in the pack: 9.5 s space, 180 % decay, 45 % mix — a wash of hall around the horn. | Pro-Q 4 → Pro-R 2 |

Shared across all ten: Pro-Q 4 bands use **12 dB/oct** slopes except Muted Whisper's 24 dB/oct low cut. Pro-R 2 uses the **Modern** style and the plugin's default internal EQ for every preset (Decay EQ 1: Low Shelf 15 Hz, rate 75 %, Q 0.45; Decay EQ 2: Bell 2200 Hz, rate 77 %, Q 0.25; Post EQ 2: High Cut 12 kHz −2 dB; Post EQ 3: Bell 600 Hz −4.5 dB, Q 0.5).

## 1. Kai's Trumpet — Warm Room

The starting point — close, warm, small-room brass. Intimate and dry enough to sit on a solo take.

**Chain:** `Pro-Q 4 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 79.996 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 250.01 Hz | -3.00 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 3000.0 Hz | +1.50 dB | 1.199 | 12 dB/oct |
| 4 | High Shelf | 9000.0 Hz | +2.00 dB | 1.000 | 12 dB/oct |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 1.550 sec |
| Decay Rate | 100.0% |
| Distance | 30.0% |
| Brightness | 0.00% |
| Character | 35.0% |
| Thickness | 0.00% |
| Stereo Width | 80.00% |
| Mix | 16.0% |
| Predelay | 15.00 ms |

## 2. Kai's Trumpet — Velvet Night

Dark, slow and lush. Rolled-off top, warm low-mids, a dark tape echo feeding a four-and-a-half second hall.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 65.023 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 180.00 Hz | +2.50 dB | 0.850 | 12 dB/oct |
| 3 | Bell | 479.97 Hz | -1.80 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 7500.2 Hz | -3.00 dB | 0.700 | 12 dB/oct |
| 5 | Bell | 3000.0 Hz | +0.80 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 1.106 sec |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 38.0% |
| Diffuse | 30.0% (On) |
| Mix | 18.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 229.85 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 3796.5 Hz, 24 dB/oct |
| Drive | 15.0% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 4.600 sec |
| Decay Rate | 125.0% |
| Distance | 45.0% |
| Brightness | -12.0% |
| Character | 45.0% |
| Thickness | 12.0% |
| Stereo Width | 100.0% |
| Mix | 28.0% |
| Predelay | 29.98 ms |

## 3. Kai's Trumpet — Ethereal Horn

Octave-up shimmer inside the delay feedback feeding an eight second cathedral tail.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 100.00 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 300.00 Hz | -2.00 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 2500.1 Hz | +1.00 dB | 1.200 | 12 dB/oct |
| 4 | High Shelf | 9000.0 Hz | +2.00 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 849.7 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 55.0% |
| Diffuse | 55.0% (On) |
| Mix | 38.0% |
| Pitch Shift | On, 12.000 semitones (Inside Feedback) |
| Filter 1 | High Pass, 349.83 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 6496.5 Hz, 24 dB/oct |
| Drive | 10.0% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 8.005 sec |
| Decay Rate | 170.0% |
| Distance | 65.0% |
| Brightness | 15.0% |
| Character | 45.0% |
| Thickness | 8.00% |
| Stereo Width | 100.0% |
| Mix | 50.0% |
| Predelay | 38.02 ms |

## 4. Kai's Trumpet — Blue Ballad

Round, soft ballad voice. A gentle 320 ms echo and a full three-second hall — a torch-song trumpet.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 90.000 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 260.08 Hz | -1.50 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 2200.7 Hz | +1.00 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 8502.8 Hz | +1.00 dB | 1.000 | 12 dB/oct |
| 5 | Bell | 479.97 Hz | +0.80 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 319.8 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 18.0% |
| Diffuse | 12.0% (On) |
| Mix | 12.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 249.78 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 4995.6 Hz, 24 dB/oct |
| Drive | 5.00% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 3.047 sec |
| Decay Rate | 109.9% |
| Distance | 40.0% |
| Brightness | 2.00% |
| Character | 40.0% |
| Thickness | 5.00% |
| Stereo Width | 95.00% |
| Mix | 24.0% |
| Predelay | 21.98 ms |

## 5. Kai's Trumpet — Lead Bell

Bright, present lead sound. Presence lift at 3.2 kHz, air shelf at 10 kHz, short slap and a tiny room.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 110.04 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 349.90 Hz | -2.00 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 3199.8 Hz | +3.00 dB | 0.900 | 12 dB/oct |
| 4 | High Shelf | 10000 Hz | +4.00 dB | 1.000 | 12 dB/oct |
| 5 | Bell | 5999.9 Hz | +1.50 dB | 1.200 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 140.5 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 12.0% |
| Diffuse | 8.00% (On) |
| Mix | 14.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 299.73 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 7998.1 Hz, 24 dB/oct |
| Drive | 8.00% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 999.5 ms |
| Decay Rate | 84.99% |
| Distance | 25.0% |
| Brightness | 15.0% |
| Character | 35.0% |
| Thickness | 2.00% |
| Stereo Width | 85.00% |
| Mix | 10.0% |
| Predelay | 8.030 ms |

## 6. Kai's Trumpet — Smoke Club

Late-night club horn: warm low-mids, dark top, thick diffused tape smear with 35 % drive, and a small dark room.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 85.028 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 239.99 Hz | +2.00 dB | 0.900 | 12 dB/oct |
| 3 | Bell | 699.80 Hz | -2.50 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 6502.2 Hz | -3.00 dB | 1.000 | 12 dB/oct |
| 5 | Bell | 3499.0 Hz | -1.50 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 419.6 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong Off |
| Feedback | 22.0% |
| Diffuse | 45.0% (On) |
| Mix | 16.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 179.83 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 2997.3 Hz, 24 dB/oct |
| Drive | 35.0% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 1.991 sec |
| Decay Rate | 94.96% |
| Distance | 35.0% |
| Brightness | -15.0% |
| Character | 55.0% |
| Thickness | 15.0% |
| Stereo Width | 75.00% |
| Mix | 22.0% |
| Predelay | 18.03 ms |

## 7. Kai's Trumpet — Muted Whisper

Nasal, band-limited muted-trumpet character: 24 dB/oct low cut at 200 Hz, +5 dB nasal peak at 1.4 kHz, and a very short room.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 200.00 Hz | 0.00 dB | 1.000 | 24 dB/oct |
| 2 | Bell | 1399.6 Hz | +5.00 dB | 1.400 | 12 dB/oct |
| 3 | Bell | 3199.8 Hz | +2.50 dB | 1.500 | 12 dB/oct |
| 4 | High Shelf | 5502.0 Hz | -4.00 dB | 1.000 | 12 dB/oct |
| 5 | Bell | 419.87 Hz | -2.00 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 104.7 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 8.00% |
| Diffuse | 18.0% (On) |
| Mix | 10.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 349.83 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 4496.1 Hz, 24 dB/oct |
| Drive | 28.0% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 921.0 ms |
| Decay Rate | 85.10% |
| Distance | 22.0% |
| Brightness | -10.0% |
| Character | 30.0% |
| Thickness | 5.00% |
| Stereo Width | 65.00% |
| Mix | 12.0% |
| Predelay | 4.964 ms |

## 8. Kai's Trumpet — Horn Section

Wide doubling from a diffused 110 ms ping-pong delay, 115 % reverb width, and a medium hall.

**Chain:** `Pro-Q 4 → Timeless 3 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 95.000 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 300.00 Hz | -1.50 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 2500.1 Hz | +1.50 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 9000.0 Hz | +2.00 dB | 1.000 | 12 dB/oct |

### FabFilter Timeless 3

| Parameter | Value |
|---|---|
| Delay Time | 110.1 ms |
| Delay Read Mode | Tape |
| Ping Pong | Ping Pong L-R |
| Feedback | 5.00% |
| Diffuse | 30.0% (On) |
| Mix | 22.0% |
| Pitch Shift | Off (0.000 semitones) |
| Filter 1 | High Pass, 219.87 Hz, 12 dB/oct |
| Filter 2 | Low Pass, 6496.5 Hz, 24 dB/oct |
| Drive | 6.00% (On) |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 2.609 sec |
| Decay Rate | 105.1% |
| Distance | 35.0% |
| Brightness | 5.00% |
| Character | 40.0% |
| Thickness | 5.00% |
| Stereo Width | 115.0% |
| Mix | 21.0% |
| Predelay | 20.07 ms |

## 9. Kai's Trumpet — Studio Brass

Clean, dry studio sound. Light corrective EQ with a tight 843 ms room at 8 % mix.

**Chain:** `Pro-Q 4 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 75.002 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 250.01 Hz | -1.00 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 3999.9 Hz | +1.50 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 10000 Hz | +1.50 dB | 1.000 | 12 dB/oct |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 843.0 ms |
| Decay Rate | 85.10% |
| Distance | 20.0% |
| Brightness | 10.0% |
| Character | 30.0% |
| Thickness | 0.00% |
| Stereo Width | 95.00% |
| Mix | 8.00% |
| Predelay | 4.024 ms |

## 10. Kai's Trumpet — Cathedral Horn

The biggest space in the pack: 9.5 s space, 180 % decay, 45 % mix — a wash of hall around the horn.

**Chain:** `Pro-Q 4 → Pro-R 2`

### FabFilter Pro-Q 4

| Band | Shape | Frequency | Gain | Q | Slope |
|---:|---|---:|---:|---:|---|
| 1 | Low Cut | 59.999 Hz | 0.00 dB | 1.000 | 12 dB/oct |
| 2 | Bell | 250.01 Hz | -2.00 dB | 1.000 | 12 dB/oct |
| 3 | Bell | 2200.7 Hz | +1.00 dB | 1.100 | 12 dB/oct |
| 4 | High Shelf | 9000.0 Hz | +1.50 dB | 1.000 | 12 dB/oct |

### FabFilter Pro-R 2

| Parameter | Value |
|---|---|
| Space | 9.532 sec |
| Decay Rate | 180.1% |
| Distance | 70.0% |
| Brightness | 10.0% |
| Character | 50.0% |
| Thickness | 8.00% |
| Stereo Width | 115.0% |
| Mix | 45.0% |
| Predelay | 55.04 ms |

---

## Rebuilding the pack

The Warm Room starting point was saved on 2026-12-30 as `warm_room.cst`; it now lives under the pack name `Kai's Trumpet — Warm Room.cst`. The other nine were designed as a family around it: one clean studio sound, one bright lead, one dark ballad, two ambient/space designs, one smoky club sound, one muted whisper, one section doubler, and one cathedral. All ten share the same FabFilter vocabulary — Pro-Q 4 and Pro-R 2 everywhere, Timeless 3 in the middle of seven — so they swap cleanly on the same track.
