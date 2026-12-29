#!/usr/bin/env node
// lib/root-pages.test.js — a root-level page is a redirect stub, not a copy.
//
// WHY
//
//     Every page under pages/ also had a file at the repo root (20 of
//     them, from before the pages/ migration). They were hand-synced
//     copies, and they drifted: by 2026-12-29 the root dashboard.html
//     was 13 KB against 81 KB in pages/ — two months behind, and LIVE
//     on GitHub Pages (kajica2.github.io/digital-twin/dashboard.html).
//     Three attempts to sync them (branches from Oct 2026) were never
//     merged. Hand-syncing was the bug; generated copies keep the bug
//     alive in a new form.
//
//     So the root-level pages are REDIRECT STUBS now: a 0-second meta
//     refresh to pages/<same name>.html — the same shape the root
//     index.html already used for the landing. One source of truth;
//     the old URLs still land somewhere fresh.
//
// WHAT IT CHECKS
//
//     1. the root index.html still redirects to pages/landing.html;
//     2. every other root-level *.html is a redirect stub whose target
//        is pages/<same name>.html;
//     3. every stub target exists;
//     4. no root-level page is a full copy — a copy is the drift that
//        came back;
//     5. the root twin-os/ mirror is a redirect stub to pages/twin-os/.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

let passed = 0;
const failures = [];
function check(cond, msg, detail) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else {
        console.log(`  ✗ ${msg}${detail ? ` — ${detail}` : ''}`);
        failures.push(msg);
    }
}

const REFRESH = /<meta\s+http-equiv=["']refresh["']\s+content=["']0;\s*url=([^"']+)["']/i;
function stubTarget(html) {
    const m = REFRESH.exec(html);
    return m ? m[1] : null;
}

console.log('\n[root-pages.test]');

const rootHtml = fs.readdirSync(ROOT).filter(f => f.endsWith('.html')).sort();
check(rootHtml.length > 1, `found ${rootHtml.length} root-level page(s)`);

// 1. the root index.html is the landing redirect (unchanged convention)
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
check(stubTarget(indexHtml) === 'pages/landing.html',
    'the root index.html redirects to pages/landing.html',
    stubTarget(indexHtml) || 'no meta refresh');

// 2. every other root-level html is a redirect stub to its pages/ twin
const notStubs = [];
const badTargets = [];
for (const f of rootHtml) {
    if (f === 'index.html') continue;
    const target = stubTarget(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (!target) { notStubs.push(f); continue; }
    if (target !== `pages/${f}`) badTargets.push(`${f} -> ${target}`);
}
check(notStubs.length === 0,
    'every root-level page is a redirect stub (not a copy)',
    notStubs.join(', '));
check(badTargets.length === 0,
    'every stub points at pages/<same name>.html',
    badTargets.join(', '));

// 3. every stub target exists — a redirect to nothing is a 404 with a hop
const dangling = [];
for (const f of rootHtml) {
    const target = stubTarget(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (target && !fs.existsSync(path.join(ROOT, target))) dangling.push(`${f} -> ${target}`);
}
check(dangling.length === 0, 'every stub target exists', dangling.join(', '));

// 4. no root-level page carries page content of its own — a full copy is
//    the drift that came back. A stub is < 2 KB, has no stylesheet link
//    and no script.
const copies = [];
for (const f of rootHtml) {
    if (f === 'index.html') continue;
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const size = fs.statSync(path.join(ROOT, f)).size;
    if (size > 2048 || /<link[^>]+rel=["']?stylesheet/i.test(html) || /<script/i.test(html)) {
        copies.push(`${f} (${size} bytes)`);
    }
}
check(copies.length === 0, 'no root-level page is a full copy — all are stubs', copies.join(', '));

// 5. the root twin-os/ mirror is a redirect too (the pages/ copy is the
//    live one; twin-os/ at the root held a stale index.html until now)
const twinOs = path.join(ROOT, 'twin-os', 'index.html');
if (fs.existsSync(twinOs)) {
    const target = stubTarget(fs.readFileSync(twinOs, 'utf8'));
    check(target === '../pages/twin-os/index.html',
        'twin-os/index.html redirects to pages/twin-os/index.html',
        target || 'no meta refresh');
    check(fs.existsSync(path.join(ROOT, 'pages', 'twin-os', 'index.html')),
        'the twin-os redirect target exists');
}

console.log(`\n[root-pages.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
