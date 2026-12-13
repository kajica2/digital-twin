// lib/release-cli.js — the release spine, from the command line.
//
//     node lib/release-cli.js list
//     node lib/release-cli.js check <id>
//     node lib/release-cli.js package <id> [outDir]
//     node lib/release-cli.js index
//     node lib/release-cli.js new <id> --title "…"
//
//     The index is what the studio page reads. It is a generated file
//     so the page never has to run the validation itself in the
//     browser — the browser fetches facts, it does not compute them.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const manifest = require('./release-manifest');
const pkg = require('./release-package');
const meta = require('./release-metadata');

const INDEX_FILE = path.join(manifest.RELEASES_DIR, 'index.json');

/**
 * Every release, with everything the cockpit needs to show it.
 *
 * @returns {object[]}
 */
function collect() {
  const releases = manifest.all();
  const out = [];
  for (const entry of releases) {
    const r = entry.release;
    const pre = pkg.preflight(r, { measure: false });
    const measured = pkg.preflight(r, { measure: true });

    // The loudness, measured once per track, and which platforms the
    // master is off target for.
    const tracks = (r.tracks || []).map((t, i) => {
      const m = measured.measurements[i] || {};
      const lufs = m.lufs == null ? null : m.lufs;
      const off = lufs == null ? []
        : Object.entries(pkg.PLATFORMS)
          .filter(([, p]) => Math.abs(p.lufs - lufs) > pkg.LOUDNESS_TOLERANCE)
          .map(([, p]) => p.label);
      return {
        number: t.number,
        title: t.title,
        file: t.file,
        durationSec: t.durationSec,
        isrc: t.isrc || null,
        iswc: t.iswc || null,
        bpm: t.bpm || null,
        key: t.key || null,
        credits: t.credits || [],
        lufs,
        truePeak: m.truePeak == null ? null : m.truePeak,
        offTargetFor: off,
        tooLoud: m.truePeak != null && m.truePeak > -1,
      };
    });

    const totalDuration = tracks.reduce((a, t) => a + (t.durationSec || 0), 0);
    const missingIsrc = tracks.filter(t => !t.isrc).length;
    const missingIswc = tracks.filter(t => !t.iswc).length;

    out.push({
      id: entry.id,
      title: r.title,
      artist: r.artist,
      type: r.type,
      status: r.status,
      releaseDate: r.releaseDate || null,
      copyrightYear: r.copyrightYear || null,
      upc: r.upc || null,
      label: r.label || null,
      publishers: r.publishers || [],
      genres: r.genres || [],
      moods: r.moods || [],
      artwork: r.artwork || null,
      credits: r.credits || [],
      trackCount: tracks.length,
      totalDurationSec: totalDuration,
      missingIsrc,
      missingIswc,
      errors: pre.errors,
      warnings: [...pre.warnings, ...measured.warnings.filter(w => !pre.warnings.includes(w))],
      ok: pre.ok && measured.ok,
      tracks,
    });
  }
  out.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'released' ? 1 : -1;
    return (b.releaseDate || '').localeCompare(a.releaseDate || '');
  });
  return out;
}

/**
 * Write the index the studio page reads.
 *
 * @returns {{file: string, count: number}}
 */
function writeIndex() {
  const releases = collect();
  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  fs.writeFileSync(INDEX_FILE, JSON.stringify({
    generatedAt: new Date().toISOString(),
    platforms: Object.entries(pkg.PLATFORMS).map(([key, p]) => ({ key, ...p })),
    artworkSize: pkg.ARTWORK_SIZE,
    releases,
  }, null, 2) + '\n');
  return { file: INDEX_FILE, count: releases.length };
}

// ---------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------

function cmdList() {
  const releases = collect();
  if (!releases.length) {
    console.log('No releases yet. Create one with: node lib/release-cli.js new <id> --title "…"');
    return 0;
  }
  console.log('');
  for (const r of releases) {
    const mark = r.ok ? '✓' : '✗';
    console.log(`${mark} ${r.id.padEnd(20)} ${manifest.summarise(r)}`);
    if (r.errors.length) for (const e of r.errors) console.log(`    error: ${e}`);
    if (r.warnings.length) for (const w of r.warnings) console.log(`    warn:  ${w}`);
  }
  console.log('');
  return 0;
}

