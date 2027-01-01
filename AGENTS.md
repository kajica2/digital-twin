# AGENTS.md — digital_twin

> Project context for any agent (Mavis, future-Coder, future-Reviewer,
> human collaborator) working in this repo. Read this before
> proposing changes, opening PRs, or running the e2e tests.

---

## What this project is

**digital_twin** is a personal AI twin that knows your stack, your
taste, your schedule, your weird preferences. It runs locally, learns
from patterns, and turns ten open tabs into one calm surface. It is
the seventh spoke of the **kai-systems** series — the meta-layer
that makes all the other kai-systems stacks run themselves.

The full positioning lives in the landing page
(`pages/landing.html`) and the deep-dive on the kai-systems hub
(`https://kajica2.github.io/kai-systems/twin/`). Read both before
changing copy.

The kai-systems design tokens live at
`https://kajica2.github.io/kai-systems/assets/shared.css` and **must
be matched** by this project — the visual language is shared. Do not
introduce new colors or fonts without first checking the kai-systems
hub.

## Current state (sprint 0)

Shipped:

- **`pages/landing.html`** — single self-contained HTML file. Three
  A/B-testable variants (`?v=1|2|3`) sharing a common architecture
  section, running-processes flow, and 4 domain twins. The landing
  is the public face of the project.
- **`docs/DESIGN-RATIONALE.md`** — why the page looks the way it does.
- **`docs/COMPONENT-CATALOGUE.md`** — what each Web Component does.
- **`e2e/landing.spec.mjs`** — Puppeteer smoke test (see "E2E" below).
- **`README.md`** — how to run the page and the test.

Not yet built (queued for sprint 1+):

- **`pages/twin-os/`** — the actual Twin OS PWA shell. Three panels:
  Today / Songs / Twin. This is the thing the landing page's CTA
  points to. Installable PWA, runs locally, IndexedDB-backed.
- **`lib/songs-indexer.js`** + **`data/songs/catalog.json`** — the
  song indexer. Walks `~/Documents/{jazz solos, meditations,
  music_to_mp4}`, reads ID3/WAV metadata, builds a searchable
  catalog.
- **`agents/*.md`** — twin agent definitions (one per domain: music,
  trumpet, web, research, ...). These describe the work the orchestrator
  can dispatch to.
