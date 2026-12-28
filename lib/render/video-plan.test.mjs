// lib/render/video-plan.test.mjs — the camera recorder's look and its MP4 plan.
//
// The page promises: 5 sliders (Contrast, Brightness, Posterize, Grain,
// Vignette) that act on the recorded stream, and stop → MP4 (H.264 + AAC)
// auto-download. This suite pins the math and runs the SAME plan through
// the system ffmpeg to measure what came out.
//
//   node lib/render/video-plan.test.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  SLIDERS,
  defaultLook,
  normalizeLook,
  clampSlider,
  cssFilter,
  posterizeTable,
  vignetteFactors,
  applyLookToRgba,
  videoExtensionForMime,
  cameraName,
  planMp4Encode,
} from './video-plan.mjs';

let passed = 0;
const failures = [];
function assert(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { passed += 1; process.stderr.write(`  ✓ ${label}\n`); }
  else {
    failures.push({ label, actual: a, expected: e });
    process.stderr.write(`  ✗ ${label}\n    expected: ${e}\n    got:      ${a}\n`);
  }
}
function assertTrue(label, cond, detail) {
  if (cond) { passed += 1; process.stderr.write(`  ✓ ${label}\n`); }
  else { failures.push({ label, actual: String(detail ?? 'false'), expected: 'true' }); process.stderr.write(`  ✗ ${label}${detail !== undefined ? `\n      ${detail}` : ''}\n`); }
}

// ---------------------------------------------------------------- the sliders

{
  assert('there are exactly 5 sliders', SLIDERS.length, 5);
  assert('the slider ids are contrast, brightness, posterize, grain, vignette',
    SLIDERS.map((s) => s.id), ['contrast', 'brightness', 'posterize', 'grain', 'vignette']);
  assert('the labels are the ones the user asked for',
    SLIDERS.map((s) => s.label), ['Contrast', 'Brightness', 'Posterize', 'Grain', 'Vignette']);
  for (const s of SLIDERS) {
    assertTrue(`${s.id}: default sits inside min..max`, s.value >= s.min && s.value <= s.max && s.step > 0,
      JSON.stringify({ min: s.min, max: s.max, value: s.value, step: s.step }));
  }
  const look = defaultLook();
  assert('the default look is the identity', look,
    { contrast: 1, brightness: 1, posterize: 0, grain: 0, vignette: 0 });
  assert('every identity slider is off/natural in the default look',
    lookup(look), 'ok');

  function lookup(l) {
    const css = cssFilter(l);
    return css.includes('contrast(1)') && css.includes('brightness(1)') && l.posterize === 0 && l.grain === 0 && l.vignette === 0
      ? 'ok' : `not identity: ${css}`;
  }
}

assert('a value over the slider max is clamped', clampSlider('contrast', 99), 2);
assert('a value under the slider min is clamped', clampSlider('grain', -5), 0);
assert('posterize is an integer level count', clampSlider('posterize', 6.7), 7);
assert('a NaN falls back to the default', clampSlider('contrast', 'loud'), 1);
assert('normalizeLook drops unknown keys and clamps', normalizeLook({ contrast: 5, bogus: 9 }),
  { contrast: 2, brightness: 1, posterize: 0, grain: 0, vignette: 0 });
assert('cssFilter spells contrast and brightness',
  cssFilter({ contrast: 1.25, brightness: 0.8 }), 'contrast(1.25) brightness(0.8)');

// ---------------------------------------------------------------- posterize

{
  assert('posterize 0/1 is off (null)', posterizeTable(1), null);
  assert('posterize 0 is off (null)', posterizeTable(0), null);
  const t4 = posterizeTable(4);
  assertTrue('posterize 4 returns a 256-entry table', t4 && t4.length === 256);
  const set4 = [...new Set([...t4])].sort((a, b) => a - b);
  assert('posterize 4 has exactly 4 levels', set4, [0, 85, 170, 255]);
  assert('posterize maps 0 → 0 and 255 → 255', [t4[0], t4[255]], [0, 255]);
  assertTrue('posterize is monotonic', t4.every((v, i) => i === 0 || v >= t4[i - 1]));
  const t2 = posterizeTable(2);
  assert('posterize 2 is a two-tone threshold', [...new Set([...t2])].sort((a, b) => a - b), [0, 255]);
}

