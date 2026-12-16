# Midjourney Automation — drop a prompt, get an image

> Drop `.md` prompt files into `prompts-inbox/`; the watcher submits them to
> Midjourney, tracks the resulting task, and moves the prompt to `processed/`.

---

## What it is

Two components following the repo's established watcher pattern (see
`docs/CHART-WATCHER.md` and `docs/SONGS-WATCHER.md`):

1. **`lib/mj-watcher.js`** — polls `prompts-inbox/` every 2 seconds for new
   `.md` files. Same lockfile-based concurrency guard, stale-lock detection,
   retry-once, SIGTERM-clean shutdown pattern as the chart and song watchers.

2. **A submitter backend**, chosen by `engine` in `lib/mj-config.json`:

| `engine` | Module | What it drives |
|----------|--------|----------------|
| `web` *(default)* | `lib/mj-web.js` | `midjourney.com/imagine` — the prompt bar in MJ's own web app |
| `discord` | `lib/mj-submitter.js` | the `/imagine` slash command in Discord, via the MJ bot |

Both accept identical CLI arguments, so the watcher swaps between them
without caring which is active.

**Prefer `web`.** The Discord route needs a second logged-in session
(Discord) inside the automation profile, and when that lapses the failure
surfaces as a generic 45-second "textarea not found" timeout. The web route
needs no Discord at all — just a cookie jar exported from a browser already
logged into midjourney.com.

## Files

| File | Purpose |
|------|---------|
| `lib/mj-watcher.js` | Poll-loop watcher. Pure-Node, no deps. |
| `lib/mj-web.js` | **Web backend** — drives midjourney.com/imagine. |
| `lib/mj-revise.js` | **Re-evolve an edit job** — new prompt, the SAME attachments, style reference, profile and flags. |
| `lib/mj-download.js` | **Fetch a pack's images** — reads `prompt-NN/meta.json` and writes the CDN cells through the headed browser (`npm run mj:download -- --dir mj-output/<pack>`). Also exports `fetchImage`, which `lib/mj-revise.js` uses. |
| `lib/mj-fetch-fullres.js` | **Fetch the native-resolution cells** — the un-suffixed CDN path serves 1456×816 against the preview's 1141×640 (`npm run mj:fullres -- <jobId> 0_0 0_1`). |
| `lib/mj-submitter.js` | Legacy Discord backend + shared CDP primitives. |
| `lib/mj-cookies.js` | Cookie-jar loading (Netscape + JSON), `__Host-` rules. |
| `lib/mj-config.json` | Configuration (engine, cookies, ports, MJ defaults). |
| `lib/mj-watcher.test.js` | Lockfile logic tests. |
| `lib/mj-cookies.test.js` | Cookie parsing + `__Host-` tests (37 assertions). |
| `bin/mj-watcher.sh` | LaunchAgent wrapper. Multi-candidate Node resolution. |
| `prompts-inbox/` | Drop zone for `.md` prompt files. |
| `prompts-inbox/processed/` | Processed prompts land here. |
| `mj-output/` | Per-prompt output: `<slug>/prompt-NN/` with `prompt.md` and `meta.json` (task id + the generated image URLs). |
| `logs/mj-watcher.log` | One line per prompt processed. |

## Quick start

```bash
# 1. Install ws (CDP dependency)
npm install ws

# 2. Edit config to point at your Discord Midjourney channel
#    Open lib/mj-config.json and set:
#      discord.channelUrl: the Discord channel URL where MJ lives
#      chrome.userDataDir: a Chrome profile you'll sign into Discord ONCE

# 3. Start the watcher (foreground, one-shot)
node lib/mj-watcher.js --once

# 4. Drop a test prompt
cat > prompts-inbox/test-prompt.md <<'EOF'
# my test prompt

A serene Japanese garden at golden hour, koi pond, cherry blossoms,
warm light filtering through maple trees, cinematic, 35mm photography
--ar 16:9 --s 250
EOF

# 5. Process it
node lib/mj-watcher.js --once

# 6. Check results
ls mj-output/
tail -5 logs/mj-watcher.log
```

## Prompt file format

Prompt files are Markdown. The first non-frontmatter paragraph is used as the
Midjourney prompt. MJ parameters (`--ar`, `--style`, `--s`, `--sref`, etc.)
are embedded in the prompt text.

```markdown
---
title: My Prompt
tags: [urban, graffiti]
---

Street-level medium shot of a brightly painted Buenos Aires tenement
at first light, every panel a different saturated color, covered in
fresh graffiti, cinematic, shot on 35mm --ar 3:4 --style raw --s 250
```

