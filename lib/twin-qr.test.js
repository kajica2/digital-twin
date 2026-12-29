#!/usr/bin/env node
'use strict';
// lib/twin-qr.test.js — tests for the QR encoder.
//
// The encoder is from scratch, so the test that matters is the ROUND
// TRIP: render the matrix to a PNG, hand it to macOS's own Vision
// framework (tools/qr-verify.swift) — an implementation that shares no
// code with this one — and check that the text that comes back is the
// text that went in.
//
// Where Vision is not available (a Linux CI runner), that round trip is
// SKIPPED and says so. It is never silently passed: a suite that cannot
// verify itself says it could not.
//
// The rest of the suite checks the standard's structure: the finder
// patterns, the timing patterns, the dark module, the version's size, the
// Reed-Solomon codewords, and the format information.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const QR = require('./twin-qr.js');

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}`);
        console.log(`      ${e && e.message}`);
    }
}

function skip(name, why) {
    skipped++;
    console.log(`  ○ ${name} — skipped: ${why}`);
}

// ---------------------------------------------------------------------------
// a minimal PNG writer, so the test needs no image library
// ---------------------------------------------------------------------------

function crc32(buf) {
    let c;
    const table = crc32.table || (crc32.table = (() => {
        const t = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            t[n] = c;
        }
        return t;
    })());
    let crc = -1;
    for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
    return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}

/** The QR matrix as a PNG: 1 = dark, with the standard quiet zone. */
function toPng(matrix, { scale = 6, quiet = 4 } = {}) {
    const { size, modules } = matrix;
    const dim = (size + quiet * 2) * scale;
    const raw = Buffer.alloc((dim * 3 + 1) * dim);
    let p = 0;
    for (let y = 0; y < dim; y++) {
        raw[p++] = 0;                                   // filter: none
        for (let x = 0; x < dim; x++) {
            const mx = Math.floor(x / scale) - quiet;
            const my = Math.floor(y / scale) - quiet;
            const inside = mx >= 0 && my >= 0 && mx < size && my < size;
            const dark = inside && modules[my][mx] === 1;
            const v = dark ? 0 : 255;
            raw[p++] = v; raw[p++] = v; raw[p++] = v;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(dim, 0);
    ihdr.writeUInt32BE(dim, 4);
    ihdr[8] = 8;            // bit depth
    ihdr[9] = 2;            // colour type: truecolour
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function canVerify() {
    // The verifier is macOS-only: tools/qr-verify.swift decodes with Core
    // Image. A Linux runner can put `swift` on PATH and still have no
    // Core Image — so check the platform too, not just the binary.
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('which', ['swift'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// the structure of the standard
// ---------------------------------------------------------------------------

check('a payload picks a version and a size that fit it', () => {
    const m = QR.encodeQr('http://192.168.1.42:5173/pages/twin-swarm.html?key=abc123&i=a1b2');
    assert.equal(m.size, 17 + 4 * m.version);
    assert.ok(m.version >= 1 && m.version <= 10);
    assert.ok(m.mask >= 0 && m.mask <= 7);
});

check('the three finder patterns are where the standard puts them', () => {
    const m = QR.encodeQr('hello');
    const size = m.size;
    const at = (r, c) => m.modules[r][c];
    // Top-left finder: a 7x7 ring with a 3x3 core.
    assert.equal(at(0, 0), 1);
    assert.equal(at(0, 6), 1);
    assert.equal(at(6, 0), 1);
    assert.equal(at(1, 1), 0);
    assert.equal(at(3, 3), 1);
    // The other two corners.
    assert.equal(at(0, size - 1), 1);
    assert.equal(at(size - 1, 0), 1);
    // The bottom-right corner is not a finder: from version 2 up it is the
    // CENTRE of the bottom-right alignment pattern, which is dark, with a
    // light ring around it.
    const v2 = QR.encodeQr('a payload long enough to need version two');
    assert.ok(v2.version >= 2, 'this payload needs an alignment pattern');
    const at2 = (r, c) => v2.modules[r][c];
    assert.equal(at2(v2.size - 7, v2.size - 7), 1);
    assert.equal(at2(v2.size - 7, v2.size - 8), 0);
});

check('the timing patterns alternate', () => {
    const m = QR.encodeQr('hello');
    for (let i = 8; i < m.size - 8; i++) {
        assert.equal(m.modules[6][i], i % 2 === 0 ? 1 : 0, `row 6 at ${i}`);
        assert.equal(m.modules[i][6], i % 2 === 0 ? 1 : 0, `column 6 at ${i}`);
    }
});

check('the dark module is set', () => {
    const m = QR.encodeQr('hello');
    assert.equal(m.modules[m.size - 8][8], 1);
});

check('a separator sits beside the finder patterns', () => {
    const m = QR.encodeQr('hello');
    assert.equal(m.modules[7][0], 0);
    assert.equal(m.modules[0][7], 0);
    assert.equal(m.modules[7][m.size - 8], 0);
});

check('the format information carries the mask and the level', () => {
    // The 15-bit word is the 5 data bits (level and mask) run through the
    // BCH code and then masked with 0x5412 — so the level and the mask are
    // recovered by undoing that mask.
    const bits = QR.formatBits(3);
    const data = bits ^ 0x5412;
    assert.equal((data >> 13) & 0b11, 0b00, 'level M is 0b00');
    assert.equal((data >> 10) & 0b111, 3, 'the mask comes back');
    // Level M at mask 0 is a published constant of the standard.
    assert.equal(QR.formatBits(0), 0b101010000010010);
});

check('the Reed-Solomon codewords are the right length', () => {
    const data = [0x40, 0xd2, 0x75, 0x47, 0x76, 0x17, 0x32, 0x06];
    const ec = QR.rsEncode(data, 10);
    assert.equal(ec.length, 10);
    // The same input must always give the same codewords.
    assert.deepEqual(QR.rsEncode(data, 10), ec);
});

check('the version capacities follow the standard', () => {
    assert.equal(QR.dataCapacityBytes(1).dataCodewords, 16);
    assert.equal(QR.dataCapacityBytes(4).dataCodewords, 64);
    assert.equal(QR.dataCapacityBytes(10).dataCodewords, 216);
    assert.equal(QR.chooseVersion(14), 1);      // v1-M holds 14 bytes
    assert.equal(QR.chooseVersion(15), 2);
});

check('a payload too long for the standard is refused, not truncated', () => {
    assert.throws(() => QR.encodeQr('x'.repeat(400)), /too long/);
});

check('the SVG is well formed and has the quiet zone', () => {
    const m = QR.encodeQr('hello');
    const svg = QR.toSvg(m, { scale: 4, quiet: 4 });
    assert.ok(svg.startsWith('<svg'));
    assert.ok(svg.trimEnd().endsWith('</svg>'));
    const total = (m.size + 8) * 4;
    assert.ok(svg.includes(`width="${total}"`));
});

// ---------------------------------------------------------------------------
// the round trip: an independent decoder
// ---------------------------------------------------------------------------

const VERIFIER = path.join(__dirname, '..', 'tools', 'qr-verify.swift');

if (!canVerify()) {
    skip('the QR round trip', 'macOS Vision (swift) is not available here');
} else {
    const payloads = [
        'hello',
        'http://192.168.1.42:5173/pages/twin-swarm.html?key=abc123def456&i=a1b2c3d4e5f60718',
        'x'.repeat(120),
        'utf8: café — über — 日本語',
    ];
    for (const payload of payloads) {
        check(`a camera would read it back: ${payload.slice(0, 32)}`, () => {
            const matrix = QR.encodeQr(payload);
            const png = toPng(matrix);
            const file = path.join(os.tmpdir(), `twin-qr-${process.pid}-${payload.length}.png`);
            fs.writeFileSync(file, png);
            try {
                const decoded = execFileSync('swift', [VERIFIER, file], {
                    encoding: 'utf8', timeout: 120000,
                }).trim();
                assert.equal(decoded, payload, `decoded "${decoded}"`);
            } finally {
                fs.unlinkSync(file);
            }
        });
    }
}

console.log(`\n[twin-qr.test] passed: ${passed}, failed: ${failed}, skipped: ${skipped}`);
process.exit(failed ? 1 : 0);
