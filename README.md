# digital_twin

## Start here

[Repository guide](docs/REPOSITORY-GUIDE.md) — entry points, module responsibilities, and the product voice.

Digital Twin is the organising side of Kai Djuric’s creative practice: a local-first workspace for music catalogues, media preparation, and repeatable workflows.

**→ Live at [kajica2.github.io/digital-twin/](https://kajica2.github.io/digital-twin/)**

A personal AI twin that knows your stack, your taste, your schedule,
your weird preferences. Built to run locally, learn from patterns, and
turn ten open tabs into one calm surface.

**→ [The Playbook](https://kajica2.github.io/digital-twin/pages/twin-playbook.html) — the guide indexed by the goal you are trying to reach.**

| | |
|---|---|
| [The Wiki](https://kajica2.github.io/digital-twin/pages/twin-wiki.html) | The whole thing explained in plain words: the four layers, the harness, the models, the swarm, the governor — with a contents rail, an infobox and a glossary. |
| [The Swarm](https://kajica2.github.io/digital-twin/pages/twin-swarm.html) | The dashboard: workers, the queue, the fleet, the providers, and what the machine is spending. |
| [The Network](https://kajica2.github.io/digital-twin/pages/twin-network.html) | Every twin in the network: its identity, its addresses, where it is, and what its agents are doing. |

Part of [kai-systems](https://kajica2.github.io/kai-systems/) — the
meta-layer that makes all the other kai-systems stacks run
themselves.

> **Sprint 2 status:** Landing page live, Twin OS shell live, song
> indexer live, chart pipeline live, Refael MP4 Maker port live,
> Loopable Video Segmenter port live.
> The landing's CTA opens the Twin OS; the Twin OS's Songs panel
> surfaces the audio catalog plus pairing tools.
>
> **The whole family now shares one skin contract** — 38 pages themed
> from a single stylesheet, re-themed with `?skin=`. See
> [`DESIGN.md`](DESIGN.md).

## What this is

A long-running project. The landing page is the public face; the Twin
OS shell is the thing you'll actually use every day.

For now, what's here:

- **`pages/landing.html`** — the landing page. Three swappable pitches
  (Control / Persona / Architecture) via `?v=1|2|3` or the nav
  switcher. kai-systems house style (DM Serif Display + Outfit +
  JetBrains Mono, warm copper), paired light + dark, WCAG AA in both
  themes.
- **`pages/twin-os/`** — the Twin OS PWA shell (Today / Songs / Twin
  panels) with the song catalog surfaced in Songs.
- **`pages/refael-mp4-maker.html`** — the Refael MP4 Maker port
  (offline MP3→MP4 with mood-keyword auto-covers; single/custom/batch),
  docs and sibling link from the Twin OS Songs panel.
- **`pages/loopable-video-segmenter.html`** — the Loopable Video
  Segmenter port (MP4→N beat-aligned mirror-loopable clips) with the
  mirror bench — a live scope showing the segmentation and the
  forward+reverse build, whose controls are shaped by the repo's own
  HTTP API (`POST /api/render/clip`, `GET /api/jobs/:id`) — docs and
  sibling link from the Twin OS Songs panel.
- **`lib/loopable-video-segmenter/`** — Python package (uv-managed
  venv) that powers the Loopable Video Segmenter. Gradio UI + CLI +
  self-check.
- **`assets/song-prompts/`** — four song prompt packs (one top-level
  bullet per prompt, the same convention the Midjourney packs use, so
  one file can feed either pipeline).
- **`pages/agent-dashboard.html`** — live view of the persistent agent
  loop (`agents/persistent-agent-loop.py`), embedded in the
  cognitive-twin page. The loop rewrites it itself on pause/exit and
  every 10 iterations; regenerate by hand with `python3
  agents/persistent-agent-loop.py dashboard --out pages/agent-dashboard.html`.
- **`pages/how-to.html`** — the operator's manual: quickstart, Twin OS,
  Refael, chart pipeline, song indexer, testing, LaunchAgents,
  troubleshooting. Linked from the cognitive-twin footer.
- **`pages/floating-toolset.html`** — the floating toolset: a draggable
  panel with TODAY / NOW PLAYING / CODE / PATTERNS that can be parked in
  the corner of any page. The component (`lib/floating-toolset.js`) is
  drop-in.
- **`pages/persona-social-pack.html`** — the Persona Social Pack: give it
  a URL that carries creative-persona descriptions and it returns, per
  persona, three hashtag tiers (primary / secondary / niche), YouTube
  metadata and four social posts (Instagram, TikTok, X, Facebook). The
  Gemini call is made from the browser with a key you paste; the key
  lives in `sessionStorage` and never leaves the tab. Logic in
  `lib/persona-social-pack.js`, reference in
  `docs/PERSONA-SOCIAL-PACK.md`.
- **`lib/suno-*.js`** — the Suno style-variant pipeline: ten covers of
  one song, each with a different reference-lock protocol and Audio
  Influence value. Browser-driven (the studio API needs the SPA's own
  Bearer token and a Turnstile token). `npm run suno:styles` /
  `npm run suno:run`.
- **`pages/mj-sheets.html`** — the Midjourney comparison sheet: one
  brief rendered at twelve camera angles, each tile labelled with the
  clause that produced it. Built by `lib/mj-contact-sheet.js`.
- **`pages/mj-console.html`** — the Midjourney console: write a prompt,
  see the exact command the submitter will send, save it to a local
  library, and export the library as a prompt pack the watcher reads.
  The composer and the linter are the SAME modules the Node side runs
  (`lib/mj-flags.js`, `lib/prompt-lint-core.js`), so the command on
  screen is the command that gets sent. Reference in
  `docs/MJ-CONSOLE.md`.
- **`lib/songs-indexer.js`** — walks audio dirs, builds
  `data/songs/catalog.json`.
- **`lib/treblo-upload.js`** — batch-uploads audio files to Treblo's
  developer API (`POST /v1/uploads`) and writes down every id it gets
  back. See `docs/TREBLO-UPLOAD.md`.
- **`lib/youtube-playlist.js`** — makes a YouTube playlist out of a set
  list. Takes "Title — Artist" lines, resolves each to a video, creates
  the playlist and fills it, then reads the playlist back to confirm
  what is in it. See `docs/YOUTUBE-PLAYLIST.md`.
- **`lib/audio-splitter/`** — finds the tracks inside a long recording and
  cuts them apart. The room tone on an album rip sits at -44 dBFS, so the
  boundaries are found from the energy profile, not from silence. See
  `docs/AUDIO-SPLITTER.md`.
- **`lib/cadenza.js`** — drives [Cadenza](https://github.com/Pep3M/cadenza),
  the Rust DAW that hosts CLAP/VST3 plugins and speaks an MCP server
  over stdio. The twin's chart MIDI goes in; a rendered mix and one
  stem per part come out. See `docs/CADENZA.md`.
- **`lib/agent-hub/`** — the SWR harness: three live agents (Ops /
  Twin / Check) that coordinate through one-file-per-message inboxes
  and share a task board. Start with `bash lib/agent-hub/agent-hub.sh
  start`, drive it with `bash lib/agent-hub/agent-cli.sh ops add
  "<task>"`. `SWR_HUB_ROOT` runs a second instance in its own
  directory. Reference in `docs/SWR-HARNESS.md`.
- **`lib/social-engine.js`** — the social worker: it discovers the
  catalogue and the reels, tags them, writes the per-platform copy
  (reusing `lib/persona-social-pack.js`), prices them and stages a
  POST.md the poster can publish. Deterministic, no model call.
  Reference in `docs/SOCIAL-ENGINE.md`.
- **`assets/mural-prompts/STYLE-PRESETS.md`** — the 23-entry MJ style
  registry, with its generated style-study pack
  (`prompts-inbox/style-presets-vol-1.md`, dry-run validated through
  the MJ watcher).
- **`docs/DESIGN-RATIONALE.md`** — why the page looks the way it does.
- **`docs/COMPONENT-CATALOGUE.md`** — what each Web Component does.
- **`lib/prompt-lint.js`** — the guard on prompt packs: no prompt may
  name the subject's race or ethnicity, because a reference photo is
  supposed to govern who appears in the frame. Reference in
  `docs/PROMPT-LINT.md`.
- **`DESIGN.md`** — the skin contract, in prose. What a token is, how a
  skin is written, how to adopt the contract in a sibling repo.
- **`lib/skin-contract.js`** — the contract as code: 81 themed tokens,
  46 static, 17 page-local. The source of truth; the validator and the
  lint both read it, so the prose cannot drift from the skins.
- **`assets/skins/`** — the skins. `house.css` is the kai-systems
  house style (cream + copper + forest); `studio.css` is Suno Studio
  2.0, with the palette taken from Suno's own production CSS.
- **`lib/skin.js`** — the runtime. `?skin=studio` re-themes a page;
  the choice is remembered per browser. **`lib/theme.js`** is the
  theme half (the no-flash bootstrap 23 pages used to each carry).
- **`e2e/*.mjs`** — Puppeteer smoke tests (landing, twin-os, songs,
  cognitive-twin, refael, skin).

## Install from GitHub

Requires **macOS** (the boot core and LaunchAgents are macOS-only), **git**, and **Node 18+**. The pages are static — no build step, no bundler, no runtime dependencies.

```bash
# 1. Clone (repo path matters: lib/boot.js and the LaunchAgents resolve ~/digital-twin)
git clone https://github.com/kajica2/digital-twin.git ~/Documents/digital_twin
ln -s ~/Documents/digital_twin ~/digital-twin   # launchd resolves the repo through this
cd ~/digital-twin

# 2. (optional) e2e test runner — only needed to run the Puppeteer specs
cd e2e && npm install && cd ..

# 3. Run the site locally
node lib/serve.js --port 5173
#   → http://localhost:5173/pages/landing.html
#   → http://localhost:5173/pages/twin-os/        (Twin OS PWA)
#   → http://localhost:5173/pages/cognitive-twin.html
```

> **Why Node and not `python3 -m http.server`?** macOS grants filesystem
> access per-binary. Under launchd, `node` may read `~/Documents` while
> `/usr/bin/python3` is denied (`Operation not permitted`), which makes a
> python-based server return 404 for every path. `lib/serve.js` is a
> zero-dependency static server so local and LaunchAgent runs use the
> same program.

### Self-update on launch

The repo ships with **auto-update on launch**, implemented in `lib/boot.js` and reachable by hand as `bin/auto-update.sh`:

- At every login, `lib/boot.js` fetches `origin/main`, **detects new commits**, and fast-forwards the repo only if there are any.
- After a clean pull it **reloads any running LaunchAgent whose code changed** (chart / songs / reel / MJ watchers, the static server, and the daily / hourly / social / Gumroad jobs) so new code goes live without a logout/login cycle.
- It **refuses to overwrite uncommitted local changes** and tolerates being offline (boot continues at the current HEAD). Every step is logged to `logs/boot-YYYYMMDD.log`.
- Manual run: `bin/auto-update.sh` (wraps `node lib/boot.js --update-only`).

### Login boot: start the twin and open it

`lib/boot.js` is the boot core. At login it: auto-updates → ensures the server LaunchAgent is loaded and running → waits for `http://127.0.0.1:5173/` → **opens the Twin OS in the default browser**. The Terminal tail and the Apple Notes status note are opt-in flags, so a login does not throw windows in your face.

```bash
npm run boot                        # boot now: update, start server, open Twin OS
npm run boot -- --no-open           # start only, no browser
npm run boot -- --terminal --notes  # also tail the server log + post a status note
npm run boot -- --update-only       # just fetch/fast-forward/reload agents
```

Two LaunchAgents carry it — `com.kaidjuric.digital-twin.boot` (RunAtLoad, GUI sessions only) and `com.kaidjuric.digital-twin.server` (KeepAlive):

```bash
# Verify the boot core agents are loaded
launchctl print gui/$(id -u)/com.kaidjuric.digital-twin.boot   2>/dev/null | grep -E "state|program"
launchctl print gui/$(id -u)/com.kaidjuric.digital-twin.server 2>/dev/null | grep -E "state|program"

# Force the boot core to run right now
launchctl kickstart -k gui/$(id -u)/com.kaidjuric.digital-twin.boot
#   → logs/boot-$(date +%Y%m%d).log shows auto-update, server-up and "twin os: opened"
```

> **Why is the boot core Node, not a shell script?** launchd's spawn context
> on Sequoia cannot `execve` **or even read** anything under
> `$HOME/Documents` — TCC grants filesystem access per binary, and
> `/bin/bash` has no grant for that tree. A bash boot script fails on every
> login with `/bin/bash: …: Operation not permitted` (exit 126) while
> `launchctl print` still looks healthy. Node has the grant, so the sequence
> lives in `lib/boot.js` and `~/Library/LaunchAgents/boot-launcher.sh` only
> resolves the binary and execs it — the same shape as every other launcher
> here.

The plist files themselves are per-machine artifacts (they hardcode `$HOME` paths), so on a fresh install recreate them from the workflow scripts in `bin/` — the schemas are documented in `docs/CHART-WATCHER.md`, `docs/SONGS-WATCHER.md`, `docs/MJ-WATCHER.md` and the `macos-launchd-automation` skill.

## Run the landing page

The page is a single self-contained HTML file. No build step.

```bash
# Option A: open directly
open pages/landing.html

# Option B: serve it (recommended — Puppeteer + mobile testing work better)
node lib/serve.js --port 5173
# then visit http://localhost:5173/pages/landing.html
```

To switch variants, either click the `v1 v2 v3` switcher in the hub
nav, or go directly:

- `?v=1` — **Control** (pragmatic tool pitch — "One screen. Everything
  that matters.")
- `?v=2` — **Persona** (emotional partner pitch — "A version of you.
  That never sleeps.")
- `?v=3` — **Architecture** (technical platform pitch — "Four layers.
  One philosophy.")

The hero, lede, features grid, and CTA wording all swap. The
architecture section, the running processes, the domain twins, the
integrations, and the footer stay the same — the *product* is
constant, the *pitch* is the A/B test.

## Run the Refael MP4 Maker

No setup — it's one static HTML file. Serve it or open it from disk:

```bash
# Option A: open directly (fully offline, file:// works)
open pages/refael-mp4-maker.html

# Option B: serve it with the rest of the pages
node lib/serve.js --port 5173
# then visit http://127.0.0.1:5173/pages/refael-mp4-maker.html
```

Drop an MP3, pick a track name (or hit 🎲 random), choose a render
mode + a resolution (HD · 1920×1080 default, or Regular · 1280×720
from the Resolution dropdown), and get an MP4 with a mood-keyword
auto-cover. Fast mode is WebCodecs (offline, zero network); FFmpeg.wasm
lazy-loads from unpkg on first use; Real-time uses MediaRecorder. Open
with `?selftest=1` for a built-in end-to-end render self-test.

Details and offline caveats: [`docs/REFAEL-MP4-MAKER.md`](docs/REFAEL-MP4-MAKER.md).

## Run the Loopable Video Segmenter

A Python package under `lib/loopable-video-segmenter/` with its own
uv-managed venv (CPython 3.12). **ffmpeg must be on PATH** (MoviePy
uses it for encode/decode — `brew install ffmpeg`).

```bash
# one-time setup: venv + resolved deps (commits uv.lock)
npm run lvs:setup

# self-check — imports + deps + ffmpeg presence, no model downloads
npm run lvs:check

# gradio UI on http://127.0.0.1:7861
npm run lvs:ui

# headless split — beat-aligned, mirror-loopable, ZIP out
npm run lvs:segment -- video.mp4 --segments 4
```

Details, CLI flags, exit codes and e2e: [`docs/LOOPABLE-VIDEO-SEGMENTER.md`](docs/LOOPABLE-VIDEO-SEGMENTER.md).

## Run the scene presets

23 reusable Midjourney scene presets for music videos and short visual
stories — a registry, not a wall of prompts. Each preset is a **scene**
(what is in the frame), a **frame** (where the camera stands) and a
**cut** (how the renderer turns the still into video).

```bash
# the registry
npm run mj:presets -- --list

# one preset's composed prompt, no rendering
npm run mj:presets -- --show neon-night-drive

# a prompt pack (writes to data/scene-presets/; --inbox puts it where
# the MJ watcher will actually render it)
npm run mj:presets -- --pack

# the renderer's argv for the cut
npm run mj:presets -- --cut-plan --ar-filter 16:9
```

The reference is [`docs/MJ-SCENE-PRESETS.md`](docs/MJ-SCENE-PRESETS.md);
the registry itself is `lib/mj-scene-presets.json` and is the source of
truth. Two rules the presets follow, both measured on this account: the
camera's **distance** is not written in the prompt (a clause naming an
object in the frame lands; one naming a distance does not), and no
preset carries a flag (the engine and the house style live in
`lib/mj-config.json`).

## Run the look presets

A second, separate registry — `lib/mj-look-presets.json` — for the
**artist's own thirty film stocks and media emulations**: Analog Noir 1970s
European Arthouse, VHS Glitch Noir, B&W 16mm Grunge, Italian Giallo, Neon
Noir, Dogme 95, Betacam Newsraw, CCTV Surveillance, Thermal/Infrared,
Technicolor Melodrama, and the rest, in the artist's order and wording.

This is the **LOOK** kind of preset — the *medium*, not a picture. It gets
its own registry because the input, the consumer and the output all differ
from the scene registry's.

```bash
# the registry
npm run look-presets:list

# one look's exact prompt, no rendering
npm run look-presets:show -- neon-noir-1980s

# the same look with the film stock dropped — safe to paste into a scene,
# because a prose naming a stock comes back with a film-strip border
npm run look-presets:show -- film-noir-1940s --no-stock

# the artist's own wording, unchanged
npm run look-presets:show -- film-noir-1940s --verbatim

# the generated pack and reference
npm run look-presets:pack
npm run look-presets:doc

# the cut plan — a cut is ONE aspect ratio, and the looks carry their
# native ones (21:9 anamorphic, 4:3 video, 1:1 instant)
npm run look-presets:cut -- --ar-filter=16:9

# the 30-up comparison sheet — one chosen cell per look, captioned
# with the look's name. Needs the cells on disk.
node tools/look-sheet.js <pack-dir> --out look-sheet.png
```

Four rules the looks follow, all measured on this account:

- **The stock is data, and the composer offers two projections.** Naming a
  film stock in a prose came back with a black film-strip border and stock
  lettering down one edge (4 of 7 shots). So `--show` names the stock for a
  look plate, and `--no-stock` drops it and carries the colour consequence
  instead — safe to paste into a scene. `--verbatim` gives the artist's own
  wording, unchanged.
- **Never say the same thing twice.** The anchor subject is pasted into
  every prompt, so appending its clauses blindly made most prompts say
  "a wooden chair in the middle of the floor" *twice* — and the first
  eight submissions came back 5 refused / 2 accepted, with the refusals
  being exactly the duplicated ones. A clause is now appended only when
  the opening does not already name its subject.
- **Served cells are the authority, not the feed.** Midjourney publishes a
  feed card when a job is *queued*, not when it renders, so a feed miss is
  not proof of failure — and the submitter was throwing away frames that
  had already rendered. It now asks the CDN directly before declaring a
  softban.
- **No look carries a flag.** The engine and the house style live in
  `lib/mj-config.json`; the reference flags are refused on this account.

The registry is the source of truth — the pack and the doc regenerate
byte-identically from it, and the cut recipes are asserted against the
renderer's own effect table (`lib/render/plan.mjs`), because an invented
effect name is a crash at render time rather than a warning.

The rendered set, the per-look cell picks and the measurement behind them
are in `docs/MJ-LOOK-PRESETS.md`.

## Run the mutator

Take **one** Midjourney job and evolve it into a set of frames by moving
it along creative axes — the camera, the scale, the light, the build
state, the drafting overlay, the rendering material, the paper it sits
on.

```bash
# read a source job and print the seven frames it becomes (no generations)
node lib/mj-mutator.js --source <jobId> --count 7 --dry-run

# write them as a prompt pack and submit it
node lib/mj-mutator.js --source <jobId> --count 7 \
    --pack assets/mural-prompts/<name>.md --submit
```

The source is the job id in the job URL:

```
https://www.midjourney.com/jobs/fc11cf6f-7edf-4c5d-afbc-cfa3284f2894?index=0
```

The algorithm, in four steps: **read** the source job's own recorded
command (the only trustworthy record of what it ran with), **segment** its
prose into clauses and tag each with the creative families it belongs
to, **apply one axis** — a `rewrite` axis removes the clauses it owns and
substitutes its mutation, an `inject` axis joins its mutation without
touching anything — and **move the mutation to the front**, so the
acceptance matcher can tell the frames apart.

Everything an axis does not own is the source's DNA and survives verbatim.
So a frame differs from the source in exactly **one** dimension, and any
difference between two frames is that axis's doing.

The registry is `lib/mj-mutator.json` — data, not code, so adding an
axis is a JSON edit. The reference is `docs/MJ-MUTATOR.md`; the algorithm
is pinned by `npm run test:mj-mutator` (53 assertions), including the
rule that keeps the registry honest: **a rewrite must restate what it
removes**, because a clause can carry several families at once.

## Run the Watched Man storyboard

A twelve-frame storyboard registry — `lib/watched-man.json` — built
from the artist's own storyboard for a music video, carrying the
artist's **own style reference** as a `--sref`.

```bash
# the registry
npm run watched-man:list

# one frame's exact composed prompt
npm run watched-man:frame -- 7

# the generated pack and reference
npm run watched-man:pack

# the exact command Midjourney would receive — one --ar, last, no
# duplicated flags
npm run watched-man:show
```

**"Set as style prompt" is a `--sref` URL, and the answer was already
in the account.** Measured: there is *no* server route for a style
reference (thirteen candidates 404 while the control answered), every
`--sref` this account uses is an `s.mj.run` link, and the artist's job
already carried `--sref https://s.mj.run/cATLXOMsR-o`. The studio's
per-image button labelled `Style Reference (--sref)` renders that
reference as its thumbnail — so the control COPIES it rather than
minting one. The whole measurement is in
[`docs/MJ-STYLE-REFERENCE.md`](docs/MJ-STYLE-REFERENCE.md).

Two rules the registry follows, both measured:

- **No `--profile` is pinned.** The source job carries
  `--profile ub2pnlv`, but that code rides on only six of two hundred
  feed jobs — it is a deliberate grade on that one job, not the
  account's default. Pinning a default pins an accident.
- **No camera distance and no camera orientation.** Both are measured
  to be ignored; the camera clause names the camera's *place* and the
  objects that must be in the picture.

## Run the Felt Bunny story

A two-frame story registry — `lib/felt-bunny.json` — built from the
artist's own Midjourney job (`aeebaf75`, index 2): a chibi
needle-felted wool rabbit on a pale studio floor. The source cell is
the **character anchor**, carried as `--edit`, because this account
refuses `--cref` (measured — the flag itself is refused, not the
pairing).

```bash
# the registry
npm run felt-bunny:list

# one frame's exact composed prompt
npm run felt-bunny:frame -- 2

# the generated pack and reference
npm run felt-bunny:pack
npm run felt-bunny:doc

# render both frames (see below for why the defaults are emptied)
node lib/mj-web.js --prompt-file assets/mural-prompts/felt-bunny.md \
    --all-prompts --defaults '' --output mj-output/felt-bunny
```

The story is two beats: the bunny **alone** with nothing in its paws,
and then the **paper boat** in its paws with the light warmed. Both
frames come back as `v8-2_edit_diffusion` jobs at 2:3, four cells each;
the cell in each release is chosen by eye and recorded in the
registry.

`--defaults ''` is empty on purpose. The config's master suffix ends
with `--edit https://s.mj.run/3Hv2HR2n3Zs` — the artist's own identity
anchor — and Midjourney honours the **last** of a duplicated flag, so
without the override the master's anchor replaces the story's. The
`--edit` slot is now resolved exactly once, like `--ar` and `--s`.

The release lives in `assets/releases/felt-bunny/` — the two frames as
JPG at native 896×1344, the contact sheet and the manifest. The MP4 is
gitignored and built on demand:

```bash
node bin/images-to-mp4.mjs assets/releases/felt-bunny/frames/01.jpg \
    assets/releases/felt-bunny/frames/02.jpg \
    --out assets/releases/felt-bunny/felt-bunny-cut.mp4 \
    --mode cut --size 896x1344 --each 3
```

Two shots, three seconds each, one hard cut. The reference is
[`docs/FELT-BUNNY.md`](docs/FELT-BUNNY.md).

## Cut the subject out of a picture

The twin had recognition (CLIP) and no extraction. `lib/subject/` is the
extraction half: a saliency matte, a transparent PNG, and — when you name
the object — a CLIP check that what came out is the thing you asked for.

```bash
# the setup (uv project; the weights are 176 MB more, into the project)
uv sync --project lib/subject

# cut the subject out
npm run subject:extract -- frame.jpg --out bunny.png

# name it, and see whether the cut-out is the thing you named
npm run subject:extract -- frame.jpg --out bunny.png \
    --prompt "a needle-felted wool rabbit toy" \
    --contrast "an empty plain studio backdrop"
```

Three things worth knowing:

- **The order is extract → measure → recognize.** The CLIP score is
  computed on the **extracted subject**, not on the whole picture, so it
  is about the thing that was actually cut out.
- **CLIP ranks; it does not measure.** The report is a ranking and a
  margin over the runner-up, never a verdict.
- **Every run writes a sidecar** with the engine, the box, the coverage
  and the scores — the measurements are the evidence.

The bunny cut out of the Felt Bunny release frames is in
`assets/releases/felt-bunny/subject/`. The reference is
[`docs/SUBJECT-EXTRACT.md`](docs/SUBJECT-EXTRACT.md).

## Engrave a media file and read a text aloud

One command turns a media file into an engraved music PDF — and, if you
pass a text, a spoken MP3 beside it. The "talking score":

```bash
npm run engrave -- media.mp4 --text "Here is the melody, read aloud." \
  --out ./out --title "Talking Fixture" --voice Samantha

npm run engrave -- media.mp4 --out ./out      # the score alone
npm run test:engrave                          # 229 checks
```

`lib/engrave/engrave.py` decodes the media with ffmpeg, finds the melody
by autocorrelation, measures the tempo (median inter-onset, refined by a
least-squares fit of the sixteenth grid), writes MusicXML with **exact**
4/4 measures (notes crossing a barline are tied), and engraves it to PDF
with MuseScore (`mscore`). `say` speaks the text to AIFF, ffmpeg encodes
it to MP3 (libmp3lame), and ffprobe/volumedetect verify the result before
it is called done. `manifest.json` records the measurements with
basenames only — no absolute paths.

Two measured details worth knowing: `say -v <unknown>` exits **0** and
says the line in the default voice, so the module validates the voice
against `say -v '?'` first; and `say -v '?'` is not column-aligned (long
names get one space, one region is `ar_001`), so the parser allows both.

The reference is [`docs/ENGRAVE.md`](docs/ENGRAVE.md).

## Run the Suno mutator

Send a Suno link, get custom variants of the song behind it — the same
audio, a different style applied to each.

```bash
# the plan (nothing submitted)
npm run suno:mutate -- --url https://suno.com/song/<uuid>

# save each variant as a custom style in the account
npm run suno:mutate -- --url https://suno.com/song/<uuid> --save-styles --apply

# generate a cover of the source for each variant
npm run suno:mutate -- --url https://suno.com/s/<slug> --generate --apply
```

It accepts a song page, a share link, a short `/s/<slug>` link (resolved
over the network), a hook, a workspace, or a bare clip id. The source
song's own style descriptor is always preserved — the mutation gives way
when the two together exceed Suno's 1000-character tag limit.

By default it mutates the clip the song was MADE FROM, not the one the
link points at. `--no-follow` mutates the linked clip instead — which
carries its own lyrics and its own tags.

Needs a cookie jar at `~/.suno-cookies.txt` (outside the repo). The
session is short-lived, so refresh it with:

```bash
npm run suno:login
```

It opens the browser, waits while you sign in, exports the session back
to the jar, and verifies it against the live API.

The reference is [`docs/SUNO-MUTATOR.md`](docs/SUNO-MUTATOR.md).

## Run the meter prompts

Five Suno prompts in rare meters — 7/8, 5/4, 13/8, 11/8 and a shifting
4/4↔7/8 — each carrying a style box and a lyrics field.

```bash
# the plan (nothing submitted)
npm run suno:meters -- --workspace <wid> --source <clipId>

# submit four rolls of each
npm run suno:meters -- --workspace <wid> --source <clipId> --apply

# print the prompts
npm run suno:meters:list
```

They are made as **covers**, not plain generations: MEASURED on this
account, a plain generation is refused (the balance does not move and
the clip's audio points at `/api/forbidden`), while a cover renders and
costs nothing. On a cover the style box replaces the source's
descriptor — the opposite of the mutator's rule, and deliberately so.

The reference is
[`docs/SUNO-METER-PROMPTS.md`](docs/SUNO-METER-PROMPTS.md).

## Run the KAI sound DNA

The Nordic Modern Jazz Big Band — the house's signature style. A large
ensemble playing with the intimacy of a small jazz group: restrained
brass, spacious harmonies, asymmetric phrasing, acoustic intimacy.

```bash
# the plan (nothing submitted)
npm run suno:kai -- --workspace <wid> --source <clipId>

# with the house's own variation as a second roll
npm run suno:kai -- --workspace <wid> --source <clipId> --with-variation --apply

# print it
npm run suno:kai:list
```

Three fields, because the style (856 chars) and the exclusions (211)
are 1069 together — over the server's 1000-character tag limit — so they
go in separate fields, and the arrangement goes in the lyrics field as
section tags with the clock times.

The reference is
[`docs/SUNO-KAI-SOUND-DNA.md`](docs/SUNO-KAI-SOUND-DNA.md).

## Humanize a style — raw, unpolished, imperfect

Suno's default sound is polished. The humanize layer is the suffix
that says what the track is **not**: not quantised, not mastered, not
clean.

```bash
# print a suffix
npm run suno:humanize -- raw
npm run suno:humanize -- unplugged

# humanize the KAI sound DNA in a workspace
npm run suno:kai -- --workspace <wid> --source <clipId> --humanize raw --apply
```

Four suffixes — `raw`, `unplugged`, `one-take`, `tape` — built from the
account's own measured vocabulary (close-mic spit, valve clicks,
unquantized timing drift), not from adjectives. The suffix composes
after the descriptor; the exclusions go in their own field.

The reference is [`docs/SUNO-HUMANIZE.md`](docs/SUNO-HUMANIZE.md).

### Post-submit: humanize a track that is already rendered

```bash
# one clip
npm run suno:humanize:post -- --clip <clipId> --suffix raw

# the newest clips in a workspace
npm run suno:humanize:post -- --workspace <wid> --latest 10 --apply
```

It re-covers the submitted clip with **its own style** — the paraphrase
Suno came back with, not the text that was sent — plus the humanize
layer. The arrangement travels with it.



## Run the Temple of Control

Pure client-side — no server, no Python, no build step. Two files:
`lib/meditate-temperature.js` (the visual) and `lib/midi-automap.js`
(hardware knobs). Open the page:

```bash
node lib/serve.js --port 5173
# → http://127.0.0.1:5173/pages/temple-of-control.html
```

Three temperature sliders drive a meditation visual — **heat** (colour
temperature), **breath** (motion temperature), **glow** (light
temperature). Drop a `.mid` on it and the score becomes the meditation:
note-ons ripple out, velocity drives their weight, pitch class shifts
their hue, the tempo map sets the breath rate.

To put it on any page:

```html
<script src="/lib/meditate-temperature.js"></script>
<meditate-temperature heat="0.38" breath="0.5" glow="0.58"></meditate-temperature>
```

Hardware (Maschine Mikro profiled, generic fallback) on top of it via
`lib/midi-automap.js` — three automap modes cycle from the controller's
mode button. Reference: [`docs/COMPONENT-CATALOGUE.md`](docs/COMPONENT-CATALOGUE.md).

## Run the Floating Toolset

A draggable panel with **today**, **now playing**, **code** and
**patterns** — the one-glance version of what the twin is doing. Pure
client-side, one file, no build step:

```bash
node lib/serve.js --port 5173
# → http://127.0.0.1:5173/pages/floating-toolset.html
```

To park it in the corner of any page:

```html
<script src="/lib/floating-toolset.js"></script>
<floating-toolset src="/data/twin/toolset.json"></floating-toolset>
```

The chrome bar is the drag handle, the three window lights are
functional (close / collapse / widen), and the position is remembered.
It renders in a shadow root, so it cannot fight the host page's CSS, and
it picks up the skin tokens for free. Reference:
[`docs/FLOATING-TOOLSET.md`](docs/FLOATING-TOOLSET.md).


## Run the social worker

The twin's social worker: it discovers the catalogue (`assets/marketplace/`)
and the produced reels (`reel-inbox/processed/`), tags them, writes the
per-platform copy, prices them and stages a `POST.md` the poster can
publish. Deterministic — no model call, so the same asset always yields
the same post.

```bash
npm run social:once     # one pass, then exit
npm run social:worker   # poll forever (this is what the LaunchAgent runs)
npm run social:dry      # compute and print, write nothing
npm run test:social     # the unit suite
```

It also runs as a launchd service:

```bash
launchctl print gui/$UID/com.kaidjuric.digital-twin.social-worker
pgrep -fl social-engine.js
tail -f logs/social-worker.out.log
```

**Nothing is published by default.** `posting.autoPublish` is `false`
and each item has to say `publish: true`; `posting.dryRunPoster: true`
runs the whole path — worker → `lib/ig-poster.js --dry-run` — without
reaching Instagram. The price plan (`data/social/pricing.json`) is
applied by `lib/gumroad.js` (`npm run gumroad:sync`): products are
created, updated and verified on the storefront, and past Gumroad's
ten-new-products-a-day ceiling the sync duplicates an existing product
and rewrites the copy instead of waiting.

Reference: [`docs/SOCIAL-ENGINE.md`](docs/SOCIAL-ENGINE.md),
[`docs/GUMROAD.md`](docs/GUMROAD.md).

## Run the daily content

The marketplace is not a hand-made shelf any more. Once a day the twin
picks a collection from a tracked library, renders its plates on
Midjourney, and publishes them to the marketplace's *Daily Frames*
section — caption, alt text and provenance included.

```bash
npm run daily:content      # today's collection: render, publish, push
npm run daily:content:dry  # the plan only — no browser, no generations
npm run daily:reels        # turn the newest day's plates into vertical reels
npm run test:daily-content # the pure logic: selection, prompts, index, guard
npm run test:daily-reels   # the hand-off: names, the band, a real ffmpeg build
```

It needs a logged-in Midjourney session in Chrome (it types into
`midjourney.com` through a real browser — the CDN answers curl and
headless clients with 403), and it runs as a launchd service at 00:20
local, inside Midjourney's fast hours:

```bash
launchctl print gui/$UID/com.kaidjuric.digital-twin.daily-content
tail -f logs/daily-content.out.log
```

Three generations a day. The catalogue lives at
`assets/marketplace/daily/index.json`; the page reads it and says
plainly when there is nothing yet.

Each published plate is also handed to the reel pipeline: it becomes a
1080×1920 vertical video with a tagged audio track, the reel-watcher
picks it up and writes the POST sheet, and the social engine packages it
as a product — staged, never posted on its own.

Reference: [`docs/DAILY-CONTENT.md`](docs/DAILY-CONTENT.md).

### Run the hourly burst

The same run, on a schedule. Eleven slots, one per hour — each slot
renders a *different* collection and publishes it under its own key
(`2026-10-24T14`), so the hour is the bundle's name rather than the
date. The state file makes the burst resumable: a slot that failed is
recorded, never silently retried, and a slot left `running` is taken
over after 90 minutes.

```bash
npm run marketplace:hourly:plan   # the schedule — no browser, no generations
npm run marketplace:hourly        # one slot now
npm run marketplace:hourly:burst  # eleven slots, one an hour
npm run test:marketplace-hourly   # the schedule, the state, the slot command
```

It runs as a launchd service (one short invocation per hour, so a
reboot does not lose the burst):

```bash
launchctl print gui/$UID/com.kaidjuric.digital-twin.marketplace-hourly
```

Eleven slots cost **33 generations** — three per collection, the same
as the daily run. The burst uses its own browser port and profile, so it
never collides with the daily agent or the MJ watcher.

## Post to X (Twitter)

The twin can post to X on your behalf. It needs your logged-in X
session, captured out of Chrome into a cookie jar that lives **outside**
the repo:

```bash
npm run x:capture    # read Chrome's cookie DB → ~/.x-cookies.txt (mode 0600)
npm run x:check      # validate the jar: is there a live session?
npm run x:post -- --text "hello world"
npm run x:post -- data/social/neon-pulse-cover --dry-run   # stops before the browser
```

X's API rejects this session with a 401 even when the cookie is
perfectly valid, so the poster drives the **web composer in a headed
browser** — the same shape as the Instagram poster. The session check
is therefore a page check (composer present, login wall down), not an
API call.

The 280-character limit is enforced by **weighted** counting, and the
weights were measured against X's own composer counter, not taken from
documentation: a URL counts as 23 however long it is, CJK and emoji
count as 2. The body of the caption always wins; the hashtags fill
what is left in tier order, and every tag that got cut is reported by
name.

**Nothing is published by default.** `posting.twitter.enabled` is
`false`, so X is never posted to even when an item opts in — arming it
is a deliberate edit, and it needs a valid cookie. The per-item opt-in
(`publish: true`) still applies on top of that.

Reference: [`docs/X-COOKIES.md`](docs/X-COOKIES.md).

## Run the Persona Social Pack

Point it at a page that describes creative personas and it gives every
persona on that page three hashtag tiers, YouTube metadata and four
social posts. Pure client-side — the browser calls Gemini directly, so
there is no server and no key in the repo:

```bash
node lib/serve.js --port 5173
# → http://127.0.0.1:5173/pages/persona-social-pack.html
```

Paste a Gemini API key into the page and hit **Generate pack**. The key
is kept in `sessionStorage` — it is gone when the tab closes, and it is
never written to the repo, to `localStorage`, or to any file. The model
defaults to `gemini-2.5-pro` and is overridable in the page.

Per persona you get **POST.md** (the file `lib/ig-poster.js` reads to
post a reel) and **metadata JSON** (title, description, tags and the
`--tags "a,b,c"` string `lib/youtube-poster.js` wants), plus a
pack-level **copy all hashtags** and a single JSON file for the whole
pack. The unit suite is offline — it stubs the Gemini endpoint:

```bash
npm run test:persona-social-pack   # unit suite, no network, no key
npm run e2e:persona-social-pack    # Puppeteer, Gemini intercepted
```

Reference: [`docs/PERSONA-SOCIAL-PACK.md`](docs/PERSONA-SOCIAL-PACK.md).

## Run the Suno style variants

Ten **style variants** of one song — the same source audio covered with
a different style directive and a different Audio Influence value. The
protocols live in `pages/suno-prompts.html`; the scripts read them from
there rather than keeping a second copy.

```bash
# inspect a song's settings (the reference clip's task, model, duration, tags)
npm run suno:web -- clip --id <clip_id>

# build the 10 variants and save them as Suno styles
npm run suno:styles -- --song <clip_id> --apply

# generate one song per variant
npm run suno:run -- --song <clip_id> --apply --pace 9000
```

Driven through a real browser (the studio API demands the Bearer token
the Suno SPA attaches, and generation is gated behind a Cloudflare
Turnstile that does not solve in headless Chrome). The cookie jar lives
**outside the repo** at `~/.suno-cookies.txt`.

Every run is recorded in `data/suno/style-variants.json` — titles,
protocols, influence values, clip ids. A re-run skips what is already
`ok`, so it only submits what is missing. Reference:
[`docs/SUNO-STYLES.md`](docs/SUNO-STYLES.md).

## Fetch a Suno clip as playable audio

Suno's media objects are **encrypted at rest** — the CloudFront URL
returns ciphertext, so nothing decodes it as fetched. The key material
comes from Suno's Mango rights service, per request.

```bash
# fetch + decrypt a finished clip to data/suno/clips/<clipId>.m4a
npm run suno:fetch -- --clip <clip_id>

# wait for the audio to appear (seconds), then fetch
npm run suno:fetch -- --clip <clip_id> --wait 600

# a fresh browser profile, if the default one is locked
npm run suno:fetch -- --clip <clip_id> --port 9460 --user-data-dir /tmp/suno-fetch-profile
```

`lib/suno-mango.js` does the handshake (Mango rights → SHA-256 of the
`glt` → AES-GCM unwrap of the CTR key and IV → AES-CTR decrypt) and
checks the `ftyp` brand before the bytes are written, so a wrong key
fails loudly instead of writing a plausible-looking broken file. The
browser must be **headed** — Turnstile does not solve headless. The
cookie jar lives outside the repo at `~/.suno-cookies.txt`.

Reference: [`docs/SUNO-FETCH.md`](docs/SUNO-FETCH.md).

## Generate with Treblo

Treblo turns a song idea into a finished track. The API key lives
outside the repo at `~/.treblo-api-key`; mint one at
`treblo.com/developers/account` → **API Keys**.

```bash
# print the request and the credit balance — spends nothing
npm run treblo:credits

# one generation, downloaded and probed
npm run treblo:run -- --prompt "a slow modal jazz trio, brushed drums" \
  --out data/treblo/run --format mp3 --bitrate 256

# a VOICE-ONLY track: the voice-vs-music dial is balance_strength
npm run treblo:run -- --prompt "Voice-only audiobook, sage male voice, deep and unhurried, voice alone, no music" \
  --balance 0.95 --format mp3 --bitrate 256 --out data/treblo/voice-only
```

`balance_strength` is the field that makes a spoken track: the default
0.7 still writes and arranges music, and at 0.95 the voice dominates and
the arrangement drops away. Every generation costs 100 credits, and the
song URLs expire — so the audio is downloaded before the run is called
done.

Two voice-only audiobook tracks are already rendered (Stages 3 and 8 of
a hermetic initiation sequence) under `data/treblo/voice-only/`, each
verified as continuous speech by pitch and voiced-frame density rather
than by eye. The audio masters are gitignored; the recipe and the
measured parameters are in [`docs/TREBLO.md`](docs/TREBLO.md).

## Run the SWR harness

Three agents — **Ops** (orchestrator), **Twin** (voice and focus) and
**Check** (verifier) — running as live processes that coordinate through
one-file-per-message inboxes and share a task board.

```bash
cd ~/Documents/digital_twin

# the repo the check agent verifies against
export SWR_REPO="$HOME/Documents/sainted-word-records"

bash lib/agent-hub/agent-hub.sh start     # 4 background processes
bash lib/agent-hub/agent-cli.sh ops add "Write the liner notes in agents/TASKS.md"
bash lib/agent-hub/agent-cli.sh status
bash lib/agent-hub/agent-hub.sh stop
```

The round trip is real: ops puts the task on the board, the twin plans
it (`proceed` above 0.85, `escalate` below), the check agent verifies a
file or a claim **with evidence**, and a PASS moves the task to Done.
A task the twin cannot place is escalated to the human rather than
pushed through, and a check never reports a PASS it cannot evidence.

`SWR_HUB_ROOT` points a whole instance at a different directory, so a
second harness runs beside the first without touching its pids, logs,
inboxes, board or memory. Node is the only requirement — no `claude`
CLI, no provider key, no network.

Reference: [`docs/SWR-HARNESS.md`](docs/SWR-HARNESS.md).

## Re-skin the family

Every page in the family is themed from one stylesheet. To see it
work, open any page with `?skin=studio`:

```bash
node lib/serve.js --port 5173
# → http://localhost:5173/pages/landing.html?skin=studio
```

The choice sticks (`localStorage['dt-skin']`); `?skin=` beats it. An
unknown skin falls back to the default **without** requesting it, so a
typo never turns into a 404 in the console.

To add a skin, write a stylesheet that defines the contract's tokens in
both scopes and drop it in `assets/skins/`:

```bash
# 1. what a skin must define
node lib/skin-tokens.js assets/skins/house.css assets/skins/studio.css

# 2. every page against every skin (the permanent guard)
node lib/skin-lint.js

# 3. the browser contract
npm run e2e:skin
```

`lib/skin-lint.js` fails the build when a page defines a contract
token of its own (which would fight the skin), when a page consumes a
token without loading a skin, or when the runtime's skin list and the
`assets/skins/` directory disagree. The eight pages that keep their own
palettes are named in the lint, with a reason each — growing that list
means re-arguing the claim.

The rules in short: **themed** tokens (colour) are declared in *both*
the light and the dark scope; **static** tokens (type, space, radius,
shadow, motion) are declared once in the base scope and are never
repeated in the dark scope — a static token may *reference* a themed
one and then resolves per theme, which is how one shadow rule serves a
cream ground and a near-black one; **local** tokens belong to a page
and a skin must never define them. Full rationale:
[`DESIGN.md`](DESIGN.md).

## Run the e2e test

```bash
cd e2e
npm install
node landing.spec.mjs
```

The landing test:
1. Spawns a local static file server on port 5173.
2. Loads the landing page in headless Chrome.
3. Switches through all three variants and screenshots each.
4. Asserts the variant switcher round-trips (`?v=1` → `?v=2` → `?v=3`
   → `?v=1`).
5. Asserts 0 console errors on each variant.
6. Saves screenshots to `e2e/artifacts/`.

The tool-page tests (refael, how-to, marketplace, LVS, temple,
skin, mj-sheets) run against a repo-root server on port 5180 — the same
root the deploy serves, so a `../assets/` or `../lib/` reference that works
on the deploy also works locally:

```bash
node lib/serve.js --port 5180 &
npm run e2e:refael
npm run e2e:howto
npm run e2e:lvs
npm run e2e:temple
npm run e2e:skin
npm run e2e:tools-instagram
npm run e2e:mj-sheets
npm run e2e:mj-console
```

> **Why the same root locally and on the deploy?** A local harness
> that serves a *different* tree than production is a harness that
> cannot catch a broken path. The repo-root convention is the rule
> every spec now follows.

`npm run test:all` covers the watcher unit tests (chart / songs / reel
/ MJ), the skin contract + lint, the prompt lint, the agent loop, and
the python suites.

`npm run test:unit` is what CI runs on ubuntu-latest
(`.github/workflows/unit-test.yml`): `test:all` minus the seven suites
that need the Mac. The exemptions and their reasons live in
`NON_PORTABLE` in `lib/test-chain.test.js`, and that suite fails if the
two lists drift apart — a new suite cannot join `test:all` without
either running in CI or being written down.

> **Root-level pages are redirect stubs.** The 19 root-level `*.html`
> files that used to mirror `pages/` (hand-synced, and two months stale
> on the live GitHub Pages site) are now 0-second meta-refresh stubs to
> `pages/<same name>.html` — the shape the root `index.html` had for
> the landing. `npm run test:root-pages` guards it.

> **Prompt lint.** `npm run prompt:check` fails if any prompt pack
> names the subject's race or ethnicity. These prompts exist so a
> reference photo can be attached and the model returns what the photo
> shows — a prompt that says "a Black man" overrides the photo. See
> `assets/mural-prompts/PROMPT-EXPANSION-FORMAT.md` § "The subject's
> identity".

## Architecture (sprint 0 + planned)

```
digital_twin/
├── pages/
│   ├── landing.html          # the public landing page
│   ├── cognitive-twin.html   # the 4-layer architecture narrative
│   ├── refael-mp4-maker.html  # offline MP3→MP4 maker (single-file app)
│   ├── loopable-video-segmenter.html # tool page for the LVS port
│   ├── agent-dashboard.html   # agent-loop live view (regenerated by the loop)
│   ├── how-to.html            # operator's manual for the whole repo
│   ├── mj-sheets.html         # the Midjourney comparison sheet (12-up)
│   ├── mj-console.html        # the Midjourney console (compose + save + export)
│   └── twin-os/              # the Twin OS PWA shell (Today / Songs / Twin)
├── lib/                      # pure-Node tooling + browser components
│   ├── boot.js               # login boot core: update → server → open Twin OS
│   ├── serve.js              # zero-dep static server (also the LaunchAgent program)
│   ├── skin-contract.js      # the token contract (source of truth)
│   ├── skin-tokens.js        # skin validator
│   ├── skin-lint.js          # the permanent per-page guard
│   ├── prompt-lint.js        # no prompt may name the subject's race
│   ├── skin.js               # the browser runtime (?skin=)
│   ├── theme.js              # the shared no-flash theme bootstrap
│   ├── songs-indexer.js      # walks audio roots → data/songs/catalog.json
│   ├── jazz-solos-indexer.js # reads the WJazzD manifest → catalog-jazz-solos.json
│   ├── chart-export.js       # MusicXML → per-part PDFs / muted parts / MP3
│   ├── midi-export.js        # MusicXML → multi-track MIDI
│   ├── *-watcher.js          # chart / songs / reel / mj inbox watchers
│   ├── mj-prompt-generator.js# lyrics/idea → 5-10 Midjourney prompts
│   ├── mj-feed.js            # the Midjourney feed gate (attribution ground truth)
│   ├── mj-feed-reconcile.js  # re-derive every slot's task id from the live feed
│   ├── mj-contact-sheet.js   # a rendered pack → a captioned comparison sheet
│   ├── lvs-bench.js          # the mirror bench: the scope + the /api/render/clip client
│   ├── loopable-video-segmenter/ # Python package (uv-managed venv)
│   └── agent-hub/            # the SWR harness: ops / twin / check, live
├── data/                     # generated catalogs (gitignored)
│   └── songs/
│       ├── catalog.json              # audio, from `npm run index-songs`
│       └── catalog-jazz-solos.json   # MIDI corpus, from `npm run index-jazz-solos`
├── e2e/                      # Puppeteer specs (landing, twin-os, ct-*, refael, how-to, lvs, watchers)
├── agents/                   # twin agent definitions
├── docs/                     # design + engraving, watcher, export, and tool references
│   ├── DESIGN-RATIONALE.md
│   ├── COMPONENT-CATALOGUE.md
│   ├── ARCHITECTURE.md
│   ├── LOOPABLE-VIDEO-SEGMENTER.md
│   ├── MJ-CONTACT-SHEET.md
│   ├── REFAEL-MP4-MAKER.md
│   └── SWR-HARNESS.md
├── assets/                   # brand assets, mural prompts
│   ├── skins/                # the skins: house.css (kai-systems) + studio.css (Suno)
│   ├── mural-prompts/        # MJ prompt packs (one top-level bullet per prompt)
│   └── mj-sheets/            # rendered comparison sheets + tiles + manifests
├── bin/                      # shell wrappers for the LaunchAgents
├── DESIGN.md                 # the skin contract, in prose
└── README.md                 # this file
```

### The Song indexers

Two independent catalogs feed the Songs panel:

| Catalog | Built by | Source | Content |
|---------|----------|--------|---------|
| `catalog.json` | `npm run index-songs` | `lib/sources.config.json` roots | your own audio (mp3 / wav / aiff), ID3 + RIFF metadata |
| `catalog-jazz-solos.json` | `npm run index-jazz-solos` | `~/Documents/jazz solos/manifest.csv` | the [Weimar Jazz Database](https://jazzomat.hfm-weimar.de/dbformat/dbcontent.html) solo archive — 456 transcribed solos with MIDI + engraved PDF |

Both are generated artifacts and are `.gitignore`d. The `catalog-jazz-solos.json`
indexer also cross-checks every manifest row against the files actually on disk,
so a stale manifest surfaces as a reported discrepancy rather than a broken row.

### MusicXML → PDF

```bash
npm run musicxml-pdf -- score.musicxml                 # one file → ./pdf-out/score.pdf
npm run musicxml-pdf -- ./scores --out ./pdf           # a directory, walked recursively
npm run musicxml-pdf -- ./scores --out ./pdf --jobs 4  # parallel
npm run musicxml-pdf -- ./scores --out ./pdf --dry-run # list without rendering
```

Handles plain `.musicxml` / `.xml` and compressed `.mxl` (the ZIP container
MuseScore and most engravers ship). Requires `mscore` on PATH
(`brew install --cask musescore`).

This is the single-purpose path — one PDF per score. The full chart pipeline
(`npm run export-all`) additionally splits parts, builds muted backing
variants, writes a manifest, and exports MIDI + MP3.

Two behaviours worth knowing:

- **It reads the file, not the exit code.** MuseScore's Qt shutdown routinely
  exits 134 (SIGABRT) *after* writing a complete PDF, so success is judged by
  the output file existing and being non-empty.
- **Malformed input is rejected before MuseScore is invoked.** MuseScore does
  not fail on truncated or crossed-tag MusicXML — it hangs. A tag-stack check
  (`lib/xml-guard.js`) turns a multi-minute stall into an instant, named error.
  Compressed `.mxl` files skip that check (they're ZIPs) and rely on a
  `--timeout` instead.

### Images → MP4

```bash
npm run images:mp4 -- assets/marketplace/system-error              # ken burns, 16:9
npm run images:mp4 -- assets/marketplace/covers --size 1:1 --mode crossfade
npm run images:mp4 -- assets/flux2/two-am-infrastructure-30 --total 30
npm run images:mp4 -- <dir> --mode cut --each 0.12 --loop          # flicker loop
```

A directory (or set of files) of stills becomes one H.264 clip. `--mode` is
`kenburns` / `crossfade` / `cut`; `--loop` ping-pongs the set so the clip
repeats without a seam; `--audio` muxes a track. Dimensions come from a preset
(`16:9`, `9:16`, `1:1`, `4:5`, `4:3`, `21:9`) or `WxH`, floored to even.

It is a **third caller of the one render plan** — `lib/render/plan.mjs` builds
the filter graph, `lib/render/server.mjs` runs ffmpeg, and this CLI decides
which files form the set. The browser page and the metered API call the same
plan, so there is no second graph to keep in sync.

Output is `yuv420p`, limited range, bt709-tagged and `+faststart`; renders land
in `data/mp4/` (gitignored — the sets are tracked, the motion is rebuilt).
See [`docs/IMAGES-TO-MP4.md`](docs/IMAGES-TO-MP4.md) and, for the wider
toolchain, [`docs/MEDIA-TOOLCHAIN.md`](docs/MEDIA-TOOLCHAIN.md).

### MJ contact sheet

```bash
node lib/mj-contact-sheet.js --pack red_coat_underpass_12 \
  --out assets/mj-sheets/red-coat-underpass-12/contact-sheet.png \
  --tiles assets/mj-sheets/red-coat-underpass-12/tiles \
  --manifest assets/mj-sheets/red-coat-underpass-12/sheet-manifest.json \
  --title "Red Coat Underpass"
```

Turns a rendered pack into a comparison sheet: one tile per prompt, in a
grid, each captioned with the clause that produced it. `--slots "2=1,5=3"`
picks a specific cell of a prompt's 4-up grid per variant, because
Midjourney's four cells are four different takes on the brief, not four
copies of one framing.

Two things are worth knowing before trusting a sheet:

- **Attribution comes from the feed, not the page.** The imagine feed is a
  shared timeline — the account owner's own concurrent jobs sit in it. A
  matcher that reads a card's text and looks for the prompt inside it
  attributed 6 of 12 tiles to the wrong job. Task ids are re-derived from
  the feed's own command string (`lib/mj-feed.js`), and only plain `16:9`
  `v8.2` jobs are accepted.
- **A successful job is not evidence that the angle landed.** Midjourney
  quietly ignored the overhead-crane and dutch-tilt instructions on the
  first pass. Both were reworded, re-rendered, and re-checked against the
  image before acceptance.

The shipped example is `assets/mj-sheets/red-coat-underpass-12/`
(sheet + 12 tiles + a provenance manifest) and the page that presents it
is `pages/mj-sheets.html`. Full reference:
[`docs/MJ-CONTACT-SHEET.md`](docs/MJ-CONTACT-SHEET.md).

## Design system

Intentionally matches the [kai-systems](https://kajica2.github.io/kai-systems/)
house style. Same color tokens, same type stack, same hex mark, same
section kicker style, same "design once · runs forever" closing.

- **Light:** warm cream `#f7f5f0` background, copper `#c97b3f` primary,
  forest `#2f6f5e` accent, ink `#14171e`.
- **Dark:** warm near-black `#1a1812` background, lifted copper
  `#d9925a` primary, lifted forest `#6ab098` accent, warm cream ink.
- **Type:** `DM Serif Display` (display) + `Outfit` (body) +
  `JetBrains Mono` (kickers, labels, demo).
- **Theme:** light + dark shipped together, with a system default and
  an explicit toggle. Both themes clear WCAG AA.

## Why three variants?

The pitch for "autonomous digital twin" is genuinely unclear. We don't
know yet whether the user (me) wants this framed as:

1. **Control** — a tool, a dashboard, a cockpit
2. **Persona** — a partner, a counterpart, a presence
3. **Architecture** — a platform, a stack, a system

The landing page makes all three pitches concrete and clickable. We
spend a week or two with each variant "on" (via `?v=N`) and see which
one makes us want to actually use the thing. That's the A/B test.

## Why the kai-systems house style?

Because the digital_twin is already a *spoke* of kai-systems (the 7th
card on the hub), not a separate product. Using the same visual
language makes the page read as a true extension of the hub — same
color story, same hex mark in the same position, same editorial
rhythm, same closing line. The director-mode reference the user also
pointed at (the `browser-use` landing) was the *craft* reference
(production polish, paired themes, Web Components, animations,
accessibility) — and that craft is preserved here, just wearing the
kai-systems visual clothes.

## Shift a track by semitones

```bash
npm run pitch:shift -- in.mp3 -2 out.mp3
```

The pitch moves and the tempo is put back, so the file keeps its length.
`--change-length` lets the tempo follow the pitch instead. The two-semitone
version of the rado2 song is in `assets/releases/rado2/`.

## Run the Rust DAW (Cadenza)

[Cadenza](https://github.com/Pep3M/cadenza) is an open-source DAW written in Rust
that hosts **CLAP and VST3** plugins, renders offline, and speaks an **MCP server
over stdio**. It was the only DAW found in the survey that is Rust, VST-hosting and
scriptable at once.

```bash
# install (per-user; the release ships SHA256SUMS and an --uninstall)
curl -fsSL https://github.com/Pep3M/cadenza/releases/latest/download/install.sh | sh

npm run cadenza:check          # cadenza 0.3.3 — ~/.local/bin/cadenza
```

The twin's chart pipeline ends in a multi-track MIDI file; Cadenza turns it into
audio, **one file per part**:

```bash
node lib/midi-export.js song.musicxml --apply --yes          # → song_Whole/song.mid
node lib/cadenza.js import-midi song_Whole/song.mid --output song.cdz
node lib/cadenza.js render song.cdz --output song.wav        # the mix + a JSON report
node lib/cadenza.js export song.cdz --stems tracks --format wav
```

`export --stems` writes the mixdown and one WAV per track, each with its own LUFS —
the twin's "auto split to parts". Every verb takes `--plan` (print the command, run
nothing) and `--json`, and an unknown flag is refused with exit 2 rather than
ignored. Full reference: `docs/CADENZA.md`.

## Split a long recording into its tracks

An album that arrives as one 57-minute mp3 — no tags, and the "silence"
between the pieces sitting at -44 dBFS, where `ffmpeg silencedetect` cannot
see it — becomes its tracks:

```bash
npm run audio:setup
npm run audio:split -- "album.mp3" --dry-run      # detect and report, cut nothing
npm run audio:split -- "album.mp3"                # cut into album-split/
node lib/songs-indexer.js --add "album-split"/*.mp3 --apply --yes   # → Songs panel
```

The boundaries come from the energy profile: the noise floor, the quiet runs
above it, and the ones long enough to be a splice rather than a breath. On the
Western Serbia recording that is 29 pieces out of 3443.74 s, with every file's
length verified against the segment it was cut from. Full reference:
`docs/AUDIO-SPLITTER.md`.

## Upload a batch of tracks to Treblo

```bash
npm run treblo:upload -- "album-split"/*.mp3
```

`POST /v1/uploads` with the API key, one multipart `file` per track, and a
JSON report of every id that came back. Uploads cost no credits — only
generation does. The key comes from `TREBLO_API_KEY` or
`~/.treblo-api-key`, never from the command line. Full reference:
`docs/TREBLO-UPLOAD.md`.

## What's next

- **Sprint 1** — Twin OS shell. The Today / Songs / Twin panel layout
  the landing page's CTA points to. A real PWA, installable on the
  Mac.
- **Sprint 2** — Song indexer. Walk `~/Documents/{jazz solos,
  meditations, music_to_mp4}`, extract metadata, build a searchable
  catalog.
- **Sprint 3+** — The actual twin. Pattern memory, persistent
  identity, agent fleet. TBD based on what sprint 0-2 reveal.