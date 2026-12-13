// lib/release-package.js — what a distributor needs, and whether you have it.
//
// WHY
//
//     The last mile of releasing music is paperwork and files, and it
//     is the part everybody does by hand: rename this file, retype
//     the metadata into a web form, upload it again because a split
//     was 99%.
//
//     The preflight here is the set of things a distributor rejects a
//     release for. Running it before the upload turns a rejection
//     into a list you can fix.
//
//     The loudness check is not a formality. Streaming platforms
//     normalise to their own target, so a master that sits 3 dB under
//     it comes out quieter than everything else on the playlist. That
//     is the difference between a track people finish and a track they
//     skip, and it is invisible until you measure it.
//
// THE TARGETS
//
//     The numbers are each platform's published normalisation target
//     for integrated loudness. They differ, and that is the point: one
//     master cannot be right for all of them, so the preflight says
//     which platforms a given master is off for rather than pretending
//     there is one correct number.
//
//     Platform       Target     True peak
//     Spotify        -14 LUFS   -1 dBTP
//     Apple Music    -16 LUFS   -1 dBTP
//     YouTube        -14 LUFS   -1 dBTP
//     Amazon Music   -14 LUFS   -1 dBTP
//     Tidal          -14 LUFS   -1 dBTP
//     Deezer         -15 LUFS   -1 dBTP
//     Bandcamp       -14 LUFS   -1 dBTP   (recommended, not normalised)
//
// THE FILES
//
//     The package is deliberately plain: the audio, the artwork, one
//     manifest, and one metadata sidecar per track. Every distributor
//     takes a slightly different shape, but every distributor takes
//     the same facts, so the facts are written once.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const meta = require('./release-metadata');
const manifestLib = require('./release-manifest');

/** The platforms, and what they normalise to. */
const PLATFORMS = {
  spotify: { label: 'Spotify', lufs: -14, truePeak: -1 },
  apple: { label: 'Apple Music', lufs: -16, truePeak: -1 },
  youtube: { label: 'YouTube', lufs: -14, truePeak: -1 },
  amazon: { label: 'Amazon Music', lufs: -14, truePeak: -1 },
  tidal: { label: 'Tidal', lufs: -14, truePeak: -1 },
  deezer: { label: 'Deezer', lufs: -15, truePeak: -1 },
  bandcamp: { label: 'Bandcamp', lufs: -14, truePeak: -1 },
};

/** How far off target a master may be before it is worth re-aiming. */
const LOUDNESS_TOLERANCE = 0.5;

/** The artwork size every distributor wants. */
const ARTWORK_SIZE = 3000;

/**
 * Measure an audio file.
 *
 * Uses ffmpeg's EBU R128 filter, which is the loudness standard the
 * streaming platforms measure with too — so the number here is the
 * number they will compute.
 *
 * @param {string} file
 * @returns {{lufs: number|null, truePeak: number|null, durationSec: number|null, error?: string}}
 */
