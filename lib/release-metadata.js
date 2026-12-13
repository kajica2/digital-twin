// lib/release-metadata.js — the identifiers and the paperwork.
//
// WHY THIS FILE EXISTS
//
//     A recording is not a track until it has a code and a paper trail.
//
//     Every piece of audio in this repo — every Suno run, every
//     rendered loop, every jazz solo the indexer found — is a file on
//     a disk. What it is NOT is a *recording* in the sense the
//     industry uses: a distinct work with an identifier, a set of
//     credits, and a copyright line that names who owns what.
//
//     Without those, a track can be played but it cannot be sold, and
//     it cannot be synced, and it cannot be collected on. Two people
//     who both think they wrote it is the failure mode that ends a
//     collaboration.
//
//     So this module holds the three identifiers a release needs and
//     the rules for the credits that go with them.
//
// THE THREE IDENTIFIERS
//
//     ISRC   the recording. "US-SKG-19-12345". Two-letter agency
//            code, three-character registrant code, two-digit year of
//            reference, five-digit designation code.
//
//            The ISRC has NO CHECK DIGIT. This is the opposite of the
//            ISBN or the EAN, and the distinction matters: the
//            designation code is a sequential number the registrant
//            assigns, so there is nothing for a checksum to verify.
//            What can be verified is the structure, the agency code,
//            and the handful of degenerate codes (GB-000-00-00000,
//            GB-111-11-11111, 00-000-00-00000) that people type when
//            they have not assigned anything yet.
//
//     UPC    the release. The barcode on the physical or digital
//            product — one for the album, one per format. This one
//            DOES have a check digit, the GS1 mod-10.
//
//     ISWC   the musical work. The composition underneath the
//            recording. Two recordings of the same song have different
//            ISRCs and the same ISWC, which is how the second one
//            finds the first one's royalty.
//
// THE CREDITS
//
//     A split that does not add up to 100% is not a split, it is a
//     dispute waiting to happen. validateSplits() says so out loud
//     rather than letting a 90% release through.

'use strict';

const path = require('node:path');

// ---------------------------------------------------------------------------
// ISRC
// ---------------------------------------------------------------------------

/**
 * ISO 3166-1 alpha-2 codes that have been withdrawn or reserved.
 *
 * The runtime's ICU region database still resolves several of them —
 * CS and YU both come back as "Serbia", AN as "Curaçao" — so they
 * have to be excluded explicitly or an old agency code would pass.
 */
const WITHDRAWN_ISO = new Set([
  'AN', 'BU', 'CS', 'DD', 'DY', 'FQ', 'HV', 'NH', 'QU', 'RH', 'SU', 'TP', 'YR', 'ZR',
]);

/**
 * Codes IFPI allocates for agencies that sit outside ISO 3166-1.
 *
 * Most of these are Pro-Musica Brazil's, RIAA's overflow codes and
 * the international agency's own. They are not country codes at all,
 * so the ISO table cannot be the whole answer.
 *
 * Source: IFPI, "Valid Characters" — the set of codes issued as ISRC
 * Element 1 that are not ISO 3166-1 alpha-2.
 */
const IFPI_SPECIAL = new Set([
  'BC', 'BK', 'BP', 'BX',   // Pro-Musica Brazil
  'CB',                      // Connect — Canada
  'CP', 'DG',                // reserved overflow
  'FX',                      // SCPP — France
  'GX',                      // PPL UK
  'KS',                      // KMCA — South Korea
  'QM', 'QN',                // RIAA overflow, international agency
  'QT', 'QZ',                // RIAA
  'UK',                      // PPL UK
  'XK',                      // Kosovo
  'YU',                      // former Yugoslavia
  'ZB',                      // RISA — South Africa
  'ZZ',                      // international agency — worldwide
]);

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

/**
 * Whether a two-letter code is one IFPI will issue.
 *
 * @param {string} code
 * @returns {boolean}
 */
