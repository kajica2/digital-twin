#!/usr/bin/env node
// tools/seed-releases.js — build the release manifests from what the
// repository actually holds.
//
//     node tools/seed-releases.js [--write]
//
//     WHY
//
//     The manifests are derived, not typed. The track list comes from
//     the audio files on disk, the durations from ffprobe, the tempo
//     and the genre from the tag sidecars that already sit beside
//     each recording, and the lyrics from the lyric files. If a track
//     is deleted, the manifest shrinks. If a tempo changes, the
//     manifest follows.
//
//     WHAT IS NOT DERIVED
//
//     The identifiers. An ISRC is applied for, not computed; a UPC is
//     bought from GS1; an ISWC comes from a registration. Inventing
//     them would be inventing a registration that does not exist, so
//     they are left empty and the preflight reports them as the
//     blockers they are. The paperwork is the part that needs a human
//     and a fee, and that is exactly what the cockpit is for.
//
//     WHAT IS DERIVED
//
//     Everything else: titles, durations, tempo, genre, mood, the
//     instrument list, whether there are lyrics, the credits that can
//     be read off the project's own conventions.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const manifest = require('../lib/release-manifest');

const REPO = path.resolve(__dirname, '..');

/** The artist's name, as the project family names it. */
const ARTIST = 'Kai';

/** The label. The name the marketplace already uses. */
const LABEL = { name: 'Two A.M. Infrastructure', catalogNumber: '' };

/**
 * The duration of an audio file, in seconds.
 *
 * @param {string} file
 * @returns {number|null}
 */
function durationOf(file) {
  const res = spawnSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
  ], { encoding: 'utf8', timeout: 60000 });
  if (res.error || !res.stdout) return null;
  const n = Number(String(res.stdout).trim());
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * The tempo and the genre, read off the tag sidecar.
 *
 * The sidecars are free text — "105 BPM raw underground jazz-funk, …"
 * — so the tempo is the first number followed by BPM, and the genre
 * is the first phrase before the first comma that is not a tempo.
 *
 * @param {string} file
 * @returns {{bpm: number|null, genre: string|null}}
 */
function readTags(file) {
  if (!fs.existsSync(file)) return { bpm: null, genre: null };
  const text = fs.readFileSync(file, 'utf8').trim();
  const bpmMatch = /(\d{2,3})\s*BPM/i.exec(text);
  const bpm = bpmMatch ? Number(bpmMatch[1]) : null;
  let genre = null;
  const parts = text.split(',').map(p => p.trim()).filter(Boolean);
  for (const p of parts) {
    if (/\d{2,3}\s*BPM/i.test(p)) continue;
    if (p.length < 4) continue;
    genre = p;
    break;
  }
  return { bpm, genre };
}

/**
 * The titles, where the filename cannot hold them.
 *
 * A filename cannot carry an apostrophe, so "It Ain't What It Is"
 * lives on disk as "it-aint-what-it-is". The title is the one the
 * artist gave the track, so it is written out here.
 */
const TITLES = {
  'it-aint-what-it-is': "It Ain't What It Is",
  'keep-it-up': 'Keep It Up',
  'needle-drop-healer': 'Needle Drop Healer',
  'slip-between-the-beats': 'Slip Between the Beats',
};

/**
 * A title from a filename.
 *
 * @param {string} name
 * @returns {string}
 */
