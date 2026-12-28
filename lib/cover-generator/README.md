# cover-generator

Cover art from a track's tags — adapted from
[Pushkar1853/Cover-Generator](https://github.com/Pushkar1853/Cover-Generator)
(Apache-2.0 — see `LICENSE`) at commit
`3478a60bb2d1626549b08eb6d57ff71cc69a9862`.

## What upstream does

Upstream's pipeline: **audio → Whisper lyrics → BART summary → GPT-2 image
prompt → Stable Diffusion** (`webapp/app.py`, `scripts/meeting_cover_baseline.py`).
The notebooks and SD 1.5 / diffusers 0.11.1 stack are not vendored here.

## What this directory does instead

The input is the **tag cloud the Audio AI Tagger wrote to the file**:

1. **`cover.py` → `build_prompt(tags)`** — the upstream "prompt from summary"
   stage, made deterministic and tag-driven: a square album-cover prompt built
   from the tags, an art direction picked deterministically from the tag cloud,
   and "no typography / text / lettering / words / logo / watermark". The
   quoted title is NOT pasted in: measured with the real model, the quoted
   title got drawn as garbled lettering on the art; without it the cover is
   clean. No GPT-2 download, no network, no OpenAI key.
2. **`CoverRenderer`** — renders the prompt with the repo's local
   **FLUX.2 klein-4B** (`lib/flux2-renderer`, `assets/flux2/FLUX.2-klein-4B`,
   fp16 on Apple MPS) instead of the outdated SD 1.5 stack.
3. **`worker.py`** — persistent JSON-lines worker (`status` / `generate` /
   `shutdown`) run with the flux2 venv's Python
   (`lib/flux2-renderer/.venv/bin/python`). Loads the 15 GB pipeline **once**
   per batch, exits after 15 idle minutes. `--fake-renderer` writes a real
   stdlib PNG in milliseconds — used by tests and the browser e2e.
4. The PNG is embedded into the tagged MP3 as the **front cover (ID3 APIC,
   type 3)** by `lib/audio-ai-tagger/tagger.py:embed_cover` — the audio stream
   and the tags are untouched. Original files are never modified.

## Prompt shape

```
Create a square album cover illustration. Let these sound cues set only the atmosphere and subject:
Water, Sine Wave, White Noise, Pink Noise, Noise.
Art direction: <one of 8, chosen from the tags>. One strong focal image, balanced composition,
rich texture, cinematic lighting, studio-quality album artwork.
The picture must contain absolutely no text, no letters, no words, no typography, no titles,
no labels, no logo, no signature, no watermark, no border.
Never write the sound cues or any title into the image.
```

The wording is tuned against lettering — measured on the real model: a quoted
title or a "poster" art direction got drawn as garbled text; this wording
produced clean, text-free covers for both noise tags and genre tags.

Same tags + title → same prompt. No tags → refused (`no tags — nothing to draw
a cover from`), never a generic placeholder.

## Setup / use

```bash
npm run flux2:setup                       # once: the flux2 venv (torch, diffusers)
# model weights at assets/flux2/FLUX.2-klein-4B (FLUX2_MODEL_PATH overrides)
python3 lib/cover-generator/cover.test.py # pure stdlib tests (fake renderer)
```

Driven by the dashboard through `POST /api/audio-tagger/cover` (see
`docs/AUDIO-TAGGER.md`); the cover checkbox is on by default and covers are
drawn automatically after tagging.

## Tests

- `cover.test.py` — prompt rules, deterministic art direction, stdlib PNG
  validity, worker protocol with `--fake-renderer`.
- `lib/audio-ai-tagger/tagger.test.py` §3b — APIC embedding: front cover frame
  written, old cover replaced not duplicated, tags/title preserved, audio
  frames byte-identical.
- `lib/api/audio-tagger-routes.test.mjs` — cover route, caching, regenerate,
  no-tags refusal, missing-renderer 503, zip with cover PNG.
- `e2e/audio-tagger.spec.mjs` — drop → tag → covers appear automatically →
  cover PNG served → New cover button → re-tag regenerates.
