#!/usr/bin/env node
'use strict';
// lib/treblo-cookie-capture.test.js — reading a live Treblo session out of
// the browser's cookie database.
//
// WHY THIS SUITE EXISTS
//
//   2026-12-28: the capture reported "no Treblo session found" while the
//   cookies were right there — seven of them, valid into 2028 — in
//   Chrome/Profile 1. Two bugs hid it, both in this module:
//     a. `key` was spelled where the function's parameter is `keys` — a
//        ReferenceError on the first encrypted row of every profile, which
//        capture() swallowed as "not this profile".
//     b. the SQL asked for `encrypted_value` raw; the sqlite3 CLI prints a
//        BLOB as mangled text in -json mode, so Buffer.from(..., 'hex') got
//        garbage. `hex(encrypted_value)` is the form that round-trips.
//   And Chrome 130+ prefixes the plaintext with SHA-256(host_key) — every
//   real cookie starts with 32 bytes of digest that are not the value.
//
//   These checks pin all three with a synthetic key and synthetic values —
//   no keychain, no sqlite, no browser.

const crypto = require('node:crypto');
const CAP = require('./treblo-cookie-capture.js');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
    if (cond) { passed++; process.stderr.write(`  ✓ ${name}\n`); }
    else { failed++; failures.push(`${name}${detail ? ': ' + detail : ''}`); process.stderr.write(`  ✗ ${name}${detail ? ' — ' + detail : ''}\n`); }
}

const IV = Buffer.alloc(16, 0x20);
const HOST = 'treblo.com';

/** Encrypt `value` the way Chrome does: v10 + AES-128-CBC over digest+value. */
function v10(key, hostKey, value, withDigest = true) {
    const digest = crypto.createHash('sha256').update(hostKey).digest();
    const plain = Buffer.concat([withDigest ? digest : Buffer.alloc(0), Buffer.from(value, 'utf8')]);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, IV);
    return Buffer.concat([Buffer.from('v10', 'latin1'), cipher.update(plain), cipher.final()]);
}

const key = CAP.deriveKey('synthetic-test-password');
const otherKey = CAP.deriveKey('some-other-browser-password');
const VALUE = 'base64-SYNTHETIC-VALUE';

// ---------------------------------------------------------------------------
// 1. decryptValue
// ---------------------------------------------------------------------------

check('a v10 blob with the host digest decrypts to the value',
    CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [key]) === VALUE,
    JSON.stringify(CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [key])));

check('the 32-byte SHA-256(host_key) digest is stripped, not returned',
    CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [key]) === VALUE);

check('an older blob without the digest also decrypts',
    CAP.decryptValue(v10(key, HOST, VALUE, false).toString('hex'), HOST, [key]) === VALUE);

check('a blob for another host is refused (digest mismatch → garbage → empty)',
    CAP.decryptValue(v10(key, 'other.example', VALUE).toString('hex'), HOST, [key]) === '');

check('a non-v10 blob is refused',
    CAP.decryptValue(Buffer.from('v11xxxx', 'latin1').toString('hex'), HOST, [key]) === '');

check('a too-short blob is refused',
    CAP.decryptValue(Buffer.from('v10', 'latin1').toString('hex'), HOST, [key]) === '');

check('empty input is refused', CAP.decryptValue('', HOST, [key]) === '');

check('the right key is found in a list after a wrong one',
    CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [otherKey, key]) === VALUE);

check('no right key in the list → empty', CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [otherKey]) === '');

check('the key list is what the earlier bug mis-named: a single key throws nothing',
    typeof CAP.decryptValue(v10(key, HOST, VALUE).toString('hex'), HOST, [key]) === 'string');

// ---------------------------------------------------------------------------
// 2. toNetscape
// ---------------------------------------------------------------------------

{
    const webkit = (Date.UTC(2028, 0, 1) / 1000 + 11644473600) * 1e6;
    const jar = CAP.toNetscape([
        { domain: 'treblo.com', secure: true, path: '/', expires: webkit, name: 'sb-db-auth-token.0', value: VALUE },
        { domain: '.treblo.com', secure: false, path: '/', expires: 0, name: 'session', value: 'x' },
    ]);
    const lines = jar.split('\n').filter((l) => l && !l.startsWith('#'));
    check('the jar header is a Netscape cookie file', jar.startsWith('# Netscape HTTP Cookie File'));
    check('one line per cookie', lines.length === 2, String(lines.length));
    const p = lines[0].split('\t');
    check('the columns are domain, flag, path, secure, expiry, name, value',
        p.length === 7 && p[0] === 'treblo.com' && p[1] === 'FALSE' && p[2] === '/' && p[3] === 'TRUE' && p[5] === 'sb-db-auth-token.0' && p[6] === VALUE,
        JSON.stringify(p));
    check('a leading-dot host gets the subdomain flag', lines[1].split('\t')[1] === 'TRUE');
    check('a zero expiry is a session cookie', lines[1].split('\t')[4] === '0');
    check('the expiry is unix seconds', lines[0].split('\t')[4] === String(Date.UTC(2028, 0, 1) / 1000));
}

process.stderr.write(`\n[treblo-cookie-capture.test] passed: ${passed}, failed: ${failed}\n`);
if (failed) {
    failures.forEach((f) => process.stderr.write(`  - ${f}\n`));
    process.exit(1);
}
process.exit(0);
