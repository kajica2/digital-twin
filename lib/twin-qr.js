#!/usr/bin/env node
'use strict';
// lib/twin-qr.js — a QR code, encoded here, in plain JavaScript.
//
// WHY
//
//   Every twin instance has a QR code the phone can scan to connect to it:
//   the dashboard's URL and the swarm key, in one square. The payload is
//   UNIQUE per instance, because it carries the instance id.
//
//   There is no QR library in this repo and there is not going to be one:
//   the rules are plain HTML/CSS/JS, no bloated frameworks, and every tool
//   must work offline. So the encoder is here, ~300 lines of ordinary
//   arithmetic, and it is VERIFIED rather than asserted — the test suite
//   renders the matrix to a PNG and decodes it again with macOS's own
//   Vision framework (tools/qr-verify.swift), which is an independent
//   implementation of the other half of the standard.
//
// WHAT IS IMPLEMENTED
//
//   Byte mode (UTF-8), error correction level M, versions 1 to 10 (up to
//   213 bytes), all eight data masks with the standard penalty scoring,
//   Reed-Solomon over GF(256), and the function patterns (finder,
//   separator, timing, alignment, format and version information).
//
//   Level M is deliberate: a URL with a key is a few dozen characters, and
//   M tolerates a scuffed screen, a fingerprint smudge and a crooked
//   angle — which is exactly what a phone camera gives you.
//
// OUTPUT
//
//   `encodeQr(text)` gives back the matrix; `toSvg(matrix)` gives back an
//   SVG that scales to any size and needs no font, no canvas and no
//   network.

const path = require('node:path');

// ---------------------------------------------------------------------------
// GF(256) — the field the error correction is computed in
// ---------------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function initTables() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;          // the QR primitive polynomial
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}());

function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
}

/** The generator polynomial for `n` error correction codewords. */
function rsGenerator(n) {
    let poly = [1];
    for (let i = 0; i < n; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= gfMul(poly[j], EXP[i]);
            next[j + 1] ^= poly[j];
        }
        poly = next;
    }
    // The coefficients were built from the CONSTANT term up. The error
    // correction arithmetic below expects them the other way round — the
    // leading coefficient (1) first — so turn them around.
    return poly.reverse();
}

/** The error correction codewords for one block of data. */
function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
        const coef = res[i];
        if (coef === 0) continue;
        for (let j = 0; j < gen.length; j++) {
            res[i + j] ^= gfMul(gen[j], coef);
        }
    }
    return Array.from(res.slice(data.length));
}

// ---------------------------------------------------------------------------
// the block structure, error correction level M, versions 1 to 10
// ---------------------------------------------------------------------------
// [total codewords, ec codewords per block, [blocks, data codewords per block]]

const RS_BLOCKS_M = {
    1: [26, 10, [[1, 16]]],
    2: [44, 16, [[1, 28]]],
    3: [70, 26, [[1, 44]]],
    4: [100, 18, [[2, 32]]],
    5: [134, 24, [[2, 43]]],
    6: [172, 16, [[4, 27]]],
    7: [196, 18, [[4, 31]]],
    8: [242, 22, [[2, 38], [2, 39]]],
    9: [292, 22, [[3, 36], [2, 37]]],
    10: [346, 26, [[4, 43], [1, 44]]],
};

// The alignment pattern centres, per version.
const ALIGNMENT = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

// ---------------------------------------------------------------------------
// the bit buffer
// ---------------------------------------------------------------------------

class Bits {
    constructor() {
        this.bits = [];
    }
    put(value, length) {
        for (let i = length - 1; i >= 0; i--) this.bits.push((value >> i) & 1);
    }
    get length() {
        return this.bits.length;
    }
    toBytes() {
        const out = [];
        for (let i = 0; i < this.bits.length; i += 8) {
            let byte = 0;
            for (let j = 0; j < 8; j++) byte = (byte << 1) | (this.bits[i + j] || 0);
            out.push(byte);
        }
        return out;
    }
}

// ---------------------------------------------------------------------------
// encoding
// ---------------------------------------------------------------------------

function dataCapacityBytes(version) {
    const [, ecLen, groups] = RS_BLOCKS_M[version];
    const blocks = groups.reduce((acc, [count]) => acc + count, 0);
    const dataCodewords = groups.reduce((acc, [count, size]) => acc + count * size, 0);
    return { dataCodewords, ecLen, blocks };
}

