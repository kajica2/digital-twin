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

## The tagged file's new name (optional toggle)

**Rename from tags** is a checkbox in the controls row (on by default). When
it is off, the tagged copy keeps its original filename; tags and covers still
happen. Over the API send `rename: false`; from the CLI pass `--no-rename`.

When renaming is on, the name comes from two layers:

1. **OnMusic Songwriter MCP** — `https://mcp.onmusic.ai/songwriter`, tool
   `build_song_prompt` (`lib/onmusic-songwriter.mjs`). We send the cleaned
   tag cues as a song idea + the inferred genre (e.g. Jazz, EDM / Dance, House)
   + `vocals: "instrumental"`, and read the returned `title_ideas`. The
   chooser rejects generic/mechanical ideas ("Instrumental Track", "Sounds
   Sine", "Rain Built", "Untitled"), bare tag words ("Wind", "Speech") and
   "Song for Music", and keeps the most album-like title (e.g. *Sine Wave*,
   *Saxophone Dancing*, *Late Night*, *Song for Birdsong*). Results are cached
   in memory per tag set, the call times out at 8 s, and network/HTTP errors
   never block a tag. The card says `name via OnMusic Songwriter`. Disable
   with `AUDIO_TAGGER_MCP=off` (tests/e2e run with it off).
2. **Local album-track composer (fallback, offline)** — a deterministic
   vocabulary-driven composer in `lib/audio-ai-tagger/tagger.py:album_title`
   (mirrored in `lib/audio-tagger-client.mjs:albumTitle`, vocabulary in
   `lib/audio-ai-tagger/album-title-vocab.json`). It canonicalises labels
   (`Trance Music`→`Trance`, `Speech`→`Voice`, `Bark`→`Barking`), drops generic
   umbrellas ("Music" beside real tags, bare "Noise" beside "White Noise"),
   folds the bird family to `Birdsong`, scores the most evocative lead
   (Piano over Keyboard, birdsong over wind), and composes from album-track
   forms seeded deterministically by the tag set:

| tags written | local-composer filename |
|---|---|
| `Water, Sine Wave, White Noise, Pink Noise, Noise` | `Water (White Noise Version).mp3` |
| `… Saxophone … Trance … House … Jazz` | `Songs for Saxophone.mp3` |
| `Piano, Keyboard` | `Neon Piano.mp3` |
| `Dog, Bark, Animal` | `The Barking Tapes.mp3` |
| `Music, Speech` | `Amber Voice Reverie.mp3` |
| (no usable tags) | original filename (nothing invented) |

Characters illegal in filenames are replaced with spaces and titles are capped
at 90 characters. Changing the threshold re-tags and renames accordingly. The
original filename stays visible on the card (`renamed from <original>`), the
per-file download and zip use the new name, and zip entries with the same new
name are deduplicated (`…-2.mp3`).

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

## Cover art, generated automatically from the tags

With **Generate cover art** ticked (the default), after the tagging pass each
tagged file also gets an album cover:

1. The tag cloud is turned into an image prompt (adapted from
   [Pushkar1853/Cover-Generator](https://github.com/Pushkar1853/Cover-Generator),
   Apache-2.0 — see `docs/COVER-GENERATOR.md` and `lib/cover-generator/`).
   No GPT-2, no OpenAI key, no network: the prompt is deterministic.
2. The repo's local **FLUX.2 klein-4B** renderer draws a **512×512 PNG**
   (`lib/cover-generator/worker.py` in `lib/flux2-renderer/.venv`; the model is
   loaded once per batch and freed after 15 idle minutes).
3. The PNG is embedded into the tagged MP3 as the **front cover (ID3 `APIC`)**,
   without re-encoding the audio and without losing `AI_TAGS`/title/artist.
   Original files are never modified.
4. The card shows the cover, a **⬇ Cover PNG** download, the cover prompt, and
   a **🎨 New cover** button (regenerate). The summary shows cover thumbnails
   and the zip includes `<track>-cover.png` beside the MP3.
5. Re-tagging a file (new threshold, new tags) draws a fresh cover from the
   new tags. A file with **no tags** gets no cover (refused with a sentence).

A cover failure never undoes a tag: the file stays tagged and downloadable,
and the card shows the error with a **New cover** retry. If the FLUX.2 venv or
model is missing, the cover route answers `503` with the setup hint
(`npm run flux2:setup`, `assets/flux2/FLUX.2-klein-4B`).

### Batch cover image (no generation)

**🖼️ Batch cover image…** picks ONE PNG, JPEG or WebP (max 8 MB) and uses it as
the cover for **every song in the batch** instead of drawing a cover from each
file's tags:

- The image bytes are sent to `POST /api/audio-tagger/cover` as
  `{id, imageBase64, imageMime, imageName}` per tagged file, validated by magic
  numbers on the server (PNG / JPEG / WebP), written beside the tagged file as
  `cover.<ext>` and embedded as ID3 `APIC` front cover — no FLUX.2, no tags
  needed, works for every file in the batch.
- Files already tagged when the image is chosen are re-covered immediately;
  files tagged after use the image during the tagging pass. **✕ Clear image**
  returns to tag-generated covers (`Generate cover art`).
- The card shows the image, **⬇ Cover PNG/JPG/WebP** and the info line
  `Cover image · <filename> (same image for the whole batch)`. The cover
  route serves the image's real MIME type and the zip carries
  `<track>-cover.<ext>` beside the MP3.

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
| POST | `/api/audio-tagger/tag` | `{name, dataBase64, threshold, maxTags, rename?}` → tags, decisions, album-track name, titleSource (`onmusic-mcp`/`local`/`none`), downloadUrl |
| POST | `/api/audio-tagger/cover` | `{id, regenerate?}` → generate a cover from the file's tags, embed as ID3 APIC → `{coverUrl, downloadUrl, prompt, width, height, source, mime, embedded, cached}`; OR `{id, imageBase64, imageMime?, imageName?}` → use a supplied image (PNG/JPEG/WebP, max 8 MB) as the cover instead (batch cover image) |
| GET | `/api/audio-tagger/cover/<id>` | the cover image inline (`?download=1` for `<track>-cover.<ext>`, real MIME type from `meta.cover.mime`) |
| GET | `/api/audio-tagger/file/<id>` | the tagged file, under its album-track name |
| GET | `/api/audio-tagger/bundle?ids=a,b` | one zip (`tagged-audio.zip`) of tagged files + cover images |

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
| `lib/audio-tagger-client.mjs` | Node client: spawns/serializes worker, uploads, outputs, bundle, cover embed, naming |
| `lib/onmusic-songwriter.mjs` + `.test.mjs` | OnMusic Songwriter MCP client for song names (title_ideas → scored pick, cache, timeout) with mock-server tests |
| `lib/audio-ai-tagger/album-title-vocab.json` | shared vocabulary for the local album-track composer (Python + JS) |
| `lib/cover-generator/` | tag→prompt builder + FLUX.2 cover worker (adapted from Pushkar1853/Cover-Generator, Apache-2.0) + stdlib tests |
| `lib/cover-generator-client.mjs` | Node client for the persistent FLUX.2 cover worker |
| `e2e/fixtures/cover-fake-worker.mjs` | protocol-compatible fake cover worker (real PNG, no Python) |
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