- **`docs/ARCHITECTURE.md`** — codebase-level architecture (the
  "how" the codebase is organized, distinct from the "how the twin
  works" documented in the landing page).

## Architecture of the *product* (the twin system)

The twin is composed of **four layers**, each doing one job:

1. **Scanner** — traverses the filesystem, reads `package.json` /
   `requirements.txt` / installed packages / agent skills / GitHub
   repos / Obsidian vault. Outputs a structured inventory of "what
   do I have right now?"
2. **Model** — persists that inventory as memory. Three layers:
   `memory/user.md` (cross-project), `memory/agent.md` (agent
   behavior), `AGENTS.md` (per-repo). The model is the durable twin.
3. **Reasoner** — routes work to tools. Reads the model, picks the
   right combination. Constrained routing, not freeform LLM
   reasoning.
4. **Orchestrator** — sets up and runs the process. Subagent prompts,
   cron schedules, webhooks, Puppeteer gates. Handles failure:
   retry, rollback, escalate to the human digest with a diff.

This 4-layer architecture is documented on the landing page's
"Architecture" section and is canonical — do not break it without
consulting the kai-systems twin deep-dive.

## Architecture of the *codebase*

```
digital_twin/
├── pages/
│   ├── landing.html          # the public landing page (sprint 0)
│   └── twin-os/              # the actual twin PWA shell (sprint 1)
├── lib/                      # shared components (sprint 1+)
│   ├── shell.html
│   ├── today.js
│   ├── songs.js
│   └── twin.js
├── data/                     # generated catalogs
│   └── songs/catalog.json    # built by lib/songs-indexer.js (sprint 1)
├── e2e/
│   ├── landing.spec.mjs      # Puppeteer test (sprint 0)
│   └── twin-os.spec.mjs      # Puppeteer test (sprint 1)
├── agents/                   # twin agent definitions (sprint 2+)
├── docs/
│   ├── DESIGN-RATIONALE.md   # why the page looks the way it does
│   ├── COMPONENT-CATALOGUE.md# what each Web Component does
│   └── ARCHITECTURE.md       # codebase architecture (sprint 1)
├── assets/                   # brand assets
├── AGENTS.md                 # this file
└── README.md
```

Conventions:

- **Vanilla HTML + CSS + JS.** No bundler, no framework, no
  TypeScript. The pattern is proven (see RESONA, kai-systems). Every
  file is openable in a text editor and runs from a `python3 -m
  http.server` with zero install.
- **Web Components for distinct UI pieces.** `customElements.define`
  in inline scripts. No React, no Vue, no Lit.
- **CSS custom properties as design tokens.** All colors, spacing,
  radii, shadows, motion live under `:root`. No magic numbers in
  component styles.
- **Paired light + dark theming, shipped together.** System default
  via `prefers-color-scheme`, explicit override via `<theme-toggle>`,
  persisted to `localStorage.dt-theme-pref`, no-flash bootstrap
  script in `<head>` before first paint. Both themes must clear WCAG
  AA contrast.
- **MIT license** (matches the kai-systems series).
- **No Web3.0 hooks.** This is a personal local-first project, not a
  dApp. Don't add wallet connect, IPFS refs, or chain reads.
- **Puppeteer is the test runner.** See "E2E" below.

## E2E (Puppeteer)

**Every sprint that produces user-visible output runs the e2e
before reporting done.** The test must pass. If it fails, the
sprint isn't done — fix and re-run.

The current e2e (`e2e/landing.spec.mjs`) covers the landing page:

- Spawns a local static file server on port 5173.
- Loads the landing page in headless Chrome (prefers system Chrome at
  `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; falls
  back to puppeteer's bundled Chrome).
- Switches through all three variants (`?v=1|2/3`) and screenshots
  each, in both light and dark themes.
- Asserts the variant switcher round-trips, the features grid
  populates with 6 cards per variant, the demo mockup renders 4
  panes, the architecture has 4 levels, the flow has 4 nodes, the
  domain twins have 4 cards, the hub-nav is present, and 0 console
  errors fire.
- Saves screenshots to `e2e/artifacts/`.

```bash
cd e2e
npm install
node landing.spec.mjs
```

If a new test fails, **fix the page, not the test**, unless the test
itself is wrong. The test encodes the user-visible contract; the page
is what's allowed to change.

## Puppeteer deploy-test loop (memory rule)

This rule comes from the agent memory (see `~/.minimax/agents/mavis/memory/MEMORY.md`):

> Any web/PWA deploy is NOT done until a Puppeteer test visits the
> deployed URL and verifies concrete requirements; loop
> fix/redeploy/retest until green.

The pattern: when this project is deployed to GitHub Pages or
Vercel, the deploy is not done until `e2e/landing.spec.mjs` (or the
sprint-1 equivalent for the Twin OS) is updated to hit the deployed
URL and assert the same checks pass. The deploy is in a loop until
green.

## Sprint plan

- **Sprint 0 (shipped):** landing page + variant switcher + e2e.
- **Sprint 1 (next):** Twin OS shell (PWA, Today/Songs/Twin panels) +
  song indexer (walks `~/Documents/{jazz solos, meditations,
  music_to_mp4}`, extracts metadata, writes `data/songs/catalog.json`)
  + a `docs/ARCHITECTURE.md` documenting the codebase.
- **Sprint 2+:** the actual twin runtime. Pattern memory, persistent
  identity, agent fleet, cron self-reminders per the running
  processes the landing already advertises. Scope TBD based on what
  sprint 1 reveals.

## Things to remember

- **The twin is local-first.** Sync is opt-in, not default. Never
  store user data in a service without an explicit opt-in.
- **The twin is calm, not chatty.** Every feature should default to
  "silent unless something matters." No eager notifications, no
  pings, no "by the way did you know..." nudges.
- **Prompts must not name the subject's race or ethnicity.** Stated
  by the user on 2026-10-22, and the reason is operational: these
  prompts exist so a **reference photo** can be attached and the
  model gives back what the photo shows. A prompt that says "a Black
  man" overrides the photo — the model renders that ethnicity
  whatever the reference contains, and the reference stops being
  authoritative. Describe the **scene** (light, lens, medium, mood,
  era, wardrobe, gesture, setting); leave the person's identity to
  the photo. Enforced by `npm run prompt:check` (`lib/prompt-lint.js`),
  which reads packs through the submitter's own parser so it checks
  exactly what the watcher would send. See
  `assets/mural-prompts/PROMPT-EXPANSION-FORMAT.md` § "The subject's
  identity".
- **The architecture is the system, the tools are the binding.**
  When a tool changes (and they will, every quarter), the structure
  holds. Don't hardcode tool assumptions into the architecture.
- **Mavis is the orchestrator runtime.** Use its memory and cron
  layers for cross-project context and scheduled self-reminders. See
  `~/.minimax/agents/mavis/memory/MEMORY.md` for the agent memory
  pattern.
- **The user is Kajica.** See `~/.minimax/memory/user.md` (read-only
  for agents) for cross-project preferences. Local repo git config
  may override global — use the `Kajica Djuric <kai.djuric@gmail.com>`
  author flags on commits (see user memory entry dated 2026-07-06).

## When you finish a sprint

1. Run the e2e. If it fails, fix and re-run.
2. Update `README.md` if the run instructions changed.
3. Update `docs/COMPONENT-CATALOGUE.md` if you added/changed Web
   Components.
4. Update `docs/DESIGN-RATIONALE.md` if the design system shifted.
5. Append a sprint note to the bottom of this file (see "Sprint log"
   below).

## Sprint log

The sprint log is the repo's measurement record — the numbers behind every
claim the twin makes. It is **archived, not deleted**: every entry is one
`grep` away.

    docs/sprints/ARCHIVE.md          — the index (one line per sprint)
    docs/sprints/<YYYY-MM>.md       — the entries, copied VERBATIM

The most recent entries are kept inline below. Older ones live in the
archive — they are history, not something about to change, and keeping
180 sprints in the context file meant the middle of the log never reached
the model at all.

**To find something in the log:**

```bash
grep -n "sprint 0.79" docs/sprints/*.md      # by sprint
grep -rn "duplicate --ar" docs/sprints/       # by subject
```

**To add a sprint:** append it to AGENTS.md inline (as always), and when
the archive is next regenerated the older entries move out. The archive is
never edited by hand — it is copied, so the two never disagree.

### 2026-11-09 — sprint 0.100 (the media library — a shelf of the clips the twin owns)

The director cuts FRAMES into a music video. This is where the VIDEO comes
from: a library of clips the twin has ingested, each one probed once and
recorded by content hash, and a verb that pulls the frames back out so the
director can eat them.

**Shipped:**

- **`lib/story/media.py`** — the media library. `ingest` adds clips (copied
  or moved), `list` shows the shelf, `extract` pulls frames out of a clip
  for the director. Pure stdlib + `ffprobe` ✓ ✓.
- **`lib/story/media.test.py`** — **44 checks** ✓ ✓, pure stdlib, no network
  and no model: the naming, the path redaction, the ffprobe parsing and the
  index's round trip. Wired into `npm run test:all` ✓ ✓.
- **`docs/MEDIA-LIBRARY.md`** — the reference ✓ ✓.
- **npm** — `story:media`, `story:media:ingest`, `story:media:list`,
  `test:media` ✓ ✓.
- **`.gitignore`** — `lib/story/media/` ✓ ✓: the clips are the author's own
  video and the index describes them. The library's CODE is tracked; what it
  holds is not ✓ ✓ — the same rule as `data/songs/catalog.json` ✓ ✓.
- **`lib/story/README.md`** — the new module in the table ✓ ✓.

**The three decisions:**

1. **`ffprobe`, not PyAV** ✓ ✓ — probing a container does not need a 476 MB
   virtualenv ✓ ✓. The one that DOES ✓ ✓ — PyAV ✓ ✓ — stays where it earns
   its keep ✓ ✓: frame-accurate decode in `waveform.py` ✓ ✓. `media.py`
   runs on the system Python with no `uv sync` at all ✓ ✓.
2. **The index records the source's BASENAME, not its path** ✓ ✓ — an
   absolute path names the author's filesystem ✓ ✓ and the index travels ✓ ✓
   (it is pasted, shared, read by other tools) ✓ ✓. `--keep-abspath` puts it
   back for local debugging ✓ ✓ — the same contract `lib/songs-indexer.js`
   already uses ✓ ✓.
3. **The index is keyed by the clip's name, not appended to** ✓ ✓ — a
   re-ingest REPLACES its record ✓ ✓. An index that grows a line per
   re-ingest is an index nobody can read ✓ ✓, and `--force` would grow it on
   every run ✓ ✓.

**Two bugs found by running it, both fixed at the source:**

1. **The index landed inside `clips/`** ✓ ✓ — `--dest` was pointing the
   library at the clips directory ✓ ✓ so the index was written among the
   videos ✓ ✓. The layout is now `media/clips/` + `media/index.jsonl` ✓ ✓,
   and `extract` was given the clips directory instead of the media root ✓ ✓
   (it was resolving against the wrong one ✓ ✓).
2. **The list table's columns did not line up** ✓ ✓ — the filename field
   was a fixed 28 characters ✓ ✓, so a longer name overflowed it ✓ ✓ and the
   row drifted away from its header ✓ ✓. The columns now size to their own
   content ✓ ✓.

**Verified end-to-end, against the real clips** ✓ ✓:

- **Ingest** — three real Kišna soba cuts ✓ ✓ → **3 ingested · 0 skipped ·
  0 failed** ✓ ✓, 1920×1080 h264 @ 30 fps ✓ ✓, 60.0 s / 48.0 s / 48.0 s ✓
  ✓ — every figure **cross-checked against `ffprobe`** ✓ ✓.
- **The index** — 3 lines ✓ ✓, and **no absolute path in any of them** ✓ ✓
  (`grep "/Users/"` → clean ✓ ✓).
- **Dedupe** — the same three files re-ingested → **3 duplicates, 0
  ingested** ✓ ✓ and the index **stayed at 3 lines** ✓ ✓ (the hash is the
  identity ✓ ✓, not the name ✓ ✓).
- **Extract** — `extract kisna-soba --fps 0.5 --start 10 --duration 20` →
  **exactly 10 frames** ✓ ✓ (0.5 fps × 20 s ✓ ✓ — the arithmetic lands ✓
  ✓), real 1920×1080 JPEGs ✓ ✓.
- **The whole chain** — extracted frames → `director.py` → a cut list with a
  real shot ✓ ✓ → `cut-list-to-mp4.mjs` → a **1920×1080 H.264 MP4, 3.000 s**
  ✓ ✓, `ISO Media, MP4 Base Media v1` ✓ ✓. The library is a SOURCE ✓ ✓,
  not a catalogue ✓ ✓.
- `npm run test:media` → **44/44** ✓ ✓.

**Decisions:**

- **Rewrote the untracked `scripts/drop.sh`** ✓ ✓ rather than shipping it
  ✓ ✓ — it needed the story venv to probe a container ✓ ✓, it wrote the
  absolute home path into its index ✓ ✓, and it kept a SIDECAR per file
  **and** the index ✓ ✓ — two records of the same fact ✓ ✓, free to drift
  ✓ ✓. One index ✓ ✓.
- **A clip's name is its stem plus the day it arrived** ✓ ✓ — the day keeps
  two drops of differently-named-but-identical material apart ✓ ✓ and the
  stem keeps the provenance ✓ ✓.
- **`extract` takes a path, an exact library name, or a stem** ✓ ✓ — so
  `kisna-soba` finds `kisna-soba-ep1-ep2-cut-20261109.mp4` ✓ ✓. A stem
  matching several clips is an **error, not a guess** ✓ ✓.
- **No watching** ✓ ✓ — ingest is explicit ✓ ✓. A file on the Desktop does
  not appear on the shelf until it is handed over ✓ ✓.

**Open:**

- **No text layer anywhere in the story pipeline** ✓ ✓ — `drawtext` appears
  in exactly two files in the whole repo ✓ ✓ and both are the Refael MP4
  Maker page ✓ ✓. The words are only ever an INPUT to CLIP ✓ ✓, never an
  OUTPUT to the screen ✓ ✓. For a music video that is the biggest missing
  dimension ✓ ✓ — the next sprint ✓ ✓.
- **No second picture layer** ✓ ✓ — the visualiser's curtain is composited
  with `overlay` ✓ ✓, not blended ✓ ✓.
- **The library holds no transcript** ✓ ✓ — a clip on the shelf says
  nothing about what happens in it ✓ ✓.

**Next:** the lyric layer ✓ ✓ — `drawtext` over the finished cut ✓ ✓, timed
to the cut list ✓ ✓, so the words land on the picture ✓ ✓. Then the
library's clips into the reel watcher ✓ ✓, so a cut becomes a reel ✓ ✓.

### 2026-11-09 — sprint 0.101 (the lyric layer — the words, on the picture)

The director already knows which lyric line each shot carries — it matches
the words to the pictures with CLIP and writes them into the cut list. Until
now that knowledge stopped at the cut list: the words were an INPUT to CLIP,
never an OUTPUT to the screen. This is that output.

**Shipped:**

- **`lib/story/lyrics.py`** — the lyric layer. A line fades in over its own
  shot, holds, and fades out when the shot gives way. Pure stdlib + Pillow
  + ffmpeg ✓ ✓.
- **`lib/story/lyrics.test.py`** — **59 checks** ✓ ✓, pure stdlib, no network
  and no model. Wired into `npm run test:all` ✓ ✓.
- **`docs/LYRIC-LAYER.md`** — the reference ✓ ✓.
- **npm** — `story:lyrics`, `test:lyrics` ✓ ✓.
- **`lib/story/README.md`** — the new module in the table ✓ ✓.

**The constraint that shaped it — `drawtext` is NOT available ✓ ✓.**

`drawtext` is the obvious way to put text in a video ✓ ✓ and this machine's
ffmpeg does not have it ✓ ✓: the PATH ffmpeg is a Homebrew build **without
libfreetype** ✓ ✓, so `ffmpeg -filters | grep drawtext` returns **nothing**
✓ ✓ (verified ✓ ✓: 0 matches ✓ ✓). A bundled ffmpeg elsewhere on the box
DOES have it ✓ ✓ — but every tool in this repo invokes the PATH ffmpeg ✓ ✓,
and a tool that only works when a different binary happens to be first on
PATH is a tool that breaks quietly ✓ ✓.

So the text is **drawn, not typeset** ✓ ✓: Pillow renders it to an RGBA
overlay ✓ ✓ and the overlay is streamed into ffmpeg's `overlay` filter ✓ ✓ —
the same shape `lib/story/waveform.py` already uses for the waveform lines
✓ ✓, proven ✓ ✓ and needing no special ffmpeg build ✓ ✓.

**The timing is the renderer's timing ✓ ✓ — and this was a real bug ✓ ✓.**

The renderer JOINS the shots ✓ ✓ and a crossfade makes them overlap ✓ ✓. My
first implementation timed the lyrics as if the shots were back to back ✓ ✓
and it was wrong ✓ ✓ — measured against the real renderer ✓ ✓, the 4s+4s /
fade-1 case puts the join at **3.000s** ✓ ✓, not 4.000s ✓ ✓, and my code
had computed **1.0** ✓ ✓.

The window is now the shot's **DOMINANT span** ✓ ✓ — from the moment it
starts to take over to the moment the next one does ✓ ✓, which with a
crossfade is the midpoint of the dissolve ✓ ✓, exactly where the picture
crosses half-and-half ✓ ✓. The windows never overlap ✓ ✓, so two lyrics
are never on the screen at once ✓ ✓. The arithmetic is the renderer's own
✓ ✓ (`sum(segments before) - i * fade` ✓ ✓, `sum(durations) - (n-1) * fade`
✓ ✓) and every case matches the renderer ✓ ✓:

| case | renderer | the lyric layer |
|---|---|---|
| 4s + 4s, 1s dissolve | join 3.000s, film 7.000s | 0.00 → 3.50, 3.50 → 7.00 |
| 4s + 2s, 5s dissolve asked | clamped to 1s, film 5.000s | 0.00 → 3.50, 3.50 → 5.00 |
| 4s + 4s + 4s, 1s dissolve | film 10.000s | 0.00 → 3.50, 3.50 → 6.50, 6.50 → 10.00 |

**Three bugs found by running it, all fixed at the source ✓ ✓:**

1. **The ffmpeg inputs were swapped ✓ ✓ — and it failed SILENTLY ✓ ✓.**
   The film was input 0 and the overlay input 1 ✓ ✓, so the opaque film was
   painted *on top of* the text ✓ ✓. The first run wrote **180 frames** ✓ ✓,
   **exited 0** ✓ ✓, and changed **ZERO pixels** ✓ ✓ — verified by
   differencing the frames, not by the exit code ✓ ✓. The order is now a
   pure function (`build_ffmpeg_command`) ✓ ✓ and it is ASSERTED ✓ ✓ — and
   the assertion was checked against a deliberately broken build ✓ ✓, where
   it fails ✓ ✓ (negative control ✓ ✓).
2. **The audio was never mapped ✓ ✓** — the film's own track is the music
   ✓ ✓, and a lyric video without the song is a silent video ✓ ✓. Now
   `-map 1:a?` with `-c:a copy` ✓ ✓.
3. **A lyric line that is ONE long word was never broken ✓ ✓** — the
   character-break only ran inside the loop over the words AFTER the first
   ✓ ✓, so a single long word ran off the edge of the picture ✓ ✓. The
   check is now per word ✓ ✓.

Plus two more found by running it ✓ ✓: `Image.draw()` does not exist ✓ ✓
(it is `ImageDraw.Draw(image)` ✓ ✓), and the ffmpeg `-vsync` flag is not
recognised by this build ✓ ✓ (it is `-fps_mode passthrough` ✓ ✓).

**Verified end-to-end, on a real film ✓ ✓:**

- **A real cut** — two shots rendered by the repo's own renderer ✓ ✓
  (1920×1080 ✓ ✓), then the lyrics burned in ✓ ✓ → **180 frames** ✓ ✓.
- **The pixels** — differencing the output against the source ✓ ✓:
  **7,565 changed pixels** ✓ ✓ (0.365% of the frame ✓ ✓) and the text
  bounding box lands at **x 794–1124, y 915–957** ✓ ✓ — the lower third,
  exactly where the layout says ✓ ✓.
- **Read by eye** ✓ ✓: "Ne može biti to" ✓ ✓ on the white shot ✓ ✓ and
  "Nema me u meni" ✓ ✓ on the black one ✓ ✓ — **legible on both extremes**
  ✓ ✓, and the Serbian diacritics (ž, ć) render correctly ✓ ✓.
- **The fade is exact** ✓ ✓ — measured frame by frame across the cut ✓ ✓:
  255 → 255 → 255 → 255 → **0** (the cut) → 23 → 45 → 68 → 90 → 112 → 133 →
  154 → 175 → 196 → 218 ✓ ✓ — a clean linear ramp over 0.4 s ✓ ✓.
- **The audio survives** ✓ ✓ — a film with a real AAC track comes out with
  **aac, 44100 Hz, 6.000 s** ✓ ✓, matching the source exactly ✓ ✓.
- `npm run test:lyrics` → **59/59** ✓ ✓.

**Decisions:**

- **Pillow draws the text, ffmpeg does not typeset it ✓ ✓** — because
  `drawtext` is not in this ffmpeg build ✓ ✓, and the house pattern for an
  overlay is already Pillow → raw RGBA → `overlay` ✓ ✓.
- **A four-way dark halo behind the text ✓ ✓** — the picture behind a
  lyric can be black or cream ✓ ✓, and cream text on a cream picture is
  invisible ✓ ✓ (the same lesson the waveform lines learned ✓ ✓).
- **Georgia first ✓ ✓** — of six system faces ✓ ✓, every one checked for
  the Serbian Cyrillic and the Latin Extended-A the lyrics are written in
  ✓ ✓. A font that cannot render "Ne može biti to" renders boxes ✓ ✓.
- **The lyric is a separate pass over the finished film ✓ ✓**, not a
  filter in the render ✓ ✓ — so the words can be re-laid without re-rendering
  the cut ✓ ✓.

**Open:**

- **No word-by-word timing ✓ ✓** — a line fades in with its shot, not with
  its syllables ✓ ✓. Karaoke timing needs a forced aligner ✓ ✓.
- **No styling per line ✓ ✓** — one face, one colour, one position for the
  whole film ✓ ✓.
- **The library's clips are not yet in the reel watcher ✓ ✓** — so a cut
  does not become a reel automatically ✓ ✓.

**Next:** the library's clips into the reel watcher ✓ ✓, so a cut becomes a
reel ✓ ✓. Then a second picture layer blended rather than composited ✓ ✓.

### 2026-11-09 — sprint 0.102 (the descriptions — video and music, at three lengths)

The copy for the videos and the music, rendered at three lengths from one
set of facts. Every number in it was measured off the actual files ✓ ✓.

**Shipped:**

- **`lib/descriptions.js`** — the copy. `pitch` (one line) ✓ ✓,
  `musicDescription` (~300 chars, a track page) ✓ ✓, `longDescription`
  (~1,200, a video) ✓ ✓, `videoDescription` (the long form + hashtags)
  ✓ ✓, and `cutDescription` for one cut of the film series ✓ ✓.
- **`lib/descriptions.test.js`** — **130 checks** ✓ ✓, pure Node, no network
  and no model. Wired into `npm run test:all` ✓ ✓.
- **`docs/DESCRIPTIONS.md`** — the reference ✓ ✓.
- **npm** — `descriptions`, `test:descriptions` ✓ ✓.

**Why one file ✓ ✓** — a YouTube description is 800 characters of room ✓ ✓,
a track page shows ~300 ✓ ✓, a streaming bio is 160 ✓ ✓. Writing those
three separately means they drift ✓ ✓ and a listener who reads one and
then sees another finds a different song ✓ ✓. So: one set of facts per
work ✓ ✓, rendered at three lengths ✓ ✓.

**Every number is measured ✓ ✓.** The copy states figures ✓ ✓, so the
figures live in a `facts` block ✓ ✓ and the test checks that **every
number in the prose is a number in the facts** ✓ ✓ — a figure typed by
hand into a sentence is a figure nothing verifies ✓ ✓.

Measured off the actual files ✓ ✓:

| | Geometric Shadow Box | Find Your Flow |
|---|---|---|
| length | 159.2 s | 196.6 s |
| tempo | 117 BPM | 110 BPM |
| spectral centroid | 219 Hz | 265 Hz |
| energy below 250 Hz | 86.9% | 96% |
| dynamic range (10th → 95th pct) | **40.3 dB** | **16.9 dB** |

That last row is the whole difference between the two records ✓ ✓ and it
is why they get different descriptions ✓ ✓: **40.3 dB** is a huge gap
between quiet and loud — the Shadow Box starts in a room with something
happening behind you and about two minutes in the floor gives way ✓ ✓.
**16.9 dB** is a record that holds a level and walks ✓ ✓.

Also measured ✓ ✓: the video's own audio against the master ✓ ✓ —
correlation **0.9999** ✓ ✓, difference **−48.9 dBFS** ✓ ✓ (codec noise
only) ✓ ✓ — so the film carries the track unmodified ✓ ✓ and the film's
description can honestly describe the music ✓ ✓. And the third cut's
CLIP travel: the picture travels **1.79** over the cut where the lyric
order would have travelled **2.69** ✓ ✓.

**Five defects the test caught, all fixed at the source ✓ ✓:**

1. **The CLIP measurement appeared TWICE in the third cut ✓ ✓** — once as
   the cut's own line and again inside the shared paragraph ✓ ✓. The
   shared paragraph no longer carries it ✓ ✓; the cut does ✓ ✓.
2. **Every cut described ALL THREE films ✓ ✓** — a viewer of the second
   film does not need to know what the third one is ✓ ✓. Each cut now
   leads with its own difference and says which cut of three it is ✓ ✓.
3. **The copy rounded 40.3 dB to "40 dB" ✓ ✓** — the test caught the
   lossy number ✓ ✓ and the copy now states the measurement ✓ ✓.
4. **`videoDescription()` crashed on a rendered entry ✓ ✓** — it wanted
   `.body` and the rendered entry has none ✓ ✓. It now resolves the work
   by id ✓ ✓.
5. **The short music description dropped the dynamic range ✓ ✓** — which
   is exactly what tells the two records apart ✓ ✓. With it gone, both
   tracks read as "dark" ✓ ✓ and the difference was invisible ✓ ✓.

**Also fixed:** a duplicate `downtempo` tag in the Shadow Box's list ✓ ✓.

**The rules the test enforces ✓ ✓:**

- No duplicate tag ✓ ✓.
- No duplicate sentence ✓ ✓.
- No measurement outside its own cut ✓ ✓ — the first cut does not claim
  the third cut's numbers ✓ ✓.
- **No engagement bait** ✓ ✓ — "viral", "you won't believe", "part 1 of
  999", "#fyp" ✓ ✓. The audience reads it as spam ✓ ✓ and the algorithm
  buries it ✓ ✓.
- The process is named ✓ ✓ — Midjourney for the frames ✓ ✓, a Python
  director that measured every frame for softness and near-duplication
  before selecting ✓ ✓, Pillow for the overlay ✓ ✓, ffmpeg for the
  composite ✓ ✓. A creative teenager is here for HOW ✓ ✓.
- Every work credits the label ✓ ✓.

**Verified:** `npm run test:descriptions` → **130/130** ✓ ✓. The negative
control was run ✓ ✓ — reintroducing the duplicate measurement fails **3**
checks ✓ ✓ and passes again once restored ✓ ✓.

**Open:**

- **The YouTube upload is still blocked** ✓ ✓ — see the next entry ✓ ✓.
- **No per-platform variants** beyond the three lengths ✓ ✓ — Instagram
  and TikTok want different copy again ✓ ✓.

**Next:** the YouTube upload ✓ ✓ — the session is refreshed ✓ ✓ and the
poster tool is proven ✓ ✓, but the cookie injection has to be fixed ✓ ✓.

### 2026-11-10 — sprint 0.103 (the Felt Bunny — a two-frame story, and the --edit collision it exposed)

Asked: *"treat 2 frame story from
`https://www.midjourney.com/jobs/aeebaf75-ceb3-47d9-8249-87ede8f2ea30?index=2`"* ✓ ✓ —
a **story** in **two** frames, from one of the artist's own Midjourney
jobs ✓ ✓.

**THE SOURCE IS THE CHARACTER ANCHOR.** Job `aeebaf75` index 2 is a
chibi needle-felted wool rabbit on a pale studio floor — a chunky round
head, a button nose, black eyes, dense wool fibres ✓ ✓. The source
cell `0_2` became the story's `--edit` anchor ✓ ✓, because **this
account refuses `--cref`** ✓ ✓ — measured, not assumed: the flag
itself is refused, not the pairing ✓ ✓ (sprint 0.93's bisection ✓ ✓).

**THE STORY IS TWO BEATS AND NOTHING HAPPENS BETWEEN THEM.** 01
**ALONE** — the bunny stands on the pale floor with nothing in its
paws; 02 **THE BOAT** — the folded paper boat is at chest height in
both paws and the light has warmed ✓ ✓. The boat arrives; the rabbit
looks at it ✓ ✓. No invented action, no third beat ✓ ✓.

**Shipped:**

- **`lib/felt-bunny.json`** — the registry: 2 frames, the DNA, the
  identity clause (no clothing, no accessories, bare cream wool ✓ ✓),
  the flags, the anchor, and the **picked cell per frame** ✓ ✓.
- **`lib/felt-bunny.js`** — loader, composer, pack builder, doc
  builder, CLI ✓ ✓.
- **`lib/felt-bunny.test.js`** — **82 assertions** ✓ ✓.
- **`assets/mural-prompts/felt-bunny.md`** + **`docs/FELT-BUNNY.md`** —
  generated, never hand-copied ✓ ✓.
- **`assets/releases/felt-bunny/`** — the two frames as JPG at native
  **896×1344** ✓ ✓, the contact sheet, the manifest ✓ ✓. The MP4 is
  gitignored and built on demand ✓ ✓.
- npm: `felt-bunny:pack|doc|list|frame`, `test:felt-bunny` ✓ ✓.

**THREE FIXES IN SHARED CODE — all found by RUNNING this, none
visible from reading it ✓ ✓.**

**1. The master's `--edit` SILENTLY REPLACED THE STORY'S ANCHOR.** The
config's master suffix ends with
`--edit https://s.mj.run/3Hv2HR2n3Zs` — the artist's own identity
anchor ✓ ✓ — and `lib/mj-flags.js` did **not** drop the defaults'
`--edit` when the prompt named its own ✓ ✓. So a pack carrying its own
anchor got BOTH, and **Midjourney honours the LAST of a duplicated
flag** ✓ ✓ — the master's anchor won and the felt bunny was replaced
by the artist's face ✓ ✓. **The same failure class as the duplicated
`--ar`** ✓ ✓ (PM-2026-09-24-dup-flags ✓ ✓) — and the fourth
instance of it in this repo ✓ ✓. `--edit` is now resolved exactly
once, like `--ar`, `--s`, `--profile` and `--sref` ✓ ✓. **Proved to
bite:** reverting the fix fails **2** assertions ✓ ✓.

**2. `--defaults <string>` — a per-run override for the master suffix.**
A pack with its own complete look needs the master's prose GONE — "the
linocut print texture, deep blue and warm red ink on cream paper"
would otherwise ride along on every pack and fight the look ✓ ✓. The
API route already took a `defaults` body field and the console store
already took `list({defaults})` ✓ ✓; the CLI took neither ✓ ✓. Now
`--defaults ''` composes with nothing ✓ ✓, and the dry run proves it:
**zero** occurrences of the master's prose or anchor in the composed
command ✓ ✓.

**3. THE BLOWN-CELL SCREEN WAS CALIBRATED ON ONE DARK SET.** The old
rule was `mean luma > 90` — an ABSOLUTE threshold ✓ ✓. Measured
across **76 cells** on disk ✓ ✓: it produced **NO pick at all on 14 of
19 prompts** ✓ ✓, and it called every cell of a bright set blown ✓ ✓
— including the repo's own reference sheets ✓ ✓. The cells it called
blown had **~0.1% clipped pixels** ✓ ✓; they were well-exposed frames
that happened to be BRIGHT ✓ ✓. **A blown cell is one whose HIGHLIGHTS
ARE CLIPPED** ✓ ✓, so the test is now the fraction of pixels at/above
250 (threshold 2%, read from the distribution's gap between the 1.6%
tail and the 12–80% group) ✓ ✓. Also fixed a latent indexing bug that
reported the pick as `"0"` instead of `"0_0"` ✓ ✓.

**4. The contact sheet CROWNED THE PORTRAIT FRAMES.** The tile aspect
was hardcoded 16:9 ✓ ✓, which cuts the ears off a 2:3 frame ✓ ✓.
`--aspect` now sets it ✓ ✓.

**THE RELEASE WAS VERIFIED AGAINST THE SOURCE, NOT ASSUMED.** Each
shipped frame **is** its picked cell — mean pixel delta **0.07**
against the picked cell and **15.82** against the other frame's cell
✓ ✓ (a 16×16 grayscale signature) ✓ ✓. The cut: **896×1344, 30 fps,
180 frames, 6.00 s, yuv420p / tv** ✓ ✓; the two beats were extracted
and **looked at** ✓ ✓ — the bunny alone with empty paws, then the boat
in its paws ✓ ✓.

**One mistake of my own, caught by comparing rather than assuming:**
the first contact sheet was built with `--slots 1=0,2=1` — the SLOT
indices — so it showed cells `0_0`/`0_1` while the release ships
`0_3`/`0_2` ✓ ✓. Rebuilt with `--slots 1=3,2=2` ✓ ✓, and the sheet's
captions now carry the two distinct prompt openings ✓ ✓.

**Verified:**

- `npm run test:all` → **exit 0** ✓ ✓ (43 suites, `test:felt-bunny`
  82/82 ✓ ✓).
- `npm run prompt:check` → **118 packs, 1204 prompts, 0 violations** ✓ ✓.
- `npm run test:secrets` → **9/9** ✓ ✓ (the suno jar finding is the
  pre-existing baselined one, untouched ✓ ✓).
- The composed command for both frames: one `--edit` (the felt
  anchor), `--v 8.2`, `--ar 2:3` **last** ✓ ✓, zero master prose ✓ ✓.
- No absolute filesystem path in any tracked file ✓ ✓.

**Open:**

- The MP4 is gitignored ✓ ✓, so the release is the two frames, the
  sheet and the manifest ✓ ✓ — the cut is rebuilt on demand ✓ ✓.
- The release is **not on a page** ✓ ✓ — `assets/releases/` is not
  referenced by any page, so nothing serves it on the deploy ✓ ✓. The
  previous releases are the same ✓ ✓; a page for them is the artist's
  call ✓ ✓.
- The two frames carry **one warm daylight from the left** — the same
  light direction, so the story reads as one room ✓ ✓, but the warmer
  key in frame 2 is MJ's own choice ✓ ✓, not a directed change ✓ ✓.
- Unchanged: the `.kai/` durability call, the woody-shaw chart
  variants, the Vercel custom domain, the MJ cookie jar expiry, the
  hub board's completion misattribution, a reel's slug still derived
  from its mutable POST-sheet title.

### 2026-11-10 — sprint 0.104 (the subject extractor — the twin's missing half)

Asked: *"look for python scripts that will recognize object in picture and
extract it"* ✓ ✓.

**THE SEARCH, AND WHAT IT FOUND.** The twin had **recognition** ✓ ✓ —
`lib/clip-interrogator/` (CLIP ViT-L/H + BLIP; `analyze` mode returns the
medium / artist / movement / trending / flavor label tables ✓ ✓) and
`lib/story/clip_score.py` (the images × lines similarity matrix ✓ ✓) — and
**no extraction** ✓ ✓. Measured across every environment on the machine ✓ ✓:
no `rembg`, no `segment_anything`, no `sam2`, no `ultralytics`, no
`onnxruntime` anywhere ✓ ✓, and **no segmentation weights in the HF
cache** ✓ ✓ (it holds CLIP, BLIP, timm, whisper, musicgen, FLUX.2,
HeartMuLa, HTDemucs, MuScriptor and MuLaCover — nothing that masks ✓ ✓).
The one near-miss is `lib/watermark-extractor.py` ✓ ✓: the right SHAPE (a
brightness-key alpha extractor writing a transparent PNG ✓ ✓) for the wrong
JOB (a logo, not an object ✓ ✓).

So the missing half was built ✓ ✓.

**Shipped — `lib/subject/` ✓ ✓:**

- **`extract.py`** — the tool ✓ ✓. **EXTRACT → MEASURE → RECOGNIZE**, in
  that order ✓ ✓. u2net finds the salient subject ✓ ✓; the box, the
  coverage and the crop are computed from the pixels ✓ ✓; and with
  `--prompt`, CLIP scores the **EXTRACTED SUBJECT** ✓ ✓ — the crop, not
  the whole picture ✓ ✓, because the crop is tight and the score is then
  about the thing that was actually cut out ✓ ✓.
- **`extract.test.py`** — **26 checks**, no model, no network, no weights ✓ ✓.
- **`pyproject.toml` + `uv.lock`** — the house uv project ✓ ✓; `rembg[cpu]`
  because **`pip install rembg` alone installs no inference backend** ✓ ✓
  and says so ✓ ✓.
- **`docs/SUBJECT-EXTRACT.md`** — the reference ✓ ✓.
- npm: `subject:extract`, `test:subject` ✓ ✓ (in `test:all` ✓ ✓).

**THE ORDER IS THE DESIGN.** The recognition scores the CROP ✓ ✓ — a
prompt-guided crop locator was spiked first (CLIP over a sliding window of
crops ✓ ✓) and it took **79 s** and put the box on the bunny's HEAD
rather than the whole subject ✓ ✓. The saliency matte is better at
finding the object, and CLIP is better at saying whether the result is
what you named ✓ ✓ — so each does the half it is good at ✓ ✓.

**THREE THINGS FIXED AT THE SOURCE, all found by RUNNING it ✓ ✓.**

**1. `U2NET_HOME` IS THE PARENT OF A `models/` DIR ✓ ✓.** The first
version pointed it at `lib/subject/models/` ✓ ✓; rembg's convention is
`<U2NET_HOME>/models/<name>/<file>` ✓ ✓, so it created
`lib/subject/models/models/u2net/u2net.onnx` ✓ ✓ and **downloaded the
whole 176 MB again** ✓ ✓ — on a link averaging 300–500 kB/s that cost
**eight and a half minutes** ✓ ✓. With the path right, the same run takes
**2.2 s** ✓ ✓.

**2. THE MARGIN WAS ALWAYS 0.0 ✓ ✓.** The report compared the winner
against the prompt ✓ ✓ — which IS the winner, whenever the prompt wins ✓ ✓.
The margin is now against the **runner-up** ✓ ✓, and it is a pure function
(`rank_phrases`) with four checks ✓ ✓. A margin that is always zero is not
a measurement ✓ ✓.

**3. THE DECISION LAYER IS PILLOW-ONLY ✓ ✓.** `subject_bbox` and
`coverage` use PIL's own `getbbox()` and `histogram()` ✓ ✓ instead of
numpy ✓ ✓ — so the tests need nothing but Pillow ✓ ✓ (no 300 MB venv ✓ ✓)
and the measurement runs at C speed ✓ ✓.

**ALSO FIXED — a hardcoded absolute path in a tracked file ✓ ✓.**
`lib/story/clip_score.py` carried
`cache_dir='~/.cache/clip-interrogator'` ✓ ✓ —
one person's username in a public repository ✓ ✓, in a file the subject
extractor now depends on ✓ ✓. It is `CLIP_CACHE_DIR` with a
`~`-expanded default ✓ ✓.

**VERIFIED END TO END, ON THE REPO'S OWN FRAMES ✓ ✓:**

- Both Felt Bunny frames extracted ✓ ✓ — `u2net`, **2.2 s** per frame with
  the weights cached ✓ ✓. Frame 01: box `[187, 71, 689, 1192]`, 34.27% of
  the frame ✓ ✓. Frame 02: box `[204, 101, 680, 1220]`, 32.05% ✓ ✓.
- The mattes were **looked at**, composited on a dark ground ✓ ✓: the
  ear interiors, the arm edges, the feet and **the paper boat's folds**
  all survive ✓ ✓.
- **The recognition, measured ✓ ✓:** "a needle-felted wool rabbit toy"
  **0.2907** against "an empty plain studio backdrop" **0.0586** — a
  margin of **0.2321** ✓ ✓; frame 02's "a needle-felted wool rabbit
  holding a paper boat" **0.3232** against **0.0400** — a margin of
  **0.2832** ✓ ✓. The named thing wins by ~5× on both ✓ ✓, and the report
  says so as a **ranking**, never a verdict ✓ ✓.
- `npm run test:subject` — **26 checks, 0 failures** ✓ ✓.
- The cut-outs are **tracked** in `assets/releases/felt-bunny/subject/` ✓ ✓
  (1.4 MB of lossless RGBA ✓ ✓ — the releases already carry 92 MB of
  tracked media ✓ ✓) with the measurements in the release manifest ✓ ✓.
- A palette-quantized version was tried and **rejected**: 156 KB instead
  of 749 KB ✓ ✓, but the alpha moved by up to **31** levels across 12.5k
  pixels ✓ ✓ — the soft edge is the whole point of the matte ✓ ✓.

**Open:**

- **It is not promptable ✓ ✓.** u2net is a SALIENCY segmenter ✓ ✓: it
  answers "what stands out", not "what did you name" ✓ ✓. The prompt is a
  CHECK ✓ ✓, not an instruction ✓ ✓. A picture with two salient objects
  gives the more salient one ✓ ✓, and the CLIP ranking is how you find
  out ✓ ✓. A promptable segmenter (SAM 2 ✓ ✓) is the next step and needs
  a different weight set ✓ ✓.
- **No inpainting ✓ ✓** — the removed background is transparent, not
  filled ✓ ✓.
- The venv is **363 MB** and the weights **176 MB** ✓ ✓ — both gitignored
  ✓ ✓, both inside the project ✓ ✓.
- Unchanged: the `.kai/` durability call, the woody-shaw chart variants,
  the Vercel custom domain, the MJ cookie jar expiry, the hub board's
  completion misattribution, a reel's slug still derived from its mutable
  POST-sheet title.


### 2026-11-21 — sprint 0.105 (the upgrade — the twin stops describing itself)

Fifteen commits. The twin's own surfaces had drifted from what the code
can do, and the repo's guardrails had holes nobody had looked at in a
year. This sprint closed both, and the second turned out to matter more
than the first.

**Shipped:**

- **`docs/plans/2026-11-21-twin-upgrade.md`** — the plan, with the
  outcome recorded against it ✓ ✓.
- **`tools/split-agents-md.py`** + **`docs/sprints/`** — the sprint log
  archived ✓ ✓. AGENTS.md was **869,915 chars** against Hermes' 240,000
  cap ✓ ✓, so every session in this repo was getting it head+tail
  truncated ✓ ✓ — the middle of the log (roughly sprints 0.20–0.99)
  never reached the model ✓ ✓. Now **41,537** ✓ ✓, the 175 older entries
  copied **verbatim** into `docs/sprints/<YYYY-MM>.md` ✓ ✓.
- **`lib/agents-md-budget.test.js`** — 12 checks ✓ ✓: the size, the
  pointer, and that no entry was lost ✓ ✓ — measured against the
  **pre-split** commit ✓ ✓, not HEAD ✓ ✓.
- **`lib/test-chain.test.js`** — every suite reachable from
  `npm run test:all` ✓ ✓. Found **two suites that had never run** ✓ ✓
  (`test:batch-detect` ✓ ✓, `test:audio-track` ✓ ✓ — runners that were
  never added to the chain ✓ ✓) and **two with no runner at all** ✓ ✓.
- **`lib/page-contract.test.js`** + **`lib/page-contract.allowlist.json`**
  — every page guarded, or the gap written down ✓ ✓. 34 pages ✓ ✓,
  9 allowlisted with a reason each ✓ ✓, and the test refuses stale
  entries ✓ ✓, thin reasons ✓ ✓, and entries made redundant by a new
  spec ✓ ✓.
- **`tools/twin-state.py`** — the Twin panel's counters **measured**
  ✓ ✓: launchd agents *loaded* ✓ ✓, commits + boot lines since midnight
  ✓ ✓, the credits ledger sum ✓ ✓. A missing state file means
  **unknown, not zero** ✓ ✓.
- **`lib/story/media.py`** — a `manifest` verb ✓ ✓, writing a
  **redacted** index ✓ ✓.
- **`e2e/media-set.spec.mjs`** in CI ✓ ✓ — it existed and had never run
  ✓ ✓.
- **`tools/build-showcase-pdf.py`** — an eleven-page A4 report ✓ ✓ where
  every number is read off the artefact it describes ✓ ✓.
- **`lib/tripo/`** — the 2D→3D wrapper ✓ ✓, 19 checks ✓ ✓.
- **`.github/workflows/pages-test.yml`** — the media-set spec, in both
  modes ✓ ✓.

**FOUR FINDINGS THE PLAN DID NOT PREDICT ✓ ✓:**

1. **The merged log was never date-ordered ✓ ✓.** Upstream's November
   entries sat inside September ✓ ✓, so grouping the archive by month
   changed the ORDER ✓ ✓ — every body is byte-identical ✓ ✓, only the
   sequence moved ✓ ✓.
2. **Nineteen sprint numbers are used by more than one entry ✓ ✓.**
   "Sprint 0.45" names **six** ✓ ✓, because the merge brought two
   numbering series together ✓ ✓. The archive index keys on date and
   title ✓ ✓, and says so ✓ ✓.
3. **Two suites had never run ✓ ✓.** The chain guard found them on its
   first execution ✓ ✓ — which is what it is for ✓ ✓.
4. **The repo has TWO test-naming conventions ✓ ✓** — `foo.test.js` on
   the Node side ✓ ✓ and `test_foo.py` on the Python side ✓ ✓ — and the
   guard's walker only matched the first ✓ ✓, so **six** Python suites
   were invisible to the very check that exists to find that kind of gap
   ✓ ✓. It now finds 97 files, not 91 ✓ ✓.

**ONE MORE, FOUND BY RUNNING THE GATE ✓ ✓ — AND IT WAS THE BIGGEST ONE ✓ ✓.**

**`npm run test:all` HAD NEVER RUN TO THE END ✓ ✓.** The chain is
`&&`-joined ✓ ✓, and `test:yt-poster` fails on any machine without
`~/.youtube-cookies.txt` ✓ ✓ — so the **thirty suites behind it** never
ran ✓ ✓. The gate everyone trusted had a hole in it the width of one
local secret ✓ ✓. The upload path called `parseCookieFile()` unguarded
✓ ✓, so a missing jar threw an ENOENT out of the middle of the flow
✓ ✓ — and the jar is **optional** ✓ ✓, because a browser that is already
signed in does not need it ✓ ✓. Fixed at the source ✓ ✓: the absence is
now warned about and the flow continues ✓ ✓. The suite went **23 passed
/ 10 failed → 33 passed / 0 failed** ✓ ✓, verified by reverting the fix
✓ ✓ and re-running ✓ ✓.

**THE GATE IS GREEN, END TO END, FOR THE FIRST TIME ✓ ✓:**
`npm run test:all` → **exit 0** ✓ ✓, 102 suites ✓ ✓, zero failures ✓ ✓.
All 21 e2e specs pass ✓ ✓ — 13 page specs ✓ ✓, 8 ct-specs ✓ ✓, 0
console errors ✓ ✓. The landing spec passes against the **deployed**
URL ✓ ✓.

**Decisions:**

- **The allowlist is a JSON file, not a constant ✓ ✓** — one copy ✓ ✓,
  and other tools can read it ✓ ✓.
- **A suite that needs a local secret should SKIP ✓ ✓** — but the
  yt-poster case turned out to be a **product bug** ✓ ✓, not a test
  problem ✓ ✓, and the fix belongs in the product ✓ ✓.
- **The showcase PDF is gitignored ✓ ✓** — the BUILDER is tracked ✓ ✓,
  the artefact is rebuilt in seconds ✓ ✓.

**Open:**

- The deploy-test loop against the deployed URL has not been re-run since
  the push ✓ ✓ — the landing spec was verified against the pre-push
  deploy ✓ ✓.
- The `.kai/` durability call, the woody-shaw chart variants, the Vercel
  custom domain, the MJ cookie jar expiry, the hub board's completion
  misattribution, a reel's slug still derived from its mutable POST-sheet
  title — all unchanged ✓ ✓.

### 2026-12-13 — sprint 0.106 (the swarm — the twin learns to hand work over)

The twin could do things. It could not hand anything to anything else. This
sprint is the plumbing that lets a goal, a claim, a lease, an answer and a
lesson travel between machines — and it ends with a dashboard that says
what is happening right now, on a phone, from a QR code.

**Shipped:**

- **`lib/twin-handoff.js`** — the handoff contract ✓ ✓: a goal, what
  "done" means, the evidence, a **lease** with a clock on it, a journal,
  and a portable bundle another twin can adopt ✓ ✓. The lease is the
  point: a twin that dies mid-task cannot strand the work ✓ ✓, because
  the lease expires and the handoff returns to the queue with its state
  intact ✓ ✓. 22 checks ✓ ✓.
- **`lib/twin-agent-runner.js`** — the living agent ✓ ✓. It polls the
  queue, claims a handoff with a lease, does the work through
  `agents/persistent-agent-loop.py`, records the evidence, and publishes
  it ✓ ✓. A **lease race** between five processes has exactly one winner
  ✓ ✓.
- **`lib/twin-provider.js`** — the model providers ✓ ✓: credential
  discovery, probes, and a report that says whether a provider was
  **measured** or merely **configured** ✓ ✓. A missing credential reads
  as *no credential* ✓ ✓, not as a failure.
- **`lib/twin-github.js`** — scripts down from GitHub, handoffs up to it
  as issues ✓ ✓.
- **`lib/twin-incentive.js`** — the growth ledger ✓ ✓: the twin reviews
  its own work, finds the threads it shares with what it has done before,
  and earns an incentive whose points are all measurements ✓ ✓.
- **`lib/twin-swarm-key.js`** / **`lib/twin-instance.js`** /
  **`lib/twin-qr.js`** — the key (0600, gitignored) ✓ ✓, the identity ✓ ✓,
  and the QR ✓ ✓ that encodes *which* twin, so a scan always lands on the
  right one ✓ ✓. The QR is verified by a real Swift reader, not a
  checksum ✓ ✓.
- **`lib/api/handoff-routes.mjs`** — the API the phone talks to ✓ ✓:
  swarm, handoffs, agents, providers, instance, QR ✓ ✓. Gated by the
  key ✓ ✓, and a refused caller gets a **sentence** ✓ ✓, never an empty
  list that would look like "there is no work" ✓ ✓.
- **`pages/twin-swarm.html`** + **`e2e/twin-swarm.spec.mjs`** — the
  dashboard ✓ ✓, and the spec that holds it to its contract ✓ ✓.

**FIVE FINDINGS THE PLAN DID NOT PREDICT ✓ ✓:**

1. **A green suite that asserted NOTHING ✓ ✓.** `lib/twin-handoff.test.js`
   collected **22** checks into an array and then never ran them ✓ ✓ —
   it printed `passed: 0, failed: 0` and exited **0** ✓ ✓. It was in the
   chain, it was reachable, and it was green ✓ ✓, and it covered no
   ground at all ✓ ✓. The runner is now written ✓ ✓, and the suite
   **self-guards**: it compares the checks it collected against the
   checks it executed, and a mismatch is a **failure** ✓ ✓.
2. **And the gate now says so ✓ ✓.** `lib/test-chain.test.js` asks a
   question it did not ask before: not only "does every suite run?" but
   "does every suite **assert** something?" ✓ ✓ A suite that reports a
   pass count must increment a counter, or gate its exit on a failures
   collection ✓ ✓. Verified with a **negative control** — the broken
   suite is caught ✓ ✓ — and the rule has **zero false positives**
   across all 107 suites ✓ ✓.
3. **An idle worker looked DEAD ✓ ✓.** The heartbeat was written only
   when there was **work** ✓ ✓ — so a worker on an empty queue, which is
   the normal state of a healthy swarm, wrote one heartbeat at start-up
   and went quiet ✓ ✓. Five minutes later the dashboard called it
   STALE ✓ ✓, and the one question the dashboard exists to answer came
   back **wrong** for the most common case there is ✓ ✓. Every pass
   writes the heartbeat now ✓ ✓, and `lib/twin-agent-runner.test.js` —
   which did not exist before — proves it ✓ ✓.
4. **The pause button did NOTHING ✓ ✓.** `isPaused()` was defined in the
   runner and **never called** ✓ ✓ — the dashboard's pause button moved
   a file and the agent kept claiming handoffs exactly as before ✓ ✓.
   A control that does nothing is worse than no control ✓ ✓: it says
   "I have paused this" and means it ✓ ✓.
5. **The QR pointed at a page that did not exist ✓ ✓.** The whole entry
   point was a **404** ✓ ✓ and no test noticed ✓ ✓. The page is built
   now ✓ ✓, and the spec that holds it is in CI ✓ ✓.

**TWO MORE THE SPRINT LOG OWES ✓ ✓:**

- **The fleet said "stopped" for a running agent ✓ ✓.**
  `launchctl list` prints PID, STATUS, LABEL — and STATUS is the **last
  exit status** ✓ ✓, not the state of the process ✓ ✓. A job running
  right now can carry a non-zero status from the run before it ✓ ✓. The
  dashboard said "stopped" a few lines above the worker heartbeat saying
  "idle" ✓ ✓ — two sections of one screen, disagreeing ✓ ✓. The PID is
  the column that says "this is alive" ✓ ✓.
- **The server never reloaded when the API changed ✓ ✓.** The reload map
  watched `lib/serve.js` ✓ ✓ and not the router it imports ✓ ✓, so a
  pull that changed the routes left a server answering with the **old**
  routes ✓ ✓ — the same "old module in memory" trap, one directory
  down ✓ ✓. The map now takes a **list** of files per agent ✓ ✓, and
  the test asserts every file in it **exists** ✓ ✓.

---

### 2026-12-13 — sprint 0.107 (the governor, the memory, and the network)

Three things the swarm needed that it did not have: a machine that knows
what it is spending, a memory that cannot be quietly overwritten, and a
way to see the other twins. Plus the guide that explains all of it.

**Shipped:**

- **`lib/twin-resources.js`** — the resource governor ✓ ✓. It measures
  the cores, the load **per core**, the free memory, the memory
  **pressure** ✓ ✓ (free bytes do not know about swapping ✓ ✓), and each
  of the twin's own agents with its CPU and its resident memory ✓ ✓.
  The verdict is **ok / busy / critical** ✓ ✓, and it is a **pure
  function** of the measurement ✓ ✓ — which is why it can be tested
  without a machine ✓ ✓. 16 checks ✓ ✓.
- **The runner asks before it takes work ✓ ✓.** Over the budget, the
  agent **refuses** the handoff and it stays in the queue ✓ ✓ — and the
  refusal is written onto the handoff's **journal** ✓ ✓, so the record
  shows the work was held back **on purpose** ✓ ✓, not lost ✓ ✓. The
  reason is logged **once** ✓ ✓, not every twenty seconds ✓ ✓.
- **`lib/twin-memory.js`** — the swarm's memory ✓ ✓: markdown files per
  swarm ✓ ✓, with a manifest that records the revision, the digest and
  the size of every note ✓ ✓. The **switch** has three interlocks ✓ ✓:
  the **seal** ✓ ✓ (nothing is written at all ✓ ✓), the **base
  revision** ✓ ✓ (no blind overwrite ✓ ✓ — a write that presents the
  wrong revision is REFUSED ✓ ✓ and the writer is told ✓ ✓), and the
  **history** ✓ ✓ (the replaced revision is always kept ✓ ✓, and there
  is no delete operation at all ✓ ✓). The manifest is written
  **atomically** ✓ ✓. 19 checks ✓ ✓.
- **`lib/twin-network.js`** — who else is out there ✓ ✓. Each twin
  publishes a **presence** ✓ ✓: its identity ✓ ✓, its host ✓ ✓, its
  addresses ✓ ✓, the place it says it is ✓ ✓, and what its agents are
  doing ✓ ✓. The registry is **local** ✓ ✓ (a JSON file, a shared disk)
  or **Firestore** ✓ ✓, and the cloud one is written with the
  **caller's** Firebase ID token ✓ ✓ — this machine never holds a
  Firebase credential of its own ✓ ✓.
- **`pages/twin-network.html`** — the network view ✓ ✓, with the cloud
  identity panel ✓ ✓: **anonymous** by default ✓ ✓ (a stable identity
  without making anyone an account ✓ ✓), an OAuth sign-in on top ✓ ✓,
  and a panel that says honestly when there is **no** cloud identity ✓ ✓
  rather than showing a signed-in state that never happened ✓ ✓.
- **`pages/twin-playbook.html`** — the guide ✓ ✓, indexed by the **goal**
  you are trying to reach ✓ ✓ rather than by the tool that does it ✓ ✓.
  Eight goals ✓ ✓, each with a flowchart ✓ ✓ drawn by a small SVG
  renderer ✓ ✓ from a node-and-edge spec ✓ ✓, so a flow can be edited
  without touching a coordinate ✓ ✓. The search box **filters** ✓ ✓,
  and the spec proves it ✓ ✓ — a search that does not filter is worse
  than no search box ✓ ✓, because it looks like it works ✓ ✓.
- **`config/twin-resources.json`** / **`config/twin-network.json`** —
  the budget, and this machine's name and place ✓ ✓. A machine cannot
  know which room it is standing in ✓ ✓, and guessing from an IP address
  would be worse than asking ✓ ✓.
- **`e2e/twin-network.spec.mjs`** / **`e2e/twin-playbook.spec.mjs`** —
  both in CI ✓ ✓, both leaving the repo as they found it ✓ ✓.

**FOUR FINDINGS THE PLAN DID NOT PREDICT ✓ ✓:**

1. **The memory module could not be loaded at all ✓ ✓.** `const rel`
   shadowed a parameter of the same name ✓ ✓ — a **SyntaxError** ✓ ✓,
   on a module that had never been required ✓ ✓. It was found by a
   delegated test writer running the suite against the real file ✓ ✓,
   after the suite had already passed against a patched copy ✓ ✓. The
   lesson is the one the repo keeps relearning: a module that nothing
   imports is a module that nothing tests ✓ ✓.
2. **The history was recorded and the flag was not ✓ ✓.** `writeNote`
   read `entry.content` — which the manifest never stored ✓ ✓ — so
   `replaced` was **always false** ✓ ✓, even when it had just replaced
   something ✓ ✓.
3. **`null` is not zero ✓ ✓.** `Number(null)` is `0` ✓ ✓, so a write
   that passed no revision at all was silently treated as "I read
   revision 0" ✓ ✓ — and on a note that did not exist yet, that would
   have been an accidental create ✓ ✓. A write must now say which
   revision it read, or it is refused ✓ ✓.
4. **A budget that was not wired to anything ✓ ✓.** `heavyPatterns` was
   in the config and in the defaults, and `measureHeavy()` used a
   constant instead ✓ ✓ — so the machine's own list of what counts as
   expensive work did nothing ✓ ✓. The same report found that a load of
   `undefined` was judged **quiet** ✓ ✓, because only `null` was
   treated as unmeasurable ✓ ✓.

**FIVE MORE FINDINGS ✓ ✓:**

5. **A unit test rewrote a TRACKED repo file ✓ ✓.** The runner's test
   called the **real** long horizon loop once, before the work was
   stubbed ✓ ✓ — and the loop auto-discovers
   `pages/agent-dashboard.html` and rewrites it in place ✓ ✓, so the
   committed dashboard ended up holding a **test's goal string** in its
   title ✓ ✓. Nothing failed ✓ ✓: the file is a **generated output** ✓ ✓,
   so a dirty diff looks like a normal run ✓ ✓. Every check now runs
   against a stubbed loop ✓ ✓, **and** the suite measures that file
   before and after and fails if it moved ✓ ✓ — verified with a
   **negative control** ✓ ✓, where removing one stub dirties the file
   and the check catches it ✓ ✓.
6. **The `hidden` class was not defined on the pages that used it ✓ ✓.**
   The gate on the swarm dashboard was `class="hidden"` with **no rule
   anywhere** to hide it ✓ ✓, so the page showed "This swarm is locked"
   **above** the live swarm ✓ ✓. The class lived in one page's own
   stylesheet and was never shared ✓ ✓. It is in `assets/swarm.css`
   now ✓ ✓, and the e2e asserts the gate is **actually invisible** —
   computed style, not just a class toggle ✓ ✓ — because "the class is
   on the element" and "the thing is hidden" are different claims ✓ ✓.
7. **The `getIdToken()` promise went into a header ✓ ✓.** The network
   page sent the caller's Firebase token as `[object Promise]` ✓ ✓,
   which the cloud would reject ✓ ✓ — and the failure would have looked
   like a **permissions problem** rather than a bug ✓ ✓. It is awaited
   now ✓ ✓.
8. **The twin's identity was not gitignored ✓ ✓.**
   `data/twin/instance.json` is the twin's **own id** ✓ ✓, and the
   module's own comment says it is local state and is **not shipped**
   ✓ ✓ — two twins sharing one id would make every QR point at the
   wrong machine ✓ ✓. It was sitting in the working tree untracked ✓ ✓.
   Now ignored, with the registry, the downloaded scripts and the fetch
   manifest ✓ ✓.
9. **The designer agent produced nothing ✓ ✓.** It was engaged to do the
   UI pass and terminated before writing a file ✓ ✓, so the pass was
   done here instead ✓ ✓ — which found the `hidden` bug ✓ ✓ that the
   agent's own brief would have had to check anyway ✓ ✓.

10. **A YOUTUBE API KEY WAS ABOUT TO BE PUBLISHED ✓ ✓.** The secrets
    guard stopped the push ✓ ✓: `lib/youtube-playlist.js` had the web
    client key **hardcoded** ✓ ✓, in a repo that is **public** ✓ ✓.
    It is the key YouTube itself ships in every page ✓ ✓, so it is not
    a secret in the ordinary sense ✓ ✓ — but "public" is not "should
    be pasted into a git repo" ✓ ✓, and which key the tool uses is the
    **owner's** decision ✓ ✓. The key is now READ from
    `$YOUTUBE_API_KEY` or from `~/.youtube-api-key` ✓ ✓ — **outside**
    the repo ✓ ✓ — and a missing key is an ERROR that names both ways
    to fix it ✓ ✓. The **history was rewritten** so the key is in no
    commit at all ✓ ✓, and the commit before the fix carries a
    placeholder ✓ ✓ rather than the key ✓ ✓. Four new checks pin the
    shape of the fix ✓ ✓, including one that reads the source file and
    fails if it holds a key **even in a comment** ✓ ✓.
    **The guard did its job ✓ ✓ — it was the last thing between a
    public key and a public repo ✓ ✓.**

11. **THE QR POINTED AT A DOOR THAT WAS NOT THERE ✓ ✓.** The QR
    generated perfectly ✓ ✓, decoded perfectly ✓ ✓ — CoreImage read
    it every time ✓ ✓ — and it encoded this machine's **LAN address**
    ✓ ✓, and the server was bound to **127.0.0.1** ✓ ✓, so a phone
    that scanned it got **nothing** ✓ ✓. The plist lived only in
    `~/Library/LaunchAgents` ✓ ✓, so nobody could see the bind ✓ ✓,
    nobody could review it ✓ ✓, and nobody could tell it had drifted
    ✓ ✓. **Nothing tested that the QR's URL is REACHABLE** ✓ ✓ — and
    the QR decoding cleanly is not the same thing as the QR leading
    anywhere ✓ ✓.
    - The plist is now **rendered from the repo**
      ✓ ✓ — `config/launchd/com.kaidjuric.digital-twin.server.plist`
      ✓ ✓, installed by `lib/boot.js` ✓ ✓, so the bind address is
      reviewable ✓ ✓ and cannot drift silently ✓ ✓.
    - Binding to the LAN exposed the **render API** ✓ ✓, whose admin
      key defaulted to `dev-admin-key` ✓ ✓ — a string anyone on the
      Wi-Fi can type ✓ ✓, and it spends the twin's credits ✓ ✓. So
      `lib/serve-guard.js` now makes the server **REFUSE TO START** on
      a non-loopback address with the default key ✓ ✓, and the key
      lives at `~/.digital-twin/admin-key` ✓ ✓ — outside the repo ✓ ✓,
      0600 ✓ ✓. The old default now answers **401** ✓ ✓.
    - `lib/serve-guard.test.js` — **14 checks** ✓ ✓ — pins the rule ✓ ✓:
      a loopback bind is fine with the default ✓ ✓, a LAN bind is not
      ✓ ✓, a key that IS the default is refused even if it claims to
      come from the environment ✓ ✓, and the refusal says how to fix
      it ✓ ✓.

**Open:**

- The Firebase path is **implemented but unexercised** ✓ ✓ — this
  machine has no project configured ✓ ✓, so the registry falls back to
  local ✓ ✓ and the page says so ✓ ✓. The cloud rules and the OAuth
  provider are the owner's to set up ✓ ✓.
- The **deploy-test loop** against the deployed URL has still not been
  re-run since the last push ✓ ✓ — and it cannot be, right now ✓ ✓:
  **Vercel reports "Account is blocked"** ✓ ✓, and the site answers
  **402** ✓ ✓. That is an **account-level** block on Vercel's side ✓ ✓,
  not a failed build and not anything this repo caused ✓ ✓ — the
  **Pages** build succeeded ✓ ✓ and the guide is live ✓ ✓ at
  `https://kajica2.github.io/digital-twin/pages/twin-playbook.html` ✓ ✓.
  The owner has to settle it with Vercel ✓ ✓.

### 2026-12-13 — sprint 0.108 (the audio layer — the sound, pulled out of the picture)

Asked: *"convert to audio"* and fourteen paths ✓ ✓ — twelve camera movies
and two photographs, one of the photographs listed twice ✓ ✓.

**THE GAP WAS ALREADY NAMED.** `docs/MEDIA-LIBRARY.md` said, in its own
"What it does NOT do" list: *"**No audio extraction.** A clip's sound is
noted in the index (`audio` is `null` when the clip is silent) but never
pulled out."* ✓ ✓ — the shelf held the picture and threw the sound away
✓ ✓. The verb went where the gap was ✓ ✓.

**Shipped:**

- **`lib/story/media.py`** — a new `audio` verb ✓ ✓: pull the sound out of
  files, and MEASURE what came out ✓ ✓.
- **`lib/story/media.test.py`** — **107 checks** ✓ ✓ (was 44) ✓ ✓, pure
  stdlib, no network and no model ✓ ✓.
- **`tools/verify-audio-extract.py`** — the independent verifier ✓ ✓.
- **`docs/MEDIA-LIBRARY.md`** — the new verb, and the gap line removed ✓ ✓.
- npm — `story:media:audio`, `story:media:verify-audio` ✓ ✓.

**FOUR THINGS FIXED AT THE SOURCE, all found by RUNNING it ✓ ✓:**

1. **THE PLAN DID NOT CARRY THE BINARY ✓ ✓.** `plan_audio_command` built
   the argv without ffmpeg at the front ✓ ✓, so the spawn tried to exec
   `-hide_banner` as if it were a program ✓ ✓ — and it failed with an
   ENOENT that named the FLAG instead of the missing piece ✓ ✓. The
   house pattern (`build_ffmpeg_command` in lyrics.py) takes the binary
   as the FIRST argument ✓ ✓, and it does now ✓ ✓.
2. **THE FORMAT WAS IN THE WRONG PLACE IN MY OWN TEST ✓ ✓** — the test
   called `plan_audio_command('in.mov', 'out.flac')` and meant `flac` to
   be the format ✓ ✓, but it was the OUTPUT NAME ✓ ✓, so the format
   defaulted to `mp3` ✓ ✓ and the "unknown format is refused" check
   never fired ✓ ✓. A test that passes for the wrong reason is not a
   test ✓ ✓.
3. **THE PHOTOS ARE NOT FAILURES ✓ ✓.** A JPEG has no audio stream ✓ ✓ —
   it is not a broken file, it is a file with no sound ✓ ✓. It comes
   back as `no audio stream — nothing to extract` ✓ ✓, named ✓ ✓, and
   the duplicate comes back as `duplicate — listed more than once` ✓ ✓.
   So the run reads **12 extracted · 3 skipped · 0 failed** ✓ ✓ — and
   the three skips are ACCOUNTED FOR ✓ ✓, not silently dropped ✓ ✓.
4. **`probe()` REFUSED FILES WITH NO VIDEO ✓ ✓.** The probe required a
   video stream ✓ ✓, so it could not read an audio file at all ✓ ✓.
   `require_video=False` asks for the streams of an audio-only file ✓ ✓.

**THE TRACK KEEPS THE SHAPE OF ITS SOURCE ✓ ✓.** The sample rate and the
channel count are not touched ✓ ✓ and the picture is dropped ✓ ✓. The
audio stream is mapped EXPLICITLY (`-map 0:a:0`) ✓ ✓ — the AUDIO-SPLITTER
doc already recorded that bite ✓ ✓: a file carrying an `mjpeg` cover
otherwise gets THAT written instead of the sound ✓ ✓, a fraction of a
second of file that is silent ✓ ✓.

**VERIFIED END TO END, ON THE REAL FILES ✓ ✓:**

- **The run** — twelve real camera movies ✓ ✓ → **12 extracted · 3
  skipped · 0 failed** ✓ ✓, every one aac 44100Hz mono ✓ ✓ → mp3
  44100Hz mono ✓ ✓.
- **The length** — drift against the source **-0.03s to -0.19s** ✓ ✓,
  which is MP3 FRAME ROUNDING ✓ ✓, not lost audio ✓ ✓.
- **THE WRITER IS NOT THE WITNESS ✓ ✓.** `tools/verify-audio-extract.py`
  re-probes every output from disk with its OWN ffmpeg calls ✓ ✓, driven
  by the manifest ✓ ✓ → **12 records checked · 0 problems** ✓ ✓, drift
  vs the manifest **max 0.000s · median 0.000s · over one mp3 frame
  (26 ms): 0/12** ✓ ✓. It also checks the SOURCES are still there and
  still the same length ✓ ✓.
- **THE SIGNAL ITSELF ✓ ✓** — the decoded PCM of every extracted track
  against the decoded PCM of its source ✓ ✓: **correlation 0.999993 and
  0.999994** on the two checked ✓ ✓ — the track IS the source's
  waveform ✓ ✓, sample for sample ✓ ✓. A duration and a level agree
  and the AUDIO IS STILL WRONG ✓ ✓; correlation does not ✓ ✓.
- **The sources are untouched** ✓ ✓ — every size and every mtime
  unchanged ✓ ✓ (e.g. `Movie on 7. 8. 2026. at 19.44.mov` still
  86,590,607 bytes at 2026-08-07 19:46 ✓ ✓).
- `npm run test:all` → **exit 0** ✓ ✓. `npm run test:secrets` → **9/9**
  ✓ ✓. `npm run test:test-chain` → **7/7** ✓ ✓ (108 suites reachable ✓ ✓).
- **The negative control was run** ✓ ✓ — removing the explicit `-map`
  fails the suite ✓ ✓, and it passes again once restored ✓ ✓.

**Decisions:**

- **The track is named after its source** ✓ ✓ — `Movie on 7. 8. 2026. at
  19.44.mp3` for `Movie on 7. 8. 2026. at 19.44.mov` ✓ ✓. That is the
  pairing the reel watcher already looks for (basename + a supported
  audio extension) ✓ ✓, so an extracted track drops straight into the
  reel pipeline beside its movie ✓ ✓.
- **The manifest is the deliverable ✓ ✓**, not the log line ✓ ✓ — it is
  what the second pass checks the files against ✓ ✓.
- **MP3 by default, WAV available** ✓ ✓ — mp3 is what the song indexer
  reads and what the reel watcher pairs ✓ ✓.
- **The sources are never touched ✓ ✓** — every output is a new file in
  a new folder ✓ ✓.

**Open:**

- **The audio is not on the shelf ✓ ✓** — `audio` reads any path ✓ ✓,
  but the INDEX does not record that a track exists ✓ ✓. The next step
  is a shelf of tracks beside the shelf of clips ✓ ✓.
- **No normalisation ✓ ✓** — the level is MEASURED and reported ✓ ✓,
  but nothing is gained up or limited down ✓ ✓.
- **No silence trimming ✓ ✓** — a long quiet passage stays ✓ ✓.
- Unchanged: the `.kai/` durability call, the woody-shaw chart variants,
  the Vercel custom domain, the MJ cookie jar expiry, the hub board's
  completion misattribution, a reel's slug still derived from its
  mutable POST-sheet title.

### 2026-12-30 — sprint 0.109 (the field scan — GitHub asked for the gaps, not the stars)

Asked: *"what's the best way to query for useful GitHub resources that we can
grow with"* ✓ ✓.

**THE PROBLEM.** `twin-github.js` talks to one repo — the owner's own,
scripts only. There was no way to find something on GitHub that answers a
gap the twin already knows it has. The first naive query proved the point:
`gh search repos "topic:segmentation stars:>2000"` puts a course repo at
#1 (26k ★), a Jetson guide at #5, next to the repo that was actually
wanted. Stars are a popularity prior, not a fit signal.

**Shipped:**

- **`lib/twin-github-search.js`** ✓ ✓ — the field scan. `buildQueries` (pure)
  turns a gap into bounded `gh search repos` argvs ✓ ✓; `scoreCandidate`
  (pure, 0–100 with a breakdown) scores a candidate against the gap that
  brought it ✓ ✓; `hashRecord` + `diffWatch` compare runs ✓ ✓;
  `runWatch` is the whole pipeline with an injectable `exec`, so it is
  tested offline ✓ ✓.
- **`lib/twin-github-search.test.js`** — **41 checks** ✓ ✓, no network.
- **`config/github-watch.json`** — 8 gaps seeded from the sprint log's
  `**Open:**` blocks (promptable segmentation, forced alignment,
  inpainting, subtitle layer, video blending, transcription, audio
  normalisation, silence trimming) ✓ ✓.
- **`docs/GITHUB-WATCH.md`** — the reference ✓ ✓.
- **npm** — `github:watch`, `test:twin-github-search` ✓ ✓, in `test:all`
  and `test:unit` ✓ ✓. `data/twin/github-watch.json` is gitignored ✓ ✓.

**THE ONE HARD-WON QUERY DECISION ✓ ✓.** A topic goes out as a `--topic`
flag, never a `topic:...` query word ✓ ✓. GitHub reads
`topic:segment-anything` as `topic:segment` NOT `anything` ✓ ✓ — verified:
the free-text form returned `public-apis/public-apis` (507k ★) first, and
the flag form returned the right set ✓ ✓. `buildQueries` emits the flag and
the test pins it ✓ ✓.

**THE SCORE ✓ ✓:** gapFit 40 (the repo's words name the gap) + maintenance 25
(pushed ≤30/90/180/365 days) + licence 15 (permissive 15, weak 10, copyleft
5, none 0) + language 10 (Python/JS/TS) + traction 10 (stars, a tiebreaker
and nothing more) ✓ ✓. A repo whose words never mention the gap is flagged
`fit-unconfirmed` — a number is not a match ✓ ✓.

**VERIFIED END TO END, AGAINST THE LIVE API ✓ ✓:**

- **The sweep** — 23 queries across 8 gaps → **23/23 ok, 74 candidates,
  20.3 s**, no rate limit hit ✓ ✓.
- **The top of the table** — faster-whisper 100, whisperX 75,
  Montreal-Forced-Aligner 75, open-mmlab/PowerPaint 77, openai/whisper 77 ✓ ✓
  — every one names the gap that brought it ✓ ✓.
- **A gap can come back empty ✓ ✓** — `silence-trimming` returned 0: the
  fresh, starred candidates do not exist at the floor ✓ ✓ (checked by hand:
  the 885★ one last shipped in 2024) ✓ ✓.
- **The 30-a-minute limit, in the wild ✓ ✓** — an accidental partial run hit
  it after 8 queries ✓ ✓; the manifest is `partial: true`, the failed queries
  are named with their reason ✓ ✓, and the 74 candidates from the previous
  run were carried forward ✓ ✓ — a failed query removed nothing ✓ ✓.
- **The retry ✓ ✓** — with `waitForReset` a rate-limited query reads the reset
  from `gh api rate_limit`, sleeps, retries once ✓ ✓; tested with a fake
  sleep ✓ ✓.
- **The manifest** — 64 KB, gitignored ✓ ✓; `firstSeen` survives rescans ✓ ✓;
  `sha` is over `{fullName, pushedAt, licence, archived}` — stars are outside
  it and compared separately (≥25% = traction) ✓ ✓.
- `npm run test:twin-github-search` → **41/41** ✓ ✓.

**Open:**

- **No code is downloaded and nothing is run ✓ ✓** — a candidate is a metadata
  record ✓ ✓; the same boundary `twin-github.js` draws around scripts ✓ ✓.
- **No scheduled sweep ✓ ✓** — the scan runs when the owner runs
  `npm run github:watch` ✓ ✓.
- **No adoption evidence yet ✓ ✓** — `gh search code` (who actually imports it)
  is the natural next signal ✓ ✓.
- **8 gaps, one query per topic + up to 2 keywords ✓ ✓** — the config is sized
  for the 30-a-minute budget ✓ ✓; a bigger gap list will need a paced sweep ✓ ✓.
- Unchanged: the `.kai/` durability call, the woody-shaw chart variants, the
  Vercel custom domain, the MJ cookie jar expiry, the hub board's completion
  misattribution, a reel's slug still derived from its mutable POST-sheet title.

### 2026-12-30 — sprint 0.110 (the sound recorder — choose the source, keep the take)

Asked: *"add option of what source to use for sound recorder"*, then *"also save
[to] local browser storage, allow playback and CRUD"* and *"add download button
for downloading or download all takes you have"*.

**Shipped (all in `pages/dashboard.html`, the Sound Recorder section):**

- **Source picker** ✓ ✓ — `#recSource` lists every `audioinput` from
  `enumerateDevices()` after the default, deduped by `deviceId` (the bare
  `default` entry is skipped — our "Default microphone" is the same thing).
  The choice persists in `localStorage.dt-rec-source` and is passed to
  `getUserMedia` as `deviceId: { exact }` ✓ ✓. A `devicechange` listener
  re-renders; an unplugged source falls back to the default with a sentence
  saying so ✓ ✓. Labels are blank until the first permission grant — the
  picker renders `Microphone N` then re-renders with real names ✓ ✓.
- **Saved takes** ✓ ✓ — every finished MP3 is kept in **IndexedDB**
  (`dt-recordings` → `takes`; localStorage is ~5 MB, a take is 320 kbps) ✓ ✓.
  The list survives a reload; each row has ▶ Play (loads the blob into
  `#recPlayer`), ⬇ Download, ✎ Rename (prompt), × Delete ✓ ✓.
- **⬇ Download all** ✓ ✓ — ONE zip (`recording-takes-<stamp>.zip`):
  a dependency-free STORED zip writer (~60 lines, CRC32), because browsers
  prompt on several automatic downloads and headless Chrome silently drops
  a re-download of an existing name ✓ ✓ (measured: 2 → 2 files).
- **e2e** — `e2e/dashboard-recorder.spec.mjs` grew from 18 to **38 checks** ✓ ✓:
  the picker's options, the `getUserMedia` constraint, the localStorage
  round-trip, the reload, IndexedDB contents, the zip (CRC verified with
  Python's `zipfile.testzip`), playback (blob URL, `currentTime` advancing),
  rename, delete, the empty state.

**Changed on request:** the waveform canvas is **240 px tall** (was 120) ✓ ✓,
and **Stop no longer auto-downloads** ✓ ✓ — the take is saved to the browser
and only ⬇ Download / ⬇ Download all writes a file ✓ ✓. The e2e asserts the
temp download dir is still empty one second after Stop, and that the per-take
⬇ Download is what lands a file (probed: mp3 · 320 kbps · 1.68 s) ✓ ✓.

**Two bugs caught by running it:** the play/pause handler rebuilt the whole
list (puppeteer — and a human — gets "Node is detached from document"); it now
updates the glyphs in place ✓ ✓. And the first Download-all (multiple anchors)
was blocked by the duplicate-name rule above — the zip is the fix ✓ ✓.

**Verified:** `e2e/dashboard-recorder.spec.mjs` → **38/38** ✓ ✓.

### 2027-01-01 — sprint 0.111 (the wiki — digital twin in common terms)

Asked: *"create a github pages explaining digital twin in common terms outlining
the harness, models etc like a wiki page"*.

**Shipped:**

- **`pages/twin-wiki.html`** ✓ ✓ — a wiki-style article on the same chrome as the
  swarm family (house.css + swarm.css + theme.js, same sticky bar and theme
  buttons): a Contents rail on the left (sticky on desktop, stacked card on
  phones), an infobox of quick facts on the right, twelve sections (what is a
  digital twin, the four layers, the harness, the models, the swarm, the
  governor, twins on other machines, finding new tools, what the twin does, how
  it thinks, glossary, see also), and a References list pointing at the files the
  page describes ✓ ✓.
- **`e2e/twin-wiki.spec.mjs`** — **12 checks** ✓ ✓: 200 + title, article has
  ≥10 sections, **every Contents link resolves and every section is in the
  Contents**, infobox ≥8 facts, the article names the harness / models / swarm,
  **every internal link resolves on the server**, the theme buttons switch the
  skin, the phone layout stacks with no horizontal overflow, 0 console errors ✓ ✓.
- **CI** — the spec runs in `pages-test.yml` after the playbook ✓ ✓.
- **Links** — README's "Start here" table and the playbook footer point at the
  wiki ✓ ✓.

**One thing caught by running the spec:** on a 390 px viewport the article was
691 px wide — a grid child's `min-width:auto` let one long path in a `<code>`
push the whole column out. Fixed with `.wiki-shell > * { min-width: 0 }`,
`overflow-wrap` on the article and wrapping table cells — the phone check went
**overflow 313 px → 0** ✓ ✓.

**Verified:** `e2e/twin-wiki.spec.mjs` 12/12 · `skin-lint` 0 errors ·
`page-contract` 8/8 (the new page is guarded by its spec) · `root-pages` 8/8 ✓ ✓.

**Open:** the deploy-test loop needs the commit pushed — the spec is wired in CI
and the page is served from `pages/twin-wiki.html`.

### 2027-01-01 — sprint 0.112 (the talking score — media engraved, text spoken)

Asked: *"Let's create a comprehensive test for engraving music PDF from media
creating text to speech MP3"* ✓ ✓.

**Shipped:**

- **`lib/engrave/engrave.py`** — the talking score ✓ ✓. A media file is
  decoded (ffmpeg → mono PCM), pitched by autocorrelation, quantised to the
  sixteenth grid, written as MusicXML and engraved to PDF by MuseScore
  (`mscore`); a text is spoken by macOS `say` and encoded to MP3
  (libmp3lame). Both halves write into one folder with `manifest.json` —
  basenames only, no absolute paths ✓ ✓.
- **`lib/engrave/engrave.test.py`** — **229 checks** ✓ ✓, the comprehensive
  test: pure units, a synthesized melody muxed into an MP4, real MuseScore
  engraving, real `say` → MP3, the CLI, and the refusals.
- **`docs/ENGRAVE.md`** — the reference ✓ ✓.
- **npm** — `engrave`, `test:engrave` ✓ ✓; in `test:all` and in
  `NON_PORTABLE` (macOS `say`, MuseScore, poppler) ✓ ✓ — `test:unit` stays
  portable.

**The pipeline (media → PDF):** decode → pitch (autocorrelation; the
SMALLEST strong peak wins, so a pure tone does not read an octave low) →
tempo (median inter-onset folded to 60–160 bpm, then a least-squares fit of
the sixteenth grid) → quantise (overlaps truncated at the next onset;
duplicate onsets keep the longer note) → MusicXML (notes crossing a barline
split into tied notes; every duration decomposed into expressible note
values; every measure checked to hold exactly 4/4 before writing) →
MuseScore → probe (`%PDF-`, pages via pdfinfo, creator, bytes) ✓ ✓.

**The pipeline (text → MP3):** `say -f text -o aiff` → `ffmpeg -codec:a
libmp3lame` → verify (ffprobe says mp3, duration > 0, volumedetect mean not
silent) ✓ ✓.

**FOUR THINGS MEASURED THE HARD WAY, all fixed at the source ✓ ✓:**

1. **`say` does NOT refuse an unknown voice ✓ ✓.** `say -v
   NoSuchVoiceXYZ -o out.aiff "test"` exits **0**, writes 26 KB of audio,
   and the voice is the default — a typo'd voice silently ships the wrong
   voice ✓ ✓. The module validates the name against `say -v '?'` FIRST
   and refuses ✓ ✓. The test pins it: no file is written on refusal ✓ ✓.
2. **`say -v '?'` is not column-aligned ✓ ✓.** `\s{2,}` parsed **74 of
   184** lines — long names get a single space ("Eddy (German (Germany))
   de_DE") and ONE region is numeric (`ar_001` — Majed) ✓ ✓. The parser
   now uses `\s+` and allows a numeric region: **184 of 184** ✓ ✓.
3. **The first envelope merged notes ✓ ✓.** A 2048-sample (93 ms) RMS
   frame plus a 2-frame gap tolerance swallowed the 0.15 s silence and
   read two notes as one ✓ ✓. The edge detector is now its own fine
   envelope (256-sample window, 64-sample hop, ~11 ms gap close), and the
   pitch frames live inside the note's middle 60% ✓ ✓.
4. **Onsets read frame starts, ~8 ms early ✓ ✓.** Moved to the
   frame centre; the fixture's refined tempo now reads **100.22 bpm**
   against the 100.0 that was recorded ✓ ✓.

**VERIFIED — the test is the witness, and it re-measures independently ✓ ✓:**

- **Fixture** — 8 notes C4 E4 G4 C5 B4 G4 E4 C4 at 100 bpm, written as a
  WAV and muxed into an **MP4 with a real h264 + AAC track** (ffprobe
  checked) so the input really is media ✓ ✓.
- **The score** — 8/8 pitches exact; onsets within 50 ms; hz within 1 Hz;
  MusicXML = **2 measures, each exactly 16 sixteenths**; PDF = 1 page,
  **MuseScore Studio 4.7.8**, title "Melody Fixture" ✓ ✓; rasterised at
  100 dpi, **0.783% dark** (a blank page is 0) ✓ ✓.
- **The speech** — MP3 2.50 s, mean **−16.5 dB**, peak −2.2 dB ✓ ✓; 3×
  text = 7.91 s; rate 110 = 2.74 s vs rate 300 = 1.57 s ✓ ✓; the test's
  own ffprobe and volumedetect calls agree with the manifest ✓ ✓.
- **Negative control** — dropping the barline tie clause (`or continues`)
  fails **2** checks and exits 1; restored, green again ✓ ✓.
- `npm run test:engrave` → **229/229** ✓ ✓ · `npm run test:test-chain` →
  **15/15** (131 suites reachable, `test:engrave` exempted with its reason)
  ✓ ✓.

**Open:**

- **Monophonic, single staff** ✓ ✓ — chords and polyphony collapse to one
  note per onset; no source separation.
- **No key detection** ✓ ✓ — the staff is written in C major / A minor
  (`fifths 0`, sharps spelled).
- **No speech-to-text** ✓ ✓ — the MP3 speaks the text passed on the
  command line; the media's speech is not transcribed (no STT model is
  cached on this machine).
- Unchanged: the `.kai/` durability call, the woody-shaw chart variants,
  the Vercel custom domain, the MJ cookie jar expiry, the hub board's
  completion misattribution, a reel's slug still derived from its mutable
  POST-sheet title.

### 2027-01-01 — sprint 0.113 (the security sweep — and the hardening that followed)

Asked: *"do a security sweep of the twin and plan hardening, also check if
there are any secrets exposed"* — then: *"do all three, test after each"*.

**THE SWEEP (live-tested against the running server, LAN address included):**

- **H1 — the static server served the whole repo tree.** From the LAN:
  `/.git/HEAD` 200, `.git/config` 200, `/data/credits.sqlite` 200,
  `/data/twin/handoffs.json` 200, `/config/twin-providers.json` 200,
  `/logs/server.launchd.log` 200, `/.secrets-baseline.json` 200,
  `/.claude/settings.json` 200. And `data/twin/swarm-key` (404 that day —
  the key was not created yet) would have been served the moment it was.
- **H2 — the exec fence admitted arbitrary code.** `python3 -c
  "__import__('os').system(…)"` passed every check; `node -e` too; `curl
  -d @file https://…` exfiltrated; `git branch -D` and `git diff
  --output=` were "read-only"; paths outside the repo were readable. And
  the default sandbox was `builtin` — while the `seatbelt` profile was
  INVALID (`file-write-data*` is not a sandbox operation; rc 65), so that
  mode had never run a command.
- **M1 — `/api/mj/*` had no auth, CORS `*`** — GET/POST/DELETE the prompt
  library from the LAN or any visited website (verified: GET 200, DELETE
  reached the store, preflight allowed DELETE with `*`).
- **M2 — swarm key**: in served tree, accepted in `?key=`, embedded in the
  QR + dashboard URL, compared with `!==`.
- **M3 — a random bearer token created a `users` row** on every read.
- **M4 — reflected XSS** in the directory listing:
  `/lib/render/%3Cimg…%3E/..` rendered `<img onerror>`.
- **M5 — mobile-serve.py**: whole repo over 0.0.0.0:8443, evolver proxy
  unauthenticated, `/pair` open to the LAN, Host reflected, 8-hex token.
- **M6 — `/api/health` leaked absolute paths** (dbPath, ffmpeg path).
- **Secrets**: `data/suno-cookies.txt` still publicly readable at
  `raw.githubusercontent.com/…/cd434e4/data/suno-cookies.txt` → 200
  (baselined, pending-rotation). Independent scan: no `AIza…`, `sk-…`,
  `gh*_…`, `xox…`, `AKIA…`, private-key blocks or JWTs in tracked files or
  in any commit. **Found while fixing**: a hardcoded imgbb API key in
  `pages/mj-style-prefix.html:533` (public page — owner decision).
- **L**: no security headers; dashboard innerHTML on `j.title`; 34 tracked
  files with the absolute home path; no rate limiting.

**SHIPPED — P0 (the live exposure):**

- **`lib/serve-paths.js`** — the static allowlist: dot segments refused,
  `pages/ assets/ vendor/ docs/ twin-os/`, `lib/` one level + `lib/render/`,
  `data/` ONLY the 9 catalog files the pages fetch, root `*.html`/`*.md` +
  favicons. The server checks the request AND the resolved target.
  **`lib/serve-paths.test.js` — 14 checks.**
- **`lib/serve.js`** — the allowlist wired in; `listDir` escapes the pathname
  (the XSS); `nosniff` + `Referrer-Policy: no-referrer` + `frame-ancestors`
  on every static response, a locked-down CSP on the listing page.
- **Swarm key moved out of the repo** → `~/.digital-twin/swarm-key` (0600);
  a legacy in-repo key is migrated out and deleted. `twin-swarm-key.test.js`
  — 6 checks.
- **`/api/mj/*` loopback-only** (+ `application/json` required for writes →
  no simple-POST CSRF); **the global CORS `*` removed**; the preflight grants
  nothing. **`lib/api/router-security.test.mjs`.**
- **Exec fence**: `curl` off the allowlist; `git branch` out; `--output`
  refused; `find` `-fprint`/`-ok` refused; `python3 -c/-m/-i` and `node
  -e/--eval/-p/...` refused; absolute paths outside the repo and `..`
  refused. **Default sandbox → `seatbelt`** and the profile rewritten in
  valid SBPL (loopback only, writes only in the repo) — `echo` runs under
  it and an outside write is denied.
- **Health**: no absolute paths. **Dashboard**: `j.title` escaped.

**SHIPPED — P1 (next):**

- `userForToken` no longer creates on read → `findUser` (reads are 401 for
  an unknown token; only the admin grant creates a user); **rate limit**
  300 requests/min per address → 429 + `retry-after`.
- Swarm key: `timingSafeEqual`; **no `?key=` in the API** (header/Bearer
  only); the key rides in the URL fragment (`#key=`), the page keeps it in
  sessionStorage (a reload survives), strips it from the address bar, and
  the QR image is fetched with the header into a blob URL. `isAdmin` is
  constant-time too.
- **mobile-serve.py**: the same static allowlist; `/pair` and
  `/api/pair/status` local-only; the evolver proxy requires the pair token
  (`x-pair-token`, the page sends it); no Host reflection; 32-hex token.
- **`e2e/twin-security.spec.mjs`** — the sweep as a live regression gate
  (real server, plain fetch: 40 checks), wired into `pages-test.yml`.

**SHIPPED — P2 (hygiene):**

- Fetched scripts under `data/twin/scripts` are no longer reachable (not on
  the allowlist) — pinned by a test.
- **All 34 tracked files scrubbed** of `/Users/kaide…` (39 occurrences → `~`;
  the two shell scripts use `${HOME}`).
- **`.github/workflows/secrets-rotation.yml`** runs `test:secrets --strict`
  in CI — red while the baselined suno leak is un-rotated (its own workflow
  so it cannot mask the other gates). **GitHub secret scanning + push
  protection enabled** on the repo.
- The live launchd server was restarted and re-checked from the LAN address:
  every one of the previously-readable paths is 404, `/api/mj/prompts` 403,
  `/api/health` clean, the pages still 200.

**Verified:** after P0 — `serve-paths` 14, `serve-guard` 17, `twin-swarm-key`
6, `router-security`, `agent-loop` 83, twin unit suites, e2e: mj-console,
twin-swarm, twin-network, twin-playbook, twin-wiki, floating-toolset,
landing, twin-os. After P1 — twin-swarm, twin-network, mobile-pair, mj-console,
dashboard-recorder, twin-wiki, twin-playbook, landing, twin-os,
`twin-security` 40; after P2 — the affected unit suites + `test-chain` 15,
`agents-md-budget` 12, `page-contract` 8, `root-pages` 8.

**Open (owner's call):** rotate the suno cookies and mark the baseline
`rotated`; the imgbb key in `pages/mj-style-prefix.html` (client-side by
design, public — move the upload behind the server or rotate it); the
fetched-scripts exec approval.