function chooseVersion(byteLength) {
    for (let v = 1; v <= 10; v++) {
        const countBits = v < 10 ? 8 : 16;
        const needed = Math.ceil((4 + countBits + byteLength * 8) / 8);
        if (needed <= dataCapacityBytes(v).dataCodewords) return v;
    }
    throw new Error(`that payload is too long for a version 10 QR (${byteLength} bytes)`);
}

/** The full data codeword stream for a byte-mode payload. */
function encodeData(text, version) {
    const bytes = Array.from(Buffer.from(text, 'utf8'));
    const { dataCodewords } = dataCapacityBytes(version);
    const bits = new Bits();
    bits.put(0b0100, 4);                                   // byte mode
    bits.put(bytes.length, version < 10 ? 8 : 16);        // character count
    for (const b of bytes) bits.put(b, 8);

    const capacity = dataCodewords * 8;
    const terminator = Math.min(4, capacity - bits.length);
    bits.put(0, terminator);
    while (bits.length % 8 !== 0) bits.put(0, 1);

    const codewords = bits.toBytes();
    const PAD = [0xec, 0x11];
    let padIndex = 0;
    while (codewords.length < dataCodewords) {
        codewords.push(PAD[padIndex % 2]);
        padIndex++;
    }
    return codewords;
}

/** Split into blocks, add the error correction, and interleave. */
function interleave(dataCodewords, version) {
    const [, ecLen, groups] = RS_BLOCKS_M[version];
    const blocks = [];
    let offset = 0;
    for (const [count, size] of groups) {
        for (let i = 0; i < count; i++) {
            const data = dataCodewords.slice(offset, offset + size);
            offset += size;
            blocks.push({ data, ec: rsEncode(data, ecLen) });
        }
    }
    const out = [];
    const maxData = Math.max(...blocks.map((b) => b.data.length));
    for (let i = 0; i < maxData; i++) {
        for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
    }
    for (let i = 0; i < ecLen; i++) {
        for (const b of blocks) out.push(b.ec[i]);
    }
    return out;
}

// ---------------------------------------------------------------------------
// the matrix
// ---------------------------------------------------------------------------

function blankMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
}

function placeFinder(matrix, row, col) {
    const size = matrix.length;
    for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
            const rr = row + r;
            const cc = col + c;
            if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
            const inRing = (r >= 0 && r <= 6 && (c === 0 || c === 6))
                || (c >= 0 && c <= 6 && (r === 0 || r === 6));
            const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
            matrix[rr][cc] = (inRing || inCore) ? 1 : 0;
        }
    }
}

function placeAlignment(matrix, version) {
    const centres = ALIGNMENT[version];
    const size = matrix.length;
    for (const r of centres) {
        for (const c of centres) {
            // Skip the three that would collide with the finder patterns.
            if ((r === 6 && c === 6) || (r === 6 && c === size - 7)
                || (r === size - 7 && c === 6)) continue;
            for (let dr = -2; dr <= 2; dr++) {
                for (let dc = -2; dc <= 2; dc++) {
                    const ring = Math.max(Math.abs(dr), Math.abs(dc));
                    matrix[r + dr][c + dc] = (ring === 1) ? 0 : 1;
                }
            }
        }
    }
}

function placeFunctionPatterns(matrix, version) {
    const size = matrix.length;

    placeFinder(matrix, 0, 0);
    placeFinder(matrix, 0, size - 7);
    placeFinder(matrix, size - 7, 0);

    // Timing patterns.
    for (let i = 8; i < size - 8; i++) {
        const v = i % 2 === 0 ? 1 : 0;
        matrix[6][i] = v;
        matrix[i][6] = v;
    }

    placeAlignment(matrix, version);

    // The dark module, always set.
    matrix[size - 8][8] = 1;

    // Reserve the format information areas.
    for (let i = 0; i < 9; i++) {
        if (matrix[8][i] === -1) matrix[8][i] = 2;
        if (matrix[i][8] === -1) matrix[i][8] = 2;
    }
    for (let i = 0; i < 8; i++) {
        if (matrix[8][size - 1 - i] === -1) matrix[8][size - 1 - i] = 2;
        if (matrix[size - 1 - i][8] === -1) matrix[size - 1 - i][8] = 2;
    }

    // Reserve the version information areas (version 7 and up).
    if (version >= 7) {
        for (let i = 0; i < 18; i++) {
            const a = Math.floor(i / 3);
            const b = i % 3;
            matrix[size - 11 + b][a] = 2;
            matrix[a][size - 11 + b] = 2;
        }
    }
}

