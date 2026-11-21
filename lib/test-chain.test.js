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

const ROOT = path.join(__dirname, '..');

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

const files = walk(ROOT).filter(f => !NOT_A_SUITE.some(re => re.test(f)));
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

console.log(`\n[test-chain.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
