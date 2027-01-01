#!/usr/bin/env node
'use strict';
// lib/serve-paths.test.js — the static server's allowlist, tested without a socket.
//
// THE SWEEP THIS COMES FROM (2027-01-01)
//
//   From the LAN the static server served /.git/HEAD, the credits
//   database, the handoff store, the launchd log — and would have served
//   data/twin/swarm-key the moment it existed. The allowlist is the fix;
//   these checks are the contract, including the exact paths that were
//   shown to be reachable.

const assert = require('node:assert/strict');
const P = require('./serve-paths.js');

let passed = 0;
const failures = [];
function check(name, fn) {
    try {
        fn();
        console.log(`  ✓ ${name}`);
        passed++;
    } catch (e) {
        console.log(`  ✗ ${name}`);
        console.log(`      ${e && e.message}`);
        failures.push(name);
    }
}

// ---- what the site needs ------------------------------------------------

check('the site roots are served', () => {
    for (const p of [
        '/pages/landing.html',
        '/pages/twin-wiki.html',
        '/pages/twin-os/index.html',
        '/pages/twin-os/sw.js',
        '/pages/assets/ffmpeg-client.mjs',
        '/assets/skins/house.css',
        '/assets/swarm.css',
        '/vendor/ffmpeg/manifest.json',
        '/docs/GITHUB-WATCH.md',
        '/twin-os/index.html',
        '/twin-os/sw.js',
    ]) assert.equal(P.isServablePath(p), true, p);
});

check('lib/ serves client modules one level deep and inside lib/render', () => {
    for (const p of [
        '/lib/skin.js',
        '/lib/theme.js',
        '/lib/mj-config.json',
        '/lib/mj-flags.js',
        '/lib/floating-toolset.js',
        '/lib/render/audio-plan.mjs',
        '/lib/render/video-plan.mjs',
        '/lib/render/plan.mjs',
    ]) assert.equal(P.isServablePath(p), true, p);
});

check('lib/ sub-directories are restricted (server code, venvs, media)', () => {
    // Top-level lib/*.js files stay on the list — the pages load client
    // modules from there and it is public source in a public repo. The
    // line that matters is runtime state: sub-directories are NOT listed.
    for (const p of [
        '/lib/api/router.mjs',
        '/lib/api/audio-tagger-routes.test.mjs',
        '/lib/story/media/clip.mp4',
        '/lib/heartmula/tests/test_cli.py',
        '/lib/audio-splitter/tests/test_detect.py',
    ]) assert.equal(P.isServablePath(p), false, p);
});

check('data/ serves ONLY the catalog files the pages fetch', () => {
    for (const p of [
        '/data/songs/catalog.json',
        '/data/songs/catalog-jazz-solos.json',
        '/data/flux/loops-catalog.json',
        '/data/gallery/catalog.json',
        '/data/jobs/catalog.json',
        '/data/mj/index.json',
        '/data/twin/state.json',
        '/data/twin/media-manifest.json',
        '/data/twin/toolset.json',
    ]) assert.equal(P.isServablePath(p), true, p);
});

check('data/ refuses the runtime state the sweep showed reachable', () => {
    for (const p of [
        '/data/twin/swarm-key',
        '/data/twin/handoffs.json',
        '/data/twin/providers.json',
        '/data/twin/github-watch.json',
        '/data/twin/instance.json',
        '/data/twin/github-scripts.json',
        '/data/credits.sqlite',
        '/data/credits.sqlite-wal',
        '/data/credits.sqlite-shm',
        '/data/mj/prompts.json',
        '/data/treblo/uploads.json',
        '/data/songs/other.json',
        '/data/jobs/catalog.json.bak',
        // fetched scripts from twin-github.js — inside data/, never served
        '/data/twin/scripts/some-script.py',
        '/data/twin/scripts/some-script.js',
        '/data/twin/scripts/',
    ]) assert.equal(P.isServablePath(p), false, p);
});