function measureAudio(file) {
  if (!file || !fs.existsSync(file)) {
    return { lufs: null, truePeak: null, durationSec: null, error: 'the file does not exist' };
  }
  // ffmpeg writes its EBU R128 report to stderr, so both streams are
  // needed. execFileSync returns stdout only, hence spawnSync.
  const res = spawnSync('ffmpeg', [
    '-nostats', '-hide_banner', '-i', file,
    '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-',
  ], { encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
  if (res.error) {
    return { lufs: null, truePeak: null, durationSec: null, error: 'ffmpeg could not be run' };
  }
  const out = `${res.stderr || ''}${res.stdout || ''}`;
  // The ebur128 filter logs every frame as it goes, and an early
  // frame is silent — so the numbers in the middle of the log are
  // wrong and only the Summary block is the answer. Read from the
  // Summary onwards, and fall back to the last match if it is missing.
  const summaryAt = out.lastIndexOf('Summary:');
  const tail = summaryAt >= 0 ? out.slice(summaryAt) : out;
  const lufs = /I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(tail)
    || lastMatch(out, /I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g);
  const peak = /Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/.exec(tail)
    || lastMatch(out, /Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g);
  if (!lufs) {
    return {
      lufs: null, truePeak: null, durationSec: null,
      error: 'ffmpeg could not measure the file',
    };
  }
  return {
    lufs: Number(lufs[1]),
    truePeak: peak ? Number(peak[1]) : null,
    durationSec: null,
  };
}

// ---------------------------------------------------------------------------
// The preflight
// ---------------------------------------------------------------------------

/**
 * Check a release against everything a distributor will ask for.
 *
 * @param {object} release
 * @param {{audioRoot?: string, artworkRoot?: string, measure?: boolean}} [opts]
 * @returns {{ok: boolean, errors: string[], warnings: string[], platforms: object[], measurements: object[]}}
 */
function preflight(release, opts = {}) {
  const errors = [];
  const warnings = [];
  const measurements = [];

  const check = manifestLib.validate(release);
  for (const e of check.errors) errors.push(e);
  for (const w of check.warnings) warnings.push(w);

  const r = release || {};
  const audioRoot = opts.audioRoot || manifestLib.releaseDir(r.id);
  const artworkRoot = opts.artworkRoot || audioRoot;

  // The artwork.
  if (r.artwork) {
    const art = path.isAbsolute(r.artwork)
      ? r.artwork
      : path.join(artworkRoot, r.artwork);
    if (!fs.existsSync(art)) {
      errors.push(`the artwork "${r.artwork}" is not in the release directory`);
    } else {
      const size = artworkSize(art);
      if (size && (size.width < ARTWORK_SIZE || size.height < ARTWORK_SIZE)) {
        warnings.push(
          `the artwork is ${size.width}x${size.height} — distributors want at least ${ARTWORK_SIZE}x${ARTWORK_SIZE}`
        );
      }
    }
  }

  // The audio, and the loudness.
  const platforms = [];
  for (const [key, p] of Object.entries(PLATFORMS)) {
    platforms.push({ key, label: p.label, lufs: p.lufs, truePeak: p.truePeak });
  }

  // The audio files are checked whether or not they are measured: a
  // track whose file is not there is a blocker either way, and
  // skipping the check because the measurement was skipped would let
  // a broken release look clean.
  const trackFiles = [];
  for (const t of (r.tracks || [])) {
    if (!t.file) continue;
    const file = path.isAbsolute(t.file) ? t.file : path.join(audioRoot, t.file);
    const exists = fs.existsSync(file);
    if (!exists) {
      errors.push(`track ${t.number} ("${t.title}"): "${t.file}" is not in the release directory`);
    }
    trackFiles.push({ track: t, file, exists });
  }

  if (opts.measure !== false) {
    // The loudness, measured once per track, then summarised by
    // platform. A per-track warning for every platform a track misses
    // is four lines of the same complaint; one line per platform is
    // what a musician can act on.
    const hits = new Map(platforms.map(p => [p.label, 0]));
    let measured = 0;

    for (const { track: t, file, exists } of trackFiles) {
      if (!exists) {
        measurements.push({ track: t.title, number: t.number, lufs: null, truePeak: null });
        continue;
      }
      const m = measureAudio(file);
      measurements.push({ track: t.title, number: t.number, ...m });
      if (m.error) {
        errors.push(`track ${t.number} ("${t.title}"): ${m.error}`);
        continue;
      }
      if (m.lufs == null) {
        warnings.push(`track ${t.number} ("${t.title}"): the loudness could not be measured`);
        continue;
      }
      measured++;
      for (const p of platforms) {
        if (Math.abs(p.lufs - m.lufs) <= LOUDNESS_TOLERANCE) {
          hits.set(p.label, hits.get(p.label) + 1);
        }
      }
      // The true peak stays per track, because it is a per-track
      // fault: one hot master is one master to fix.
      if (m.truePeak != null && m.truePeak > -1) {
        warnings.push(
          `track ${t.number} ("${t.title}") peaks at ${m.truePeak} dBFS — above the -1 dBTP ceiling, so it will distort`
        );
      }
    }

    if (measured) {
      // Platforms that normalise to the same number share a target,
      // so they share a complaint too. Six lines about the same
      // three decibels is noise, not information.
      const byTarget = new Map();
      for (const p of platforms) {
        const entry = byTarget.get(p.lufs) || { hit: hits.get(p.label), labels: [] };
        entry.labels.push(p.label);
        byTarget.set(p.lufs, entry);
      }
      const off = [];
      for (const [lufs, entry] of [...byTarget.entries()].sort((a, b) => b[0] - a[0])) {
        const hit = entry.hit;
        if (hit === measured) continue;
        const names = entry.labels.join(', ');
        off.push(hit === 0
          ? `no track is on target for ${names}`
          : `${measured - hit} of ${measured} tracks are off target for ${names}`);
      }
      for (const line of off) warnings.push(line);
    }
  }

  return { ok: errors.length === 0, errors, warnings, platforms, measurements };
}

/**
 * The pixel size of an image, if ffprobe can read it.
 *
 * @param {string} file
 * @returns {{width: number, height: number}|null}
 */
function artworkSize(file) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
    ], { encoding: 'utf8', timeout: 30000 }).trim();
    const [w, h] = out.split(',').map(Number);
    if (!w || !h) return null;
    return { width: w, height: h };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The package
// ---------------------------------------------------------------------------

/**
 * The metadata a distributor is handed for one track.
 *
 * @param {object} release
 * @param {object} track
 * @returns {object}
 */
function trackPayload(release, track) {
  const r = release || {};
  const t = track || {};
  const lines = meta.copyrightLines({
    copyrightYear: r.copyrightYear,
    label: r.label && r.label.name,
    artist: t.artist || r.artist,
    publishers: r.publishers,
  });
  return {
    trackNumber: t.number,
    title: t.title,
    version: t.version || null,
    artist: t.artist || r.artist,
    isrc: t.isrc || null,
    iswc: t.iswc || null,
    durationSec: t.durationSec || null,
    explicit: Boolean(t.explicit),
    bpm: t.bpm || null,
    key: t.key || null,
    genres: meta.genreTags(r, t),
    credits: t.credits || [],
    copyright: lines.soundRecording,
    compositionCopyright: lines.composition,
    publishing: (r.publishers || []).join(' / '),
    label: (r.label && r.label.name) || null,
    upc: r.upc || null,
    releaseDate: r.releaseDate || null,
    releaseTitle: r.title,
    file: t.file || null,
  };
}