// ---------------------------------------------------------------- vignette

{
  const f = vignetteFactors(3, 3, 100);
  assert('vignette 100: the centre is untouched', f[1 * 3 + 1], 1);
  assert('vignette 100: the corners are black', [f[0], f[2], f[6], f[8]], [0, 0, 0, 0]);
  assertTrue('vignette 100: an edge mid-point is between centre and corner',
    f[1] > 0 && f[1] < 1, f[1]);
  const f0 = vignetteFactors(4, 4, 0);
  assertTrue('vignette 0: every factor is 1', [...f0].every((v) => v === 1));
  const half = vignetteFactors(3, 3, 50);
  assertTrue('vignette 50: corners are half-dark', Math.abs(half[0] - 0.5) < 1e-6, half[0]);
}

// ---------------------------------------------------------------- the pixel pass

function whiteImage(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255; }
  return data;
}

{
  // identity look leaves the buffer alone
  const img = whiteImage(2, 2);
  const before = Uint8ClampedArray.from(img);
  applyLookToRgba(img, 2, 2, defaultLook());
  assert('the identity look does not touch the pixels', [...img], [...before]);

  // posterize 4 on a gradient → only the 4 levels survive
  const grad = new Uint8ClampedArray(256 * 4);
  for (let v = 0; v < 256; v++) { grad[v * 4] = v; grad[v * 4 + 1] = v; grad[v * 4 + 2] = v; grad[v * 4 + 3] = 255; }
  applyLookToRgba(grad, 256, 1, { posterize: 4 });
  const vals = new Set();
  for (let v = 0; v < 256; v++) vals.add(grad[v * 4]);
  assert('posterize 4 on a 0..255 gradient leaves only 4 values',
    [...vals].sort((a, b) => a - b), [0, 85, 170, 255]);

  // grain: deterministic per seed, different across seeds, bounded in amplitude
  const g1 = whiteImage(32, 32), g2 = whiteImage(32, 32), g3 = whiteImage(32, 32);
  const s1 = applyLookToRgba(g1, 32, 32, { grain: 50 }, { seed: 12345 });
  applyLookToRgba(g2, 32, 32, { grain: 50 }, { seed: 12345 });
  applyLookToRgba(g3, 32, 32, { grain: 50 }, { seed: 999 });
  assertTrue('grain is deterministic for a seed', [...g1].every((v, i) => v === g2[i]));
  assertTrue('grain differs across seeds', [...g1].some((v, i) => v !== g3[i]));
  let maxDelta = 0, changed = 0;
  for (let i = 0; i < g1.length; i += 4) {
    const d = Math.abs(g1[i] - 255);
    if (d) changed++;
    if (d > maxDelta) maxDelta = d;
  }
  assertTrue('grain 50 changes pixels', changed > 0, changed);
  assertTrue('grain 50 stays within ±24 code values', maxDelta <= 24, maxDelta);
  assertTrue('grain returns the advanced seed', typeof s1 === 'number' && s1 !== 12345);

  // vignette 100 on white: centre white, corner black
  const v = whiteImage(3, 3);
  applyLookToRgba(v, 3, 3, { vignette: 100 });
  assert('vignette 100 on white: centre stays 255', v[(1 * 3 + 1) * 4], 255);
  assert('vignette 100 on white: top-left corner is 0', v[0], 0);

  // the cached vignette option gives the same answer as computing it
  const a = whiteImage(5, 5), b = whiteImage(5, 5);
  applyLookToRgba(a, 5, 5, { vignette: 60 }, { seed: 7 });
  applyLookToRgba(b, 5, 5, { vignette: 60 }, { seed: 7, vignette: vignetteFactors(5, 5, 60) });
  assertTrue('a passed-in vignette table gives the same pixels', [...a].every((x, i) => x === b[i]));
}

// ---------------------------------------------------------------- mime, name, plan

assert('video/webm;codecs=vp8,opus → .webm', videoExtensionForMime('video/webm;codecs=vp8,opus'), '.webm');
assert('video/mp4 → .mp4', videoExtensionForMime('video/mp4'), '.mp4');
assert('audio/webm is not a video mime', videoExtensionForMime('audio/webm'), null);
assert('text/plain is refused', videoExtensionForMime('text/plain'), null);