check('root-level pages and favicons are served; nothing else at the root', () => {
    for (const p of ['/index.html', '/dashboard.html', '/README.md', '/WORK-SCHEDULE.md', '/favicon.ico', '/favicon.svg']) {
        assert.equal(P.isServablePath(p), true, p);
    }
    for (const p of ['/package.json', '/package-lock.json', '/AGENTS.md.bak', '/_gen_metadata.js']) {
        assert.equal(P.isServablePath(p), false, p);
    }
});

// ---- the dot rule -------------------------------------------------------

check('a dot segment is refused anywhere (dotfiles, dot-dirs, ..)', () => {
    for (const p of [
        '/.git/HEAD',
        '/.git/config',
        '/.git/objects/ab/cdef',
        '/.secrets-baseline.json',
        '/.claude/settings.json',
        '/.claude-flow/config.yaml',
        '/.env',
        '/.github/workflows/pages-test.yml',
        '/pages/.hidden.html',
        '/pages/.env',
        '/pages/../data/twin/swarm-key',
        '/pages/..',
        '/lib/.venv/bin/python',
        '/lib/heartmula/.venv/pyvenv.cfg',
        '/pages/twin-wiki.html/..',
    ]) assert.equal(P.isServablePath(p), false, p);
});

check('the escape that reached a directory is now refused', () => {
    // The reflected-XSS path from the sweep: a fake segment then "..".
    // The ".." is a dot segment, so the path never reaches the listing.
    assert.equal(P.isServablePath('/lib/render/<img src=x onerror=alert(1)>/..'), false);
    assert.equal(P.isServablePath('/pages/%3Cscript%3E/..'), false);
});

check('config, logs, scripts, tools, bin, agents, inboxes are not served', () => {
    for (const p of [
        '/config/twin-providers.json',
        '/config/twin-sandboxes.json',
        '/logs/server.launchd.log',
        '/scripts/twin-tools.py',
        '/scripts/mobile-serve.py',
        '/tools/qr.swift',
        '/bin/install-vendor.mjs',
        '/agents/persistent-agent-loop.py',
        '/prompts-inbox/x/.mj-done-0',
        '/mj-input/a.txt',
        '/audio-inbox/a.wav',
        '/reel-inbox/r.mp4',
        '/node_modules/x/index.js',
        '/data/../../etc/passwd',
    ]) assert.equal(P.isServablePath(p), false, p);
});

check('backslashes and NUL bytes are refused', () => {
    assert.equal(P.isServablePath('/pages/..\\data\\credits.sqlite'), false);
    assert.equal(P.isServablePath('/pages/x.html\0.jpg'), false);
});

check('the root itself and trailing slashes are fine', () => {
    assert.equal(P.isServablePath('/'), true);
    assert.equal(P.isServablePath('/pages/'), true);
    assert.equal(P.isServablePath('/assets'), true);
    assert.equal(P.isServablePath(''), true);
});

check('a query or fragment is stripped before checking', () => {
    assert.equal(P.isServablePath('/pages/landing.html?v=2'), true);
    assert.equal(P.isServablePath('/data/songs/catalog.json?_=123'), true);
    assert.equal(P.isServablePath('/.git/config?x=1'), false);
});

// ---- the escape helper --------------------------------------------------

check('escapeHtml escapes the characters that break an HTML heading', () => {
    const out = P.escapeHtml('<img src=x onerror="alert(1)">&\'');
    assert.ok(!/[<>]/.test(out), out);
    assert.ok(out.includes('&lt;img'), out);
    assert.ok(out.includes('&quot;'), out);
    assert.ok(out.includes('&#39;'), out);
    assert.equal(P.escapeHtml(null), '');
});

// ---- the server really consults it (source-level contract) -------------

check('serve.js imports serve-paths and checks the allowlist before serving', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.join(__dirname, 'serve.js'), 'utf8');
    assert.ok(/require\(['"]\.\/serve-paths\.js['"]\)/.test(src), 'serve.js requires serve-paths');
    assert.ok(/isServablePath\(/.test(src), 'serve.js calls isServablePath');
    // and the directory listing no longer interpolates the raw pathname
    assert.ok(/escapeHtml\(pathname\)/.test(src), 'listDir escapes the pathname');
});

console.log(`\n[serve-paths.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