Metadata beyond the prompt body is optional — only the prompt text is sent.
YAML frontmatter (between `---` delimiters) is stripped automatically.

## Configuration

Edit `lib/mj-config.json`:

```json
{
    "discord": {
        "channelUrl": "https://discord.com/channels/@me"
    },
    "chrome": {
        "debugPort": 9444,
        "userDataDir": "/tmp/mj-chrome-profile"
    },
    "mj": {
        "outputDir": "mj-output",
        "defaultArgs": "--ar 3:4 --style raw --s 250",
        "generationTimeoutMs": 120000
    },
    "paths": {
        "chromeBin": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    }
}
```

Key settings:

- **`discord.channelUrl`** — The Discord channel URL. Defaults to DM with MJ
  bot (`@me`). Replace with your Midjourney server's channel URL like
  `https://discord.com/channels/123456/789012`.

- **`chrome.userDataDir`** — Chrome profile directory. **You must sign into
  Discord in this profile once.** A fresh profile starts logged-out and the
  watcher will fail. See "Chrome profile setup" below.

- **`chrome.debugPort`** — CDP port (default `9444`). Picked to avoid
  collision with any existing Chrome debug port (`9222`, `9333`).

- **`mj.defaultArgs`** — The **master suffix**: the flags every render carries
  unless the prompt names its own. Set 2026-11-07 to

  ```
  handmade 2D bedtime animation still, linocut print texture, deep blue and warm red ink on cream paper, no text --chaos 5 --ar 1:1 --raw --sref 667921269 --profile a13mc1d --stylize 21 --hd
  ```

  It **leads with the look** — the scene belongs first in the prompt, the
  master follows it ✓. Then: low chaos so the picture stays calm, the
  square ratio (1:1 — the shape of the reference frame), `--raw` and
  `--stylize 21` because the literal-photo reference is the goal and the
  stylize is the enemy, one style reference and one profile so every
  render lives in the same world, and `--hd`. Override
  per-prompt by naming the flag yourself — and the override *wins*: a
  prompt with its own `--sref`, `--style`, `--raw`, `--s` or `--stylize`
  keeps its own and the master's copy of that slot is dropped, never
  doubled. (`--stylize` and `--s` are one slot; `--raw` and `--style raw`
  are one switch. MJ honours the LAST of a duplicated flag, so a doubled
  one is a silent override — the class of bug the prompt builder's guards
  exist for.)

- **`mj.master`** — the master *prompt*: the visual brief the current work
  is made against, with the job it came from, its full text, and the
  suffix above.

- **`mj.generationTimeoutMs`** — Max wait for MJ to generate (default 120s).
  MJ 4-up grids typically take 30-90s.

Web-backend settings:

- **`engine`** — `"web"` (default) or `"discord"`. Selects the submitter.

- **`web.cookiesFile`** — Cookie jar exported from a logged-in browser
  (default `~/.midjourney-cookies.txt`). Netscape or JSON. **Secret.**

- **`web.userDataDir`** — Browser profile for the web backend (default
  `/tmp/mj-web-profile`). Separate from the Discord profile so the two
  backends never contend for one Chromium instance.

- **`web.acceptTimeoutMs`** — How long to wait for a new task to appear after
  pressing Enter (default 45s). This is the acceptance signal.

- **`web.generationTimeoutMs`** — How long to wait for that task's 4-up grid
  (default 180s). Relax-mode jobs queue, so this is deliberately generous.

- **`paths.webBrowserBin`** — Browser for the web backend. Must be a browser
  that runs headed (Chrome or Comet).

## Web backend setup (`engine: "web"`, default)

No Discord needed. Two steps.

### 1. Export a cookie jar from a logged-in browser

Open midjourney.com in a browser where you are signed in, and export the
cookies for that site (a "Get cookies.txt"-style extension, or a DevTools
cookie export as JSON — either format works). Save it to the path in
`web.cookiesFile` (default `~/.midjourney-cookies.txt`).

**This file is a live session token — treat it as a password.** It is
`.gitignore`d (`*-cookies.txt`, `mj-cookies*.txt`), and it lives outside the
repo by default. It expires; when MJ starts showing the login page again,
re-export.

Verify the jar before a run:

```bash
node lib/mj-web.js --prompt-file assets/mural-prompts/whats-gonna-be-groove.md \
  --all-prompts --preflight
```

`--preflight` launches the browser, checks the cookies were accepted, loads
the Imagine page, confirms the prompt bar exists, and reports how many
prompts are queued — **without submitting anything**. It costs no
generations, so run it whenever you suspect the session has lapsed.

### 1b. When the jar is stale: re-export it from the live browser

