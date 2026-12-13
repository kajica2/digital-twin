// lib/release-package.test.js — what a distributor needs.
//
//     The preflight is only worth having if it is right about real
//     audio, so these tests measure the repository's own MP3 rather
//     than a synthetic tone.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pkg = require('./release-package');
const manifest = require('./release-manifest');
const meta = require('./release-metadata');

let passed = 0;
const failures = [];

function check(label, ok, detail) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failures.push(label + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const REPO = path.resolve(__dirname, '..');
const SAMPLE = path.join(REPO, 'assets', 'keep-it-up', 'audio', 'it-aint-what-it-is.mp3');

console.log('\n[release-package.test] measuring real audio');

{
  const m = pkg.measureAudio(SAMPLE);
  check('the file exists', fs.existsSync(SAMPLE), SAMPLE);
  check('the integrated loudness is measured',
    m.lufs != null && m.lufs > -60 && m.lufs < 0, String(m.lufs));
  check('the true peak is measured',
    m.truePeak != null && m.truePeak <= 0, String(m.truePeak));
  check('a missing file is an error, not a crash',
    pkg.measureAudio('/nope/nope.mp3').error != null);
}

console.log('\n[release-package.test] the platform targets');

{
  const names = Object.keys(pkg.PLATFORMS);
  check('there are platforms to check against', names.length >= 5);
  check('Spotify normalises to -14 LUFS', pkg.PLATFORMS.spotify.lufs === -14);
  check('Apple Music normalises to -16 LUFS', pkg.PLATFORMS.apple.lufs === -16);
  check('every platform has a true peak ceiling',
    Object.values(pkg.PLATFORMS).every(p => p.truePeak === -1));
}

console.log('\n[release-package.test] the preflight');

{
  // A release whose audio is measurably off target.
  const release = {
    ...manifest.blankRelease({ id: 'test-release', title: 'Test Release' }),
    artist: 'Kai Đurica',
    status: 'scheduled',
    releaseDate: '2099-01-01',
    upc: '036000291452',
    artwork: 'cover.jpg',
    credits: [
      { name: 'Kai Đurica', role: 'Performer' },
      { name: 'Mara Lindqvist', role: 'Producer' },
      { name: 'Kai Đurica', role: 'Composer', share: 100 },
    ],
    tracks: [{
      number: 1,
      title: 'A Real Track',
      file: 'it-aint-what-it-is.mp3',
      durationSec: 200,
      isrc: 'USSKG2600010',
      credits: [{ name: 'Kai Đurica', role: 'Composer', share: 100 }],
    }],
  };

  // The artwork and the audio are copied into a temporary release
  // directory so the preflight can find them where it expects them.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-'));
  const audioDir = path.join(tmp, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  fs.copyFileSync(SAMPLE, path.join(audioDir, 'it-aint-what-it-is.mp3'));
  fs.writeFileSync(path.join(audioDir, 'cover.jpg'), Buffer.from(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));

  const v = pkg.preflight(release, { audioRoot: audioDir, artworkRoot: audioDir, measure: false });
  check('a complete release passes the preflight',
    v.ok, JSON.stringify(v.errors));
  check('the preflight names the platforms', v.platforms.length >= 5);

  // Now measure.
  const v2 = pkg.preflight(release, { audioRoot: audioDir, artworkRoot: audioDir });
  check('the loudness is measured',
    v2.measurements.length === 1 && v2.measurements[0].lufs != null,
    JSON.stringify(v2.measurements));
  check('a master that is off target is reported against the platforms that care',
    v2.warnings.some(w => /target for/.test(w)),
    JSON.stringify(v2.warnings));
  check('the loudness is summarised by platform, not per track per platform',
    v2.warnings.filter(w => /target for/.test(w)).length <= 2,
    JSON.stringify(v2.warnings.filter(w => /target for/.test(w))));

  // A missing audio file.
  const missing = { ...release, tracks: [{ ...release.tracks[0], file: 'gone.mp3' }] };
  const v3 = pkg.preflight(missing, { audioRoot: audioDir, artworkRoot: audioDir });
  check('a missing audio file is an error',
    !v3.ok && v3.errors.some(e => /is not in the release directory/.test(e)),
    JSON.stringify(v3.errors));

  // The check must not depend on the measurement being taken: a
  // release whose audio is missing is broken either way.
  const v3b = pkg.preflight(missing, { audioRoot: audioDir, artworkRoot: audioDir, measure: false });
  check('a missing audio file is an error even without measuring',
    !v3b.ok && v3b.errors.some(e => /is not in the release directory/.test(e)),
    JSON.stringify(v3b.errors));

  // A missing barcode on a scheduled release.
  const noUpc = { ...release, upc: '' };
  const v4 = pkg.preflight(noUpc, { audioRoot: audioDir, artworkRoot: audioDir, measure: false });
  check('a scheduled release with no barcode is an error or a warning',
    v4.errors.some(e => /barcode/.test(e)) || v4.warnings.some(w => /barcode/.test(w)));

  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('\n[release-package.test] the payload');

{
  const release = {
    ...manifest.blankRelease({ id: 'p', title: 'Payload' }),
    artist: 'Kai Đurica',
    copyrightYear: 2026,
    upc: '036000291452',
    releaseDate: '2026-12-01',
    publishers: ['Blue Hour Songs'],
    label: { name: 'Two A.M. Infrastructure', catalogNumber: 'AMI-002' },
    genres: ['Jazz'],
    tracks: [{
      number: 1, title: 'Blue Hour', file: '01.mp3', durationSec: 187,
      isrc: 'USSKG2600001', iswc: 'T-034.524.680-1',
      credits: [{ name: 'Kai Đurica', role: 'Composer', share: 100 }],
    }],
  };
  const p = pkg.trackPayload(release, release.tracks[0]);
  check('the payload carries the ISRC', p.isrc === 'USSKG2600001');
  check('the payload carries the ISWC', p.iswc === 'T-034.524.680-1');
  check('the payload carries the UPC', p.upc === '036000291452');
  check('the payload carries the release title', p.releaseTitle === 'Payload');
  check('the payload carries a copyright line', /℗/.test(p.copyright), p.copyright);
  check('the payload carries the publishing', p.publishing === 'Blue Hour Songs');
  check('the payload carries the track number', p.trackNumber === 1);
}

console.log('\n[release-package.test] building the package');

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkgbuild-'));
  const audioDir = path.join(tmp, 'src');
  fs.mkdirSync(audioDir, { recursive: true });
  fs.copyFileSync(SAMPLE, path.join(audioDir, '01-blue-hour.mp3'));

  const release = {
    ...manifest.blankRelease({ id: 'p', title: 'Packaged' }),
    artist: 'Kai Đurica',
    status: 'scheduled',
    releaseDate: '2026-12-01',
    upc: '036000291452',
    artwork: 'cover.jpg',
    credits: [
      { name: 'Kai Đurica', role: 'Performer' },
      { name: 'Mara Lindqvist', role: 'Producer' },
      { name: 'Kai Đurica', role: 'Composer', share: 100 },
    ],
    tracks: [{
      number: 1, title: 'Blue Hour', file: '01-blue-hour.mp3', durationSec: 187,
      isrc: 'USSKG2600001', iswc: 'T-034.524.680-1',
      credits: [{ name: 'Kai Đurica', role: 'Composer', share: 100 }],
    }],
  };
  // A tiny JPEG so the artwork step has something real to copy.
  fs.writeFileSync(path.join(audioDir, 'cover.jpg'), Buffer.from(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));

  const out = path.join(tmp, 'out');
  const built = pkg.build(release, out, { audioRoot: audioDir });
  check('the audio is copied', built.written.some(f => /01 Blue Hour\.mp3$/.test(f)),
    JSON.stringify(built.written));
  check('the artwork is copied', built.written.some(f => /cover\.jpg$/.test(f)));
  check('the manifest is written', built.written.some(f => /release\.json$/.test(f)));
  check('a metadata sidecar is written per track',
    built.written.some(f => /01 Blue Hour\.metadata\.json$/.test(f)),
    JSON.stringify(built.written));
  check('a combined metadata file is written',
    built.written.some(f => /metadata\.json$/.test(f) && !/Blue Hour/.test(f)));

  // The tags actually landed in the audio.
  const tagged = path.join(out, '01 Blue Hour.mp3');
  const probe = require('node:child_process').execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format_tags', '-of', 'json', tagged,
  ], { encoding: 'utf8' });
  const tags = JSON.parse(probe).format && JSON.parse(probe).format.tags;
  check('the ISRC was written into the audio',
    tags && tags.TSRC === 'USSKG2600001', JSON.stringify(tags));
  check('the title was written into the audio',
    tags && tags.title === 'Blue Hour', JSON.stringify(tags));
  check('the copyright was written into the audio',
    tags && /℗/.test(tags.copyright || ''), JSON.stringify(tags));

  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n[release-package.test] ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAILED: ${f}`);
process.exit(failures.length ? 1 : 0);