function cmdCheck(id) {
  const release = manifest.read(id);
  if (!release) {
    console.error(`No release called "${id}".`);
    return 1;
  }
  const pre = pkg.preflight(release);
  console.log('');
  console.log(`  ${manifest.summarise(release)}`);
  console.log('');
  for (const t of pre.measurements) {
    const lufs = t.lufs == null ? 'unmeasured' : `${t.lufs} LUFS`;
    const peak = t.truePeak == null ? '' : `, peak ${t.truePeak} dBFS`;
    console.log(`  ${String(t.number).padStart(2)}. ${t.track} — ${lufs}${peak}`);
  }
  console.log('');
  if (pre.errors.length) {
    console.log('  Blockers');
    for (const e of pre.errors) console.log(`    ✗ ${e}`);
  }
  if (pre.warnings.length) {
    console.log('  Warnings');
    for (const w of pre.warnings) console.log(`    ! ${w}`);
  }
  if (!pre.errors.length && !pre.warnings.length) console.log('  Clear.');
  console.log('');
  return pre.ok ? 0 : 1;
}

function cmdPackage(id, outDir) {
  const release = manifest.read(id);
  if (!release) {
    console.error(`No release called "${id}".`);
    return 1;
  }
  const dir = outDir || path.join(manifest.REPO, 'dist', 'releases', id);
  const built = pkg.build(release, dir);
  console.log('');
  console.log(`  Packaged "${release.title}" into ${built.packageDir}`);
  for (const f of built.written) console.log(`    · ${path.relative(manifest.REPO, f)}`);
  for (const s of built.skipped) console.log(`    ! ${s}`);
  console.log('');
  return 0;
}

function cmdIndex() {
  const res = writeIndex();
  console.log(`  Wrote ${path.relative(manifest.REPO, res.file)} (${res.count} release${res.count === 1 ? '' : 's'})`);
  return 0;
}

function cmdNew(id, opts) {
  if (!id) {
    console.error('A new release needs an id.');
    return 1;
  }
  const existing = manifest.read(id);
  if (existing && !opts.force) {
    console.error(`"${id}" already exists. Use --force to overwrite it.`);
    return 1;
  }
  const release = manifest.blankRelease({ id, title: opts.title || id });
  release.artist = opts.artist || '';
  if (opts.from) {
    const items = fs.readdirSync(opts.from)
      .filter(f => /\.(mp3|wav|flac|m4a)$/i.test(f))
      .sort();
    release.tracks = items.map((f, i) => ({
      number: i + 1,
      title: f.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
      file: f,
      credits: [],
    }));
  }
  const file = manifest.write(release);
  console.log(`  Wrote ${path.relative(manifest.REPO, file)}`);
  console.log('  Next: fill in the artist, the ISRCs, the barcode and the credits.');
  return 0;
}

// ---------------------------------------------------------------------------

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'list': return cmdList();
    case 'check': return cmdCheck(rest[0]);
    case 'package': return cmdPackage(rest[0], rest[1]);
    case 'index': return cmdIndex();
    case 'new': {
      const opts = {};
      const args = [...rest.slice(1)];
      const id = rest[0];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--title') opts.title = args[++i];
        else if (args[i] === '--artist') opts.artist = args[++i];
        else if (args[i] === '--from') opts.from = args[++i];
        else if (args[i] === '--force') opts.force = true;
      }
      return cmdNew(id, opts);
    }
    default:
      console.log('');
      console.log('  release-cli — the release spine');
      console.log('');
      console.log('    list                 every release, and what is wrong with it');
      console.log('    check <id>           the preflight for one release');
      console.log('    package <id> [dir]   build the distribution package');
      console.log('    index                write releases/index.json for the studio page');
      console.log('    new <id> [--title …] [--artist …] [--from dir] [--force]');
      console.log('');
      return 0;
  }
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { collect, writeIndex, INDEX_FILE };