A jar can stop being accepted while its token still looks unexpired, and
the refresh exchange can be refused outright:

```
[mj-web] midjourney.com rejected the session — refreshing it
[mj-web] the session could not be refreshed — the refresh exchange was refused (HTTP 400):
  { "error": { "code": 400, "message": "TOKEN_EXPIRED" } } }
```

That is a **dead jar**, not a broken tool. The fix is a fresh export — and
the user's own browser usually still holds a live one, so there is no need
to sign in again.

`~/bin/mj-comet-cookies.py` exports the live Comet profile's Midjourney
cookies, decrypted, as a Netscape jar:

```bash
PY=$(dirname $(readlink -f $(which yt-dlp)))/python3
"$PY" ~/bin/mj-comet-cookies.py ~/.midjourney-cookies.txt
```

It borrows yt-dlp's Chromium-family cookie decryption (the same 'v10'
AES-CBC scheme and the 'Comet Safe Storage' keychain entry) rather than
reimplementing the keychain dance. The jar it writes carries the
`__Host-Midjourney.AuthUserTokenV3_i` / `_r` pair plus `cf_clearance`.

**MEASURED 2026-12-05:** the stale jar's id token had expired and its
refresh token was refused with `TOKEN_EXPIRED`; the live Comet still held
auth cookies expiring January 2027. Re-exporting fixed it, and
`--preflight` went green with zero generations spent.

**Preflight first, always.** It is free, and it distinguishes "the jar is
dead" from "the prompt was refused" in one command.

### 1c. A source job used as a reference anchor

A prompt can carry an existing Midjourney frame as its reference. The
anchor is the cell's **CDN URL**, carried verbatim in the prompt's flags:

```
--sref https://cdn.midjourney.com/<jobId>/0_3.webp --sw 300   # style
--edit https://cdn.midjourney.com/<jobId>/0_3.webp              # image
```

**MEASURED 2026-12-05:** that URL answers `200` from a browser **without
credentials** (`credentials: 'omit'`), so Midjourney's own servers can
fetch it — the CDN 403s `curl`, which is Cloudflare, not auth. The
`--edit` path is measured as accepted on this account; `--cref` is
measured as REFUSED (sprint 0.93).

Two paths, two purposes: `--sref` carries the **style** (palette,
material, texture), `--edit` carries the **image** (the exact frame). A
prompt that wants the frame's look uses `--sref`; one that wants that
frame transformed uses `--edit`.

**`--defaults ''` when the pack carries its own suffix.** The config's
master suffix ends with `--edit https://s.mj.run/3Hv2HR2n3Zs` — the
artist's own identity anchor — and MJ honours the LAST of a duplicated
flag, so without the override the master's anchor would replace the
pack's.

### 2. Run it

```bash
node lib/mj-web.js --prompt-file <file.md> --all-prompts
node lib/mj-web.js --prompt-file <file.md> --all-prompts --dry-run   # no browser
```

### Two constraints worth knowing

**The browser must be HEADED.** Cloudflare fingerprints headless Chromium:
the first couple of submissions succeed, then `/api/submit-jobs` returns 403
and the page becomes the "Just a moment..." interstitial. A visible window
passes cleanly. The backend therefore never launches headless, and it detects
the interstitial and fails with an explanatory message rather than timing out.

**`__Host-` cookies must not carry a `Domain` attribute.** Both MJ auth
tokens use that prefix. A browser silently *drops* a `__Host-` cookie that has
a domain, and the site then just renders "Log in" with no error — the only
symptom is a 45s "textarea not found". `lib/mj-cookies.js` strips the domain
and expresses those cookies via `url` instead; it is unit-tested for exactly
this.

### How success is judged

A cleared prompt box is **not** proof of acceptance — the UI clears it either
way. The acceptance signal is **Midjourney's own answer**: the response to
`POST /api/submit-jobs` carries the new job id, the job type and the full
command the job was created with. That response is captured in the page and
read back, so a run leaves machine-checkable evidence rather than a claim.

The feed is only consulted afterwards, for the finished images — it lags the
submission by 9–15 seconds and longer when the queue is busy.

### The composer is driven with ENTER, not the send button

Measured against the live page (2026-10-22), clicking the composer's send
button **does not submit**, however the click is delivered: `element.click()`,
a full CDP mouse sequence (`mouseMoved` / `mousePressed` / `mouseReleased`
with `buttons:1`), a pointer+mouse+click event sequence, and the same with
`document.hasFocus()` confirmed true at click time. `elementFromPoint` at the
button's centre resolves to the button's own SVG path, so the coordinates are
right — and no `/api/submit-jobs` request is made either way.

