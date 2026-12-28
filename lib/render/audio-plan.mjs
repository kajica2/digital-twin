// lib/render/audio-plan.mjs — the audio encode plan: recorded sound → MP3 320 kbps.
//
// One source of truth, imported by BOTH sets, exactly like lib/render/plan.mjs:
//   - the local set  (browser, ffmpeg.wasm)  → pages/assets/ffmpeg-client.mjs
//   - the tests      (node, system ffmpeg)   → lib/render/audio-plan.test.mjs
//
// Rules for this file:
//   * ESM only, no Node built-ins, no DOM. Must run in a browser unchanged.
//   * No side effects, no globals. Pure functions, deterministic output.
//   * The returned `args` array is valid for both `ffmpeg.exec([...])` (wasm)
//     and the `ffmpeg` CLI (after the binary name), so both encode identically.
//
// WHY 320 kbps
//
//   The recorder's contract is "MP3 320 kbps, auto-download on stop". 320 is
//   the top of the MP3 range and is a CBR constant — every frame carries the
//   same bitrate, so any player, and ffprobe, reports 320000 and the claim on
//   the page is a measurement.
//
// WHY THE ARGS ARE EXPLICIT
//
//   `-map 0:a:0` is load-bearing: a container that also carries a cover picture
//   (mjpeg) would otherwise hand ffmpeg the wrong stream first — the same bite
//   the audio-splitter already recorded. And `-vn` keeps the output pure audio.

export const MP3_BITRATE = '320k';
export const MP3_KBPS = 320;

/**
 * Map a recorded MIME type (MediaRecorder's `mimeType`) to the file extension
 * ffmpeg needs to pick its demuxer. Parameters (`;codecs=opus`) are ignored.
 *
 * @param {string} mime
 * @returns {string|null} e.g. '.webm', or null when the type is not audio we know
 */
export function extensionForMime(mime) {
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'audio/webm':
    case 'video/webm':
      return '.webm';
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/m4a':
      return '.m4a';
    case 'audio/ogg':
    case 'audio/vorbis':
      return '.ogg';
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return '.wav';
    case 'audio/mpeg':
    case 'audio/mp3':
      return '.mp3';
    default:
      return null;
  }
}

/**
 * The ffmpeg argument list for one recorded audio file → MP3 at `bitrate`.
 *
 * The binary is NOT included: `ffmpeg.exec(args)` takes them as-is and the
 * CLI run is `ffmpeg ...args`.
 *
 * @param {{input?: string, output?: string, bitrate?: string}} [opts]
 * @returns {{args: string[], outputName: string, bitrate: string}}
 */
export function planMp3Encode({
  input = 'recording.webm',
  output = 'recording.mp3',
  bitrate = MP3_BITRATE,
} = {}) {
  if (!/^\d{2,3}k$/.test(String(bitrate))) {
    throw new Error(`planMp3Encode: bitrate must look like "320k" (got ${JSON.stringify(bitrate)})`);
  }
  return {
    args: [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-i', input,
      '-vn',                 // no video, whatever the container carries
      '-map', '0:a:0',       // the FIRST audio stream — never an embedded cover
      '-c:a', 'libmp3lame',
      '-b:a', bitrate,
      '-id3v2_version', '3',
      '-f', 'mp3',
      output,
    ],
    outputName: output,
    bitrate,
  };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * The download name for a recording made at `when`: `recording-YYYYMMDD-HHMMSS.mp3`
 * (local time — the person reading the filename is the one who pressed Record).
 *
 * @param {Date} [when]
 * @returns {string}
 */
export function recordingName(when = new Date()) {
  const d = when instanceof Date ? when : new Date(when);
  const stamp =
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `recording-${stamp}.mp3`;
}

/** `m:ss.d` — the recorder's running clock. */
export function formatClock(ms) {
  const total = Math.max(0, Number(ms) || 0) / 1000;
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  return `${mins}:${secs.toFixed(1).padStart(4, '0')}`;
}
