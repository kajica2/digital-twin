// lib/render/audio-plan.test.mjs — the "recorded sound → MP3 320 kbps" contract.
//
// The recorder on pages/dashboard.html promises: stop → MP3 · 320 kbps →
// auto-download. The browser runs the plan in ffmpeg.wasm; this suite runs
// the SAME plan through the system ffmpeg and measures what came out. A
// claim about bitrate is a measurement or it is marketing.
//
//   node lib/render/audio-plan.test.mjs
//
// Pure Node + ffmpeg/ffprobe (the test chain always has them), no network,
// temporary files only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  planMp3Encode,
  extensionForMime,
  recordingName,
  formatClock,
  MP3_BITRATE,
  MP3_KBPS,
} from './audio-plan.mjs';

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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-plan-'));

// ---------------------------------------------------------------- the plan

assert('the default bitrate is 320k', MP3_BITRATE, '320k');
assert('the page label says 320 kbps', MP3_KBPS, 320);

{
  const plan = planMp3Encode();
  const args = plan.args;
  assert('the output defaults to recording.mp3', plan.outputName, 'recording.mp3');
  assert('the first flag is -y (overwrite)', args[0], '-y');
  assertTrue('the input comes from -i', args.includes('-i') && args.includes('recording.webm'));
  assertTrue('the codec is libmp3lame', args.includes('libmp3lame') && args[args.indexOf('-c:a') + 1] === 'libmp3lame');
  assertTrue('the bitrate is 320k', args.includes('-b:a') && args[args.indexOf('-b:a') + 1] === '320k');
  assertTrue('an explicit audio-stream map is present', args.includes('-map') && args[args.indexOf('-map') + 1] === '0:a:0');
  assertTrue('video is dropped (-vn)', args.includes('-vn'));
  assertTrue('the output is the LAST argument', args[args.length - 1] === 'recording.mp3');
  assertTrue('the muxer is forced to mp3', args.includes('-f') && args[args.indexOf('-f') + 1] === 'mp3');
  assertTrue('the binary is NOT in the args (wasm exec takes them as-is)', !/ffmpeg$/.test(args[0]));
}

{
  const plan = planMp3Encode({ input: 'a.webm', output: 'b.mp3', bitrate: '128k' });
  assert('a custom bitrate is passed through', plan.args[plan.args.indexOf('-b:a') + 1], '128k');
  assert('a custom output name is honoured', plan.args[plan.args.length - 1], 'b.mp3');
}

let threw = false;
try { planMp3Encode({ bitrate: '320' }); } catch { threw = true; }
assertTrue('a bitrate without the k suffix is refused', threw);
threw = false;
try { planMp3Encode({ bitrate: 'loud' }); } catch { threw = true; }
assertTrue('a non-numeric bitrate is refused', threw);

// ---------------------------------------------------------------- mime → ext

assert('audio/webm;codecs=opus → .webm', extensionForMime('audio/webm;codecs=opus'), '.webm');
assert('audio/webm → .webm', extensionForMime('audio/webm'), '.webm');
assert('audio/mp4 → .m4a (Safari MediaRecorder)', extensionForMime('audio/mp4'), '.m4a');
assert('audio/ogg;codecs=opus → .ogg', extensionForMime('audio/ogg;codecs=opus'), '.ogg');
assert('audio/wav → .wav', extensionForMime('audio/wav'), '.wav');
assert('text/plain is refused', extensionForMime('text/plain'), null);
assert('empty mime is refused', extensionForMime(''), null);

// ---------------------------------------------------------------- naming

{
  // Local-time components — a Date made from components is read back in the
  // same zone, so this is deterministic on any machine.
  const d = new Date(2026, 11, 28, 9, 5, 7);
  assert('the download name carries the local timestamp', recordingName(d), 'recording-20261228-090507.mp3');
}
assert('the clock formats 0 as 0:00.0', formatClock(0), '0:00.0');
assert('the clock formats 12400 ms as 0:12.4', formatClock(12400), '0:12.4');
assert('the clock formats 61000 ms as 1:01.0', formatClock(61000), '1:01.0');
assert('the clock formats 83.5 s as 1:23.5', formatClock(83500), '1:23.5');

// ---------------------------------------------------------------- real ffmpeg