function isValidAgencyCode(code) {
  const c = String(code || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return false;
  if (IFPI_SPECIAL.has(c)) return true;
  if (WITHDRAWN_ISO.has(c)) return false;
  // ICU resolves a code to a name; an unknown code comes back as itself.
  return REGION_NAMES.of(c) !== c;
}

/**
 * The degenerate codes.
 *
 * The IFPI bulletin names three of them: GB-000-00-00000,
 * GB-111-11-11111 and 00-000-00-00000. The shape they have in common
 * is that every element after the agency code is one digit repeated,
 * and it is the same digit in all of them — the shape you get by
 * typing the same thing five times because nothing was assigned yet.
 *
 * @param {string} compact  12 characters, no separators
 * @returns {boolean}
 */
function isDegenerateIsrc(compact) {
  const elements = [compact.slice(2, 5), compact.slice(5, 7), compact.slice(7)];
  const allRepeated = elements.every(g => /^(\w)\1*$/.test(g));
  if (!allRepeated) return false;
  const first = elements[0][0];
  return elements.every(g => g[0] === first);
}

/**
 * Validate an ISRC.
 *
 * @param {string} code  with or without hyphens
 * @returns {{valid: boolean, reason?: string, compact?: string}}
 */
function validateIsrc(code) {
  const compact = String(code || '').replace(/[\s-]/g, '').toUpperCase();
  if (compact.length !== 12) {
    return { valid: false, reason: `an ISRC is 12 characters, this is ${compact.length}` };
  }
  if (!/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(compact)) {
    return { valid: false, reason: 'an ISRC is two letters, three alphanumerics, then seven digits' };
  }
  const agency = compact.slice(0, 2);
  if (!isValidAgencyCode(agency)) {
    return { valid: false, reason: `"${agency}" is not an agency code IFPI issues` };
  }
  if (isDegenerateIsrc(compact)) {
    return { valid: false, reason: 'every element is the same character — nothing was assigned' };
  }
  return { valid: true, compact };
}

/**
 * Format an ISRC the way it is written on a release.
 *
 * @param {string} code
 * @returns {string} e.g. "ISRC US-SKG-19-12345"
 */
function formatIsrc(code) {
  const compact = String(code || '').replace(/[\s-]/g, '').toUpperCase();
  if (compact.length !== 12) return compact;
  return `ISRC ${compact.slice(0, 2)}-${compact.slice(2, 5)}-${compact.slice(5, 7)}-${compact.slice(7)}`;
}

/**
 * Assign the next ISRC for a registrant.
 *
 * The designation code is sequential within a year of reference, and
 * that is the registrant's business — the caller owns the counter. The
 * function is given the current counter and returns both the code and
 * the next counter, so the caller cannot accidentally assign the same
 * designation twice.
 *
 * @param {{prefix: string, year: number|string, counter: number}} input
 *   prefix  the 5-character prefix code IFPI allocated, e.g. "USSKG"
 * @returns {{isrc: string, nextCounter: number, year: number}}
 */
function assignIsrc(input) {
  const prefix = String(input.prefix || '').replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z]{2}[A-Z0-9]{3}$/.test(prefix)) {
    throw new Error(`"${prefix}" is not a 5-character ISRC prefix code`);
  }
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 1900 || year > 2999) {
    throw new Error(`"${input.year}" is not a year`);
  }
  const counter = Number(input.counter);
  if (!Number.isInteger(counter) || counter < 0 || counter > 99999) {
    throw new Error(`"${input.counter}" is not a designation counter`);
  }
  const yy = String(year % 100).padStart(2, '0');
  const designation = String(counter).padStart(5, '0');
  return {
    isrc: `${prefix}${yy}${designation}`,
    nextCounter: counter + 1,
    year,
  };
}

// ---------------------------------------------------------------------------
// UPC / EAN — GS1 mod-10
// ---------------------------------------------------------------------------

/**
 * The GS1 check digit for a body of digits.
 *
 * The weighting alternates 3,1,3,1... from the left for a UPC-A body
 * of 11 digits, and 1,3,1,3... for an EAN-13 body of 12 — because a
 * UPC-A is an EAN-13 with a leading zero.
 *
 * @param {string} body  the digits before the check digit
 * @returns {number} 0-9
 */