Pressing **ENTER** in the composer does submit. The focus matters: after the
composer re-renders it takes the focus with it, and an ENTER that lands on
the page body does nothing. The backend refocuses the textarea before every
ENTER, which is what makes consecutive submissions land.

This is also why the older note "Enter degrades after the first submission of
a session" was wrong: the cause was lost focus, not ENTER.

### The account's job queue can refuse a prompt — silently

Midjourney's relaxed mode holds a couple of jobs at a time. When the queue is
full, a submission is **turned away without a word**: the composer logs the
prompt (`/api/prompt-session-log`), never asks for a submission
(`/api/submit-jobs`), and shows no error. The prompt just stays in the
composer.

A tool that only watches for the submit response reads that refusal as
"nothing happened" — which is exactly how it first presented. The backend
reads Midjourney's own queue readout ("2 queued jobs"), waits for room, and
retries. A submission is accepted with one job queued and refused with two.

### A bad parameter is refused the same silent way

The refusal above has a second cause, and it needs the **opposite** response:
the queue is fine, and the **prompt** is what Midjourney turned down. Waiting
will not help — the prompt has to change.

Measured live on 2026-10-22 with an empty queue, one prompt each:

| parameter | result |
|---|---|
| `--style raw` | accepted |
| `--style niji` | **refused** — 0 submissions |
| `--style fire` | **refused** |
| `--style neon` | **refused** |
| no style | accepted |