/** The zigzag: data columns in pairs, from the bottom right, upward. */
function placeData(matrix, codewords) {
    const size = matrix.length;
    let bitIndex = 0;
    const totalBits = codewords.length * 8;
    const bitAt = (i) => (codewords[i >> 3] >> (7 - (i & 7))) & 1;

    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col = 5;                    // skip the vertical timing column
        for (let step = 0; step < size; step++) {
            const row = upward ? size - 1 - step : step;
            for (const c of [col, col - 1]) {
                if (matrix[row][c] !== -1) continue;
                if (bitIndex >= totalBits) {
                    matrix[row][c] = 0;           // the remainder padding
                    continue;
                }
                matrix[row][c] = bitAt(bitIndex);
                bitIndex++;
            }
        }
        upward = !upward;
    }
}

const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** The function patterns are not masked, so they must be known. */
function functionPatternMask(matrix, version) {
    const size = matrix.length;
    const reserved = Array.from({ length: size }, () => new Uint8Array(size));
    const temp = blankMatrix(size);
    placeFunctionPatterns(temp, version);
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (temp[r][c] !== -1) reserved[r][c] = 1;
        }
    }
    return reserved;
}

function applyMask(matrix, reserved, maskIndex) {
    const size = matrix.length;
    const mask = MASKS[maskIndex];
    const out = Array.from({ length: size }, () => new Int8Array(size));
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            out[r][c] = reserved[r][c] ? (matrix[r][c] === 1 ? 1 : 0) : (matrix[r][c] ^ (mask(r, c) ? 1 : 0));
        }
    }
    return out;
}

/** The four penalty rules of the standard. */
function penalty(matrix) {
    const size = matrix.length;
    let score = 0;

    // Rule 1: runs of five or more.
    for (let i = 0; i < size; i++) {
        let run = 1;
        for (let j = 1; j < size; j++) {
            if (matrix[i][j] === matrix[i][j - 1]) {
                run++;
                if (run === 5) score += 3;
                else if (run > 5) score += 1;
            } else run = 1;
        }
    }
    for (let j = 0; j < size; j++) {
        let run = 1;
        for (let i = 1; i < size; i++) {
            if (matrix[i][j] === matrix[i - 1][j]) {
                run++;
                if (run === 5) score += 3;
                else if (run > 5) score += 1;
            } else run = 1;
        }
    }

    // Rule 2: 2x2 blocks of one colour.
    for (let i = 0; i < size - 1; i++) {
        for (let j = 0; j < size - 1; j++) {
            const v = matrix[i][j];
            if (v === matrix[i][j + 1] && v === matrix[i + 1][j] && v === matrix[i + 1][j + 1]) score += 3;
        }
    }

    // Rule 3: the finder-like 1:1:3:1:1 pattern with four light modules.
    const pattern = [1, 0, 1, 1, 1, 0, 1];
    const matches = (get, at, len) => {
        for (let i = 0; i < 7; i++) if (get(at + i) !== pattern[i]) return false;
        for (let i = 0; i < 4; i++) if (get(at - 1 - i) !== 0) return false;
        return true;
    };
    const matchesTail = (get, at, len) => {
        for (let i = 0; i < 7; i++) if (get(at + i) !== pattern[i]) return false;
        for (let i = 0; i < 4; i++) if (get(at + 7 + i) !== 0) return false;
        return true;
    };
    for (let i = 0; i < size; i++) {
        for (let j = 0; j <= size - 7; j++) {
            const get = (k) => (k >= 0 && k < size ? matrix[i][k] : -1);
            if (matches(get, j, size)) score += 40;
            if (matchesTail(get, j, size)) score += 40;
        }
        for (let j = 0; j <= size - 7; j++) {
            const get = (k) => (k >= 0 && k < size ? matrix[k][i] : -1);
            if (matches(get, j, size)) score += 40;
            if (matchesTail(get, j, size)) score += 40;
        }
    }

    // Rule 4: the balance of dark and light.
    let dark = 0;
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) if (matrix[i][j] === 1) dark++;
    const percent = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(percent - 50) / 5) * 10;

    return score;
}

