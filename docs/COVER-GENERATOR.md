# Cover Generator — cover art from the track's tags

Integration of [Pushkar1853/Cover-Generator](https://github.com/Pushkar1853/Cover-Generator)
(Apache-2.0, pinned at `3478a60bb2d1626549b08eb6d57ff71cc69a9862`) into the
dashboard's Audio AI Tagger.

## Pipeline

| upstream Cover-Generator | here |
|---|---|
| audio → Whisper lyrics | already have the **tags** (Audio AI Tagger) |
| BART summary | the tag cloud itself (deduped, max 8) |
| GPT-2 prompt: "Create an image that represents the feeling of '<summary>'" | `lib/cover-generator/cover.py:build_prompt(tags)` — deterministic, offline, adds an art direction picked from the tags + "absolutely no text, no letters, no words, no typography, no titles, no labels, no logo, no watermark, no border; never write the sound cues or any title into the image". The quoted title is NOT pasted in and no art direction is called a "poster": measured on the real model, both drew garbled lettering on the art ("WHITE NOGAN MIX", "ELECTLNIc DANCE MESIC"); this wording produced clean, text-free covers for the same tags |
| Stable Diffusion 1.5 (diffusers 0.11.1) | repo-local **FLUX.2 klein-4B** (`lib/flux2-renderer`, fp16 on Apple MPS) — no OpenAI key, no cloud |
| — | the PNG is embedded as **ID3 APIC front cover** in the tagged MP3 (`lib/audio-ai-tagger/tagger.py:embed_cover`) |

## Where it lives

- `lib/cover-generator/cover.py` — prompt builder, stdlib PNG fake renderer,
  `CoverRenderer` (FLUX.2 klein-4B via diffusers, lazy imports).
- `lib/cover-generator/worker.py` — persistent JSON-lines worker
  (`status` / `generate` / `shutdown`), loaded once per batch, 15 min idle
  exit, `--fake-renderer` for tests.
- `lib/cover-generator-client.mjs` — Node client that owns the worker.
- `lib/audio-ai-tagger/tagger.py:embed_cover` — ID3 APIC writer.
- `lib/api/audio-tagger-routes.mjs` — `POST /api/audio-tagger/cover`,
  `GET /api/audio-tagger/cover/<id>`.
- `pages/dashboard.html` — the **Generate cover art** checkbox (default on),
  cover image + `⬇ Cover PNG` + `🎨 New cover` + cover prompt on each card,
  thumbnails in the **Tagged MP3s** summary.

## Batch cover image (skip generation)

The dashboard's **🖼️ Batch cover image…** control lets the user pick one
PNG/JPEG/WebP (max 8 MB) and apply it to **every** tagged song in the batch
instead of calling the FLUX.2 renderer:

- `POST /api/audio-tagger/cover {id, imageBase64, imageMime?, imageName?}` —
  the route sniffs the magic bytes, writes `cover.<ext>` beside the tagged
  file, embeds it as ID3 APIC and records `meta.cover.source = "image"`,
  `mime`, `imageName`. No tags are required for an image cover.
- `POST /api/audio-tagger/cover` returns `source` (`generated` | `image`),
  `mime` and `imageName`; the cover GET route serves the stored MIME type and
  names the download `<track>-cover.<ext>`.
- The UI shows **Cover image · <name> (same image for the whole batch)** and
  **✕ Clear image** to go back to generated covers.
- Tests: `lib/api/audio-tagger-routes.test.mjs` (PNG + JPEG + bad upload +
  zip) and `e2e/audio-tagger.spec.mjs` (upload via the real file input, byte
  comparison for both songs, Clear).

## Defaults

512×512 PNG, 4 steps (FLUX.2 klein is step-wise distilled; guidance is
ignored by it), seed 0 — overridable per request
(`width`, `height`, `steps`, `seed`, `guidance`) or via env
(`AUDIO_COVER_SIZE`, `AUDIO_COVER_STEPS`, `AUDIO_COVER_SEED`,
`AUDIO_COVER_GUIDANCE`, `FLUX2_MODEL_PATH`). The cover PNG lives beside the
tagged file in `data/audio-tagger/out/<id>/cover.png` (gitignored).

## Setup

- FLUX.2 venv: `npm run flux2:setup` (torch + diffusers + Pillow).
- Model: `assets/flux2/FLUX.2-klein-4B` (~15 GB), or set `FLUX2_MODEL_PATH`.
- No extra Python project is needed: `lib/cover-generator/` is plain modules
  run with the flux2 venv's Python; its prompt tests run with system
  `python3`.

## Tests

```bash
npm run test:audio-tagger   # routes/client + tagger/APIC + cover-generator tests
npm run e2e:audio-tagger    # browser e2e (fake tag + cover workers, real PNG)
```

Real FLUX.2 rendering is verified manually (it needs the 15 GB model):
`POST /api/audio-tagger/cover` with a tagged file's `id`, then check the
downloaded MP3 has an `APIC` frame and the cover route returns a 512×512 PNG.
