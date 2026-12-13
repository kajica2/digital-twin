// lib/release-metadata.test.js — the identifiers and the paperwork.
//
//     The vectors here come from published examples wherever one
//     exists: the UPC and EAN codes are the canonical ones from
//     Wikipedia's own articles on barcodes, and the ISRC cases are
//     built from the structure the IFPI handbook describes.
//
//     Where no published example could be verified — the ISWC check
//     digit — the test asserts the PROPERTIES of the rule rather than
//     a vector. A test that claims a vector nobody can check is worse
//     than no test.

'use strict';

const m = require('./release-metadata');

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

console.log('\n[release-metadata.test] the ISRC');

{
  // The structure the handbook describes: two letters, three
  // alphanumerics, then seven digits.
  const ok = m.validateIsrc('US-SKG-19-12345');
  check('a well-formed ISRC is valid', ok.valid, ok.reason);
  check('the compact form drops the separators', ok.compact === 'USSKG1912345', ok.compact);

  const bare = m.validateIsrc('usskg1912345');
  check('a lower-case ISRC with no separators is still valid', bare.valid, bare.reason);

  const short = m.validateIsrc('US-SKG-19-1234');
  check('a short code is rejected', !short.valid && /12 characters/.test(short.reason), short.reason);

  const letters = m.validateIsrc('US-SKG-1A-12345');
  check('a letter in the year is rejected', !letters.valid, letters.reason);

  // The degenerate codes, which the IFPI bulletin calls out by name.
  check('GB-000-00-00000 is rejected as unassigned',
    !m.validateIsrc('GB-000-00-00000').valid);
  check('GB-111-11-11111 is rejected as unassigned',
    !m.validateIsrc('GB-111-11-11111').valid);
  check('00-000-00-00000 is rejected',
    !m.validateIsrc('00-000-00-00000').valid);

  // The agency code.
  check('US is a valid agency code', m.isValidAgencyCode('US'));
  check('FR is a valid agency code', m.isValidAgencyCode('FR'));
  check('a code ICU resolves to nothing is invalid', !m.isValidAgencyCode('QQ'));
  check('CS — Serbia and Montenegro, withdrawn — is invalid', !m.isValidAgencyCode('CS'));
  check('YU — former Yugoslavia — is still issued by IFPI', m.isValidAgencyCode('YU'));
  check('ZZ — the international agency — is valid', m.isValidAgencyCode('ZZ'));
  check('QM — an RIAA overflow code — is valid', m.isValidAgencyCode('QM'));

  // The formatter.
  check('the format is the one written on a release',
    m.formatIsrc('USSKG1912345') === 'ISRC US-SKG-19-12345',
    m.formatIsrc('USSKG1912345'));
}

console.log('\n[release-metadata.test] assigning ISRCs');

{
  const first = m.assignIsrc({ prefix: 'USSKG', year: 2026, counter: 1 });
  check('the first designation is 00001',
    first.isrc === 'USSKG2600001', first.isrc);
  check('the counter moves on', first.nextCounter === 2);

  const tenth = m.assignIsrc({ prefix: 'US-SKG', year: 2026, counter: 10 });
  check('hyphens in the prefix are tolerated',
    tenth.isrc === 'USSKG2600010', tenth.isrc);

  const nextYear = m.assignIsrc({ prefix: 'USSKG', year: 2027, counter: 1 });
  check('the year of reference is the year of assignment',
    nextYear.isrc === 'USSKG2700001', nextYear.isrc);

  let threw = false;
  try { m.assignIsrc({ prefix: 'USSK', year: 2026, counter: 1 }); } catch (e) { threw = true; }
  check('a four-character prefix is refused', threw);

  threw = false;
  try { m.assignIsrc({ prefix: 'USSKG', year: 2026, counter: 100000 }); } catch (e) { threw = true; }
  check('a counter past 99999 is refused', threw);

  // What comes out has to be valid, or the whole thing is decorative.
  check('an assigned ISRC validates',
    m.validateIsrc(m.assignIsrc({ prefix: 'GBABC', year: 2026, counter: 42 }).isrc).valid);
}

console.log('\n[release-metadata.test] the barcode');

{
  // Published examples: Wikipedia's UPC article gives 036000291452 and
  // its EAN article gives 5901234123457.
  check('the published UPC-A validates', m.validateGtin('036000291452').valid,
    m.validateGtin('036000291452').reason);
  check('the published EAN-13 validates', m.validateGtin('5901234123457').valid,
    m.validateGtin('5901234123457').reason);

  check('a wrong check digit is caught',
    !m.validateGtin('036000291453').valid);
  check('the check digit is derived from the body',
    m.gtinCheckDigit('03600029145') === 2,
    String(m.gtinCheckDigit('03600029145')));
  check('the EAN check digit is derived from the body',
    m.gtinCheckDigit('590123412345') === 7,
    String(m.gtinCheckDigit('590123412345')));

  check('a UPC is built from its body',
    m.assignUpc('03600029145') === '036000291452');
  check('an EAN is built from its body',
    m.assignEan('590123412345') === '5901234123457');

  let threw = false;
  try { m.assignUpc('0360002914'); } catch (e) { threw = true; }
  check('a ten-digit UPC body is refused', threw);
}

console.log('\n[release-metadata.test] the ISWC');

