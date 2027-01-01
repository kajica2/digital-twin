#!/usr/bin/env node
'use strict';
// lib/twin-swarm-key.test.js — the swarm key lives OUTSIDE the repo tree.
//
// THE SWEEP THIS COMES FROM (2027-01-01): the key used to live in
// `data/twin/swarm-key`, inside the directory the static server answers —
// so the LAN could read it. It now lives in `~/.digital-twin/swarm-key`,
// 0600, the same pattern as the admin key. These checks pin the move.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const K = require('./twin-swarm-key.js');
const REPO = path.resolve(__dirname, '..');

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

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-swarm-key-home-'));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-swarm-key-root-'));
const oldHome = process.env.HOME;
const oldKey = process.env.TWIN_SWARM_KEY;
process.env.HOME = tmpHome;
delete process.env.TWIN_SWARM_KEY;

check('the key path is under HOME, not inside the repository', () => {
    const p = K.keyPath();
    assert.ok(p.startsWith(tmpHome + path.sep), p);
    assert.ok(p.endsWith(path.join('.digital-twin', 'swarm-key')), p);
    assert.ok(!p.startsWith(REPO + path.sep), 'the key is never inside the repo');
});

check('ensureSwarmKey creates a 0600 file with a 48-hex-char key', () => {
    const key = K.ensureSwarmKey(tmpRoot);
    assert.match(key, /^[0-9a-f]{48}$/);
    const p = K.keyPath();
    assert.equal(fs.readFileSync(p, 'utf8').trim(), key);
    const mode = fs.statSync(p).mode & 0o777;
    assert.equal(mode, 0o600, `mode was ${mode.toString(8)}`);
    // and the repo tree got NOTHING written
    assert.equal(fs.existsSync(path.join(tmpRoot, 'data', 'twin', 'swarm-key')), false);
});

check('swarmKey reads what ensureSwarmKey wrote', () => {
    const key = K.ensureSwarmKey(tmpRoot);
    assert.equal(K.swarmKey(tmpRoot), key);
});

check('a legacy in-repo key is migrated out and deleted', () => {
    // Fresh home so there is no key yet.
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-swarm-key-home2-'));
    process.env.HOME = home2;
    const legacy = path.join(tmpRoot, 'data', 'twin', 'swarm-key');
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, 'legacy-key-0123456789abcdef\n', { mode: 0o600 });
    const got = K.swarmKey(tmpRoot);
    assert.equal(got, 'legacy-key-0123456789abcdef');
    assert.equal(fs.existsSync(legacy), false, 'the in-repo copy is gone');
    assert.equal(fs.readFileSync(K.keyPath(), 'utf8').trim(), got);
    process.env.HOME = tmpHome;
});

check('TWIN_SWARM_KEY wins over the file', () => {
    process.env.TWIN_SWARM_KEY = 'env-key-xyz';
    assert.equal(K.swarmKey(tmpRoot), 'env-key-xyz');
    delete process.env.TWIN_SWARM_KEY;
});

check('the module no longer names the in-repo key path as where the key lives', () => {
    const src = fs.readFileSync(path.join(__dirname, 'twin-swarm-key.js'), 'utf8');
    assert.ok(/\.digital-twin/.test(src), 'the new location is named');
    // LEGACY_KEY_FILE is allowed (the one-time migration), but the primary
    // KEY_FILE must not be the in-repo path.
    assert.ok(/KEY_FILE = path\.join\('\.digital-twin', 'swarm-key'\)/.test(src));
});

process.env.HOME = oldHome;
if (oldKey !== undefined) process.env.TWIN_SWARM_KEY = oldKey;

console.log(`\n[twin-swarm-key.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
