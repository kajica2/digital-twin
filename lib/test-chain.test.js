// lib/test-chain.test.js — every suite in the repo must be reachable from
// `npm run test:all`.
//
// WHY
//
//     The chain grew by hand: 87 → 91 → 93 → 95 over a few sprints, and
//     every entry was typed. A suite that is not in the chain never runs,
//     and nobody finds out — the file sits there, green, doing nothing.
//
//     The fix is not a longer chain; it is a check that the chain is
//     COMPLETE. So this test walks the repo, finds every test file, and
//     asserts each one is named by the chain.
//
// WHAT IT LOOKS FOR
//
//     A test file counts as reachable when the chain mentions it — by its
//     path, or by a script name that runs it. The check is deliberately
//     generous about HOW (a suite may be run by a wrapper), because the
//     thing that matters is that the suite RUNS, not how it is spelled.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

// What "in the repo" means: git's tracked set.
//
// The walk below reads the working tree, which also holds gitignored local
// scratch. test:yt-traction pointed at lib/yt-traction.test.js — gitignored
// with the rest of the yt-* fleet (sprint 0.135) and never committed. On
// the Mac the file is on disk, so the chain passed; on any fresh clone
// (CI) `node lib/yt-traction.test.js` dies with "Cannot find module".
// A suite is a file IN the repo — the tracked set decides.
const TRACKED = new Set(execFileSync('git', ['ls-files'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}).split('\n').filter(Boolean));

// Directories that hold no project tests. `.worktrees` is a git
// worktree of the repo — its copies of the suites are the same suites.
const SKIP_DIRS = new Set([
    'node_modules', '.git', '.venv', 'venv', 'dist', '__pycache__',
    '.worktrees', '.hermes', 'assets', 'e2e', 'mj-output', 'coverage',
    '.claude-flow', '.swarm',
]);

// Files whose name says "test" but which are not suites — the fixtures
// and the harness helpers.
const NOT_A_SUITE = [
    /test-fixtures/,
    /fixtures?\//,
];

// Suites that are deliberately NOT in the chain, and why.
//
// The chain's rule is that a suite which is not in it never runs. That
// rule is right for the suites that ARE meant to run — but the fix for
// a suite that does not belong in the chain is not to hide the file
// from the walker. A file the walker cannot see is a silent gap; an
// exclusion that is written down, with the command that runs it, is a
// decision.
//
// Every entry is checked below for the one thing that makes it honest:
// the file still exists. An exclusion that outlives its suite is a
// stale lock on a door nobody opens any more.
const EXCLUDED_FROM_CHAIN = {
    'lib/story/song_facts.test.py':
        'it measures a 159-second master, so it is an operator command ' +
        '(npm run test:song-facts), not a chain entry',
};