function gtinCheckDigit(body) {
  const digits = String(body).replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    // A UPC-A body is 11 digits and starts with weight 3; an EAN-13
    // body is 12 digits and starts with weight 1.
    const weight = digits.length % 2 === 1 ? (i % 2 === 0 ? 3 : 1) : (i % 2 === 0 ? 1 : 3);
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Build a UPC-A from an 11-digit body.
 *
 * @param {string} body
 * @returns {string} 12 digits
 */
function assignUpc(body) {
  const digits = String(body || '').replace(/\D/g, '');
  if (digits.length !== 11) {
    throw new Error(`a UPC-A body is 11 digits, this is ${digits.length}`);
  }
  return digits + String(gtinCheckDigit(digits));
}

/**
 * Build an EAN-13 from a 12-digit body.
 *
 * @param {string} body
 * @returns {string} 13 digits
 */
function assignEan(body) {
  const digits = String(body || '').replace(/\D/g, '');
  if (digits.length !== 12) {
    throw new Error(`an EAN-13 body is 12 digits, this is ${digits.length}`);
  }
  return digits + String(gtinCheckDigit(digits));
}

/**
 * Validate a GTIN of 12 or 13 digits.
 *
 * @param {string} code
 * @returns {{valid: boolean, reason?: string}}
 */
function validateGtin(code) {
  const digits = String(code || '').replace(/\D/g, '');
  if (digits.length !== 12 && digits.length !== 13) {
    return { valid: false, reason: `a GTIN is 12 or 13 digits, this is ${digits.length}` };
  }
  const body = digits.slice(0, -1);
  const check = Number(digits.slice(-1));
  const want = gtinCheckDigit(body);
  if (check !== want) {
    return { valid: false, reason: `the check digit should be ${want}, not ${check}` };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// ISWC
// ---------------------------------------------------------------------------

/**
 * The check digit of an ISWC.
 *
 * ISO 15707:2022 section 4.4 — a weighted modulus 10 over the nine
 * digits of the work identifier, plus one for the prefix element:
 *
 *     S = 1 + (1*d1 + 2*d2 + ... + 9*d9)
 *     C = (10 - (S mod 10)) mod 10
 *
 * @param {string} digits  the nine digits of the work identifier
 * @returns {number} 0-9
 */
function iswcCheckDigit(digits) {
  const d = String(digits).replace(/\D/g, '');
  let sum = 1; // the prefix element
  for (let i = 0; i < 9; i++) {
    sum += (i + 1) * Number(d[i] || 0);
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Validate an ISWC.
 *
 * An ISWC is eleven characters: the prefix element T, a nine-digit
 * work identifier, and one check digit. The grouping — T-034.524.680-1
 * — is for reading only; the digits do not encode a region, an author
 * or a publisher.
 *
 * @param {string} code
 * @returns {{valid: boolean, reason?: string}}
 */
function validateIswc(code) {
  const compact = String(code || '').replace(/[\s.-]/g, '').toUpperCase();
  if (compact.length !== 11) {
    return { valid: false, reason: `an ISWC is 11 characters, this is ${compact.length}` };
  }
  if (!/^T\d{10}$/.test(compact)) {
    return { valid: false, reason: 'an ISWC is T, nine digits, then one check digit' };
  }
  const body = compact.slice(1, 10);
  const want = iswcCheckDigit(body);
  const got = Number(compact.slice(10));
  if (want !== got) {
    return { valid: false, reason: `the check digit should be ${want}, not ${got}` };
  }
  return { valid: true };
}

/**
 * Format an ISWC for display.
 *
 * @param {string} code
 * @returns {string} e.g. "T-034.524.680-1"
 */
function formatIswc(code) {
  const compact = String(code || '').replace(/[\s.-]/g, '').toUpperCase();
  if (compact.length !== 11) return compact;
  const body = compact.slice(1, 10);
  return `T-${body.slice(0, 3)}.${body.slice(3, 6)}.${body.slice(6, 9)}-${compact.slice(10)}`;
}

// ---------------------------------------------------------------------------
// Credits and splits
// ---------------------------------------------------------------------------

/**
 * The roles a track must name on its own.
 *
 * Only the composer. The performer and the producer are usually the
 * same for every track on a release, so they belong to the release
 * rather than to each track — and repeating them per track is how a
 * credit sheet ends up saying three different producers.
 */
const REQUIRED_ROLES = ['Composer'];

/**
 * The roles a release must name.
 *
 * A performer and a producer. Without a performer there is nobody to
 * credit on the recording; without a producer there is nobody to
 * credit for the record.
 */
const REQUIRED_RELEASE_ROLES = ['Performer', 'Producer'];

/**
 * Check the credits of a track.
 *
 * `roles` says which roles must be present. A track must name its
 * composer; the performer and the producer are checked at the release
 * level, because they are usually the same on every track.
 *
 * The two things that matter:
 *
 *   1. the shares add up to 100. A release whose writers add up to 90
 *      or 110 is a release where somebody is going to be surprised.
 *   2. the roles that carry a legal weight are present. Composer is
 *      the one that matters most — the performer of a track is not
 *      automatically its author, and confusing the two is how
 *      somebody ends up owning a song they did not write.
 *
 * @param {{name: string, role: string, share?: number}[]} credits
 * @param {{roles?: string[]}} [opts]
 * @returns {{ok: boolean, problems: {level: string, message: string}[]}}
 */
function validateSplits(credits, opts = {}) {
  const requiredRoles = opts.roles || REQUIRED_ROLES;
  const problems = [];
  const list = Array.isArray(credits) ? credits : [];

  if (!list.length) {
    problems.push({ level: 'error', message: 'no credits at all' });
    return { ok: false, problems };
  }

  for (const c of list) {
    if (!c || !c.name || !String(c.name).trim()) {
      problems.push({ level: 'error', message: 'a credit with no name' });
    }
    if (!c.role || !String(c.role).trim()) {
      problems.push({ level: 'error', message: `${c && c.name || 'a credit'} has no role` });
    }
  }

  const composers = list.filter(c => c && c.role === 'Composer');
  const needsComposer = requiredRoles.includes('Composer');
  if (needsComposer && !composers.length) {
    problems.push({ level: 'error', message: 'no composer — the author of the work is unknown' });
  }

  const withShares = list.filter(c => c && typeof c.share === 'number');
  if (withShares.length) {
    const total = withShares.reduce((a, c) => a + c.share, 0);
    // Floating point: 33.33 x 3 is 99.99, so compare with a tolerance.
    if (Math.abs(total - 100) > 0.01) {
      problems.push({
        level: 'error',
        message: `the shares add up to ${total.toFixed(2)}%, not 100%`,
      });
    }
    const composerTotal = composers
      .filter(c => typeof c.share === 'number')
      .reduce((a, c) => a + c.share, 0);
    if (composerTotal && Math.abs(composerTotal - 100) > 0.01) {
      problems.push({
        level: 'error',
        message: `the composer shares add up to ${composerTotal.toFixed(2)}%, not 100%`,
      });
    }
  } else if (composers.length) {
    // Only the writer's share is worth warning about. A performer or a
    // producer is on the record, not on a split sheet.
    problems.push({ level: 'warning', message: 'no shares — the split is unrecorded' });
  }

  const missing = requiredRoles.filter(role => !list.some(c => c && c.role === role));
  if (missing.length) {
    problems.push({
      level: 'warning',
      message: `no ${missing.join(' or ')} — distributors ask for these`,
    });
  }

  return { ok: !problems.some(p => p.level === 'error'), problems };
}

/**
 * The copyright lines for a release.
 *
 * The sound recording and the musical work are different copyrights
 * with different holders. It is the single most common mistake in
 * release paperwork to credit only one of them, and it is the one that
 * makes a sync enquiry fail.
 *
 * @param {{copyrightYear?: number, label?: string, artist?: string, publishers?: string[]}} release
 * @returns {{soundRecording: string, composition: string}}
 */
function copyrightLines(release) {
  const r = release || {};
  const year = r.copyrightYear || new Date().getUTCFullYear();
  // The label may be a string or an object with a name; the rights
  // holder is whichever it is.
  const label = r.label && typeof r.label === 'object' ? r.label.name : r.label;
  const holder = label || r.artist || 'the rights holder';
  const publishers = (r.publishers || []).filter(Boolean);
  const compositionHolder = publishers.length ? publishers.join(' / ') : holder;
  return {
    soundRecording: `℗ ${year} ${holder}`,
    composition: `© ${year} ${compositionHolder}`,
  };
}

// ---------------------------------------------------------------------------
// The metadata blocks
// ---------------------------------------------------------------------------

/**
 * The ID3v2 frames for a track.
 *
 * The frames a distributor reads: the title, the artist, the genre,
 * the date, the ISRC, the publisher and the copyright. Written as a
 * plain object so the caller can hand it to ffmpeg, to a tagger, or
 * to whatever writes the file.
 *
 * @param {object} release
 * @param {object} track
 * @returns {object} frame id -> value
 */
function id3Frames(release, track) {
  const t = track || {};
  const r = release || {};
  const lines = copyrightLines({ ...r, artist: t.artist || r.artist });
  const frames = {
    TIT2: t.title || '',
    TPE1: t.artist || r.artist || '',
    TRCK: String(t.number || ''),
    TALB: r.title || '',
    TDRC: (r.releaseDate || '').slice(0, 10),
    TCON: (t.genres || r.genres || []).join(';'),
    TCOP: lines.soundRecording,
    TPUB: (r.publishers || []).join(' / '),
  };
  if (t.isrc) frames.TSRC = t.isrc;
  if (t.explicit) frames.TIT1 = 'Explicit';
  if (t.version) frames.TIT3 = t.version;
  if (t.bpm) frames.TBPM = String(t.bpm);
  if (t.key) frames.TKEY = t.key;
  // The credits go in the comment, because that is where a liner note
  // goes when there is no liner note.
  const credits = creditsLine(t.credits || r.credits);
  if (credits) frames.COMM = credits;
  // An empty frame is worse than no frame: a blank date or a blank
  // genre reads as a mistake, so they are dropped.
  for (const [k, v] of Object.entries(frames)) {
    if (v === '' || v == null) delete frames[k];
  }
  return frames;
}

/**
 * The credits as one readable line, for a booklet or a store page.
 *
 * @param {{name: string, role: string, share?: number}[]} credits
 * @returns {string}
 */
function creditsLine(credits) {
  return (Array.isArray(credits) ? credits : [])
    .filter(c => c && c.name)
    .map(c => `${c.name} (${c.role}${typeof c.share === 'number' ? `, ${c.share}%` : ''})`)
    .join(' · ');
}

/**
 * The genre and mood tags a distributor's taxonomy expects.
 *
 * @param {object} release
 * @param {object} track
 * @returns {string[]}
 */
function genreTags(release, track) {
  const r = release || {};
  const t = track || {};
  const tags = new Set();
  for (const g of (t.genres || r.genres || [])) if (g) tags.add(String(g));
  for (const m of (t.moods || r.moods || [])) if (m) tags.add(String(m));
  return [...tags];
}

module.exports = {
  // ISRC
  validateIsrc,
  formatIsrc,
  assignIsrc,
  isValidAgencyCode,
  isDegenerateIsrc,
  IFPI_SPECIAL,
  WITHDRAWN_ISO,
  // GTIN
  gtinCheckDigit,
  assignUpc,
  assignEan,
  validateGtin,
  // ISWC
  validateIswc,
  formatIswc,
  iswcCheckDigit,
  // credits
  validateSplits,
  copyrightLines,
  creditsLine,
  genreTags,
  // metadata
  id3Frames,
  REQUIRED_ROLES,
  REQUIRED_RELEASE_ROLES,
};
