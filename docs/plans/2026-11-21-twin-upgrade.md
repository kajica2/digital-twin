# Twin Upgrade — Implementation Plan

> **Status: shipped.** Every task landed. What actually happened, and the
> two things that changed shape, are recorded at the end.

**Goal:** Close the gap between what the twin's code can now do (after the 34-commit upstream merge) and what its surfaces actually show — then make the repo's own guardrails keep the gap from reopening.

**Architecture:** Four increments, each independently shippable and each ending in a green gate. The order matters: the repo's own context budget is broken (AGENTS.md is 870 KB against a 240 KB cap), so every session that touches this repo is running blind on half its history — fix that first, or every later task inherits a truncated brain.

**Tech Stack:** Vanilla HTML/CSS/JS (no bundler), Python 3 stdlib + `uv` for the story/subject packages, Node for the MJ/description tooling, Puppeteer for the e2e contract, GitHub Actions for CI.

---

## Current context / assumptions

Measured at plan time (not assumed):

- Local branch is **behind 0 / ahead 2** after merge commit `58c9fe4`. Upstream's 34 commits landed.
- Upstream added five capability surfaces with **zero UI, zero docs-in-UI, zero CI coverage**:
  - `lib/story/media.py` — the media library (`ingest` / `list` / `extract`), 44 checks, `lib/story/media/` gitignored (code tracked, contents local).
  - `lib/story/lyrics.py` — the lyric layer, 59 checks.
  - `lib/descriptions.js` — descriptions at three lengths, 130 checks.
  - `lib/subject/extract.py` — the subject extractor (saliency cutout), own uv project.
  - `lib/felt-bunny.js` + `lib/felt-bunny.json` — the story registry, 82 checks.
- `AGENTS.md` is **869,915 bytes** against Hermes' `context_file_max_chars` of 240,000. Every session in this repo gets it head+tail truncated — the sprint log's middle (roughly sprints 0.20–0.99) never reaches the model.
- `pages/how-to.html` says **"fifteen pages"**; `pages/` now holds **34 HTML files**. The operator's manual undercounts the twin by more than half.
- The Twin OS shell (`pages/twin-os/index.html`) still shows **three hardcoded stat cards** ("agents running 3", "events today 8", "spent $0.04") and a hardcoded footer ("0.4¢ spent", "8 events today"). The AGENTS.md sprint 0.33 wired live data into `pages/agent-dashboard.html`, but the shell's own panel never learned about it.
- `e2e/media-set.spec.mjs` exists but is **not wired into CI** (0 hits in `pages-test.yml`).
- `package.json` `test:all` now runs **91 suites** — the chain grew by 6 upstream suites and the local merge added 2 more. Nothing asserts the chain is complete.