function walk(dir, out = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
        return out;
    }
    for (const e of entries) {
        if (e.name.startsWith('.') && e.name !== '.claude') continue;
        if (SKIP_DIRS.has(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        // TWO naming conventions live in this repo: `foo.test.js` (the
        // Node side) and `test_foo.py` (the Python side). The first
        // version of this walker only matched the first, so six Python
        // suites — including the Tripo wrapper's — were invisible to it.
        else if (/\.test\.(js|mjs|py)$/.test(e.name) || /^test_.*\.py$/.test(e.name)) {
            out.push(p);
        }
    }
    return out;
}

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[test-chain.test]');

const files = walk(ROOT)
    .filter(f => {
        if (NOT_A_SUITE.some(re => re.test(f))) return false;
        return !(path.relative(ROOT, f) in EXCLUDED_FROM_CHAIN);
    })
    .filter(f => TRACKED.has(path.relative(ROOT, f).split(path.sep).join('/')));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const chain = pkg.scripts['test:all'] || '';
const scripts = pkg.scripts || {};

check(files.length > 0, `found ${files.length} test file(s) in the repo`);
check(chain.length > 0, 'package.json has a test:all chain');

const chainEntries = chain.split('&&').map(s => s.trim()).filter(Boolean);
check(chainEntries.length > 50,
    `the chain runs ${chainEntries.length} suites`);

// For every test file, is there a script that runs it, and is THAT
// script in the chain?
const unreachable = [];
const orphanedScripts = [];

for (const file of files) {
    const rel = path.relative(ROOT, file);
    const base = path.basename(file).replace(/\.test\.(js|mjs|py)$/, '');
    const dir = path.dirname(rel).replace(/\\/g, '/');

    // The scripts whose command mentions this file, by path or by name.
    const runners = Object.entries(scripts).filter(([, cmd]) => {
        if (typeof cmd !== 'string') return false;
        return cmd.includes(rel) ||
               cmd.includes('./' + rel) ||
               cmd.includes(base + '.test') ||
               cmd.includes(base + '.py') ||
               cmd.includes(base + '.js') ||
               cmd.includes(base + '.mjs');
    }).map(([name]) => name);

    if (!runners.length) {
        unreachable.push(rel);
        continue;
    }
    // The script must be reachable from the chain — directly or through
    // another script that the chain calls.
    const inChain = runners.some(r => chainEntries.includes(`npm run ${r}`));
    if (!inChain) {
        // One level of indirection: the chain may call a wrapper that
        // calls the runner.
        const wrapped = runners.some(r => {
            const cmd = scripts[r] || '';
            return chainEntries.some(entry => {
                const target = entry.replace('npm run ', '');
                return scripts[target] && String(scripts[target]).includes(r);
            });
        });
        if (!wrapped) {
            unreachable.push(`${rel} (runner: ${runners.join(', ')} — not in the chain)`);
        }
    }
    // A script that runs a test but is not in the chain is a silent gap.
    for (const r of runners) {
        const cmd = String(scripts[r] || '');
        const runsThisFile = cmd.includes(rel) || cmd.includes('./' + rel);
        if (runsThisFile && !chainEntries.includes(`npm run ${r}`)) {
            const wrapped = chainEntries.some(entry => {
                const target = entry.replace('npm run ', '');
                return scripts[target] && String(scripts[target]).includes(r);
            });
            if (!wrapped) orphanedScripts.push(r);
        }
    }
}

check(unreachable.length === 0,
    unreachable.length
        ? `every test file is reachable from test:all — ${unreachable.length} not:\n      ${unreachable.join('\n      ')}`
        : `all ${files.length} test files are reachable from test:all`);

check(orphanedScripts.length === 0,
    orphanedScripts.length
        ? `no runner script is orphaned — ${orphanedScripts.join(', ')}`
        : 'no runner script is orphaned');

// The chain must not name a script that does not exist — a typo there
// silently skips a whole suite, and `npm run` would fail the chain.
const missingScripts = chainEntries
    .filter(e => e.startsWith('npm run '))
    .map(e => e.replace('npm run ', ''))
    .filter(name => !(name in scripts));
check(missingScripts.length === 0,
    missingScripts.length
        ? `every script the chain names exists — missing: ${missingScripts.join(', ')}`
        : 'every script the chain names exists');

// ...and the FILE a chain script runs must be in the repo. An entry whose
// file is gitignored (or never `git add`-ed) passes on the machine that
// has it on disk — and dies on a fresh clone. test:yt-traction was one.
const untrackedFiles = [];
for (const entry of chainEntries) {
    const name = entry.replace('npm run ', '');
    const cmd = String(scripts[name] || '');
    for (const tok of cmd.split(/\s+/)) {
        if (/^[\w./-]+\.(js|mjs|py|sh)$/.test(tok) && !TRACKED.has(tok)) {
            untrackedFiles.push(`${name} -> ${tok}`);
        }
    }
}
check(untrackedFiles.length === 0,
    untrackedFiles.length
        ? `every file a chain script runs is tracked — untracked: ${untrackedFiles.join(', ')}`
        : 'every file a chain script runs is tracked');

// ---------------------------------------------------------------------------
// A suite that asserts NOTHING
// ---------------------------------------------------------------------------
//
// The chain check above asks "does every suite run?". It does not ask
// "does every suite run anything?". And the answer to the second question
// can be no while the answer to the first is yes:
//
//     let passed = 0;
//     let failed = 0;
//     const pending = [];
//     function check(name, fn) { pending.push({ name, fn }); }
//     // ... twenty-two checks, collected ...
//     console.log(`passed: ${passed}, failed: ${failed}`);
//     process.exit(failed ? 1 : 0);
//
// That suite is in the chain, it exits 0, and it asserts NOTHING. It is the
// worst kind of broken: green, reachable, and covering no ground at all.
//
// The signature is precise — a suite that REPORTS a pass count must
// INCREMENT a counter (or gate its exit on a failures collection). A suite
// with no counter anywhere cannot be running checks, whatever it prints.
//
// The counter is found by looking at the identifiers around the word
// "passed", because the count is sometimes printed before the label
// (`${passed} passed`) and sometimes after it (`passed: ${passed}`).

/** The identifiers that could be the pass counter of this suite. */
function countersNearPassed(source) {
    const ids = new Set();
    for (const m of source.matchAll(/\bpassed\b/g)) {
        const window = source.slice(Math.max(0, m.index - 70), m.index + 70);
        for (const id of (window.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])) ids.add(id);
    }
    return ids;
}