/**
 * Write the package.
 *
 * The audio is copied as it is — re-encoding is a judgement call that
 * belongs to the musician, not to a script — and the metadata is
 * written beside it. The ID3 frames are also written into a copy of
 * the file, so the metadata travels with the audio into any uploader
 * that reads tags rather than a form.
 *
 * @param {object} release
 * @param {string} outDir
 * @param {{audioRoot?: string, tagAudio?: boolean}} [opts]
 * @returns {{written: string[], skipped: string[], packageDir: string}}
 */
function build(release, outDir, opts = {}) {
  const r = release || {};
  const audioRoot = opts.audioRoot || manifestLib.releaseDir(r.id);
  const dir = path.resolve(outDir);
  const written = [];
  const skipped = [];

  fs.mkdirSync(dir, { recursive: true });

  // The artwork.
  if (r.artwork) {
    const src = path.isAbsolute(r.artwork) ? r.artwork : path.join(audioRoot, r.artwork);
    if (fs.existsSync(src)) {
      const dest = path.join(dir, path.basename(src));
      fs.copyFileSync(src, dest);
      written.push(dest);
    } else {
      skipped.push(`artwork "${r.artwork}" is missing`);
    }
  }

  // The audio and its metadata.
  for (const t of (r.tracks || [])) {
    if (!t.file) {
      skipped.push(`track ${t.number} has no file`);
      continue;
    }
    const src = path.isAbsolute(t.file) ? t.file : path.join(audioRoot, t.file);
    if (!fs.existsSync(src)) {
      skipped.push(`track ${t.number} ("${t.title}") — "${t.file}" is missing`);
      continue;
    }
    const stem = `${String(t.number).padStart(2, '0')} ${t.title}`;
    const dest = path.join(dir, path.basename(stem + path.extname(src)));
    fs.copyFileSync(src, dest);
    written.push(dest);

    // The metadata, written into the file when the caller wants it.
    if (opts.tagAudio !== false) {
      const tagged = tagAudioFile(dest, release, t);
      if (!tagged) skipped.push(`track ${t.number}: the audio could not be tagged`);
    }

    // The metadata, written beside it for a distributor that wants a
    // form filled in rather than a file tagged.
    const sidecar = path.join(dir, `${stem}.metadata.json`);
    fs.writeFileSync(sidecar, JSON.stringify(trackPayload(release, t), null, 2) + '\n');
    written.push(sidecar);
  }

  // The manifest itself.
  const manifestFile = path.join(dir, 'release.json');
  fs.writeFileSync(manifestFile, JSON.stringify(release, null, 2) + '\n');
  written.push(manifestFile);

  // A copy of the payloads in one file, for a distributor that takes
  // the lot at once.
  const allFile = path.join(dir, 'metadata.json');
  fs.writeFileSync(allFile, JSON.stringify({
    release: {
      id: r.id, title: r.title, artist: r.artist, type: r.type,
      upc: r.upc, releaseDate: r.releaseDate, label: r.label,
      publishers: r.publishers, genres: r.genres, moods: r.moods,
    },
    tracks: (r.tracks || []).map(t => trackPayload(release, t)),
  }, null, 2) + '\n');
  written.push(allFile);

  return { written, skipped, packageDir: dir };
}

/**
 * Write the metadata into an audio file.
 *
 * @param {string} file
 * @param {object} release
 * @param {object} track
 * @returns {boolean} whether it worked
 */
function tagAudioFile(file, release, track) {
  const frames = meta.id3Frames(release, track);
  // ffmpeg refuses to write to the file it is reading, so the tags go
  // onto a copy and the copy takes the original's place.
  const tmp = file + '.tagged' + path.extname(file);
  const args = ['-y', '-v', 'error', '-i', file];
  const map = {
    TIT2: 'title', TPE1: 'artist', TALB: 'album', TRCK: 'track',
    TCON: 'genre', TDRC: 'date', TCOP: 'copyright', TPUB: 'publisher',
    TSRC: 'TSRC', TIT1: 'comment', TIT3: 'version', TBPM: 'bpm',
    TKEY: 'key', COMM: 'comment',
  };
  for (const [frame, key] of Object.entries(map)) {
    if (!frames[frame]) continue;
    args.push('-metadata', `${key}=${frames[frame]}`);
  }
  args.push('-codec', 'copy', tmp);
  try {
    execFileSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000 });
    if (!fs.existsSync(tmp)) return false;
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
    return false;
  }
}

/** The last match of a global pattern, as a match array. */
function lastMatch(text, pattern) {
  const all = [...text.matchAll(pattern)];
  return all.length ? all[all.length - 1] : null;
}

module.exports = {
  PLATFORMS,
  LOUDNESS_TOLERANCE,
  ARTWORK_SIZE,
  measureAudio,
  artworkSize,
  preflight,
  trackPayload,
  build,
  tagAudioFile,
};