{
  // The published example. ISO 15707:2022 and CISAC both give
  // T-034.524.680-1, and Wikipedia works the check digit through:
  // S = 1 + (0 + 6 + 12 + 20 + 10 + 24 + 42 + 64 + 0) = 179,
  // C = (10 - 179 mod 10) mod 10 = 1.
  const ok = m.validateIswc('T-034.524.680-1');
  check('the published ISWC validates', ok.valid, ok.reason);
  check('the check digit is derived from the weighted sum',
    m.iswcCheckDigit('034524680') === 1,
    String(m.iswcCheckDigit('034524680')));

  const compact = m.validateIswc('T0345246801');
  check('a compact ISWC validates too', compact.valid, compact.reason);

  check('the wrong check digit is caught',
    !m.validateIswc('T-034.524.680-2').valid);
  check('a code one character short is rejected',
    !m.validateIswc('T-034524680').valid);
  check('a code one character long is rejected',
    !m.validateIswc('T-03452468012').valid);
  check('a prefix that is not T is rejected',
    !m.validateIswc('X-034.524.680-1').valid);
  check('the format is the one on a registration',
    m.formatIswc('T0345246801') === 'T-034.524.680-1',
    m.formatIswc('T0345246801'));
}

console.log('\n[release-metadata.test] the credits');

{
  const good = [
    { name: 'Kai Đurica', role: 'Composer', share: 60 },
    { name: 'Nina Horvat', role: 'Composer', share: 40 },
    { name: 'Kai Đurica', role: 'Performer' },
    { name: 'Mara Lindqvist', role: 'Producer' },
  ];
  const ok = m.validateSplits(good);
  check('a complete set of credits passes', ok.ok,
    JSON.stringify(ok.problems));

  const short = m.validateSplits([
    { name: 'Kai Đurica', role: 'Composer', share: 90 },
    { name: 'Nina Horvat', role: 'Composer', share: 5 },
  ]);
  check('shares that do not reach 100 are an error',
    !short.ok && short.problems.some(p => /95\.00%/.test(p.message)),
    JSON.stringify(short.problems));

  const over = m.validateSplits([
    { name: 'A', role: 'Composer', share: 60 },
    { name: 'B', role: 'Composer', share: 60 },
  ]);
  check('shares that pass 100 are an error', !over.ok);

  const noComposer = m.validateSplits([{ name: 'Kai Đurica', role: 'Performer', share: 100 }]);
  check('a release with no composer is an error',
    !noComposer.ok && noComposer.problems.some(p => /no composer/.test(p.message)));

  const empty = m.validateSplits([]);
  check('no credits at all is an error', !empty.ok);

  const noShares = m.validateSplits([
    { name: 'Kai Đurica', role: 'Composer' },
    { name: 'Kai Đurica', role: 'Performer' },
  ]);
  check('credits with no shares is a warning, not an error',
    noShares.ok && noShares.problems.some(p => p.level === 'warning' && /no shares/.test(p.message)));

  const thirds = m.validateSplits([
    { name: 'A', role: 'Composer', share: 33.33 },
    { name: 'B', role: 'Composer', share: 33.33 },
    { name: 'C', role: 'Composer', share: 33.34 },
  ]);
  check('thirds that add to 99.99 are accepted — floating point is not a split dispute',
    thirds.ok, JSON.stringify(thirds.problems));
}

console.log('\n[release-metadata.test] the copyright lines');

{
  const lines = m.copyrightLines({
    copyrightYear: 2026,
    label: 'Two A.M. Infrastructure',
    artist: 'Kai Đurica',
    publishers: ['Blue Hour Songs'],
  });
  check('the sound recording is a separate copyright',
    lines.soundRecording === '℗ 2026 Two A.M. Infrastructure', lines.soundRecording);
  check('the composition names the publisher',
    lines.composition === '© 2026 Blue Hour Songs', lines.composition);

  const oneHolder = m.copyrightLines({ copyrightYear: 2026, artist: 'Kai Đurica' });
  check('with one holder both lines agree',
    oneHolder.soundRecording === '℗ 2026 Kai Đurica' &&
    oneHolder.composition === '© 2026 Kai Đurica');
}

console.log('\n[release-metadata.test] the metadata blocks');

{
  const release = {
    title: 'Night Rooms',
    artist: 'Kai Đurica',
    releaseDate: '2026-11-24',
    publishers: ['Blue Hour Songs'],
    genres: ['Jazz', 'Ambient'],
  };
  const track = {
    number: 1, title: 'Third Floor, Late',
    isrc: 'USSKG2600001', explicit: false, bpm: 84, key: 'Dmin',
    genres: ['Jazz'], moods: ['Nocturnal'],
  };
  const frames = m.id3Frames(release, track);
  check('the title frame carries the title', frames.TIT2 === 'Third Floor, Late');
  check('the album frame carries the release', frames.TALB === 'Night Rooms');
  check('the track-number frame carries the number', frames.TRCK === '1');
  check('the ISRC frame is present', frames.TSRC === 'USSKG2600001');
  check('the copyright frame is the sound recording',
    frames.TCOP === '℗ 2026 Kai Đurica', frames.TCOP);
  check('the publisher frame is present', frames.TPUB === 'Blue Hour Songs');
  check('the date frame is the release date', frames.TDRC === '2026-11-24');
  check('the bpm frame is present', frames.TBPM === '84');
  check('the key frame is present', frames.TKEY === 'Dmin');

  const tags = m.genreTags(release, track);
  check('the genre and mood tags merge', tags.includes('Jazz') && tags.includes('Nocturnal'),
    JSON.stringify(tags));
}

console.log(`\n[release-metadata.test] ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAILED: ${f}`);
process.exit(failures.length ? 1 : 0);
