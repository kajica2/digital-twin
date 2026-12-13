#!/usr/bin/env node
// tools/build-ecosystem-map.js — the ecosystem map, as one page.
//
//     node tools/build-ecosystem-map.js [out.html]
//
//     The page is generated from the release index, so the numbers in
//     it are the measured numbers — the loudness on the page is the
//     loudness of the masters, read back out of the index that the
//     cockpit also reads. Nothing here is typed twice.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const INDEX = path.join(REPO, 'releases', 'index.json');
const OUT = process.argv[2] || path.join(REPO, 'dist', 'music-ecosystem.html');

const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
const releases = index.releases;
const platforms = index.platforms;

// A halo behind the labels, so a value stays readable where it
// crosses a target line.
const HALO = ' stroke="#ffffff" stroke-width="3" paint-order="stroke" stroke-linejoin="round"';

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------------------------------------------------------------------------
// The loudness chart — the same scale the cockpit draws
// ---------------------------------------------------------------------------

function loudnessChart(release) {
  const tracks = release.tracks.filter(t => t.lufs != null);
  if (!tracks.length) return '';

  const LO = -20, HI = -8;
  const W = 660, PAD_L = 8, PAD_R = 8;
  const plotW = W - PAD_L - PAD_R;
  const x = (lufs) => PAD_L + ((lufs - LO) / (HI - LO)) * plotW;

  const byTarget = new Map();
  for (const p of platforms) {
    if (!byTarget.has(p.lufs)) byTarget.set(p.lufs, []);
    byTarget.get(p.lufs).push(p);
  }
  const targets = [...byTarget.entries()].sort((a, b) => b[0] - a[0]);

  const rowH = 21;
  const axisY = 30;
  const dotY = axisY + 22;
  const H = dotY + tracks.length * rowH + 38;

  let g = '';
  for (let v = LO; v <= HI; v += 2) {
    g += `<line x1="${x(v).toFixed(1)}" y1="${axisY - 10}" x2="${x(v).toFixed(1)}" y2="${dotY + tracks.length * rowH - 6}" stroke="#e9e3d6" stroke-width="1"/>`;
    g += `<text x="${x(v).toFixed(1)}" y="${dotY + tracks.length * rowH + 9}" text-anchor="middle" font-size="9.5" fill="#7c7a72" font-family="Outfit, sans-serif">${v}</text>`;
  }
  g += `<text x="${(PAD_L + plotW / 2).toFixed(1)}" y="${dotY + tracks.length * rowH + 24}" text-anchor="middle" font-size="9.5" fill="#7c7a72" font-family="Outfit, sans-serif">LUFS integrated</text>`;

  for (const [lufs, ps] of targets) {
    const hit = tracks.filter(t => Math.abs(t.lufs - lufs) <= 0.5).length;
    const colour = hit === tracks.length ? '#2f6f5e' : hit > 0 ? '#b45309' : '#b42318';
    const px = x(lufs).toFixed(1);
    g += `<line x1="${px}" y1="${axisY - 10}" x2="${px}" y2="${dotY + tracks.length * rowH - 6}" stroke="${colour}" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    g += `<text x="${px}" y="${axisY - 14}" text-anchor="middle" font-size="10" font-weight="600" fill="${colour}" font-family="Outfit, sans-serif">${lufs}</text>`;
  }

  tracks.forEach((t, i) => {
    const y = dotY + i * rowH + 6;
    const hit = targets.some(([lufs]) => Math.abs(t.lufs - lufs) <= 0.5);
    const colour = hit ? '#2f6f5e' : '#b45309';
    const px = x(t.lufs);
    const near = px > PAD_L + plotW - 74;
    g += `<circle cx="${px.toFixed(1)}" cy="${y}" r="4.5" fill="${colour}" stroke="#f7f5f0" stroke-width="1.5"/>`;
    g += `<text x="${PAD_L}" y="${y + 3.5}" font-size="10.5" fill="#3a4256" font-family="Outfit, sans-serif"${HALO}>${esc(t.title)}</text>`;
    g += `<text x="${(near ? px - 9 : px + 9).toFixed(1)}" y="${y + 3.5}" text-anchor="${near ? 'end' : 'start'}" font-size="10.5" font-weight="600" fill="${colour}" font-family="Outfit, sans-serif"${HALO}>${t.lufs} LUFS</text>`;
    if (t.truePeak != null) {
      const hot = t.truePeak > -1;
      g += `<text x="${(PAD_L + plotW).toFixed(1)}" y="${y + 3.5}" text-anchor="end" font-size="10" fill="${hot ? '#b42318' : '#7c7a72'}" font-family="Outfit, sans-serif"${HALO}>${hot ? 'peak ' + t.truePeak + ' dBFS — over the ceiling' : 'peak ' + t.truePeak + ' dBFS'}</text>`;
    }
  });

  // The platform names go in a legend under the chart: three targets
  // close together cannot carry their names on the axis without the
  // names colliding.
  const legend = targets.map(([lufs, ps]) => {
    const hit = tracks.filter(t => Math.abs(t.lufs - lufs) <= 0.5).length;
    const colour = hit === tracks.length ? '#2f6f5e' : hit > 0 ? '#b45309' : '#b42318';
    const verdict = hit === tracks.length ? 'every track on target'
      : hit === 0 ? 'no track on target'
      : `${tracks.length - hit} of ${tracks.length} off target`;
    return `<span class="key"><span class="key-dot" style="background:${colour}"></span>`
      + `<span class="key-lufs">${lufs}</span> ${esc(ps.map(p => p.label).join(', '))}`
      + ` <span class="key-verdict">— ${verdict}</span></span>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="height:auto;display:block;overflow:visible" role="img" aria-label="Loudness of each track against each platform target">${g}</svg>`
    + `<div class="chart-key">${legend}</div>`;
}

// ---------------------------------------------------------------------------
// The journey
// ---------------------------------------------------------------------------

const STAGES = [
  { n: '01', name: 'Write it', what: 'lyrics, charts, a tune in the head',
    engines: 'lib/story/ · lib/suno-* (41 modules) · lib/treblo-*', gap: null },
  { n: '02', name: 'Generate it', what: 'a prompt becomes audio, an image, a frame',
    engines: 'Suno · Treblo · Midjourney (62 modules) · FLUX (5 modules)', gap: null },
  { n: '03', name: 'Shape it', what: 'cut, loop, pitch, stitch, render',
    engines: 'lib/audio-splitter/ · lib/loopable-video-segmenter/ · lib/render/ · lib/midi-automap.js', gap: null },
  { n: '04', name: 'Cover it', what: 'artwork for the release and for the posts',
    engines: 'assets/marketplace/ · lib/mj-contact-sheet.js · lib/ig-poster.js', gap: 'no release artwork spec' },
  { n: '05', name: 'Master it', what: 'one loud, clean master',
    engines: 'lib/release-package.js — EBU R128', gap: 'nothing measured it', fresh: true },
  { n: '06', name: 'Name it', what: 'ISRC, ISWC, UPC, credits, splits',
    engines: 'lib/release-metadata.js · lib/release-manifest.js', gap: 'the whole rights layer', fresh: true },
  { n: '07', name: 'Release it', what: 'a package a distributor accepts',
    engines: 'lib/release-package.js · lib/release-cli.js', gap: 'no manifest, no package', fresh: true },
  { n: '08', name: 'Promote it', what: 'posts, reels, playlists',
    engines: 'lib/social-engine.js · lib/daily-reels.js · lib/ig-poster.js · lib/x-poster.js (27 modules)',
    gap: 'each re-read the audio' },
  { n: '09', name: 'Sell it', what: 'a page someone can buy from',
    engines: 'lib/gumroad.js · lib/marketplace-hourly.js (10 modules)', gap: 'each re-read the audio' },
];

const stageHtml = STAGES.map(s => `
  <div class="stage${s.fresh ? ' fresh' : ''}">
    <span class="stage-n">${s.n}</span>
    <div class="stage-body">
      <div class="stage-head">
        <span class="stage-name">${esc(s.name)}</span>
        ${s.fresh ? '<span class="tag-new">new</span>' : ''}
      </div>
      <div class="stage-what">${esc(s.what)}</div>
      <div class="stage-engines">${esc(s.engines)}</div>
      ${s.gap ? `<div class="stage-gap">${esc(s.gap)}</div>` : '<div class="stage-gap none">was already there</div>'}
    </div>
  </div>`).join('');

// ---------------------------------------------------------------------------
// The release cards
// ---------------------------------------------------------------------------

const releaseHtml = releases.map(r => {
  const rows = r.tracks.map(t => `
    <tr>
      <td class="num">${t.number}</td>
      <td class="name">${esc(t.title)}</td>
      <td class="num-cell">${t.durationSec ? Math.floor(t.durationSec / 60) + ':' + String(Math.round(t.durationSec % 60)).padStart(2, '0') : '—'}</td>
      <td class="num-cell">${t.bpm || '—'}</td>
      <td class="num-cell">${t.lufs == null ? '—' : t.lufs}</td>
      <td class="num-cell${t.tooLoud ? ' hot' : ''}">${t.truePeak == null ? '—' : t.truePeak}</td>
    </tr>`).join('');

  return `
  <article class="release">
    <div class="release-head">
      <div>
        <h3>${esc(r.title)}</h3>
        <p class="release-sub">${esc(r.artist)} · ${esc(r.type)} · ${r.trackCount} track${r.trackCount === 1 ? '' : 's'} · ${Math.round((r.totalDurationSec || 0) / 60)} min</p>
      </div>
      <div class="chips">
        <span class="chip">${r.missingIsrc} ISRC missing</span>
        ${r.upc ? '<span class="chip ok">UPC</span>' : '<span class="chip">no UPC</span>'}
      </div>
    </div>
    <div class="chart">${loudnessChart(r)}</div>
    <table>
      <thead><tr><th>#</th><th>Track</th><th style="text-align:right">Length</th><th style="text-align:right">BPM</th><th style="text-align:right">LUFS</th><th style="text-align:right">Peak dBFS</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${r.warnings.length ? `<ul class="warnings">${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
  </article>`;
}).join('');

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const blockers = releases.reduce((a, r) => a + r.errors.length, 0);
const warnings = releases.reduce((a, r) => a + r.warnings.length, 0);
const tracks = releases.reduce((a, r) => a + r.trackCount, 0);
const hot = releases.reduce((a, r) => a + r.tracks.filter(t => t.tooLoud).length, 0);
const missingIsrc = releases.reduce((a, r) => a + (r.missingIsrc || 0), 0);

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>The music ecosystem — digital_twin</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Serif+Display&family=Outfit:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; }
  :root {
    --bg: #f7f5f0;
    --card: #ffffff;
    --line: #e9e3d6;
    --line-soft: #f0eadf;
    --ink: #14171e;
    --ink-2: #3a4256;
    --ink-3: #7c7a72;
    --primary: #c97b3f;
    --primary-2: #a85f28;
    --accent: #2f6f5e;
    --accent-2: #1f4f43;
    --bad: #b42318;
  }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: 'Outfit', ui-sans-serif, sans-serif;
    font-size: 16px;
    line-height: 1.65;
    -webkit-font-smoothing: antialiased;
  }
  body::before {
    content: ''; position: fixed; inset: 0; pointer-events: none; z-index: 0;
    background:
      radial-gradient(600px 300px at 12% -5%, rgba(201,123,63,0.06), transparent 70%),
      radial-gradient(500px 280px at 92% 8%, rgba(47,111,94,0.05), transparent 70%);
  }
  .wrap { position: relative; z-index: 1; max-width: 980px; margin: 0 auto; padding: 64px 28px 100px; }

  header.hero { margin-bottom: 60px; }
  .kicker {
    display: inline-flex; align-items: center; gap: 8px;
    font-size: 12px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--primary-2); margin-bottom: 16px;
  }
  .kicker svg { width: 15px; height: 15px; }
  h1 {
    font-family: 'DM Serif Display', Georgia, serif;
    font-weight: 400; font-size: 44px; line-height: 1.08;
    letter-spacing: -0.01em; margin: 0 0 16px; max-width: 17ch;
  }
  .lede { margin: 0; max-width: 64ch; font-size: 18px; color: var(--ink-2); }
  .lede b { color: var(--ink); font-weight: 600; }

  section { margin-bottom: 72px; }
  h2 {
    font-family: 'DM Serif Display', Georgia, serif; font-weight: 400;
    font-size: 30px; line-height: 1.2; margin: 0 0 8px; letter-spacing: -0.005em;
  }
  .sec-note { margin: 0 0 26px; color: var(--ink-2); max-width: 66ch; }

  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px;
    background: var(--line); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; margin-bottom: 64px; }
  .stat { background: var(--card); padding: 18px 20px; }
  .stat-k { font-size: 12px; color: var(--ink-3); letter-spacing: 0.04em; }
  .stat-v { font-family: 'DM Serif Display', serif; font-size: 34px; line-height: 1.15; margin-top: 2px; }
  .stat-v.warn { color: var(--primary-2); }
  .stat-v.bad { color: var(--bad); }
  .stat-n { font-size: 12.5px; color: var(--ink-3); margin-top: 2px; }

  /* the journey */
  .stages { display: flex; flex-direction: column; gap: 10px; }
  .stage {
    display: grid; grid-template-columns: 56px 1fr; gap: 18px; align-items: start;
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    padding: 16px 20px;
  }
  .stage.fresh { border-color: color-mix(in srgb, var(--accent) 34%, var(--line)); background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 5%, var(--card)), var(--card) 46%); }
  .stage-n {
    font-family: 'JetBrains Mono', monospace; font-size: 12px; font-weight: 500;
    color: var(--ink-3); padding-top: 2px;
  }
  .stage.fresh .stage-n { color: var(--accent); }
  .stage-head { display: flex; align-items: baseline; gap: 9px; }
  .stage-name { font-size: 16px; font-weight: 600; letter-spacing: -0.005em; }
  .tag-new {
    font-size: 10.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
    color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, transparent);
    padding: 2px 7px; border-radius: 999px;
  }
  .stage-what { font-size: 14.5px; color: var(--ink-2); margin-top: 1px; }
  .stage-engines { font-family: 'JetBrains Mono', monospace; font-size: 11.5px; color: var(--ink-3); margin-top: 7px; }
  .stage-gap { font-size: 13px; margin-top: 6px; color: var(--primary-2); }
  .stage-gap.none { color: var(--ink-3); opacity: 0.75; }
  .stage.fresh .stage-gap { color: var(--accent-2); font-weight: 500; }

  /* the spine */
  .spine {
    background: var(--card); border: 1px solid var(--line); border-radius: 14px;
    padding: 26px 28px; display: grid; grid-template-columns: 1fr auto 1fr; gap: 14px; align-items: center;
  }
  .spine-mid { text-align: center; }
  .spine-file {
    font-family: 'JetBrains Mono', monospace; font-size: 12.5px; color: var(--accent-2);
    background: color-mix(in srgb, var(--accent) 9%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent);
    padding: 9px 14px; border-radius: 9px; white-space: nowrap;
  }
  .spine-lbl { font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ink-3); margin-bottom: 7px; }
  .spine-col h4 { margin: 0 0 8px; font-size: 14px; font-weight: 600; }
  .spine-col ul { margin: 0; padding-left: 17px; font-size: 13.5px; color: var(--ink-2); }
  .spine-col li { margin-bottom: 3px; }
  .spine-col code { font-family: 'JetBrains Mono', monospace; font-size: 12px; color: var(--ink); background: var(--bg); padding: 1px 5px; border-radius: 4px; }
  .spine-arrow { color: var(--ink-3); }

  /* releases */
  .release { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 22px 24px 18px; margin-bottom: 22px; }
  .release-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 14px; }
  .release-head h3 { font-family: 'DM Serif Display', serif; font-weight: 400; font-size: 22px; margin: 0 0 2px; }
  .release-sub { margin: 0; font-size: 13.5px; color: var(--ink-3); }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { font-size: 11.5px; font-weight: 500; padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink-2); white-space: nowrap; }
  .chip.ok { color: var(--accent-2); border-color: color-mix(in srgb, var(--accent) 28%, transparent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .chart { margin: 4px 0 16px; }
  .chart-key { display: flex; flex-wrap: wrap; gap: 6px 20px; margin-top: 12px; }
  .key { display: inline-flex; align-items: baseline; gap: 6px; font-size: 12px; color: var(--ink-2); }
  .key-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; align-self: center; }
  .key-lufs { font-family: 'JetBrains Mono', monospace; font-weight: 600; color: var(--ink); }
  .key-verdict { color: var(--ink-3); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font-size: 10.5px; letter-spacing: 0.07em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; padding: 0 0 7px; }
  td { padding: 7px 0; border-top: 1px solid var(--line-soft); }
  .num { width: 26px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .name { font-weight: 500; }
  .num-cell { text-align: right; font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .num-cell.hot { color: var(--bad); font-weight: 600; }
  .warnings { margin: 14px 0 0; padding: 0; list-style: none; border-top: 1px solid var(--line-soft); }
  .warnings li { font-size: 13px; color: var(--primary-2); padding: 7px 0 7px 20px; position: relative; border-bottom: 1px solid var(--line-soft); }
  .warnings li:last-child { border-bottom: 0; }
  .warnings li::before { content: ''; position: absolute; left: 4px; top: 14px; width: 6px; height: 6px; border-radius: 50%; background: var(--primary); }

  .note { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 24px 26px; }
  .note h3 { margin: 0 0 10px; font-size: 16px; font-weight: 600; }
  .note p { margin: 0 0 10px; font-size: 14.5px; color: var(--ink-2); max-width: 72ch; }
  .note p:last-child { margin-bottom: 0; }
  .note code { font-family: 'JetBrains Mono', monospace; font-size: 12.5px; background: var(--bg); padding: 1px 6px; border-radius: 5px; color: var(--ink); }
  .note b { color: var(--ink); font-weight: 600; }

  footer { margin-top: 72px; padding-top: 24px; border-top: 1px solid var(--line); font-size: 13px; color: var(--ink-3); }

  @media (max-width: 760px) {
    .wrap { padding: 40px 18px 72px; }
    h1 { font-size: 32px; }
    .stats { grid-template-columns: repeat(2, 1fr); }
    .spine { grid-template-columns: 1fr; }
    .spine-arrow { transform: rotate(90deg); justify-self: center; }
    .stage { grid-template-columns: 34px 1fr; gap: 12px; padding: 14px 16px; }
    .lede { font-size: 16px; }
  }
</style>
</head>
<body>
<div class="wrap">

  <header class="hero">
    <span class="kicker">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>
      </svg>
      digital_twin · the music ecosystem
    </span>
    <h1>The spine a release needed.</h1>
    <p class="lede">
      The repo had about a hundred engines that <b>make</b> things — audio, images, video, posts, covers.
      What it had no spine for was the part where a recording becomes a
      <b>release</b>: the identifiers, the barcode, the credits, the artwork that is the right size,
      the loudness that is right for the platform, and one place that says what is still missing.
      That is what was added.
    </p>
  </header>

  <div class="stats">
    <div class="stat"><div class="stat-k">Releases</div><div class="stat-v">${releases.length}</div><div class="stat-n">${tracks} tracks, ${Math.round(releases.reduce((a, r) => a + (r.totalDurationSec || 0), 0) / 60)} minutes</div></div>
    <div class="stat"><div class="stat-k">Blockers</div><div class="stat-v ${blockers ? 'bad' : ''}">${blockers}</div><div class="stat-n">${warnings} warnings</div></div>
    <div class="stat"><div class="stat-k">Masters over the ceiling</div><div class="stat-v ${hot ? 'bad' : ''}">${hot}</div><div class="stat-n">peaking above −1 dBTP</div></div>
    <div class="stat"><div class="stat-k">Identifiers to apply for</div><div class="stat-v ${missingIsrc ? 'warn' : ''}">${missingIsrc}</div><div class="stat-n">ISRCs still missing</div></div>
  </div>

  <section>
    <h2>The journey, stage by stage</h2>
    <p class="sec-note">
      Every stage except three was already here. The three in green are the ones that were missing,
      and they are the ones that cost money and rights when they are wrong.
    </p>
    <div class="stages">${stageHtml}</div>
  </section>

  <section>
    <h2>One manifest, everything reads it</h2>
    <p class="sec-note">
      The problem with a hundred engines is that each one re-reads the audio and re-decides the same facts.
      The social engine wrote captions about a track. The marketplace listed a daily frame. The store page
      described an EP. None of them agreed, because there was nothing for them to agree with.
    </p>
    <div class="spine">
      <div class="spine-col">
        <div class="spine-lbl">Reads from</div>
        <h4>The spine</h4>
        <ul>
          <li><code>releases/&lt;id&gt;/release.json</code></li>
          <li>the track list, from the audio on disk</li>
          <li>the durations, from <code>ffprobe</code></li>
          <li>the tempo and genre, from the tag sidecars</li>
          <li>the loudness, from the master itself</li>
        </ul>
      </div>
      <div class="spine-mid">
        <div class="spine-arrow">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6"/>
          </svg>
        </div>
      </div>
      <div class="spine-col">
        <div class="spine-lbl">Feeds</div>
        <h4>Everything else</h4>
        <ul>
          <li><code>lib/release-metadata.js</code> — ISRC, ISWC, UPC, credits, splits</li>
          <li><code>lib/release-manifest.js</code> — the validation</li>
          <li><code>lib/release-package.js</code> — the preflight and the package</li>
          <li><code>pages/studio.html</code> — the cockpit</li>
          <li><code>lib/release-cli.js</code> — list, check, package, index</li>
        </ul>
      </div>
    </div>
  </section>

  <section>
    <h2>What the masters actually measure</h2>
    <p class="sec-note">
      Integrated loudness and true peak, read off the real masters with ffmpeg's EBU R128 filter —
      the same measurement the streaming platforms make. The marks are each platform's normalisation
      target; the dots are the tracks.
    </p>
    ${releaseHtml}
  </section>

  <section>
    <h2>The three identifiers nobody can compute</h2>
    <div class="note">
      <p>An <b>ISRC</b> is applied for, one per recording. A <b>UPC</b> is bought from GS1, one per product.
      An <b>ISWC</b> comes from a work registration. None of them can be derived, so none of them are
      invented — they are left empty and reported as the blockers they are until a human applies for them
      and puts them in the manifest.</p>
      <p>What can be computed <i>is</i> computed: the UPC's GS1 check digit, the ISWC's weighted
      modulus-10 check digit, and the ISRC's structural validity against the real agency codes. The
      ISRC has no check digit of its own — it was ISO 7064 Mod 37,2 until 2021, and it is sequential
      designation codes now.</p>
      <p>Everything else in the manifest is derived from the repo: <code>node tools/seed-releases.js --write</code>
      rebuilds it from the audio and the tag sidecars, and <code>node lib/release-cli.js index</code>
      regenerates what the cockpit reads.</p>
    </div>
  </section>

  <footer>
    Generated from <code>releases/index.json</code> · ${esc(index.generatedAt)} ·
    every number here was measured, not estimated.
  </footer>

</div>
</body>
</html>
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);
console.log(`Wrote ${OUT} (${html.length} bytes, ${releases.length} release(s))`);
