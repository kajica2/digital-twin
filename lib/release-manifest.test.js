// lib/release-manifest.test.js — the release spine.
//
//     The manifest is the one thing every other part of the ecosystem
//     reads, so the validation has to be right in both directions: it
//     must catch the mistakes a distributor would reject, and it must
//     not invent a problem with a release that is actually fine.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const manifest = require('./release-manifest');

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

/** A release that passes every check, so each test can break one thing. */
function goodRelease() {
  return {
    ...manifest.blankRelease({ id: 'night-rooms', title: 'Night Rooms' }),
    artist: 'Kai Đurica',
    status: 'scheduled',
    releaseDate: '2099-12-31',
    upc: '036000291452',
    artwork: 'cover.jpg',
    isrcPrefix: 'USSKG',
    publishers: ['Blue Hour Songs'],
    credits: [
      { name: 'Kai Đurica', role: 'Performer' },
      { name: 'Mara Lindqvist', role: 'Producer' },
    ],
    genres: ['Jazz'],
    tracks: [
      {
        number: 1,
        title: 'Third Floor, Late',
        file: 'tracks/01.mp3',
        durationSec: 214,
        isrc: 'USSKG2600001',
        iswc: 'T-034.524.680-1',
        credits: [
          { name: 'Kai Đurica', role: 'Composer', share: 100 },
          { name: 'Kai Đurica', role: 'Performer' },
          { name: 'Mara Lindqvist', role: 'Producer' },
        ],
      },
      {
        number: 2,
        title: 'Blue Hour',
        file: 'tracks/02.mp3',
        durationSec: 187,
        isrc: 'USSKG2600002',
        credits: [
          { name: 'Kai Đurica', role: 'Composer', share: 50 },
          { name: 'Nina Horvat', role: 'Composer', share: 50 },
          { name: 'Kai Đurica', role: 'Performer' },
        ],
      },
    ],
  };
}

console.log('\n[release-manifest.test] a release that is complete');

{
  const r = goodRelease();
  const v = manifest.validate(r);
  check('a complete release passes', v.ok, JSON.stringify(v.errors));
  check('with nothing to warn about', v.warnings.length === 0, JSON.stringify(v.warnings));
}

console.log('\n[release-manifest.test] the things a distributor rejects');

