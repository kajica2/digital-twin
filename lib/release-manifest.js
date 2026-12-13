// lib/release-manifest.js — the spine of a release.
//
// WHY
//
//     A release is not a folder of mp3s. It is a set of recordings
//     that belong together, with one artwork, one release date, one
//     barcode, and a set of credits that say who wrote what.
//
//     The problem this solves is that everything in this repo derives
//     its own idea of what a release is. The social engine writes
//     captions about a track. The marketplace lists a daily frame. The
//     gumroad cover describes an EP. The store copy names an artist.
//     Each of them re-reads the audio and re-decides the facts, and
//     they do not agree — because there is nothing for them to agree
//     with.
//
//     So: one manifest per release, and everything else reads it.
//
// WHERE IT LIVES
//
//     releases/<id>/release.json
//
//     One directory per release, because a release owns its artwork,
//     its audio and its paperwork, and a manifest that points outside
//     its own directory is a manifest that breaks the moment somebody
//     moves a folder.
//
// WHAT IT CHECKS
//
//     The validation here is the preflight a distributor would do
//     anyway — but before you have paid for the upload, and before
//     the release is on sale with the wrong credit on it. An ISRC that
//     does not validate, a split that does not add to 100, a track
//     number that skips, a barcode with the wrong check digit: all of
//     these are cheap to catch here and expensive to catch later.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const meta = require('./release-metadata');

const REPO = path.resolve(__dirname, '..');

// The release manifests are SOURCE, not generated state, so they live
// in a tracked directory at the root of the repo. They were in
// `data/releases/` first, which is gitignored — so they would never
// have reached a deploy, and the cockpit would have shown an empty
// page in production while looking perfect locally.
const RELEASES_DIR = path.join(REPO, 'releases');

const RELEASE_TYPES = ['single', 'ep', 'album'];
const RELEASE_STATUSES = ['draft', 'scheduled', 'released'];

/**
 * An empty release, with the fields that must be filled in.
 *
 * @param {{id: string, title: string}} input
 * @returns {object}
 */
function blankRelease(input) {
  const id = String(input.id || '').trim();
  const title = String(input.title || '').trim();
  return {
    id,
    title,
    type: 'ep',
    status: 'draft',
    artist: '',
    label: { name: '', catalogNumber: '' },
    releaseDate: '',
    copyrightYear: new Date().getUTCFullYear(),
    upc: '',
    publishers: [],
    genres: [],
    moods: [],
    artwork: '',
    credits: [],
    alternates: [],
    isrcPrefix: '',
    notes: '',
    tracks: [],
  };
}

/**
 * A release skeleton from a set of tracks.
 *
 * The songs indexer gives a flat catalog of files with tags; this
 * groups them into a release and leaves the paperwork empty, because
 * the paperwork is the part that needs a human.
 *
 * @param {object[]} catalogItems  the items of data/songs/catalog.json
 * @param {{id: string, title: string, artist?: string, type?: string}} input
 * @returns {object}
 */
function deriveFromCatalog(catalogItems, input) {
  const release = blankRelease(input);
  const items = (catalogItems || []).filter(Boolean);
  release.tracks = items.map((item, i) => ({
    number: i + 1,
    title: (item.tags && (item.tags.title || item.tags.TIT2)) || baseName(item),
    file: item.relPath || item.id || '',
    durationSec: item.durationSec || null,
    bpm: item.bpm != null ? item.bpm : (item.tags && item.tags.bpm) || null,
    key: (item.tags && item.tags.key) || null,
    explicit: false,
    isrc: '',
    iswc: '',
    credits: [],
  }));
  return release;
}