const emptySuites = [];
for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const ids = countersNearPassed(source);
    if (!ids.size) continue;                       // it reports no count at all

    // Does it count anything up?
    const counts = [...ids].some(id => new RegExp(`\\b${id}\\s*(\\+\\+|--|\\+=\\s*1)`).test(source));

    // Or does it collect failures and exit non-zero when there are any?
    const gates = /\.(append|push)\s*\(/.test(source)
        && /(exit\s*\(\s*1\s*\)|process\.exit\s*\(\s*1\s*\)|sys\.exit\s*\(\s*1\s*\))/.test(source);

    if (!counts && !gates) emptySuites.push(path.relative(ROOT, file));
}

check(emptySuites.length === 0,
    emptySuites.length
        ? `every suite that reports a count actually counts — ${emptySuites.length} assert nothing:`
          + `\n      ${emptySuites.join('\n      ')}`
        : 'every suite that reports a count actually counts — none assert nothing');

// ── the exclusions are not stale ──────────────────────────────────────────
for (const [rel, why] of Object.entries(EXCLUDED_FROM_CHAIN)) {
    check(fs.existsSync(path.join(ROOT, rel)),
        `the excluded suite ${rel} still exists — ${why}`);
}

// ── the CI suite: test:unit = test:all minus the machine-bound suites ─────
//
// `.github/workflows/unit-test.yml` runs `npm run test:unit` on
// ubuntu-latest. That script is test:all (the chain the Mac runs) minus
// the suites that cannot run on a Linux runner. Each drop is written down
// in NON_PORTABLE with the reason, so:
//
//   - a suite that joins test:all must either join test:unit or be
//     explained here — it can never silently have no CI coverage;
//   - an exemption cannot go stale: every entry must still be in test:all,
//     and must not be in test:unit (if it passes on Linux, drop the
//     exemption).
//
// The list was measured, not guessed: `npm run test:all` run in a
// node:20-bookworm container with git, python3, numpy, Pillow and ffmpeg
// failed exactly these seven suites and nothing else.
const NON_PORTABLE = {
    'test:agent-loop': 'asserts a real macOS sandbox-exec binary (the seatbelt profile is macOS-only)',
    'test:lettering': 'runs lib/flux2-renderer/.venv/bin/python — a local venv with the fonts, not on the runner',
    'test:audio-splitter': 'uv run --project lib/audio-splitter (uv + the project venv are not on the runner)',
    'test:heartmula': 'uv run --project lib/heartmula (uv + torch — a multi-GB venv is not a CI install)',
    'test:audio-tagger': 'the uv half runs uv run --project lib/audio-ai-tagger (the node half alone is portable)',
    'test:tripo': 'runs lib/tripo/.venv/bin/python — a local venv, not on the runner',
    'test:daily-reels': 'imageSize() shells out to macOS sips — the ffmpeg build step cannot read the plate size on Linux',
    'test:engrave': 'needs macOS say, MuseScore 4 (mscore) and poppler (pdfinfo/pdftoppm) — machine-bound',
};

const chainOf = (s) => (s || '').split(' && ').map(x => x.replace(/^npm run /, '').trim()).filter(Boolean);
const allList = chainOf(scripts['test:all']);
const unitList = chainOf(scripts['test:unit']);

check(unitList.length > 0, 'package.json has a test:unit chain (what CI runs on ubuntu)');
check(unitList.every(u => allList.includes(u)),
    'test:unit is a subset of test:all — no suite in CI that the Mac chain does not run'
        + (unitList.filter(u => !allList.includes(u)).length
            ? `: ${unitList.filter(u => !allList.includes(u)).join(', ')}` : ''));

const unexplained = allList.filter(u => !unitList.includes(u) && !(u in NON_PORTABLE));
check(unexplained.length === 0,
    'every suite in test:all is in test:unit or explained as non-portable'
        + (unexplained.length ? ` — ${unexplained.join(', ')}` : ''));

const staleExempt = Object.keys(NON_PORTABLE).filter(u => !allList.includes(u));
check(staleExempt.length === 0,
    'every non-portable exemption is still a test:all entry'
        + (staleExempt.length ? ` — ${staleExempt.join(', ')}` : ''));

const wrongExempt = Object.keys(NON_PORTABLE).filter(u => unitList.includes(u));
check(wrongExempt.length === 0,
    'no non-portable exemption is in the CI suite — it passes on Linux, drop the exemption'
        + (wrongExempt.length ? ` — ${wrongExempt.join(', ')}` : ''));

const thinReasons = Object.entries(NON_PORTABLE)
    .filter(([, why]) => !why || why.length < 20)
    .map(([u]) => u);
check(thinReasons.length === 0,
    'every non-portable exemption says why'
        + (thinReasons.length ? ` — ${thinReasons.join(', ')}` : ''));

console.log(`\n[test-chain.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