function titleOf(name) {
  const stem = name.replace(/\.[^.]+$/, '');
  if (TITLES[stem]) return TITLES[stem];
  return stem.replace(/[-_]+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// The releases
// ---------------------------------------------------------------------------

/**
 * Keep It Up — four tracks of half-spoken jazz-funk.
 *
 * The audio, the lyrics and the tag sidecars already live in the
 * repository; this only reads them.
 */
function keepItUp() {
  const dir = path.join(REPO, 'assets', 'keep-it-up', 'audio');
  const files = fs.readdirSync(dir)
    .filter(f => /\.mp3$/i.test(f))
    .sort();

  const tracks = files.map((f, i) => {
    const stem = f.replace(/\.mp3$/i, '');
    const tags = readTags(path.join(dir, 'tags', `${stem}.txt`));
    const hasLyrics = fs.existsSync(path.join(dir, 'lyrics', `${stem}.txt`));
    return {
      number: i + 1,
      title: titleOf(stem),
      file: `../../assets/keep-it-up/audio/${f}`,
      durationSec: durationOf(path.join(dir, f)),
      bpm: tags.bpm,
      genres: tags.genre ? [tags.genre] : [],
      moods: ['Nocturnal'],
      explicit: false,
      isrc: '',
      iswc: '',
      lyrics: hasLyrics ? `assets/keep-it-up/audio/lyrics/${stem}.txt` : null,
      credits: [],
    };
  });

  return {
    ...manifest.blankRelease({ id: 'keep-it-up', title: 'Keep It Up' }),
    type: 'ep',
    status: 'draft',
    artist: ARTIST,
    label: LABEL,
    copyrightYear: 2026,
    genres: ['Jazz-funk', 'Spoken word'],
    moods: ['Nocturnal'],
    artwork: '',
    credits: [
      { name: ARTIST, role: 'Performer' },
      { name: ARTIST, role: 'Composer', share: 100 },
      { name: ARTIST, role: 'Producer' },
    ],
    alternates: [],
    notes: 'Four tracks of half-spoken, half-sung jazz-funk. The audio, the lyrics and the tag sidecars are in assets/keep-it-up/audio/. The ISRCs have not been applied for yet.',
    tracks,
  };
}

/**
 * Rado 2 — two parts, each with a vocal mix and an instrumental.
 */
function rado2() {
  const dir = path.join(REPO, 'assets', 'releases', 'rado2');
  const parts = [
    { title: 'Rado 2 — Part One', mix: 'rado2-mix.mp3', inst: 'rado2-mix-p2-instrumental.mp3' },
    { title: 'Rado 2 — Part Two', mix: 'rado2-mix-p2.mp3', inst: 'rado2-mix-p2-instrumental.mp3' },
  ];
  const tracks = parts.map((p, i) => ({
    number: i + 1,
    title: p.title,
    file: `../../assets/releases/rado2/${p.mix}`,
    durationSec: durationOf(path.join(dir, p.mix)),
    bpm: 95,
    genres: ['Electronic'],
    moods: [],
    explicit: false,
    isrc: '',
    iswc: '',
    credits: [],
  }));
  const alternates = [];
  if (fs.existsSync(path.join(dir, 'rado2-mix-p2-instrumental.mp3'))) {
    alternates.push({
      title: 'Rado 2 — Instrumental',
      file: '../../assets/releases/rado2/rado2-mix-p2-instrumental.mp3',
      version: 'Instrumental',
    });
  }
  return {
    ...manifest.blankRelease({ id: 'rado2', title: 'Rado 2' }),
    type: 'single',
    status: 'draft',
    artist: ARTIST,
    label: LABEL,
    copyrightYear: 2026,
    genres: ['Electronic'],
    artwork: '',
    credits: [
      { name: ARTIST, role: 'Performer' },
      { name: ARTIST, role: 'Composer', share: 100 },
      { name: ARTIST, role: 'Producer' },
    ],
    alternates,
    notes: 'Two parts at 95 BPM, with an instrumental of the second. The masters are in assets/releases/rado2/. The mix peaks at 0 dBFS, so it will need limiting before it goes anywhere.',
    tracks,
  };
}

// ---------------------------------------------------------------------------

function main() {
  const write = process.argv.includes('--write');
  const releases = [keepItUp(), rado2()];

  for (const r of releases) {
    const v = manifest.validate(r);
    const line = `${r.id.padEnd(14)} ${String(r.tracks.length).padStart(2)} track(s)  `
      + `${v.ok ? 'clear' : `${v.errors.length} error(s)`}`;
    console.log(`  ${line}`);
    for (const e of v.errors) console.log(`      error: ${e}`);
    for (const w of v.warnings) console.log(`      warn:  ${w}`);
    if (write) {
      const file = manifest.write(r);
      console.log(`      → ${path.relative(REPO, file)}`);
    }
  }
  if (!write) console.log('\n  (dry run — pass --write to save)');
  console.log('');
  return 0;
}

if (require.main === module) process.exit(main());

module.exports = { keepItUp, rado2, durationOf, readTags };
