# TREBLO-BULK — the bulk downloader and the burst generator, as twin commands

Two things the twin could not do to a Treblo project: download every
track in it in one pass, and generate in bursts without running into
Treblo's own concurrency cap. Both live here now, as commands.

    npm run treblo:scan  -- --url <project url>
    npm run treblo:bulk  -- --url <project url> --out <dir>
    npm run treblo:liked -- [--last <n> | --head <n>] [--format mp3] [--out <dir>]
    npm run treblo:burst -- --url <editor url> --prompt "<the sound>"

**This is a port.** The logic came from
[github.com/masitings/Treblo-Downloader](https://github.com/masitings/Treblo-Downloader)
— "Treblo Bulk Downloader & Auto Generator" (MIT), a Chrome MV3 side
panel by masitings. It became twin commands instead of a second browser
tool, because the twin already drives treblo.com over CDP
(`tools/treblo-web.js`) with the session cookie jar. See "What changed in
the port" below, and `docs/TREBLO.md` for the credentials.

---

## The four commands

| command | what it does | spends credits |
|---|---|---|
| `treblo:scan` | lists the tracks on a project page, with their ids and durations | no |
| `treblo:bulk` | downloads the tracks of a project, one file each, and writes a manifest | no |
| `treblo:liked` | downloads the account's FAVOURITES in the library, by `--last` (oldest N) or `--head` (newest N) | no |
| `treblo:burst` | configures the generation form and clicks Generate until the count is reached | **yes — 200 a click** |

### `scan`

    npm run treblo:scan -- --url https://treblo.com/...

Prints the tracks the page renders:

    Acknowledgement Ostinato   2:12   11111111-1111-4111-8111-111111111111
    Underground River Prayer   3:44   22222222-2222-4222-8222-222222222222

`--json` prints the same thing as JSON. `--scroll <n>` scrolls the list
n times first, so a list that renders lazily gives up all of its rows.

### `bulk`

    npm run treblo:bulk -- --url https://treblo.com/... --out ~/Music/treblo

| flag | what it is |
|---|---|
| `--out <dir>` | where the audio lands (default `data/treblo/downloads/audio`) |
| `--format <fmt>` | mp3 (default), wav, flac, ogg, m4a |
| `--search <text>` | only tracks whose title matches |
| `--filter <state>` | `all` (default), `missing`, `done` |
| `--limit <n>` | stop after n tracks |
| `--expect <n>` | refuse unless exactly n tracks are found |
| `--dry-run` | print the plan, download nothing |

The manifest is `data/treblo/downloads/downloads.json` — one row per
track id, **keyed by the id**, so a re-download REPLACES that track's row
instead of appending a second one. It holds the file's BASENAME, never
an absolute path and never the signed audio URL (sprint 0.100's rule).
`data/treblo/` is gitignored: the audio is yours.

The manifest is written after **each** track, not at the end of the run,
so a run that dies halfway leaves its progress on disk to resume from.

Every MP3 is stamped on the way down (ID3v2.3, via `ffmpeg -c copy` so the
audio is untouched): artist and album artist **Kai Djuric**, title = the
track title. The site's own download carries no tags at all. A missing
ffmpeg only warns — the file is still saved.

A title is not an identity: several liked tracks can share one (five
"ffsgd (Reference 1)" in one project), so the plain `title.mp3` gave them
all the same path and the last download silently overwrote the ones
before it. `assignFileNames` keeps the plain name for the FIRST track
with that title and gives every later one ` [<trackId[:8]>]` on the stem —
case-insensitively, and never stealing a name the manifest already owns.

`--expect` is the guard against a partial scan. A list that renders
lazily shows the first rows and hides the rest, and a download that
quietly fetches ten of a hundred tracks looks exactly like a download
that fetched ten tracks. `--expect 100` turns that into a refusal.

### `liked`

    npm run treblo:liked -- --last 70                  # the OLDEST 70 favourites (newest-first lib)
    npm run treblo:liked -- --head 10                  # the 10 most recently liked
    npm run treblo:liked -- --last 70 --format mp3    # the same, with a different container

| flag | what it is |
|---|---|
| `--last <n>` | the OLDEST n liked tracks. The library is NEWEST FIRST, so this is the tail of that order. Start here for "the [n] tracks I liked last, in order". |
| `--head <n>` | the NEWEST n liked tracks. The head of the newest-first order. |
| `--format <fmt>` | mp3 (default), wav, flac, ogg, m4a |
| `--out <dir>` | where the audio lands (default `data/treblo/downloads/liked`) |
| `--dry-run` | print the plan, download nothing |

`--last` and `--head` are explicit because the two are not the same
set. `--last` reads the library's own endpoint, `GET
https://treblo.com/api/v1/tracks?pageSize=50&liked=true`, which is the
app's own filter for the favourites — a third of the page size, and the
walk terminates after a few pages.

`--resume` (default: on) skips the ids already in the manifest, so an
interrupted run picks up where it left off. `--no-resume` re-downloads
everything from scratch:

    npm run treblo:liked -- --last 70 --no-resume

The manifest is `data/treblo/downloads/liked.json`, keyed by the track
id. It is its OWN file: a project download (the `bulk` command) and a
liked download (this command) do not share a manifest, so a project
restart cannot silently skip a liked track, and vice versa.

### `liked --url <link>` — the liked songs of ONE project

    npm run treblo:liked-url -- https://treblo.com/editor/<project>/<track>

or the same through the existing command:

    npm run treblo:liked -- --url https://treblo.com/editor/<project>/<track>
    node tools/treblo-bulk.js liked --url <link> --format mp3 --json

The link is the Treblo **editor** URL (`treblo.com/editor/<project-id>/<track-id>`;
the track id is optional). The tool walks the same
`/api/v1/tracks?liked=true` endpoint `liked` uses and keeps only the
tracks whose heart is on (`favorite: true`) **and** whose `projectId` is
the one in the link. `lib/treblo-link.js` does the parsing (it accepts
the usual pasted variants and refuses anything that is not an editor
link with a sentence — `lib/treblo-link.test.js` pins it); the page-side
walk is `pageProjectLikedTracks` in `lib/treblo-page.js`.

It lands in `data/treblo/downloads/liked-url/` with its own manifest
`data/treblo/downloads/liked-url.json` (keyed by track id, same resume
behaviour as `liked`). `--dry-run` prints the plan, `--json` prints one
JSON document on stdout.

**The page:** `pages/treblo-liked.html` (linked from the dashboard's
Tools grid) is the "paste the link" version of the same thing. Paste a
link → the page POSTs it to `/api/treblo/liked` → the local server spawns
`liked --url <link> --format mp3 --json` → the page lists the MP3s and
downloads each one. The route is localhost-only and requires the page's
`x-treblo-liked` header (which the CORS preflight does not allow), so a
page on another origin cannot call it. The download path needs the
signed-in Chrome on `:9444`, exactly like the rest of the Treblo tools.

### `burst`

    npm run treblo:burst -- --url https://treblo.com/editor/... \
        --prompt "modal jazz, trumpet, sparse" --count 3

| flag | what it is |
|---|---|
| `--prompt <text>` | the Sound prompt |
| `--count <n>` | how many Generate clicks to send (default 10) |
| `--budget <credits>` | refuse above this cost (default 2000) |
| `--strength <x>` | the prompt strength (default 4.50) |
| `--min-duration <m>` | the minimum duration (default 4:30) |
| `--no-instrumental` | leave the Instrumental switch alone |
| `--dry-run` | print the plan, spend nothing |

**The cost is printed before anything happens, and the budget is checked
before the first click.** One click produces two tracks at 100 credits
each (MEASURED 2026-10, sprint 0.60) — so 200 a click, and the default
budget of 2000 is ten clicks. `--dry-run` prints the plan and spends
nothing:

    [treblo-bulk] a burst of 3 click(s) projects 600 credits (3 × 2 tracks × 100 credits)
    [treblo-bulk] would configure the form: instrumental=on, strength=4.50, min duration=4:30
    [treblo-bulk] would send 3 Generate click(s) to https://treblo.com/editor/...
    [treblo-bulk] dry run — nothing was generated

---

## What the burst loop actually does

Treblo caps a project at **six concurrent generations**, and one click
produces **two** tracks, so three clicks fill the project. The loop:

1. **configures the form** — Instrumental on, Auto Tags on, the Sound
   field filled with the prompt, prompt strength 4.50, Duration Control
   on with a 4:30 minimum. The switches are Radix components, so they
   are clicked with real pointer events, not `.click()`.
2. **counts what is generating** — from the status badges on the page
   ("Waiting in queue", "Getting ready", "Beginning generation",
   "Playable (NN%)").
3. **clicks Generate** when there is room for two more tracks.
4. **pauses** when the batch is full — three clicks, or a click that
   filled the sixth slot — for four to five minutes, drawn at random.
5. **waits for a slot** when Treblo is still busy, polling every eight
   seconds.

The decisions are a pure function (`nextBurstAction` in
`lib/treblo-bulk.js`), so the sequence is pinned by a test rather than
by a live 200-credit click. Upstream it was a 170-line while loop inside
a side panel, and the only way to learn whether it clicked the right
number of times was to spend credits and watch.

**The tab is drained before it closes.** The app's generation is a
STREAMING flow: MEASURED 2026-10 (sprint 0.60), a tab closed six
seconds after the click left two tracks frozen at
`GENERATING_STREAMING_READY` for twenty minutes — and the credit was
spent anyway. So the run waits until nothing is generating any more. If
that wait times out, the tab is **left open** and says so.

---

## What changed in the port

| upstream | here | why |
|---|---|---|
| a Chrome side panel | three twin commands | the twin already drives treblo.com over CDP; a second browser tool is a second place to keep the session right |
| the track identity was the TITLE | the identity is the track **id** | two tracks with the same name were one track, silently |
| the duration was read six ancestors up | it is read from the track's **own row** | that walk leaves the track and finds the FIRST track's duration — measured: four tracks, all four saying "2:12" |
| the burst's decisions were inline | a pure state machine | the sequence is now a test, not a credit |
| the pause was owed by a condition | the pause is owed **once** | a condition that stayed true asked for the pause forever |
| the tab closed when the run ended | the tab is **drained** first | closing it mid-generation freezes the tracks |
| the download history was in the browser | a manifest keyed by track id | the browser's history left with the browser |
| a fixed prompt strength of 4.50 and 4:30 | `--strength` and `--min-duration` | the numbers are arguments, not constants |

**The upstream project is MIT-licensed** and credited in the header of
`lib/treblo-bulk.js`. Nothing of it was copied verbatim beyond the
page-side selectors and the two endpoints, both of which are facts about
Treblo's own site.

---

## The page-side code

`lib/treblo-page.js` holds the JavaScript that is evaluated **inside**
the Treblo page, because the facts it needs are only in the page:

- **the track ids** live in a React fiber (`__reactFiber$…`), on the
  track row's fourth ancestor — not in the DOM, and not in the title;
- **the Generate button** is two nested `<button>`s; the outer one is an
  inert wrapper and the real one is the leaf. Document order hands you
  the wrong one;
- **the session token** is chunked across `sb-db-auth-token.0`, `.1`, …
  and the chunks have to be joined before they are decoded;
- **the audio URL** comes from `POST https://p.treblo.com/process/download_audio`
  with the session as the Bearer — the same endpoint the site's own
  Download button calls.

Every one of those functions is **standalone**: it cannot reach anything
outside itself. That is not a style preference. Upstream, a function
called a top-level helper that did not exist in the injected context, so
every check came back "button not found" — silently, forever. A test
asserts that none of the six reaches for anything outside itself.

The page-side code lives in its own module because it is a different
kind of thing: `lib/treblo-bulk.js` is pure and holds the decisions,
`lib/treblo-page.js` holds what has to run in the page. The CLI and the
tests use `lib/treblo-bulk.js` for both.

---

## Running the checks

    npm run test:treblo-bulk                    # 73 checks, no browser, no network
    cd e2e && node treblo-bulk.spec.mjs         # 31 checks, a fixture page, no network

The unit suite covers the decisions: the file names, the selection, the
manifest, the burst machine, the budget, and the expressions themselves.

The e2e suite covers the page-side code against
`e2e/fixtures/treblo-bulk.html` — a Treblo-like page, built by a script
the way React builds it, reproducing the fiber, the nested Generate
button, the status badges and the Radix form. The page-side code is
served to the fixture as `/__exprs.js`, generated from the lib, so the
fixture can never drift from the code it exercises.

To run the e2e against a Chrome that is already running (the twin's own,
on :9444) instead of starting one:

    cd e2e && CDP_URL=http://127.0.0.1:9444 node treblo-bulk.spec.mjs

---

## What is NOT proven

- **The live site.** The session jar on this machine does not decode any
  more (`no sb-db-auth-token.N … decodes to a session`), so the ported
  page-side code has never run against treblo.com's real DOM. It runs
  against a fixture that mirrors what the real page is known to render.
  **The first live run is the proof**, and the selectors are the part
  to watch: if Treblo renames a badge or moves the edit button, the
  scan is what notices.
- **The download itself.** The request was proven — the endpoint, the
  Bearer, the body — against a stubbed answer. The audio was never
  pulled from Treblo by this code.
- **The generation.** The form configuration and the click are proven
  against the fixture. No credit was spent.

---

## See also

- `docs/TREBLO.md` — the API, the credentials, the web path
- `docs/TREBLO-UPLOAD.md` — the upload side
- `tools/treblo-web.js` — the CDP client both commands share