Midjourney's own
[parameter list](https://docs.midjourney.com/hc/en-us/articles/32859204029709-Parameter-List)
confirms why: **v8 has no `--style` parameter at all.** The only style
control is `--raw` (Raw Mode), and `--niji` is a *model* switch, not a
style. A style value that v8 does not know is dropped along with the whole
submission, with no error anywhere.

The backend distinguishes the two cases with Midjourney's own queue readout:
room in the queue means the prompt was refused, so the run **fails fast**
with a message naming the likely parameter, instead of burning eight
retries on a prompt that can never land. The refusal is recorded per prompt
and the pack continues.

### The account's moodboards apply to every prompt

The composer's **Personalize** control is on by default, and it puts the
account's profile and moodboards into every generation — whatever the prompt
says. There is no flag for "no moodboards": the prompt text cannot express
it, and a style reference (`--sref`) is a different thing entirely.

Measured on the account used for the sheets (2026-10-22): profile #8 plus
four moodboards (#92, popart, yellow taxi, kowloon city). Every generation
inherited them until the control was cleared.

`--no-personalize` clears it before the pack runs:

```bash
node lib/mj-web.js --prompt-file <file.md> --all-prompts --no-personalize
```

Two things make this less obvious than it looks:

- **A React `element.click()` does not flip the control.** It needs a real
  mouse event (`Input.dispatchMouseEvent`) at the button's coordinates.
- **The state has no attribute to read.** The selected option is painted a
  saturated coral and the unselected one a neutral grey, so the two are
  separated by their oklab **chroma** (~0.23 against ~0.02).

The backend therefore reads the state, clicks, and then **reads it again** —
a flip that did not take is reported rather than silently producing
personalised output.

The flag is opt-in: the default path is untouched. That is deliberate for a
**comparison sheet**, where every variant has to be rendered under the same
conditions — re-rendering one tile without the account's moodboards would
make it the odd one out visually, whatever the angle says.

### A prompt's OWN `--profile` is not the account's personalization

`--profile` is also how the house grade is applied — the codes in
`assets/mural-prompts/named-not-owned-anchors.md`
(`brvazka mhw6dpq xr39csb det21e6 67lkfw3`) are the artist's own moodboard
selection, carried in the prompt text on purpose.

So the backend's check has to tell the two apart, and it does it against
the accepted job's **own recorded command**: the ids between `--profile`
and the next flag. MEASURED 2026-11-02, the greedy form of that parse
(`(?:\s+\S+)*`, no stop condition) swallowed every flag that followed the
codes, so a command carrying

```
--profile brvazka mhw6dpq xr39csb det21e6 67lkfw3 --stylize 755 --ar 16:9
```

reported `--stylize`, `755`, `--ar` and `16:9` as though they were
moodboard ids. The consequence is not cosmetic: with `--no-personalize` a
prompt carrying the artist's own profile would be **failed** as "the
account's personalization was applied" — a false failure against the
account, for the account's own grade. The parse now stops at the next
flag (`lib/mj-web.test.js` §4b).


## Chrome profile setup (one-time) — Discord backend only

The watcher needs a Chrome profile where you're signed into Discord and have
access to the Midjourney server.

```bash
# 1. Pick a profile directory (set it in mj-config.json)
mkdir -p /tmp/mj-chrome-profile

# 2. Launch Chrome with that profile AND remote debugging
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9444 \
  --user-data-dir=/tmp/mj-chrome-profile \
  --no-first-run

# 3. Sign into Discord in this Chrome window.
# 4. Navigate to your Midjourney bot DM or server channel.
# 5. Verify /imagine works by typing one prompt manually.
# 6. Close Chrome.

# The profile now has Discord auth cookies. The watcher reuses it.
```

**After setup, verify the profile works headlessly:**
```bash
# Test that the submitter can connect
node lib/mj-submitter.js --dry-run --prompt "test prompt --ar 1:1"
```

## Interactive use (without the watcher)

Run the submitter directly to send a one-off prompt:

```bash
# Submit a text prompt directly
node lib/mj-submitter.js --prompt "A serene Japanese garden at golden hour --ar 16:9"

# Submit from a file
node lib/mj-submitter.js --prompt-file prompts-inbox/my-prompt.md

# Dry run (validate prompt parsing without launching Chrome)
node lib/mj-submitter.js --dry-run --prompt "test --ar 3:4"
```

## Install as a LaunchAgent

```bash
# 1. Validate plist syntax
plutil -lint ~/Library/LaunchAgents/com.kaidjuric.digital-twin.mj-watcher.plist

# 2. Bootstrap (service starts immediately)
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.kaidjuric.digital-twin.mj-watcher.plist

# 3. Force an immediate run
launchctl kickstart -k gui/$(id -u)/com.kaidjuric.digital-twin.mj-watcher

# 4. Confirm it's running
launchctl print gui/$(id -u)/com.kaidjuric.digital-twin.mj-watcher | grep -E "(state|last exit|program)"
```

## Tests

```bash
# Lockfile logic tests (no Chrome/Discord needed)
npm run test:mj

# Dry-run smoke test (validates config + prompt parsing)
node lib/mj-watcher.js --once --dry-run
```

## Downloading a pack's images

`lib/mj-web.js` writes `prompt.md` + `meta.json` per prompt (the task id
and the job's CDN urls). It does not write image files — the CDN 403s
plain clients and blocks a cross-origin fetch, so the bytes have to be
pulled from inside a midjourney.com tab.

```bash
# the browser must already be running on :9445, headed, logged in
node lib/mj-download.js --dir mj-output/<pack>          # every cell
node lib/mj-download.js --dir mj-output/<pack> --slot 2 # one cell per job
npm run mj:download -- --dir mj-output/<pack> --dry-run  # the plan, no browser
```

Files are named `0_<slot>.<ext>` with the **extension taken from the URL
the CDN served** — naming a WebP `.png` makes the artifact lie about its
own format. A prompt with no urls in its meta is reported and skipped; a
cell that never renders is reported and does not stop the rest.

`--force` re-fetches cells already on disk; without it a second run is a
no-op (which is what makes it safe to re-run after a partial download).

### Full-resolution cells

`lib/mj-download.js` fetches the **preview** — the `0_<slot>_640_N.webp`
path the feed's url list names (1141×640). The CDN serves the **original**
at the same path without the `_640_N` size marker:

```bash
npm run mj:fullres -- <jobId> 0_0 0_1 0_2 0_3 --out mj-output/<pack>/prompt-01
```

MEASURED 2026-11-02: the original is **1456×816** — the native MJ grid
cell — against the preview's 1141×640, and it is a different file, not a
re-encode (490 KB against 156 KB). The `_U` variant is a third thing: it
only exists if the job was actually upscaled in the studio UI, and the CDN
answers **422** for a job that was not (`--upscale` tries it anyway).

The bytes still have to come through the headed browser — the CDN 403s
curl — so this reuses `lib/mj-download.js`'s `fetchImage`.

## A soft-banned submission

Midjourney can accept a submission and then never queue it: the
`POST /api/submit-jobs` answer carries a `job_id` with `softban: true`,
and the job never appears in the feed and never renders (the CDN 404s
every size, forever). Measured 2026-10-26 — two `--v 7 --oref`
submissions came back this way.

The tool used to print `submitted: job <id>` and then spend its whole
acceptance window hunting for a job that does not exist, reporting "the
feed disagrees" — a sentence about the tool, not about the cause. It now
reports the softban, names the job id and the job type, and moves on.

`--accept-on-submit` is the opposite lever and is deliberately separate:
when the feed merely LAGS (a relaxed queue can publish a job minutes
after it renders), the submission's own job id is authoritative and the
metadata is written with `matchedBy: "submit-response"`. A softban is
refused before that flag is ever consulted, so trusting the id can never
paper over a job that will not render.

## Which version supports which reference flag

`--oref` (omni reference) is a **v7** flag. Measured 2026-10-26 on this
account, one prompt each:

| asked | result |
|---|---|
| `--oref <url>` with no `--v` | refused — the text is logged, no submission is asked for |
| `--v 8.2 --oref <url>` | refused, same silent way |
| `--v 7 --oref <url>` | **accepted** (job `6772ca10`, `v7_raw_diffusion`) |

A refused prompt looks exactly like a bad parameter, so the version is
always named explicitly in a pack that uses a reference flag. `--hd` is
a v8 flag and is dropped on v7. The account's own proven v8.2 recipe
(`--chaos 10 --ar 91:51 --raw --profile <codes> --stylize 50 --hd`)
carries no reference flag at all — its identity comes from the
personalization profile.

## Limitations

- **Requires Discord login.** A fresh Chrome profile needs one-time sign-in.
  The profile persists auth cookies for subsequent runs.
- **Discord DOM may change.** Discord's web app is a moving target. The
  selector logic may need updating if Discord changes their textarea or
  message rendering.
- **No upscale workflow yet.** The submitter captures the 4-up grid (or
  whatever MJ returns). Automatic upscale (clicking U1-U4) is a future
  enhancement.
- **Single-process.** Backlog of N prompts takes N × ~90s. No parallel
  submissions.
- **CDP dependency requires `ws` package** for WebSocket. `npm install ws`
  in the repo root.
---

## Re-evolving an edit job (`lib/mj-revise.js`)

An **edit job** is one made with images attached — a face photo, a
scene photo. Its command carries them:

```
iphone camera realistic couple dancing --ar 3:4 --raw
  --sref https://s.mj.run/LIw4i-evx5g
  --profile xy9cz8o 5s2lvkr nq7qlpg gx3g58u 5vodqxt xr39csb det21e6
  --edit https://s.mj.run/1kgq0q6JG4s https://s.mj.run/3MjF3uJtjlI
  --stylize 0 --v 8.2 --hd
```

`lib/mj-revise.js` takes that job and re-runs it with **new prose**,
keeping the attachments, the style reference, the profile, the moodboard
codes and every flag:

```bash
npm run mj:revise -- --source <jobId> \
  --prompt-file assets/mural-prompts/<pack>.md
```

The prompt file is an ordinary pack (one top-level bullet per prompt).
The tool reads the source job's own `full_command` from the live feed,
so the flags are **never transcribed by hand** — "the same settings" is
true by construction.

### Which flags the new prompt wins

The source's flags are carried over, but a flag the **new prompt**
already names is not appended a second time. Midjourney resolves a
doubled flag by taking the **last** one, so a collision does not error
— it silently picks the wrong value, and the artist never finds out.

Concretely: the source job was made with `--style raw --s 21`, and the
new prompt says `--style niji`. Appending the source's flags blindly
produced

```
… --style niji --style raw --s 21 --edit … --ar 16:9
```

MJ takes the last `--style`, so the source's `raw` won and the
prompt's `niji` was discarded. Same failure class as the duplicated
`--ar` and `--sref` (PM-2026-09-24-dup-flags).

The rule, one flag at a time:

| Flag | Owner | Why |
| --- | --- | --- |
| `--style` / `--raw` | the **new prompt**, if it names one | the prompt's style must not be shadowed by the source's |
| `--s` | the **new prompt**, if it names one — or if it names a style | the source's `--s` is coupled to the source's `--style` |
| `--ar` | the **source** | this tool re-evolves a job, so it keeps the job's shape. Emitted **last** so it wins. |
| `--edit` | the source's attachments | emitted before `--ar` |
| everything else | the source | carried verbatim |

`--raw` is the same switch as `--style raw`, so a prompt carrying
`--raw` owns the style slot too. The guards match the **flag**, not a
value: a prompt ending in a bare `--style` still means the prompt owns
that flag.

**Every flag is resolved exactly once — the composed command never
contains two of the same flag.** That invariant is what
`npm run test:mj-revise` checks, across six prompt shapes.

### Two ways to run `mj-revise` without spending a generation

```bash
node lib/mj-revise.js --source <jobId> --inspect       # the recipe, then stop
node lib/mj-revise.js --source <jobId> --prompt-file pack.md --dry-run
```

`--inspect` prints the source's prose, its `--edit` attachments and the
flag set it carries, then exits — no prompt is composed. `--dry-run`
composes every prompt and prints the exact command Midjourney would
receive, then exits. Neither submits, neither creates an output directory.
Both still need the browser, because the source record is read from the
feed, not from the job page.

Recorded because the gap cost a generation: `--dry-run` was not a real flag
and was silently ignored (the run submitted), and the way to "just look at
the source" was a prompt file with no bullets — which falls through to the
legacy single-prompt parser and submits the note itself (job `ef28b581`,
2026-10-30).

### Why `--edit` travels in the prompt text

Midjourney's web composer has an "Attach to prompt" slot, and driving
it over CDP means fighting a file input that sits behind a React
portal, that toggles open and closed, and that MJ **dedupes** (the
same bytes return the same `s.mj.run` id and render no new chip at
all). Every one of those is a *silent* failure: the submission lands as
a plain generation with no reference image and nothing says so.

Typing the source's own `--edit <url> …` into the prompt text does the
same job with none of that. Verified: the result comes back as
`v8-2_edit_diffusion` / `edit_ref_diffusion` with the **exact** source
URLs in its command — one submission in ~8s.

### The outcome check

A submission can still land as a plain `diffusion` job. The tool checks
the resulting job for the attachments and the edit job type, and says
so loudly when they are missing rather than shipping the image as a
success.

### Reuse

A variant whose prose **and** attachments already exist in the feed is
reused instead of re-generated (the feed match requires the source's
`--edit` URLs, so an unrelated job can never be mistaken for it). Use
`--no-reuse` to force a fresh generation.

### Its own browser

The MJ web profile is one mutable resource — one page, one composer,
one file input — so two agents on the same instance fight over it. The
tool runs on its own port (`:9445`) with its own copy of the profile
(`/tmp/mj-revise-profile`); a copied profile keeps Chrome's singleton
lock, which the tool clears before launching.

### Output

`mj-output/revise/<pack>/prompt-NN/` — the 4-up grid plus a `meta.json`
carrying the task id, the composed command, the attachment URLs and
`imageUrls` (the key the dashboard index and the contact sheet read).
`node lib/mj-contact-sheet.js --pack revise/<pack>` builds the
comparison sheet.

---

## The account's personalization (`--profile`) — what actually happens

Measured 2026-10-22 while re-sending a 19-still pack.

**The composer toggle is not the lever.** The account's profile and
moodboards are injected into the `POST /api/submit-jobs` payload by the
web app itself:

```json
{"t":"imagine",
 "prompt":"… --ar 16:9 --raw --profile p7486486688810663962 --stylize 50 --hd --v 8.2",
 "f":{"mode":"relaxed"}}
```

The `--profile <id>` is **not** in the text that was typed. The
composer's "Personalize → On/Off" toggle can read **"Off"** while the
profile is still injected, and the profile id is in the job's recorded
`full_command` — which is the record of what Midjourney actually ran.

**Things that were tried, and what happened:**

| Approach | Result |
|---|---|
| Composer's "Personalize → Off" | Removes *some* of the moodboard references (4 of 6 in one run) and **does not** remove the profile. The toggle reads "Off" while the profile is still injected. |
| Stripping `--profile` from the payload (CDP `Fetch` interception) | The request is **answered but unreadable** — the app publishes the submit result on a page global (`window.__mjSubmit`), which a debugger-continued request never reaches. |
| Stripping `--profile` from the payload (patching the page's own `fetch`) | Midjourney **refuses** the submission: a submit-jobs payload without the profile token creates no job at all. The token is required. |
| `midjourney.com/moodboards` → the "Selected (4)" buttons | Those are a **bulk counter**, not a per-moodboard toggle. Clicking them does not deselect anything. |
| Deselecting moodboards, then submitting in the same session | **Works.** The recorded command has no `--profile` and the prose comes back verbatim — but the state does not survive, and another session working in the same account re-selects them. |

**So the tool verifies instead of pretending.** `lib/mj-web.js
--no-personalize` checks the accepted job's own `full_command` and
**fails the prompt** if a `--profile` is there, naming the cause:

```
(7/19) FAIL — the account's personalization was applied
(--profile aeq4jzq mhw6dpq xr39csb det21e6 67lkfw3)
```

That is better than a silent moodboard-styled generation: the failure
record says what to do, and the failure is per-prompt, not per-pack.

### Two more things the web backend gets wrong silently

**Draft mode.** The composer has a per-account "Draft Mode" toggle. A
job submitted in draft mode comes back as `v8-2_draft_bs24_diffusion`
with a `--draft` flag — not a still. The feed gate (which requires a
plain job) rejects it, *after* the generation was paid for. The tool
now clears draft mode before submitting (`ensurePromptMode`), read with
the same chroma test as the other segmented controls: the selected
option is a saturated coral, the unselected one a neutral grey.

**Aspect-ratio spelling.** A request for `--ar 21:9` comes back
recorded as `--ar 7:3` — the same 2.333:1 picture, Midjourney's own name
for it. A strict string comparison called that a mismatch and failed two
good generations. `lib/mj-feed.js` now treats the two as the same ratio.

### Prompt length

Midjourney **rewrites a prompt over ~1000 characters**. Measured on the
same pack: the brief's 1,800-character versions came back compressed
("A wide, static shot at the mouth of a tenement stoop" → "Wide static
shot, tenement stoop mouth") — losing exactly the measurable details a
plate check asks for. 922 characters came back verbatim; 1,006 did not.
A marker word does not help: it is part of the prose, and Midjourney
renders prose.

---

## Instagram: posting a still as a story

`lib/ig-poster.js` posts a reel with a caption. A **story** is the
format that needs no caption, which is the right target for artwork
that has nothing to say in words:

```bash
npm run ig:story -- reel-inbox/stories/<image>.jpg
```

A story is 1080×1920. A still of another shape goes on that canvas: the
frame centred, the rest a blurred fill of itself.

### The cookie jar is the gate

Instagram revokes sessions **server-side**, so a jar can be perfectly
well-formed and still dead:

| The jar | What Instagram does |
|---|---|
| Expired (the one that shipped, from 2026-10-09) | Redirects to `/accounts/password/reset/` |
| Copied from a live browser profile | Shows the account picker, then asks for the password |

Neither failure is loud, which is why the tool checks explicitly and
names the cause:

```
Error: not logged in — no Create button at instagram.com.
```

`npm run ig:check-cookies` reports the jar's shape and its age. The jar
now lives at `~/.instagram-cookies.txt` (see `lib/ig-config.json`).

### A bug this found

`lib/ig-poster.js` called `cdpConnect(PORT)`, but `cdpConnect` takes a
**debug URL** — the poster's reel path had been failing with
`Error: Invalid URL` before it ever reached Instagram. Fixed to
`cdpConnect(\`http://127.0.0.1:${PORT}\`)`.

### What the web composer can and cannot do

**Instagram's web create menu has three entries: Post, Live video and Ad.**
There is no **Story** — stories cannot be made from a browser at all.
That is a product limitation, not a selector problem, and the tool
says so out loud rather than failing silently:

```
the web composer has no "Story" option (it offers Post, Live video and
Ad) — posting as a feed POST WITH NO CAPTION instead. A post is
permanent and public; a story lives 24 hours.
```

The fallback is the other thing worth having: a feed post with an
**empty** caption. The caption box is simply never touched.

### Six things that were wrong, in the order they were found

1. **`cdpConnect(PORT)`** — it takes a debug URL. The reel path had been
   failing with `Error: Invalid URL` before it ever reached Instagram.
2. **`GET /json/new`** — Chrome answers that with "Using unsafe HTTP
   verb GET…", which is not JSON. A browser with no open tab could not
   be attached to at all. `lib/mj-submitter.js` now uses **PUT**, with
   the GET kept for older Chrome.
3. **The cookie URL** was built as `https://.instagram.com` — the
   Netscape domain field carries a leading dot, which belongs in the
   `domain` attribute but not in a URL. Chrome would not place a
   sessionid set that way.
4. **The "logged in" check read `innerText`** for "Home" / "Messages".
   The web nav is icon-only; the labels live in `aria-label` on the
   svg. The check reported "not logged in" on a page that was plainly
   logged in — the feed was right there in the screenshot.
5. **The create control is `svg[aria-label="New post"]`** now, not
   `a[href="/compose/"]` and not `svg[aria-label="Create"]`.
6. **The share button had to be scoped to the create dialog.** The feed
   behind the modal has its own "Share" button on every post, and an
   unscoped search found THAT one first: the click opened a share sheet
   for somebody else's post, nothing was published, and the post count
   did not move. The upload also lands on a **crop screen** ("back",
   "next", "select crop", "select zoom") — "next" has to be clicked
   through before the caption screen appears.

And one that was in the browser, not the code: `input.files` is
read-only in current Chrome, so the old
`DataTransfer → input.files = dt.files` trick throws and uploads
nothing. `DOM.setFileInputFiles` sets the files natively — the same
call puppeteer's `uploadFile()` makes, and it needs no native file
dialog to be dismissed.

**Verified end to end:** the post is live at
`instagram.com/kaidjuric/p/Dezt_6ckTv3/` — no caption, post count
578 → 579.