{
  const noIsrc = goodRelease();
  delete noIsrc.tracks[0].isrc;
  const v = manifest.validate(noIsrc);
  check('a track with no ISRC is an error',
    !v.ok && v.errors.some(e => /no ISRC/.test(e)), JSON.stringify(v.errors));

  const badIsrc = goodRelease();
  badIsrc.tracks[0].isrc = 'US-SKG-19-0000';
  const v2 = manifest.validate(badIsrc);
  check('a malformed ISRC is an error',
    !v2.ok && v2.errors.some(e => /invalid ISRC/.test(e)));

  const dupe = goodRelease();
  dupe.tracks[1].isrc = dupe.tracks[0].isrc;
  const v3 = manifest.validate(dupe);
  check('two tracks with one ISRC is an error',
    !v3.ok && v3.errors.some(e => /same ISRC/.test(e)));

  const wrongPrefix = goodRelease();
  wrongPrefix.tracks[0].isrc = 'FRSKA2600001';
  const v4 = manifest.validate(wrongPrefix);
  check('an ISRC outside the release prefix is an error',
    !v4.ok && v4.errors.some(e => /not under this release's prefix/.test(e)));

  const badSplit = goodRelease();
  badSplit.tracks[1].credits[0].share = 90;
  const v5 = manifest.validate(badSplit);
  check('a split that does not reach 100 is an error',
    !v5.ok && v5.errors.some(e => /shares add up to 140\.00%/.test(e)),
    JSON.stringify(v5.errors));

  const badBarcode = goodRelease();
  badBarcode.upc = '036000291453';
  const v6 = manifest.validate(badBarcode);
  check('a barcode with the wrong check digit is an error',
    !v6.ok && v6.errors.some(e => /barcode/.test(e)));

  const numbering = goodRelease();
  numbering.tracks[1].number = 3;
  const v7 = manifest.validate(numbering);
  check('track numbers that skip are an error',
    !v7.ok && v7.errors.some(e => /numbers must run/.test(e)));

  const noDate = goodRelease();
  delete noDate.releaseDate;
  const v8 = manifest.validate(noDate);
  check('a scheduled release with no date is an error',
    !v8.ok && v8.errors.some(e => /no release date/.test(e)));

  const future = goodRelease();
  future.status = 'released';
  const v9 = manifest.validate(future);
  check('a released release dated in the future is an error',
    !v9.ok && v9.errors.some(e => /dated in the future/.test(e)));

  const noTracks = goodRelease();
  noTracks.tracks = [];
  const v10 = manifest.validate(noTracks);
  check('a release with no tracks is an error',
    !v10.ok && v10.errors.some(e => /no tracks/.test(e)));

  const badType = goodRelease();
  badType.type = 'mixtape';
  const v11 = manifest.validate(badType);
  check('an unknown release type is an error',
    !v11.ok && v11.errors.some(e => /type is "mixtape"/.test(e)));
}

console.log('\n[release-manifest.test] the things a distributor asks about');

{
  const noArt = goodRelease();
  delete noArt.artwork;
  const v = manifest.validate(noArt);
  check('no artwork is a warning, not an error',
    v.ok && v.warnings.some(w => /no artwork/.test(w)), JSON.stringify(v.warnings));

  const noBarcode = goodRelease();
  delete noBarcode.upc;
  const v2 = manifest.validate(noBarcode);
  check('no barcode is a warning',
    v2.ok && v2.warnings.some(w => /no barcode/.test(w)));

  // The performer and the producer belong to the release, not to each
  // track — they are the same on every track of an EP.
  const noProducer = goodRelease();
  noProducer.credits = [{ name: 'Kai Đurica', role: 'Performer' }];
  const v3 = manifest.validate(noProducer);
  check('a release with no producer is a warning',
    v3.ok && v3.warnings.some(w => /no Producer/.test(w)),
    JSON.stringify(v3.warnings));

  const noComposer = goodRelease();
  noComposer.tracks[0].credits = noComposer.tracks[0].credits.filter(c => c.role !== 'Composer');
  noComposer.tracks[1].credits = noComposer.tracks[1].credits.filter(c => c.role !== 'Composer');
  const v4 = manifest.validate(noComposer);
  check('a release with no composer anywhere is an error',
    !v4.ok && v4.errors.some(e => /no composer/.test(e)),
    JSON.stringify(v4.errors));

  // One composer for the whole release covers every track.
  const releaseComposer = goodRelease();
  releaseComposer.credits.push({ name: 'Kai Đurica', role: 'Composer', share: 100 });
  releaseComposer.tracks[0].credits = releaseComposer.tracks[0].credits.filter(c => c.role !== 'Composer');
  releaseComposer.tracks[1].credits = releaseComposer.tracks[1].credits.filter(c => c.role !== 'Composer');
  const v5 = manifest.validate(releaseComposer);
  check('a composer credited on the release covers the tracks',
    v5.ok, JSON.stringify(v5.errors));
}

console.log('\n[release-manifest.test] deriving a release from the catalog');

{
  const catalog = [
    { id: 'jazz-solos/one.mp3', relPath: 'one.mp3', durationSec: 201, tags: { title: 'Blue Hour' } },
    { id: 'jazz-solos/two.mp3', relPath: 'two.mp3', durationSec: 178, tags: {} },
  ];
  const r = manifest.deriveFromCatalog(catalog, { id: 'jazz-1', title: 'Jazz One' });
  check('every catalog item becomes a track', r.tracks.length === 2);
  check('the tracks are numbered from one',
    r.tracks[0].number === 1 && r.tracks[1].number === 2);
  check('a tag title is used when there is one', r.tracks[0].title === 'Blue Hour');
  check('a filename is the fallback title', r.tracks[1].title === 'two',
    r.tracks[1].title);
  check('the duration comes across', r.tracks[0].durationSec === 201);
  check('the paperwork is left empty for a human',
    r.tracks[0].isrc === '' && r.tracks[0].credits.length === 0);
}

console.log('\n[release-manifest.test] reading and writing');

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-'));
  const dir = path.join(tmp, 'data', 'releases');
  fs.mkdirSync(dir, { recursive: true });

  const r = goodRelease();
  const file = path.join(dir, 'night-rooms', 'release.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(r, null, 2));

  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('a manifest survives a round trip through the disk',
    back.title === r.title && back.tracks.length === r.tracks.length);

  // The blank release.
  const blank = manifest.blankRelease({ id: 'x', title: 'X' });
  check('a blank release has no tracks', blank.tracks.length === 0);
  check('a blank release defaults to a draft ep',
    blank.status === 'draft' && blank.type === 'ep');

  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('\n[release-manifest.test] the summary line');

{
  const line = manifest.summarise(goodRelease());
  check('the summary names the release, the artist, the count and the date',
    /Night Rooms/.test(line) && /Kai Đurica/.test(line) && /2 tracks/.test(line) && /2099-12-31/.test(line),
    line);
}

console.log(`\n[release-manifest.test] ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAILED: ${f}`);
process.exit(failures.length ? 1 : 0);
