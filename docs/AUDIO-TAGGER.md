# Audio AI Tagger — drag MP3s on the dashboard, get tagged copies

The dashboard's **🏷️ Audio AI Tagger** section (and the Tools-grid card
"Audio Tagger") wraps [Audio-AI-Tagger](https://github.com/hb-studio-dev/Audio-AI-Tagger)
(MIT) in a local tool: drag MP3s (or WAV / FLAC / M4A / AAC / OGG / OPUS /
AIFF) onto the drop zone, press **Tag files**, and every file is analyzed on
this Mac with the AudioSet AST model. The tags are written into each file's
ID3 metadata and the **tagged copies** are offered for download — one by one
or as a single zip.

The source file on your disk is never touched (the browser only sends a copy,
and the server writes the tagged copy to a separate file).

## Using it

1. Open <http://127.0.0.1:5173/pages/dashboard.html>, scroll to **🏷️ Audio AI Tagger**.
2. Drag one or many MP3s onto the drop zone (or click it to choose files).
3. Adjust **Threshold** (default 8%) and **Max tags** (default 24) if you want.
4. Press **🏷️ Tag files**. Files are processed one at a time; each row shows
   `analyzing…` → `tagged` (or the error).
5. For each tagged MP3 the page shows:
   - the **complete list of tags written** as chips (never truncated) and a
     line `N tags written to <file> · … · ID3 COMM + TXXX`;
   - an expandable **Model labels** list with the top 25 scores and which
     ones were accepted;
   - **⬇ Download tagged** for that file.
6. The **Tagged MP3s** summary lists every tagged file with its tag cloud:
   - **📋 Copy tags** copies that file's tag cloud (the exact
     `Bird, Birdsong, Music…` string written into the file) to the clipboard;
   - **📋 Copy tag cloud** / **Copy all tags** copies the unique union of all
     tagged files' tags;
   - **⬇ Download tagged (.zip)** downloads every tagged copy in one zip.

## What gets written into the file

Upstream's writer, unchanged:

- **MP3 / AAC**: ID3 `COMM` frame (description `Audio AI Tagger`, text
  `AI_TAGS: <tags>`) and `TXXX` frame (description `AI_TAGS`, text `<tags>`).
  Title, artist, album and your own comments are preserved; a second tag
  replaces the previous `AI_TAGS` frames instead of duplicating them.
- **WAV**: BEXT description (`… | AI_TAGS: …`).
- **FLAC / OGG / OPUS**: `COMMENT`, `DESCRIPTION`, `AI_TAGS` Vorbis fields.
- **M4A / MP4**: `©cmt` comment + free-form `AI_TAGS`.

No audio is re-encoded — the audio frames are byte-identical.

## Setup and first run

```bash
uv sync --project lib/audio-ai-tagger    # or: npm run audio:tagger:setup
```

- The environment installs `torch`, `transformers`, `numpy`, `mutagen` into
  `lib/audio-ai-tagger/.venv` (gitignored).
- The first real tag downloads the AST model
  `MIT/ast-finetuned-audioset-10-10-0.4593` once (~350 MB into the Hugging
  Face cache). Until then the status line reads
  `Model downloads on first tag (~350 MB) · auto`.
- If the venv is missing, the status line and any tag request say so with the
  exact command — the server never starts a silent multi-GB install from a
  page load.
- The server keeps **one** Python worker warm, so the model loads once for the
  whole batch. It exits after 15 idle minutes to return memory.

Terminal use:

```bash
npm run audio:tagger:tag -- song.mp3 --output-dir tagged/   # writes tagged copies
npm run audio:tagger:tag -- song.mp3 --fake-model --json    # deterministic fake model
```

## API (local only, unmetered)

All routes live under `/api/audio-tagger` and refuse non-loopback callers
(and any request carrying a forwarding header) with `403`.

| method | path | purpose |
|---|---|---|
| GET | `/api/audio-tagger/status` | ready? venv? model cached? device? limits? |
| POST | `/api/audio-tagger/tag` | `{name, dataBase64, threshold, maxTags}` → tags, decisions, downloadUrl |
| GET | `/api/audio-tagger/file/<id>` | the tagged file, under its original filename |
| GET | `/api/audio-tagger/bundle?ids=a,b` | one zip (`tagged-audio.zip`) of tagged files |

`threshold` is a fraction (`0.08` = 8%); the UI shows percent. `maxTags` is
1–30. Uploads are capped at 200 MB per file. Tagged outputs, uploads and the
analysis cache live in `data/audio-tagger/` (gitignored) and are pruned after
24 h.

## Caching

Raw model scores are cached by **file content hash + model identity + analysis
parameters** in `data/audio-tagger/cache.json`. Dropping the same file again —
even under another name — or changing only threshold/max-tags re-tags from
the cache without running inference again.

## Files

| file | role |
|---|---|
| `lib/audio-ai-tagger/analyzer.py`, `tagging.py`, `metadata.py`, `analysis_store.py`, `core.py` | upstream, verbatim (MIT) |
| `lib/audio-ai-tagger/tagger.py` | integration: content-hash cache, fake model, `tag_file()`, CLI |
| `lib/audio-ai-tagger/worker.py` | persistent JSON-lines worker (`status`/`tag`/`zip`/`shutdown`) |
| `lib/audio-ai-tagger/tagger.test.py` | Python checks (mutagen, fake model, worker protocol) |
| `lib/audio-tagger-client.mjs` | Node client: spawns/serializes worker, uploads, outputs, bundle |
| `lib/api/audio-tagger-routes.mjs` | HTTP routes, local-only guard, validation |
| `lib/api/audio-tagger-routes.test.mjs` | route + client checks with a fake Node worker |
| `e2e/fixtures/audio-tagger-fake-worker.mjs` | protocol-compatible fake worker (no Python) |
| `e2e/audio-tagger.spec.mjs` | browser e2e: drop → tag → chips → summary → copy → zip |
| `pages/dashboard.html` | the UI section |

## Tests

```bash
npm run test:audio-tagger   # Node route/client suite + Python tagger suite
npm run e2e:audio-tagger    # browser e2e against a spawned server (fake worker)
```

`npm run test:all` includes `test:audio-tagger`; CI (`.github/workflows/pages-test.yml`)
runs `e2e/audio-tagger.spec.mjs`.

The real-model path is not run in CI (it needs the 350 MB download). Verify
it manually with `npm run audio:tagger:tag -- <file.mp3> --output-dir <tmp>`
and read the result back with `mutagen` (`TXXX` `AI_TAGS`).