function baseName(item) {
  const p = item.relPath || item.id || '';
  return path.basename(p).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Check a release.
 *
 * Errors are things that must be fixed before the release can go out.
 * Warnings are things a distributor will ask about.
 *
 * @param {object} release
 * @returns {{ok: boolean, errors: string[], warnings: string[]}}
 */
function validate(release) {
  const errors = [];
  const warnings = [];
  const r = release || {};

  if (!r.id || !String(r.id).trim()) errors.push('the release has no id');
  if (!r.title || !String(r.title).trim()) errors.push('the release has no title');
  if (!r.artist || !String(r.artist).trim()) errors.push('the release has no artist');

  if (!RELEASE_TYPES.includes(r.type)) {
    errors.push(`the type is "${r.type}" — it must be one of ${RELEASE_TYPES.join(', ')}`);
  }
  if (!RELEASE_STATUSES.includes(r.status)) {
    errors.push(`the status is "${r.status}" — it must be one of ${RELEASE_STATUSES.join(', ')}`);
  }

  // The release date. A release that is scheduled but has no date
  // cannot be scheduled.
  if (r.releaseDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.releaseDate)) {
      errors.push(`the release date "${r.releaseDate}" is not YYYY-MM-DD`);
    } else if (Number.isNaN(Date.parse(r.releaseDate))) {
      errors.push(`the release date "${r.releaseDate}" is not a date`);
    } else if (r.status === 'released' && r.releaseDate > new Date().toISOString().slice(0, 10)) {
      errors.push('the release is marked released but is dated in the future');
    } else if (r.status === 'scheduled' && r.releaseDate < new Date().toISOString().slice(0, 10)) {
      warnings.push('the release is scheduled for a date that has already passed');
    }
  } else if (r.status !== 'draft') {
    errors.push(`the release is ${r.status} but has no release date`);
  }

  // The barcode. One UPC per release; a UPC identifies a PRODUCT, so
  // one per format where the product differs.
  if (r.upc) {
    const gtin = meta.validateGtin(r.upc);
    if (!gtin.valid) errors.push(`the barcode: ${gtin.reason}`);
  } else if (r.status !== 'draft') {
    warnings.push('no barcode — a distributor will ask for one');
  }

  if (!r.artwork) {
    warnings.push('no artwork — every release needs a cover');
  }

  // The alternates — the instrumental versions, the radio edits. They
  // are part of what gets delivered, but they are not tracks: they do
  // not get their own track number, and they must not get their own
  // ISRC unless they are a different recording.
  for (const a of (Array.isArray(r.alternates) ? r.alternates : [])) {
    if (!a || !a.file) errors.push('an alternate has no file');
    else if (!a.title) warnings.push('an alternate has no title');
  }

  // The tracks.
  const tracks = Array.isArray(r.tracks) ? r.tracks : [];
  if (!tracks.length) {
    errors.push('the release has no tracks');
  }

  // The release-level credits. The performer and the producer are
  // usually the same on every track, so they live here rather than
  // being repeated on each track. A composer here covers every track,
  // so the per-track check does not demand one again.
  const releaseHasComposer = Array.isArray(r.credits)
    && r.credits.some(c => c && c.role === 'Composer');
  const releaseCredits = meta.validateSplits(r.credits, {
    roles: meta.REQUIRED_RELEASE_ROLES,
  });
  for (const p of releaseCredits.problems) {
    const line = `the release: ${p.message}`;
    if (p.level === 'error') errors.push(line); else warnings.push(line);
  }
  // A composer at the release level covers the case where one person
  // wrote everything.
  if (!releaseHasComposer) {
    const everyTrackHasOne = tracks.every(t => t && Array.isArray(t.credits)
      && t.credits.some(c => c && c.role === 'Composer'));
    if (!everyTrackHasOne) {
      errors.push('no composer — neither on the release nor on every track');
    }
  }

  const seenIsrc = new Set();
  const seenTitles = new Set();
  tracks.forEach((t, i) => {
    const where = `track ${t && t.number != null ? t.number : i + 1}`;
    if (!t || !String(t.title || '').trim()) {
      errors.push(`${where} has no title`);
      return;
    }
    if (!t.file) {
      errors.push(`${where} ("${t.title}") has no file`);
    }
    if (t.number !== i + 1) {
      errors.push(`${where} is numbered ${t.number} but sits in position ${i + 1} — the numbers must run 1..${tracks.length}`);
    }

    // The ISRC.
    if (t.isrc) {
      const isrc = meta.validateIsrc(t.isrc);
      if (!isrc.valid) {
        errors.push(`${where} ("${t.title}") has an invalid ISRC — ${isrc.reason}`);
      } else {
        const compact = isrc.compact;
        if (seenIsrc.has(compact)) {
          errors.push(`${where} ("${t.title}") has the same ISRC as another track — one recording, one code`);
        }
        seenIsrc.add(compact);
        if (r.isrcPrefix && !compact.startsWith(r.isrcPrefix)) {
          errors.push(`${where} ("${t.title}") has ISRC ${compact}, which is not under this release's prefix ${r.isrcPrefix}`);
        }
      }
    } else if (r.status !== 'draft') {
      errors.push(`${where} ("${t.title}") has no ISRC — a recording without one cannot be registered`);
    }

    // The ISWC.
    if (t.iswc) {
      const iswc = meta.validateIswc(t.iswc);
      if (!iswc.valid) errors.push(`${where} ("${t.title}") has an invalid ISWC — ${iswc.reason}`);
    }

    // The credits. A track with no credits of its own takes the
    // release's, which is the normal case for an EP with one
    // performer and one producer. A track that DOES name its people
    // is checked on its own — and a composer on the release covers
    // the tracks, so one is only demanded per track when the release
    // has none.
    const hasOwnCredits = Array.isArray(t.credits) && t.credits.length > 0;
    if (hasOwnCredits) {
      const splits = meta.validateSplits(t.credits, {
        roles: releaseHasComposer ? [] : ['Composer'],
      });
      for (const p of splits.problems) {
        const line = `${where} ("${t.title}"): ${p.message}`;
        if (p.level === 'error') errors.push(line); else warnings.push(line);
      }
    }

    // The title, for the duplicates a duplicate export causes.
    const key = String(t.title).toLowerCase().trim();
    if (seenTitles.has(key)) {
      warnings.push(`${where} ("${t.title}") repeats an earlier title — a duplicate export?`);
    }
    seenTitles.add(key);

    if (t.durationSec != null && (t.durationSec <= 0 || t.durationSec > 3600)) {
      errors.push(`${where} ("${t.title}") has a duration of ${t.durationSec}s`);
    }
  });

  return { ok: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Reading and writing
// ---------------------------------------------------------------------------

/** Where a release lives. */
function releaseDir(id) {
  return path.join(RELEASES_DIR, String(id));
}

/** Where a release's manifest lives. */
function manifestPath(id) {
  return path.join(releaseDir(id), 'release.json');
}

/**
 * Read a release manifest.
 *
 * @param {string} id
 * @returns {object|null}
 */
function read(id) {
  const file = manifestPath(id);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

/**
 * Write a release manifest.
 *
 * @param {object} release
 * @returns {string} the path written
 */
function write(release) {
  const id = String(release.id || '').trim();
  if (!id) throw new Error('a release needs an id');
  const dir = releaseDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const file = manifestPath(id);
  fs.writeFileSync(file, JSON.stringify(release, null, 2) + '\n');
  return file;
}

/**
 * Every release in the repository.
 *
 * @returns {{id: string, release: object, valid: object}[]}
 */
function all() {
  if (!fs.existsSync(RELEASES_DIR)) return [];
  const out = [];
  for (const entry of fs.readdirSync(RELEASES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const release = read(entry.name);
    if (!release) continue;
    out.push({ id: entry.name, release, valid: validate(release) });
  }
  return out;
}

/**
 * A short, human summary of a release, for a listing.
 *
 * @param {object} release
 * @returns {string}
 */
function summarise(release) {
  const r = release || {};
  const tracks = (r.tracks || []).length;
  const bits = [
    r.title || '(untitled)',
    r.artist || '(no artist)',
    `${tracks} track${tracks === 1 ? '' : 's'}`,
    r.releaseDate || 'no date',
  ];
  if (r.upc) bits.push(r.upc);
  return bits.join(' · ');
}

module.exports = {
  REPO,
  RELEASES_DIR,
  RELEASE_TYPES,
  RELEASE_STATUSES,
  blankRelease,
  deriveFromCatalog,
  validate,
  read,
  write,
  all,
  summarise,
  releaseDir,
  manifestPath,
};
