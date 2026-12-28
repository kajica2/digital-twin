// lib/render/video-plan.mjs — the camera recorder's look and its encode plan.
//
// One source of truth, imported by BOTH sets, like lib/render/plan.mjs and
// lib/render/audio-plan.mjs:
//   - the local set  (browser, ffmpeg.wasm)  → pages/assets/ffmpeg-client.mjs + pages/dashboard.html
//   - the tests      (node, system ffmpeg)   → lib/render/video-plan.test.mjs
//
// Rules for this file:
//   * ESM only, no Node built-ins, no DOM. Must run in a browser unchanged.
//   * No side effects, no globals. Pure functions, deterministic output.
//
// THE FIVE SLIDERS
//
//   Contrast and Brightness are CSS filters (applied with ctx.filter while the
//   frame is drawn — the GPU does the work). Posterize, Grain and Vignette are
//   pixel passes on the RGBA buffer (applyLookToRgba). All five act on the
//   canvas the recorder captures, so what you see in the preview is what is
//   baked into the video — there is no second pass at encode time.
//
// WHY THE VIDEO ENCODES TO MP4 (H.264 + AAC)
//
//   MediaRecorder gives WebM (VP8/VP9 + Opus) in Chrome. The download is MP4:
//   the vendored ffmpeg.wasm core carries libx264 (the wasm configure line
//   lists --enable-libx264) and a native AAC encoder, so the container the
//   file gets is the one every player opens. The audio track is AAC at the
//   320 kbps the user asked for (the audio recorder's number).

export const SLIDERS = [
  { id: 'contrast',   label: 'Contrast',   min: 0.5, max: 2,   step: 0.01, value: 1, unit: '×' },
  { id: 'brightness', label: 'Brightness', min: 0.5, max: 1.5, step: 0.01, value: 1, unit: '×' },
  { id: 'posterize',  label: 'Posterize',  min: 0,   max: 16,  step: 1,    value: 0, unit: 'levels' },
  { id: 'grain',      label: 'Grain',      min: 0,   max: 100, step: 1,    value: 0, unit: '%' },
  { id: 'vignette',   label: 'Vignette',   min: 0,   max: 100, step: 1,    value: 0, unit: '%' },
];

/** The identity look — the one the camera has before any slider is moved. */
export function defaultLook() {
  const out = {};
  for (const s of SLIDERS) out[s.id] = s.value;
  return out;
}

/** Clamp one slider to its own min..max from SLIDERS. */
export function clampSlider(id, value) {
  const s = SLIDERS.find((x) => x.id === id);
  if (!s) return Number(value);
  const n = Number(value);
  if (!Number.isFinite(n)) return s.value;
  const clamped = Math.min(s.max, Math.max(s.min, n));
  return s.step >= 1 ? Math.round(clamped) : clamped;
}

/** A look with every value inside its slider's range (unknown keys dropped). */
export function normalizeLook(look) {
  const out = defaultLook();
  if (look && typeof look === 'object') {
    for (const s of SLIDERS) {
      if (look[s.id] !== undefined) out[s.id] = clampSlider(s.id, look[s.id]);
    }
  }
  return out;
}

/**
 * The CSS filter string for the two GPU-side sliders.
 * `ctx.filter = cssFilter(look)` before drawImage; `'none'` after.
 */
export function cssFilter(look) {
  const l = normalizeLook(look);
  return `contrast(${l.contrast}) brightness(${l.brightness})`;
}

/**
 * A 256-entry LUT that quantises one channel to `levels` values (0..255).
 * Returns null when posterize is off (levels < 2) or has no visible effect
 * (levels >= 256).
 */
export function posterizeTable(levels) {
  const n = Math.trunc(Number(levels));
  if (!Number.isFinite(n) || n < 2 || n >= 256) return null;
  const steps = n - 1;
  const table = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    table[v] = Math.round(Math.round((v / 255) * steps) * (255 / steps));
  }
  return table;
}

/**
 * One multiplier per pixel for the vignette: 1 in the centre, falling to
 * `1 - amount/100` in the corners. `amount` 0..100.
 */
export function vignetteFactors(width, height, amount) {
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  const out = new Float32Array(w * h);
  const strength = Math.min(100, Math.max(0, Number(amount) || 0)) / 100;
  if (strength <= 0) { out.fill(1); return out; }
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const maxR2 = cx * cx + cy * cy || 1;
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const r2 = (dx * dx + dy * dy) / maxR2;      // 0 at the centre → 1 at the corners
      out[y * w + x] = 1 - strength * r2;
    }
  }
  return out;
}

/**
 * Apply the three PIXEL sliders (posterize → grain → vignette) to an RGBA
 * buffer in place. `data` is expected to be a Uint8ClampedArray (what
 * ctx.getImageData returns) — the clamped stores round and clamp for us.
 *
 * `opts.seed` continues the grain's xorshift32 state across frames (so the
 * grain animates rather than freezing); the returned value is the next seed.
 * `opts.vignette` may carry a precomputed vignetteFactors() array — the page
 * caches it, because rebuilding a Float32Array every frame is wasted work.
 *
 * Returns the next seed. A look with all three off leaves the buffer alone.
 */
export function applyLookToRgba(data, width, height, look, opts = {}) {
  const l = normalizeLook(look);
  const poster = l.posterize >= 2 ? posterizeTable(l.posterize) : null;
  const grainAmp = l.grain > 0 ? (l.grain / 100) * 48 : 0;   // code values at strength 100
  const vig = l.vignette > 0
    ? (opts.vignette || vignetteFactors(width, height, l.vignette))
    : null;
  let seed = (opts.seed === undefined ? 1 : opts.seed) | 0;
  if (!seed) seed = 1;

  if (!poster && !grainAmp && !vig) return seed;

  const n = Math.min(width * height, Math.floor(data.length / 4));
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    let r = data[p];
    let g = data[p + 1];
    let b = data[p + 2];
    if (poster) { r = poster[r]; g = poster[g]; b = poster[b]; }
    if (grainAmp) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const d = ((seed & 0xff) - 128) * (grainAmp / 128);
      r += d; g += d; b += d;
    }
    if (vig) {
      const f = vig[i];
      r *= f; g *= f; b *= f;
    }
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
  }
  return seed;
}

/** Map a recorded video MIME type (MediaRecorder's mimeType) to an extension. */
export function videoExtensionForMime(mime) {
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'video/webm':
      return '.webm';
    case 'video/mp4':
      return '.mp4';
    default:
      return null;
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** The download name: camera-YYYYMMDD-HHMMSS.mp4 (local time). */
export function cameraName(when = new Date()) {
  const d = when instanceof Date ? when : new Date(when);
  const stamp =
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `camera-${stamp}.mp4`;
}

/**
 * The ffmpeg argument list: one recorded video → MP4 (H.264 + AAC).
 * The binary is NOT included — `ffmpeg.exec(args)` takes them as-is.
 *
 * -map 0:a:0? is optional: a camera with no microphone still encodes
 * (a silent MP4) instead of failing on a missing stream.
 */
export function planMp4Encode({ input = 'camera.webm', output = 'camera.mp4' } = {}) {
  return {
    args: [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-i', input,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '320k',
      '-movflags', '+faststart',
      '-f', 'mp4',
      output,
    ],
    outputName: output,
  };
}
