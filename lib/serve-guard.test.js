#!/usr/bin/env node
// lib/serve-guard.test.js — may the server be reachable from the network?
//
// THE COLLISION THIS SETTLES
//
//   The swarm dashboard's QR encodes this machine's LAN address, so a
//   phone on the same Wi-Fi can open the dashboard. That needs the
//   server reachable from the LAN.
//
//   The server also spends the twin's render credits, and the admin key
//   that authorises that is `dev-admin-key` by default — a string
//   anyone on the Wi-Fi can type.
//
//   So the two requirements collide, and the rule is: the server may be
//   reachable from the network ONLY with a REAL admin key.
//
//   These checks are that rule. They are pure — no socket, no network,
//   no server — so they run everywhere.

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const G = require('./serve-guard.js');

let passed = 0;
const failures = [];

function check(name, fn) {
    try {
        fn();
        passed += 1;
        process.stdout.write(`  ✓ ${name}\n`);
    } catch (err) {
        failures.push({ name, err });
        process.stdout.write(`  ✗ ${name}\n      ${err && err.message}\n`);
    }
}

function tmpHome() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-guard-'));
    return dir;
}

console.log('\n[serve-guard.test]');

// ---------------------------------------------------------------------------
// 1. the bind rule
// ---------------------------------------------------------------------------
check('a loopback bind is fine with the default key', () => {
    const r = G.bindCheck({
        host: '127.0.0.1', adminKey: G.DEFAULT_ADMIN_KEY, adminKeySource: 'default',
    });
    assert.ok(r.ok, `refused: ${r.reason}`);
});

check('a LAN bind with the default key is REFUSED', () => {
    const r = G.bindCheck({
        host: '0.0.0.0', adminKey: G.DEFAULT_ADMIN_KEY, adminKeySource: 'default',
    });
    assert.ok(!r.ok, 'a LAN bind with a well-known key was allowed');
    assert.match(r.reason, /default admin key/);
});

check('the refusal says how to fix it', () => {
    const r = G.bindCheck({
        host: '0.0.0.0', adminKey: G.DEFAULT_ADMIN_KEY, adminKeySource: 'default',
    });
    assert.match(r.reason, /ADMIN_KEY/);
    assert.match(r.reason, /admin-key/);
    assert.match(r.reason, /render credits/);
});

check('a LAN bind with a real key is allowed', () => {
    const r = G.bindCheck({
        host: '0.0.0.0', adminKey: 'a-real-key-not-the-default', adminKeySource: 'file',
    });
    assert.ok(r.ok, `refused: ${r.reason}`);
});

check('a key that IS the default is refused even when it claims to be from the env', () => {
    // The source label is not the test — the VALUE is. A key that is
    // literally the default is the default, however it got here.
    const r = G.bindCheck({
        host: '0.0.0.0', adminKey: G.DEFAULT_ADMIN_KEY, adminKeySource: 'env',
    });
    assert.ok(!r.ok, 'the default key was allowed because the source said env');
});

check('an empty key is refused on a LAN bind', () => {
    const r = G.bindCheck({ host: '0.0.0.0', adminKey: '', adminKeySource: 'env' });
    assert.ok(!r.ok, 'an empty key was allowed');
});

check('localhost counts as loopback', () => {
    assert.ok(G.isLoopback('localhost'));
    assert.ok(G.isLoopback('127.0.0.1'));
    assert.ok(G.isLoopback('::1'));
    assert.ok(!G.isLoopback('0.0.0.0'));
    assert.ok(!G.isLoopback('192.168.1.36'));
});

// ---------------------------------------------------------------------------
// 2. where the key comes from
// ---------------------------------------------------------------------------
check('the environment wins', () => {
    const r = G.resolveAdminKey({ env: { ADMIN_KEY: 'from-the-env' } });
    assert.strictEqual(r.key, 'from-the-env');
    assert.strictEqual(r.source, 'env');
});

check('a key file is read when the environment has none', () => {
    const home = tmpHome();
    fs.mkdirSync(path.join(home, '.digital-twin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.digital-twin', 'admin-key'), 'from-the-file\n');
    const r = G.resolveAdminKey({ env: {}, home });
    assert.strictEqual(r.key, 'from-the-file');
    assert.strictEqual(r.source, 'file');
    fs.rmSync(home, { recursive: true, force: true });
});

check('ADMIN_KEY_FILE points at another place', () => {
    const home = tmpHome();
    const elsewhere = path.join(home, 'somewhere-else');
    fs.writeFileSync(elsewhere, 'from-elsewhere\n');
    const r = G.resolveAdminKey({
        env: { ADMIN_KEY_FILE: elsewhere },
        home,
    });
    assert.strictEqual(r.key, 'from-elsewhere');
    fs.rmSync(home, { recursive: true, force: true });
});

check('with nothing set, it is the default — and says so', () => {
    const home = tmpHome();
    const r = G.resolveAdminKey({ env: {}, home });
    assert.strictEqual(r.key, G.DEFAULT_ADMIN_KEY);
    assert.strictEqual(r.source, 'default');
    fs.rmSync(home, { recursive: true, force: true });
});

check('an empty key file is not a key', () => {
    const home = tmpHome();
    fs.mkdirSync(path.join(home, '.digital-twin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.digital-twin', 'admin-key'), '   \n');
    const r = G.resolveAdminKey({ env: {}, home });
    assert.strictEqual(r.source, 'default');
    fs.rmSync(home, { recursive: true, force: true });
});

check('the default key file lives in the home directory, not the repo', () => {
    const file = G.defaultKeyFile('/some/home');
    assert.strictEqual(file, path.join('/some/home', '.digital-twin', 'admin-key'));
    assert.ok(!file.includes('digital_twin'), 'the key file would be inside the repo');
});

// ---------------------------------------------------------------------------
// 3. the rule the guard exists to serve
// ---------------------------------------------------------------------------
check('the QR needs the LAN, and the LAN needs a real key', () => {
    // The two halves of the reason, asserted together so neither can be
    // changed without this failing.
    const lan = G.bindCheck({
        host: '0.0.0.0', adminKey: G.DEFAULT_ADMIN_KEY, adminKeySource: 'default',
    });
    const good = G.bindCheck({
        host: '0.0.0.0', adminKey: 'real', adminKeySource: 'file',
    });
    assert.ok(!lan.ok, 'the LAN bind with the default key slipped through');
    assert.ok(good.ok, 'the LAN bind with a real key was refused');
});

// ---------------------------------------------------------------------------
// 4. a socket's remote address — loopback or not
// ---------------------------------------------------------------------------
check('isLoopbackAddress: the loopback forms are this machine', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.0.2', '127.1.2.3']) {
        assert.ok(G.isLoopbackAddress(a), `${a} should be loopback`);
    }
});

check('isLoopbackAddress: a LAN address is NOT loopback', () => {
    for (const a of ['192.168.1.20', '10.0.0.5', '::ffff:192.168.1.20', '8.8.8.8', '', null, undefined]) {
        assert.ok(!G.isLoopbackAddress(a), `${a} should not be loopback`);
    }
});

check('isLoopbackAddress: an octet above 255 is not an address', () => {
    assert.ok(!G.isLoopbackAddress('127.0.0.999'));
    assert.ok(!G.isLoopbackAddress('127.evil'));
});

console.log(`\n[serve-guard.test] passed: ${passed}, failed: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
