# audio-ai-tagger

Vendored core of [hb-studio-dev/Audio-AI-Tagger](https://github.com/hb-studio-dev/Audio-AI-Tagger)
(MIT, © 2026 hb-studio-dev) at commit `bd4b68b3038c64757ec334f141c9188317adb94b`,
wrapped as a local tool for the digital_twin dashboard.

## What is upstream (verbatim)

`analyzer.py`, `tagging.py`, `metadata.py`, `analysis_store.py`, `core.py`,
`LICENSE` — copied byte for byte. They do the work:

- AST (`MIT/ast-finetuned-audioset-10-10-0.4593`) over 10 s windows / 5 s hop
  via `transformers` + `torch` (MPS on Apple Silicon, CUDA, or CPU);
- threshold (default 8%) and max-tags (default 24) normalization into
  `Bird, Birdsong, Bird Call…`;
- metadata written without re-encoding the audio: MP3/AAC get ID3
  `COMM` (`AI_TAGS: …`) + `TXXX` `AI_TAGS`, WAV gets BEXT description, FLAC,
  OGG, M4A have their equivalents.

## What this directory adds

- **`tagger.py`** — the integration entry point `tag_file(src, output, …)`:
  - a cache keyed by the file's **content hash** (upstream keys by absolute
    path; every browser upload lands on a new temp path);
  - a deterministic **fake model** (`FakeModel`) for tests and the browser
    e2e — no weights, no network, no decode, but the real tagging rules and
    the real ID3 writer still run;
  - redirects upstream's app-data lookups to `data/audio-tagger/` and skips
    the automatic per-file backup (we only ever write to a copy we made);
  - `album_title(tags)` — the local album-track composer and OFFLINE fallback
    for the tagged copy's name: canonicalises labels, scores the lead tag and
    composes from album-track forms (`Water (White Noise Version)`,
    `Songs for Saxophone`, `Neon Piano`, `The Barking Tapes`). Vocabulary in
    `album-title-vocab.json`; mirrored in `albumTitle()` in
    `lib/audio-tagger-client.mjs`. In the app the OnMusic Songwriter MCP
    (`lib/onmusic-songwriter.mjs`) supplies song names first, with this as the
    fallback; renaming itself is a toggle (`rename:false` / `--no-rename`);
  - a small CLI: `uv run --project lib/audio-ai-tagger python
    lib/audio-ai-tagger/tagger.py tag song.mp3 --output-dir out/`.
- **`worker.py`** — the persistent JSON-lines process the Node server talks
  to (`status` / `tag` / `zip` / `shutdown`). It loads the AST model **once**
  per batch and exits after 15 idle minutes to release memory.
- **`tagger.test.py`** — checks for the decisions and the metadata writer,
  no torch needed.
- **`pyproject.toml` / `uv.lock`** — the environment (`torch`, `transformers`,
  `numpy`, `mutagen`). `pywebview` and the desktop UI are not included.

## Setup

```bash
uv sync --project lib/audio-ai-tagger        # or: npm run audio:tagger:setup
```

The first real tag downloads the AST model once (~350 MB) into the Hugging
Face cache. The dashboard's status line says whether the model is already
cached.

## Invariants the tests pin

- the user's source file is never modified (bytes checked before/after);
- the audio frames of the tagged copy are byte-identical (no re-encode);
- existing title/artist/user comment survive; `AI_TAGS` is replaced, never
  duplicated;
- changing threshold/max-tags re-tags without re-running inference;
- the worker stays alive after a bad request and reports `ok:false`;
- `album_title` and `albumTitle` return the SAME names for the same tag sets
  (both suites pin the same cases), rename:false keeps the original filename,
  and a cover failure never loses the tags.