/** The 15-bit format information: two bits of level, three of mask. */
function formatBits(maskIndex) {
    const data = (0b00 << 3) | maskIndex;          // level M is 0b00
    let rem = data;
    for (let i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    return ((data << 10) | rem) ^ 0x5412;
}

function placeFormat(matrix, maskIndex) {
    const size = matrix.length;
    const bits = formatBits(maskIndex);
    for (let i = 0; i < 15; i++) {
        // The standard numbers the format bits from the most significant
        // end: the FIRST module in this order carries bit 14. (Checked
        // against macOS Core Image's own QR, module for module.)
        const bit = (bits >> (14 - i)) & 1;
        // Around the top-left finder.
        if (i < 6) matrix[8][i] = bit;
        else if (i < 8) matrix[8][i + 1] = bit;
        else if (i === 8) matrix[7][8] = bit;
        else matrix[14 - i][8] = bit;
        // The copy beside the other two finders.
        if (i < 8) matrix[size - 1 - i][8] = bit;
        else matrix[8][size - 15 + i] = bit;
    }
    matrix[size - 8][8] = 1;                       // the dark module
}

/** The 18-bit version information, for version 7 and up. */
function placeVersion(matrix, version) {
    if (version < 7) return;
    const size = matrix.length;
    let rem = version;
    for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    }
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
        const bit = (bits >> i) & 1;
        const a = Math.floor(i / 3);
        const b = i % 3;
        matrix[size - 11 + b][a] = bit;
        matrix[a][size - 11 + b] = bit;
    }
}

/**
 * Encode a payload as a QR matrix.
 * Returns { size, modules, version, mask } — modules is a grid of 0/1.
 */
function encodeQr(text, { minVersion = 1, forceMask = null } = {}) {
    const bytes = Buffer.from(String(text), 'utf8');
    let version = chooseVersion(bytes.length);
    if (version < minVersion) {
        // A bigger version only if the payload demands it.
        for (let v = Math.max(minVersion, 1); v <= 10; v++) {
            const countBits = v < 10 ? 8 : 16;
            const needed = Math.ceil((4 + countBits + bytes.length * 8) / 8);
            if (needed <= dataCapacityBytes(v).dataCodewords) { version = v; break; }
        }
    }

    const codewords = interleave(encodeData(text, version), version);
    const size = 17 + 4 * version;

    const base = blankMatrix(size);
    placeFunctionPatterns(base, version);
    placeData(base, codewords);
    const reserved = functionPatternMask(base, version);

    let best = null;
    for (let m = 0; m < 8; m++) {
        const candidate = applyMask(base, reserved, m);
        placeFormat(candidate, m);
        placeVersion(candidate, version);
        const score = penalty(candidate);
        // `forceMask` exists for the comparison harness: it lets the test
        // check this encoder against another implementation's matrix with
        // the same mask, instead of against a different mask choice.
        if (forceMask != null) {
            if (m === forceMask) best = { score, matrix: candidate, mask: m };
            continue;
        }
        if (!best || score < best.score) best = { score, matrix: candidate, mask: m };
    }

    return { size, modules: best.matrix, version, mask: best.mask };
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------

/**
 * The matrix as an SVG.
 * Quiet zone of 4 modules, as the standard requires — a QR without it is
 * hard for a camera to find.
 */
function toSvg(matrix, {
    scale = 8,
    quiet = 4,
    dark = '#111111',
    light = '#ffffff',
    title = 'twin',
} = {}) {
    const { size, modules } = matrix;
    const total = (size + quiet * 2) * scale;
    const parts = [];
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (modules[r][c] !== 1) continue;
            parts.push(`M${(c + quiet) * scale} ${(r + quiet) * scale}h${scale}v${scale}h-${scale}z`);
        }
    }
    return [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${total}"`,
        ` viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img"`,
        ` aria-label="${String(title).replace(/[<>&"]/g, '')}">`,
        `<title>${String(title).replace(/[<>&"]/g, '')}</title>`,
        `<rect width="${total}" height="${total}" fill="${light}"/>`,
        `<path d="${parts.join('')}" fill="${dark}"/>`,
        '</svg>',
    ].join('');
}

/** The matrix as a PNG-ready bitmap (1 = dark), for the verifier. */
function toBitmap(matrix) {
    const { size, modules } = matrix;
    const out = new Uint8Array(size * size);
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) out[r * size + c] = modules[r][c] === 1 ? 1 : 0;
    }
    return { size, bits: out };
}

module.exports = {
    encodeQr, toSvg, toBitmap, rsEncode, rsGenerator, gfMul,
    chooseVersion, dataCapacityBytes, formatBits, penalty, MASKS,
    RS_BLOCKS_M, ALIGNMENT,
};

if (require.main === module) {
    const payload = process.argv[2] || 'https://example.local';
    const matrix = encodeQr(payload);
    process.stdout.write(toSvg(matrix, { title: payload }));
}