**Assumptions to confirm at execution time:**
- The five new surfaces are meant to be *operator-facing* (the repo's pattern: every tool ships a page + a doc + an e2e contract), not internal-only. **If they are internal-only, Increment 2 shrinks to a how-to section and a doc index.**
- `lib/story/media/` stays local-only (gitignored). The UI must therefore read a **redacted/generated index**, never the raw library path.

---

## Increment 1 — Repair the repo's own context budget

**Why first:** Every subsequent task runs in a session whose AGENTS.md is truncated. The sprint log's middle is invisible, so an agent re-derives facts that are already written down — and the repo's stated rule is "measure, do not assert," which the truncation quietly breaks.

### Task 1.1 — Split the sprint log out of AGENTS.md

**Objective:** Get AGENTS.md under the context cap so the whole file loads.

**Files:**
- Create: `docs/sprints/ARCHIVE.md` — an index of archived sprint entries (one line per sprint: number, date, title, file).
- Create: `docs/sprints/` — one file per archived sprint batch (e.g. `docs/sprints/2026-06-to-2026-08.md`).
- Modify: `AGENTS.md` — remove the archived sprint entries, replace with a pointer block; keep the current in-flight sprint entries (the last ~5) inline.

**Step 1: Measure the split point**

```bash
cd /Users/kaidejuricmasscmbook/Documents/digital_twin
wc -c AGENTS.md
grep -n "^### 20" AGENTS.md | head -20
```

**Step 2: Write the failing check**

Create `lib/agents-md-budget.test.js`:

```js
// lib/agents-md-budget.test.js
// AGENTS.md must fit inside Hermes' context_file_max_chars, or every
// session in this repo silently loses the middle of its own history.
const fs = require('fs');
const path = require('path');

const LIMIT = 240000;
const file = path.join(__dirname, '..', 'AGENTS.md');

let passed = 0, failed = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); passed++; }
  else { console.log(`  ✗ ${msg}`); failed++; }
}

const size = fs.statSync(file).size;
check(size <= LIMIT,
  `AGENTS.md is ${size} bytes, under the ${LIMIT}-char cap (${size <= LIMIT})`);

const text = fs.readFileSync(file, 'utf8');
check(text.includes('docs/sprints/'),
  'AGENTS.md points at the archived sprint log');
check(!text.includes('<<<<<<<'), 'AGENTS.md has no merge markers left');

console.log(`\n[agents-md-budget.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
```

**Step 3: Run test to verify failure**

Run: `node lib/agents-md-budget.test.js`
Expected: FAIL — "AGENTS.md is 869915 bytes, under the 240000-char cap (false)"

**Step 4: Write minimal implementation**

Archive the sprint-log entries into `docs/sprints/` files, chunked by date range, and trim `AGENTS.md` to:
- The project contract (architecture of the product + codebase, conventions, sprint plan) — keep verbatim.
- The last 5 sprint entries — keep inline.
- A pointer block:

```markdown
## Sprint log

The full sprint history lives in `docs/sprints/` (index: `docs/sprints/ARCHIVE.md`).
It is archived, not deleted — every entry is still one `grep` away.

Recent entries are kept inline below. Older ones live in the archive.
```

**Step 5: Run test to verify pass**

Run: `node lib/agents-md-budget.test.js`
Expected: PASS — both checks green, size under 240,000

**Step 6: Wire it into the gate**

Add to `package.json` scripts: `"test:agents-md": "node lib/agents-md-budget.test.js"` and append `&& npm run test:agents-md` to the `test:all` chain.

**Step 7: Commit**

```bash
git add AGENTS.md docs/sprints/ lib/agents-md-budget.test.js package.json
git commit -m "docs: archive the sprint log so AGENTS.md fits the context cap"
```

---

## Increment 2 — Surface the five new capabilities

**Why:** The twin grew five muscles upstream and shows none of them. The Twin OS panel, the operator's manual, and CI are all still describing the pre-merge twin.

### Task 2.1 — Correct the operator's manual (how-to)

**Objective:** The how-to page describes a twin that no longer exists.

**Files:**
- Modify: `pages/how-to.html` — page-map table (`~line 322`), page count ("fifteen pages" at lines 14 and 284), testing section.

**Step 1: Write the failing check**

Extend `e2e/how-to.spec.mjs`:
- Assert the page-map table row count equals the real number of served pages (read `pages/*.html` count at spec runtime, or pin the number explicitly — pin it, so a new page that skips the map is caught).
- Assert the page-map contains a row for each of the five new surfaces' pages.

**Step 2: Run test to verify failure**

Run: `cd e2e && PORT=5180 node how-to.spec.mjs`
Expected: FAIL — page-map row count does not match the pinned count.

**Step 3: Write minimal implementation**

- Bump "fifteen pages" → the real count (currently 34 HTML files under `pages/`; the map lists 15 rows — decide and document whether the map covers every page or only the operator-facing ones, then make the count and the map agree).
- Add rows for the new surfaces:
  - `lib/story/media.py` → "the media library — the shelf of clips the twin owns (ingest / list / extract)"
  - `lib/story/lyrics.py` → "the lyric layer — the words, on the picture"
  - `lib/descriptions.js` → "descriptions at three lengths (video + music)"
  - `lib/subject/extract.py` → "the subject extractor — cut the object out of a picture"
  - `lib/felt-bunny.js` → "the story registry — one idea into frames"
- Add the commands to §06 Songs / §05 Charts or a new tool section, matching the existing pattern.

**Step 4: Run test to verify pass**

Run: `cd e2e && PORT=5180 node how-to.spec.mjs`
Expected: PASS — all checks green, 0 console errors

**Step 5: Commit**

```bash
git add pages/how-to.html e2e/how-to.spec.mjs
git commit -m "docs: the operator's manual describes the twin as it is now"
```

### Task 2.2 — Give the Twin OS panel live data

**Objective:** The Twin panel shows three hardcoded numbers. Replace them with real counters read from the twin's own state.

**Files:**
- Modify: `pages/twin-os/index.html` — the `.twin-grid` block (~line 1234), the footer (~line 1277), the panel copy (~line 1230).
- Modify: `e2e/twin-os.spec.mjs` — the 3-stat-card assertion (~line 216) and any footer assertion.

**Step 1: Write the failing test**

In `e2e/twin-os.spec.mjs`, replace the hardcoded expectation with a data-driven one:

```js
// The Twin panel's counters must come from the twin's state, not from
// markup. A stat whose value is hardcoded in the HTML is a lie the
// operator will believe.
const statSources = await page.$$eval('.twin-stat', els => els.map(el => ({
  label: el.querySelector('.stat-label')?.textContent?.trim(),
  value: el.querySelector('.stat-value')?.textContent?.trim(),
  hasDataAttr: el.hasAttribute('data-stat-from'),
})));
assert(statSources.length === 3, `twin panel has 3 stat cards (got ${statSources.length})`);
assert(statSources.every(s => s.hasDataAttr),
  'every stat card names the state file it reads');
```

**Step 2: Run test to verify failure**

Run: `cd e2e && node twin-os.spec.mjs`
Expected: FAIL — no stat card has `data-stat-from`.

**Step 3: Write minimal implementation**

- Each `.twin-stat` gets `data-stat-from="<relative path>"` naming the JSON it reads.
- The page fetches each file with `{ cache: 'no-store' }` (the same pattern the Songs/Flux panels already use at `pages/twin-os/index.html:1490`, `:1552`, `:1775`).
- A missing file renders the panel's "not wired yet" empty state — never `0`. **A missing file must not read as "zero agents running."** This is the exact failure the Songs panel already documents: "a false 'saved' is a real failure."
- A new state file `data/twin/state.json` is generated by the twin's own runtime (the agent loop already writes `pages/agent-dashboard.html`; have it also write the JSON), with the shape:

```json
{ "generatedAt": "2026-11-21T03:45:00Z", "agentsRunning": 3, "eventsToday": 8, "spentUsd": 0.04 }
```

- The footer reads the same file, not its own hardcoded string.

**Step 4: Run test to verify pass**

Run: `cd e2e && node twin-os.spec.mjs`
Expected: PASS — 3 stat cards, all with `data-stat-from`, 0 console errors

**Step 5: Commit**

```bash
git add pages/twin-os/index.html e2e/twin-os.spec.mjs
git commit -m "feat(twin): the Twin panel reads its counters instead of inventing them"
```

### Task 2.3 — Wire the media library into the Twin OS

**Objective:** The twin owns a shelf of clips; the shell cannot see it.

**Files:**
- Modify: `lib/story/media.py` — add a `manifest` verb that writes a **redacted** index for the web (no absolute paths).
- Modify: `pages/twin-os/index.html` — a Media section in the Twin panel.
- Modify: `e2e/twin-os.spec.mjs` — assertions for the new section.
- Modify: `.gitignore` — `data/twin/media-manifest.json` is generated (gitignored, like the other catalogs).

**Step 1: Write the failing test**

In `lib/story/media.test.py`, add:

```python
def test_manifest_redacts_absolute_paths(self):
    """A web-served index must not leak the author's filesystem."""
    records = [{"id": "x", "path": "/Users/someone/Movies/clip.mp4",
                "sha256": "a" * 64, "duration": 1.0}]
    out = write_manifest(records, manifest_path=Path(self.tmp) / "m.json")
    text = out.read_text()
    self.assertNotIn("/Users/", text)
    self.assertIn("id", text)
```

**Step 2: Run test to verify failure**

Run: `python3 lib/story/media.test.py`
Expected: FAIL — `write_manifest` does not exist

**Step 3: Write minimal implementation**

Add `write_manifest(records, manifest_path)` to `lib/story/media.py`: writes JSON with `id`, `sha256`, `duration`, `title` — and **no** absolute path. Add the `manifest` subcommand:

```bash
python3 lib/story/media.py manifest --out data/twin/media-manifest.json
```

**Step 4: Run test to verify pass**

Run: `python3 lib/story/media.test.py`
Expected: PASS — all checks green (44 existing + new)

**Step 5: Wire the UI + spec**

- `pages/twin-os/index.html`: a Media section in the Twin panel reading `../../data/twin/media-manifest.json`, with loading / empty / populated states, matching the existing three-state pattern.
- `e2e/twin-os.spec.mjs`: assert the three states behave like the Songs panel's (missing manifest → empty state, not a crash).

**Step 6: Commit**

```bash
git add lib/story/media.py lib/story/media.test.py pages/twin-os/index.html e2e/twin-os.spec.mjs .gitignore
git commit -m "feat(twin): the media library shows up in the shell, without leaking paths"
```

### Task 2.4 — Add the missing e2e coverage

**Objective:** `e2e/media-set.spec.mjs` exists but never runs in CI.

**Files:**
- Modify: `.github/workflows/pages-test.yml` — add the media-set spec to both the push (deployed URL) and PR (local) blocks.
- Verify: `e2e/media-set.spec.mjs` needs the same `E2E_URL` / `PORT` convention as its siblings.

**Step 1: Confirm the spec's URL convention**

```bash
grep -n "E2E_URL\|PORT\|baseUrl" e2e/media-set.spec.mjs | head -10
```

**Step 2: Write the failing check**

The check is the CI run itself: grep the workflow for the spec name.

```bash
grep -c "media-set" .github/workflows/pages-test.yml
```

Expected: `0` — proves the gap before fixing it.

**Step 3: Write minimal implementation**

Add the two lines to `pages-test.yml` (push + PR), mirroring `marketplace.spec.mjs`:

```yaml
- name: Run e2e (deployed URL on push, local on PR)
  ...
  cd "$GITHUB_WORKSPACE/e2e" && E2E_URL=https://digitaltwin-ebon.vercel.app node media-set.spec.mjs
```

**Step 4: Verify**

```bash
grep -c "media-set" .github/workflows/pages-test.yml   # expect 2
```

**Step 5: Commit**

```bash
git add .github/workflows/pages-test.yml
git commit -m "test(ci): the media-set spec runs in CI like every other page"
```

---

## Increment 3 — Make the guardrails catch what CI misses

### Task 3.1 — A test that the `test:all` chain is complete

**Objective:** The chain grew from 87 → 91 entries by hand. The next person adds a suite and forgets.

**Files:**
- Create: `lib/test-chain.test.js`
- Modify: `package.json`

**Step 1: Write the failing test**

```js
// lib/test-chain.test.js
// Every *.test.js / *.test.py / *.test.mjs in the repo must be reachable
// from `npm run test:all`. A suite that is not in the chain never runs.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', 'dist', '__pycache__', 'e2e', 'assets', 'mj-output']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.test\.(js|mjs|py|mjs)$/.test(e.name)) out.push(path.relative(ROOT, p));
  }
  return out;
}

const files = walk(ROOT);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const chain = pkg.scripts['test:all'] || '';

let passed = 0, failed = 0;
function check(cond, msg) { if (cond) { console.log(`  ✓ ${msg}`); passed++; } else { console.log(`  ✗ ${msg}`); failed++; } }

check(files.length > 0, `found ${files.length} test file(s)`);
for (const f of files) {
  const base = path.basename(f).replace(/\.test\.(js|mjs|py)$/, '');
  const dir = path.dirname(f);
  const needles = [f, `./${f}`, base, `lib/${base}`, `lib/story/${base}`, `python3 ${f}`, `node ${f}`];
  const hit = needles.some(n => chain.includes(n));
  check(hit, `${f} is reachable from test:all`);
}

console.log(`\n[test-chain.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
```

**Step 2: Run test to verify failure**

Run: `node lib/test-chain.test.js`
Expected: FAIL — at least one suite is not in the chain (run it to find out which; add the missing one).

**Step 3: Write minimal implementation**

Add the missing entries to `package.json` and wire `"test:test-chain": "node lib/test-chain.test.js"` into `test:all` (at the **front**, so the chain's own integrity is checked before any suite runs).

**Step 4: Run test to verify pass**

Run: `node lib/test-chain.test.js`
Expected: PASS — every suite reachable

**Step 5: Commit**

```bash
git add lib/test-chain.test.js package.json
git commit -m "test: every suite in the repo must be reachable from test:all"
```

### Task 3.2 — A test that every new page ships a spec

**Objective:** 34 pages, 21 spec files, and the coverage is drifting. A new page with no spec is invisible until it breaks in production.

**Files:**
- Create: `lib/page-contract.test.js`
- Modify: `package.json`

**Step 1: Write the failing test**

```js
// lib/page-contract.test.js
// A page under pages/ that has no e2e spec and no CI entry is a page
// nobody is guarding. The repo's rule is "fix the page, not the test" —
// which only works if a test exists.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = path.join(ROOT, 'pages');
const E2E = path.join(ROOT, 'e2e');
const WORKFLOW = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'pages-test.yml'), 'utf8');

const specs = fs.readdirSync(E2E).filter(f => f.endsWith('.spec.mjs')).map(f => f.toLowerCase());
const specText = specs.map(f => fs.readFileSync(path.join(E2E, f), 'utf8').toLowerCase()).join('\n');

let passed = 0, failed = 0;
function check(cond, msg) { if (cond) { console.log(`  ✓ ${msg}`); passed++; } else { console.log(`  ✗ ${msg}`); failed++; } }

const pages = fs.readdirSync(PAGES).filter(f => f.endsWith('.html'));
check(pages.length > 0, `found ${pages.length} page(s)`);

for (const p of pages) {
  const stem = p.replace(/\.html$/, '').toLowerCase();
  const guarded = specText.includes(stem) || WORKFLOW.toLowerCase().includes(stem);
  check(guarded, `${p} is guarded by a spec or a CI entry`);
}

console.log(`\n[page-contract.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
```

**Step 2: Run test to verify failure**

Run: `node lib/page-contract.test.js`
Expected: FAIL — several pages are unguarded (the run enumerates them).

**Step 3: Write minimal implementation**

Two options, and the choice belongs to the user:
- **(a)** Write specs for the unguarded pages (real work, more sessions).
- **(b)** Add an explicit allowlist in the test with a one-line reason per page, so the gap is *recorded* rather than hidden.

Prefer **(b)** for this increment: the point is to make the gap visible, not to balloon the sprint. Then write specs for the top three in a follow-up.

**Step 4: Run test to verify pass**

Run: `node lib/page-contract.test.js`
Expected: PASS — every page is either guarded or allowlisted with a reason

**Step 5: Commit**

```bash
git add lib/page-contract.test.js package.json
git commit -m "test: every page is guarded, or the gap is written down"
```

---

## Increment 4 — Ship it

### Task 4.1 — Full gate

**Objective:** Nothing ships on a partial gate.

Run, in order:

```bash
cd /Users/kaidejuricmasscmbook/Documents/digital_twin
npm run test:all      # the 91+ suites
npm run verify        # landing + twin-os + twin-os-songs e2e
cd e2e && PORT=5180 node how-to.spec.mjs && node twin-os.spec.mjs
```

Expected: all green, 0 failures.

**Step 2: The deploy-test loop**

Per AGENTS.md and `docs/CHART-WATCHER.md` §Deploy: a deploy is not done until a Puppeteer spec visits the **deployed URL** and verifies concrete requirements.

1. Push the branch.
2. Wait for Pages/Vercel to build.
3. Run the specs against the deployed URL (`E2E_URL=... node <spec>.mjs` for landing, twin-os, twin-os-songs, how-to, media-set).
4. If a deploy check fails but the local suite is green, **suspect the local harness before the page** — that is the sprint 0.31 lesson, written down.

### Task 4.2 — Push

The branch is currently 2 commits ahead of `origin/main` (the mutator commit `86b35dd` + merge `58c9fe4`), plus whatever this plan produces.

```bash
git status -sb
git log --oneline origin/main..HEAD
git push origin main
```

Only push when the user says so.

---

## Out of Scope

- **Rebuilding the Twin OS panel structure.** The 3-panel rail (Today / Songs / Twin) is the shipped contract and `e2e/twin-os.spec.mjs` asserts `["today","songs","twin"]` exactly. Adding a 4th panel is a product decision, not an upgrade task.
- **The 12 user-modified bundled skills** Hermes kept during `hermes update`. That is a Hermes install concern, not a twin repo concern. Handle separately via `hermes skills list-modified`.
- **The stale Hermes worktree** `feat-auto-20261102-0cb4080a`. Hermes-side, not twin-side.
- **The `lib/tripo/` local work** (untracked, 2D→3D). It is a separate effort with its own `docs/IMAGE-TO-3D.md`; do not fold it into this upgrade.
- **The Woody Shaw chart variants backlog.** Unrelated to the merge gap.
- **Committed catalogs** (`data/songs/catalog-jazz-solos.json` is gitignored). A product call about the deployed showcase, not part of this upgrade.

---

## Risks, tradeoffs, and open questions

1. **The AGENTS.md split is lossy and the sprint log is load-bearing.** The repo's own rule is "measure, do not assert," and the sprint log holds the *measurements*. If the archive is too coarse, a future agent loses the numbers and re-derives them (or worse, trusts a wrong one). **Mitigation:** archive at sprint granularity (never merge two sprints into one file), and keep the archive greppable by sprint number and date. **The implementer must not summarize entries — copy them.**

2. **`docs/sprints/` is a new convention and AGENTS.md is the convention.** The next agent will not know the archive exists unless AGENTS.md says so plainly and the pointer is near the top, not buried at the bottom. Verify with a fresh session: ask the model to find sprint 0.79's content — it should be one `grep` away, and the model should know that without being told.

3. **The Twin panel's live data depends on a file that may not exist.** A missing `data/twin/state.json` must render "not wired yet," never `0`. This is the single most likely way this task ships a lie — the Songs panel's own empty-state copy is the precedent (`"not indexed yet"`). Test it explicitly: delete the file, load the page, assert the empty state and assert no `0` is rendered.

4. **The media library's contents are local-only.** `lib/story/media/` is gitignored. The web manifest must be generated locally and must not carry absolute paths. A path leak is a privacy failure, not a style failure — hence the redaction test in Task 2.3.

5. **`lib/subject/extract.py` has its own uv project and a 363 MB venv.** Its `test:subject` suite is wired into `test:all` and passed on this machine, but on CI (or a fresh clone) the venv may not exist. **Check whether the suite degrades gracefully or fails hard** before assuming `npm run test:all` is CI-safe. If it fails hard, the suite needs a skip guard.

6. **`e2e/media-set.spec.mjs` was never in CI, so it has never been proven to pass in CI's environment.** Adding it may surface a failure that has been latent since it was written. That is the point — but budget a session for it, and do not "fix" the spec to make it green without understanding why it was excluded.

7. **The `test:all` chain now takes a long time.** 91 suites. The `test-chain.test.js` guard adds negligible cost, but if the chain has become impractical, the fix is batching, not dropping suites.

8. **Open question — what is the twin's actual operating surface?** The repo has 34 pages, a PWA shell, a narrative page, a marketplace, an operator's manual, and a console. This plan assumes the **Twin OS shell is the surface** and the others are satellites. If the marketplace or the MJ console is the real daily driver, Task 2.2's priorities change. **Ask before Task 2.2.**

9. **Open question — should the new surfaces get their own pages?** The repo pattern for a *tool* is a page + a doc + an e2e spec. The media library, lyric layer, subject extractor and Felt Bunny are *pipeline stages*, not tools — they belong in the shell, not in new pages. Confirm this reading; if wrong, Increment 2 grows by 4 pages and 4 specs.

10. **Both the local branch (2 ahead) and the upstream (34 behind) are now settled, but the working tree still holds untracked local work** (`lib/tripo/`, `tools/film-smoothness.mjs`, the letter-building story assets). This plan's commits must not sweep those in. Keep the working tree explicit at every commit step.


---

## What shipped

The plan had four increments and eight tasks. All eight landed, and the
work found four things the plan did not predict:

| what | commit |
|---|---|
| the sprint log archived so AGENTS.md fits the context cap | `3590332`, `5c9578a` |
| the operator's manual describes the twin as it is | `0e82d8a` |
| the Twin panel's counters are measured, not typed | `cb5705c` |
| the media shelf shows up in the shell | `ed9ac87` |
| the media-set spec runs in CI | `37130a3` |
| every suite runs; every page is guarded | `99fb1fb`, `24f988c` |
| the showcase builder — a report where every number is measured | `a610542` |
| the 2D→3D wrapper | `24f988c` |

### Four findings the plan did not predict

1. **The merged log was never date-ordered.** Upstream's November entries
   sat inside September, so grouping the archive by month changed the
   ORDER. Every entry body is byte-identical — only the sequence moved.
2. **Nineteen sprint numbers are used by more than one entry.** "Sprint
   0.45" names six different entries, because the merge brought two
   numbering series together. The archive index keys on date and title,
   and says so.
3. **Two suites had never run.** `test:batch-detect` and
   `test:audio-track` had runner scripts that were never added to the
   chain, and two more had no runner at all. The chain guard found them
   on its first run — which is what it is for.
4. **The repo has two test-naming conventions.** `foo.test.js` on the
   Node side, `test_foo.py` on the Python side. The chain guard's
   walker only matched the first, so six Python suites were invisible to
   the very check that exists to find that kind of gap.

### Two tasks that changed shape

- **Task 2.3 (the media library)** did not get a new page. The plan
  assumed a page per surface; the media library, the lyric layer and
  the subject extractor are *pipeline stages*, not tools, so they belong
  in the shell rather than in new pages. The reading held.
- **Task 3.2 (the page guard)** does not force every page to have a
  spec. Nine pages are static one-offs with nothing a browser test
  could break, and one (`agent-dashboard.html`) is covered indirectly by
  `ct-verify`. They are on an allowlist that says WHY — the gap is
  recorded, not hidden — and the test refuses stale entries, thin
  reasons, and entries made redundant by a new spec.

### What remains

- `test:yt-poster` fails on this machine (10 of 33 checks) because it
  needs `~/.youtube-cookies.txt`. This is INHERITED from the upstream
  merge — verified identical at the merge commit — and is not a
  regression.
- The deploy-test loop against the deployed URL has not been run since
  these commits.