{
  const d = new Date(2026, 11, 28, 9, 5, 7);
  assert('the download name is camera-YYYYMMDD-HHMMSS.mp4', cameraName(d), 'camera-20261228-090507.mp4');
}

{
  const plan = planMp4Encode();
  const args = plan.args;
  assert('the output defaults to camera.mp4', plan.outputName, 'camera.mp4');
  assert('the first flag is -y', args[0], '-y');
  assertTrue('the input comes from -i', args.includes('-i') && args.includes('camera.webm'));
  assertTrue('the video codec is libx264', args.includes('-c:v') && args[args.indexOf('-c:v') + 1] === 'libx264');
  assertTrue('the pixel format is yuv420p', args.includes('-pix_fmt') && args[args.indexOf('-pix_fmt') + 1] === 'yuv420p');
  assertTrue('the audio codec is aac at 320k', args.includes('-c:a') && args[args.indexOf('-c:a') + 1] === 'aac'
    && args[args.indexOf('-b:a') + 1] === '320k');
  assertTrue('audio is optional (-map 0:a:0?)', args.includes('-map') && args.includes('0:a:0?'));
  assertTrue('the muxer is forced to mp4', args.includes('-f') && args[args.indexOf('-f') + 1] === 'mp4');
  assertTrue('the output is the LAST argument', args[args.length - 1] === 'camera.mp4');
  assertTrue('the binary is NOT in the args', !/ffmpeg$/.test(args[0]));
}

// ---------------------------------------------------------------- real ffmpeg

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'video-plan-'));

function makeWebm(file, seconds = 2) {
  const res = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc=size=320x240:rate=15:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libvpx', '-b:v', '300k',
    '-c:a', 'libopus',
    '-shortest',
    '-f', 'webm',
    file,
  ], { encoding: 'utf8' });
  return res.status === 0 && fs.existsSync(file);
}

function probe(file) {
  const res = spawnSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_name,codec_type,bit_rate,pix_fmt,duration',
    '-show_entries', 'format=format_name,duration',
    '-of', 'json', file,
  ], { encoding: 'utf8' });
  try {
    const j = JSON.parse(res.stdout || '{}');
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video') || {};
    const a = streams.find((s) => s.codec_type === 'audio') || {};
    return {
      videoCodec: v.codec_name,
      videoPixFmt: v.pix_fmt,
      audioCodec: a.codec_name,
      audioBitRate: Number(a.bit_rate),
      duration: Number((j.format && j.format.duration) || v.duration || a.duration),
      format: String((j.format && j.format.format_name) || ''),
    };
  } catch {
    return {};
  }
}

{
  const webm = path.join(TMP, 'in.webm');
  const out = path.join(TMP, 'out.mp4');
  const ok = makeWebm(webm) && spawnSync('ffmpeg', planMp4Encode({ input: webm, output: out }).args, { encoding: 'utf8' }).status === 0;
  if (ok) {
    const p = probe(out);
    assert('WebM → mp4 video codec is h264', p.videoCodec, 'h264');
    assert('WebM → mp4 pixel format is yuv420p', p.videoPixFmt, 'yuv420p');
    assert('WebM → mp4 audio codec is aac', p.audioCodec, 'aac');
    assertTrue('WebM → mp4 audio has a real bitrate', p.audioBitRate > 64000, p.audioBitRate);
    assertTrue('WebM → mp4 duration matches the 2s source', Math.abs(p.duration - 2) < 0.3, p.duration);
    assertTrue('WebM → mp4 is an MP4 container', p.format.includes('mp4'), p.format);
  } else {
    failures.push({ label: 'fixtures: could not encode the WebM fixture', actual: 'missing', expected: 'ok' });
    process.stderr.write('  ✗ fixtures: could not encode the WebM fixture\n');
  }
}

fs.rmSync(TMP, { recursive: true, force: true });

process.stderr.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  failures.forEach((f) => process.stderr.write(`  - ${f.label}\n`));
  process.exit(1);
}
process.exit(0);
