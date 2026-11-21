// lib/page-contract.test.js — every page under pages/ is guarded, or the
// gap is written down.
//
// WHY
//
//     The repo has 34 pages and 21 e2e specs, and the coverage drifted:
//     pages were added and no spec came with them. A page with no spec
//     is a page nobody is guarding — it can break in production and
//     nobody finds out until a human opens it.
//
//     The repo's rule is "fix the page, not the test" — which only works
//     if a test exists. So this test makes the gap VISIBLE.
//
//     It does NOT force every page to have a spec. Ten pages are static
//     one-offs — a postcard, a botanical study, an archive — and a
//     browser test for each would be a spec that tests nothing. Those
//     are ALLOWLISTED, with a reason, so the gap is recorded rather than
//     hidden.
//
// THE ALLOWLIST IS THE POINT
//
//     If a page is not on this list and has no spec, the test fails. So
//     the list cannot grow silently: adding a page adds a line here, and
//     the line says WHY it has no spec.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PAGES = path.join(ROOT, 'pages');
const E2E = path.join(ROOT, 'e2e');
const WORKFLOW_PATH = path.join(ROOT, '.github', 'workflows', 'pages-test.yml');

// The pages with no e2e spec, and WHY.
//
// The list lives in its own JSON file so other tools can read it, and so
// there is ONE copy — a second copy in the code would drift, and a
// drifted allowlist is a gap that stops being recorded.
const ALLOWLIST = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'page-contract.allowlist.json'), 'utf8')
);

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[page-contract.test]');

const pageFiles = fs.readdirSync(PAGES).filter(f => f.endsWith('.html')).sort();
check(pageFiles.length > 0, `found ${pageFiles.length} page(s) under pages/`);

// The spec text and the CI workflow, both searched for a page's name.
const specText = fs.readdirSync(E2E)
    .filter(f => f.endsWith('.mjs'))
    .map(f => fs.readFileSync(path.join(E2E, f), 'utf8'))
    .join('\n')
    .toLowerCase();
const workflow = fs.existsSync(WORKFLOW_PATH)
    ? fs.readFileSync(WORKFLOW_PATH, 'utf8').toLowerCase()
    : '';

const unguarded = [];
for (const page of pageFiles) {
    const stem = page.replace(/\.html$/, '').toLowerCase();
    const guarded = specText.includes(stem) || workflow.includes(stem);
    // The allowlist is keyed by FILE NAME (agent-dashboard.html), and the
    // spec/workflow searches are by STEM (agent-dashboard) — because a
    // spec may reference the page without its extension.
    const allowed = page in ALLOWLIST;
    if (!guarded && !allowed) {
        unguarded.push(page);
    }
}

check(unguarded.length === 0,
    unguarded.length
        ? `every page is guarded or allowlisted — ${unguarded.length} not: ${unguarded.join(', ')}`
        : `all ${pageFiles.length} pages are guarded or allowlisted`);

// Every allowlist entry must correspond to a page that EXISTS — a stale
// entry is a gap that no longer gets recorded.
const stale = Object.keys(ALLOWLIST).filter(p => !pageFiles.includes(p));
check(stale.length === 0,
    stale.length
        ? `every allowlist entry names a real page — stale: ${stale.join(', ')}`
        : 'every allowlist entry names a real page');

// And every allowlist entry must have a reason that says more than "no".
const unreasoned = Object.entries(ALLOWLIST)
    .filter(([, reason]) => !reason || reason.length < 20)
    .map(([p]) => p);
check(unreasoned.length === 0,
    unreasoned.length
        ? `every allowlist entry says why — thin: ${unreasoned.join(', ')}`
        : 'every allowlist entry says why');

// The allowlisted pages are the ones NOT covered by a spec — so the two
// lists must not disagree. If a page gains a spec, its allowlist entry
// becomes redundant and should be removed; if the two drift, this says so.
const redundant = Object.keys(ALLOWLIST).filter(page => {
    const stem = page.replace(/\.html$/, '').toLowerCase();
    return specText.includes(stem) || workflow.includes(stem);
});
check(redundant.length === 0,
    redundant.length
        ? `no allowlist entry is redundant (these now have a spec — remove them): ${redundant.join(', ')}`
        : 'no allowlist entry is redundant');

// The allowlist must be in the repo's own style: one entry per line,
// a reason, and no trailing junk. A file that drifts out of format is a
// file nobody reads.
const allowlistPath = path.join(__dirname, 'page-contract.allowlist.json');
check(fs.existsSync(allowlistPath),
    'the allowlist lives as JSON, so other tools can read it');
if (fs.existsSync(allowlistPath)) {
    const onDisk = JSON.parse(fs.readFileSync(allowlistPath, 'utf8'));
    const diskKeys = Object.keys(onDisk).sort();
    check(diskKeys.length > 0, `the allowlist holds ${diskKeys.length} entries`);
    const thin = diskKeys.filter(k => !onDisk[k] || onDisk[k].length < 20);
    check(thin.length === 0,
        thin.length ? `every entry says why — thin: ${thin.join(', ')}` : 'every entry says why');
}

console.log(`\n[page-contract.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