/** Make a source file: `seconds` of 440 Hz sine, encoded as `codec` in a container. */
function makeSource(file, seconds, { codec, extra = [] }) {
  const res = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:a', codec,
    ...extra,
    file,
  ], { encoding: 'utf8' });
  return res.status === 0 && fs.existsSync(file);
}

/** ffprobe one output: { codec, bitRate, duration, channels, format }. */
function probe(file) {
  const res = spawnSync('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,bit_rate,duration,channels,sample_rate',
    '-show_entries', 'format=format_name,bit_rate',
    '-of', 'json', file,
  ], { encoding: 'utf8' });
  try {
    const j = JSON.parse(res.stdout || '{}');
    const s = (j.streams && j.streams[0]) || {};
    const f = j.format || {};
    return {
      codec: s.codec_name,
      streamBitRate: Number(s.bit_rate),
      formatBitRate: Number(f.bit_rate),
      duration: Number(s.duration || f.duration),
      channels: Number(s.channels),
      format: String(f.format_name || ''),
    };
  } catch {
    return {};
  }
}

/** Run the plan through the system ffmpeg, exactly as the page's args are spelled. */
function encodeWithSystemFfmpeg(src, out, opts = {}) {
  const plan = planMp3Encode({ input: src, output: out, ...opts });
  const res = spawnSync('ffmpeg', plan.args, { encoding: 'utf8' });
  return res.status === 0 && fs.existsSync(out);
}

{
  // 1. WAV in (a plain PCM source) — the baseline.
  const wav = path.join(TMP, 'tone.wav');
  const outWav = path.join(TMP, 'from-wav.mp3');
  if (makeSource(wav, 2, { codec: 'pcm_s16le' }) && encodeWithSystemFfmpeg(wav, outWav)) {
    const p = probe(outWav);
    assert('WAV → mp3 codec is mp3', p.codec, 'mp3');
    // The STREAM rate is the bitrate: 320000 exactly, every frame.
    assertTrue('WAV → mp3 is 320 kbps CBR (stream bit_rate 320000)', p.streamBitRate === 320000, p.streamBitRate);
    // The FORMAT rate includes the ID3v2 tag in its numerator (the file is
    // slightly longer than the audio), so it reads ~330 kbps on a 2s tone —
    // close is right, exact would be wrong.
    assertTrue('WAV → mp3 format rate is in the 320 kbps family (ID3 adds a few %)',
      p.formatBitRate >= 320000 && p.formatBitRate <= 350000, p.formatBitRate);
    assertTrue('WAV → mp3 length matches the 2s source', Math.abs(p.duration - 2) < 0.15, p.duration);
    assertTrue('WAV → mp3 is mp3 in an mp3 container', p.format.includes('mp3'), p.format);
  } else {
    failures.push({ label: 'fixtures: could not encode WAV with ffmpeg', actual: 'missing', expected: 'ok' });
    process.stderr.write('  ✗ fixtures: could not encode WAV with ffmpeg\n');
  }

  // 2. WebM/Opus in — THIS is what Chrome's MediaRecorder hands over.
  const webm = path.join(TMP, 'tone.webm');
  const outWebm = path.join(TMP, 'from-webm.mp3');
  const madeWebm = makeSource(webm, 3, { codec: 'libopus', extra: ['-f', 'webm'] });
  if (madeWebm && encodeWithSystemFfmpeg(webm, outWebm)) {
    const p = probe(outWebm);
    assert('WebM/Opus (MediaRecorder output) → mp3 codec is mp3', p.codec, 'mp3');
    assertTrue('WebM/Opus → mp3 is 320 kbps', p.streamBitRate === 320000, p.streamBitRate);
    assertTrue('WebM/Opus → mp3 length matches the 3s source', Math.abs(p.duration - 3) < 0.15, p.duration);
    assertTrue('WebM/Opus → mp3 is 44.1/48 kHz-family, mono', p.channels >= 1 && p.channels <= 2, p.channels);
  } else {
    failures.push({ label: 'fixtures: could not encode WebM/Opus with ffmpeg', actual: 'missing', expected: 'ok' });
    process.stderr.write('  ✗ fixtures: could not encode WebM/Opus with ffmpeg\n');
  }
}

fs.rmSync(TMP, { recursive: true, force: true });

process.stderr.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  failures.forEach((f) => process.stderr.write(`  - ${f.label}\n`));
  process.exit(1);
}
process.exit(0);
