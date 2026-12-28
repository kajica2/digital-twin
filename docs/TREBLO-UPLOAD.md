# Treblo upload — batch the tracks into Treblo's developer API

The 29 tracks cut from *Traditional Music of Western Serbia* (see
`docs/AUDIO-SPLITTER.md`) needed to reach Treblo so they can be used as
references for new generations. `lib/treblo-upload.js` does that in one
command and writes down what came back.

```bash
node lib/treblo-upload.js "album-split"/*.mp3
npm run treblo:upload -- "album-split"/*.mp3      # the same thing
```

## The endpoint

```
POST https://api.treblo.com/v1/uploads
Authorization: Bearer <TREBLO_API_KEY>
Content-Type: multipart/form-data      field: file
→ 200 {"audio_upload_id": "<uuid>"}
```

It was read out of the API's own OpenAPI schema
(`https://api.treblo.com/openapi.json`), not guessed: the request body is
`Body_upload_audio_v1_uploads_post` with a single required binary field
named `file`.

**An upload costs no credits.** It stores a file; only a generation spends
the balance (`GET /v1/credits/balance` is what moves).

## The key

`TREBLO_API_KEY`, or `~/.treblo-api-key` (mode 0600, outside the
repository — the repo's secrets guard checks that every cookie and key path
resolves outside the tree). Never on the command line: an argv is visible to
every process on the machine and lands in shell history.

## What came back

**28 of the 29 tracks uploaded.** The report is in
`data/treblo/uploads.json` (gitignored) with the id of every file.

The one refusal is Treblo's own, and it is worth reading rather than
working around:

```
HTTP 422: This upload matches existing audio and cannot be used.
```

Re-encoding the file (192 k → 160 k) does **not** change the answer: the
match is perceptual, not byte-wise. So that piece is already known to
Treblo — most likely because it was uploaded before from another copy of the
same recording. There is no `GET /v1/uploads` to look the existing id up
with: the API offers `POST /v1/uploads` and nothing else on that path.

## The tool

- `lib/treblo-upload.js` — zero dependencies, Node's own `fetch` and
  `FormData`.
- `lib/treblo-upload.test.js` — 52 checks, no network and no key: the
  key lookup, the flag guard, the multipart request, a missing file, a
  server error, a response with no id, a batch that continues past one
  failure and reports every file — plus the song half: the window picker,
  the reference request, the credit budget, and the whole ladder against a
  stub client.
- An **unknown flag is refused** with exit 2, never ignored — the same rule
  the rest of the twin's CLIs follow after the `--help`-started-a-render
  incident.
- `--dry-run` lists what would be uploaded without uploading anything;
  `--json` prints the report to stdout; `--out` chooses where the report
  lands.

## The song half — audio in, a song out

An upload is the way to get **your** recording into the model. `--song`
continues past the upload into `POST /v1/generations/v3/reference`, which
takes the `audio_upload_id`, a `reference_mode` and a prompt, and returns a
task — then waits for the task and downloads the audio (the song URLs expire).

```bash
node tools/treblo-upload.js take.mp3 --song "warm modal jazz trio, brushed drums, upright bass"
npm run treblo:song -- take.mp3 --song "…"          # the same thing
```

| flag | meaning |
|---|---|
| `--song "<prompt>"` | make a song FROM the uploaded audio; the prompt says what kind |
| `--mode cover\|style\|voice` | `cover` keeps the melody, `style` the timbre, `voice` the singer's voice (default `cover`) |
| `--crop-start <s>` / `--crop-end <s>` | the window the model hears; without them the window is picked by where the music is |
| `--song-out <dir>` | where songs land (default `data/treblo/songs`) |

**The window is chosen locally and that is what is uploaded.** A long take is
cut with ffmpeg to the window first, so the uploaded file is exactly the
window the model will hear (and a 32 MB take is not uploaded to be thrown
away). `pickWindow` reads levels per second (ffmpeg's RMS meter), finds the
musical runs, and takes the earliest window whose music is within 98% of the
densest one — the head is where a solo take states its tune — clamped to the
mode's own limits (cover/style up to 284.7 s, voice up to 75 s).

**The budget is checked before anything is spent:** `N × 100 credits` against
`GET /v1/credits/balance`; short → refuse, spend nothing.

**The task id is written the moment the API returns it** (`task-ids.json` in
the song dir) — a failed download used to lose the only handle on a paid-for
song.

`TREBLO_API_BASE` overrides the API host so the whole ladder (upload →
reference → poll → download) can run against a local mock server without
spending a credit.

The song half's pure helpers (`levelsPerSecond`, `musicRuns`, `pickWindow`,
`buildReferenceRequest`, `checkCredits`, `trackName`, `songFromAudio`) live
in `lib/treblo-upload.js` and are covered by `lib/treblo-upload.test.js`
(52 checks, no account and no network).
