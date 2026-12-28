// lib/audio-tagger-client.mjs — the Node side of the Audio AI Tagger tool.
//
// Owns ONE long-lived Python worker (lib/audio-ai-tagger/worker.py) so the AST
// model is loaded once for a whole batch of dragged files, and exposes the
// three things the dashboard needs: status(), tag(), bundle().
//
// Design notes:
//   * uploads are written under <dataDir>/work/<uploadId>/<name>; the TAGGED
//     copy is written by the worker to <dataDir>/out/<fileId>/<name>. The
//     user's original file is never touched.
//   * the worker is SERIALIZED through a promise chain: one inference at a
//     time, so two tabs cannot load two copies of the model.
//   * if the venv is missing, status() answers missing:'venv' with the exact
//     command to run instead of letting `uv run` silently start a multi-GB
//     install from a page load. AUDIO_TAGGER_WORKER_CMD (JSON argv array)
//     overrides the worker entirely — the e2e spec uses that hook to run a
//     fake worker with no Python dependencies.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSongTitle, sanitizeSongTitle } from './onmusic-songwriter.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

export const MODEL_ID = 'MIT/ast-finetuned-audioset-10-10-0.4593';
export const DEFAULT_THRESHOLD = 0.08;
export const DEFAULT_MAX_TAGS = 24;
export const MAX_TAGS = 30;
export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
export const SUPPORTED_EXTENSIONS = new Set([
  '.mp3', '.wav', '.wave', '.aif', '.aiff', '.flac', '.m4a', '.mp4', '.aac', '.ogg', '.opus',
]);
export const SETUP_COMMAND = 'uv sync --project lib/audio-ai-tagger';

const OUT_TTL_MS = 24 * 60 * 60 * 1000;

export function safeName(raw, fallback = 'audio.mp3') {
  const base = path.basename(String(raw ?? '').replace(/\\/g, '/'));
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return cleaned || fallback;
}

export function extensionOf(name) {
  return path.extname(String(name || '')).toLowerCase();
}

// Album-track style name built ONLY from the tags written to the file.
// Mirrors album_title() in lib/audio-ai-tagger/tagger.py; the shared
// vocabulary lives in lib/audio-ai-tagger/album-title-vocab.json, and both
// test suites pin the SAME cases. In short:
//   1. canonicalise labels ("Trance Music" -> "Trance", "Speech" -> "Voice"),
//      dedupe, drop generic umbrellas ("Music" beside real tags, bare "Noise"
//      beside "White Noise"), fold the bird family to "Birdsong";
//   2. pick the most evocative LEAD by a scored vocabulary, plus a COMPANION;
//   3. compose from album-track forms seeded deterministically by the tag set:
//      "Neon Piano", "Saxophone in the Moonlight", "The Barking Tapes",
//      "Water (White Noise Version)", "Songs for Saxophone", ...
//   0 usable tags -> the original stem (nothing invented). Capped at 90 chars.
const TITLE_VOCAB = JSON.parse(
  fs.readFileSync(path.join(HERE, 'audio-ai-tagger', 'album-title-vocab.json'), 'utf8')
);
const TITLE_CATEGORY_OF = new Map();
for (const [cat, members] of Object.entries(TITLE_VOCAB.categories)) {
  for (const m of members) TITLE_CATEGORY_OF.set(m, cat);
}

function titleCase(s) {
  return s.split(/\s+/).filter(Boolean)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(' ');
}

function canonTitleTag(raw) {
  const s = String(raw ?? '').split(/\s+/).filter(Boolean).join(' ');
  if (!s) return null;
  const k = s.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TITLE_VOCAB.canon, k)) return TITLE_VOCAB.canon[k];
  if (k.endsWith(' music') && k.length > 6) {
    const core = s.slice(0, -6).trim();
    const low = core.toLowerCase();
    if (low === 'electronic dance') return 'Dance';
    if (TITLE_VOCAB.categories.genre.includes(low)) return titleCase(low);
    return titleCase(core);
  }
  return titleCase(s);
}

function cleanTitleTags(tags) {
  let out = [];
  const seen = new Set();
  for (const raw of tags || []) {
    const c = canonTitleTag(raw);
    if (!c) continue;
    const k = c.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  const generic = new Set(TITLE_VOCAB.generic);
  const nonGeneric = out.filter((t) => !generic.has(t.toLowerCase()));
  if (nonGeneric.length) {
    out = nonGeneric;
    if (out.some((t) => t.toLowerCase() === 'noise')
        && out.some((t) => t.toLowerCase() !== 'noise' && t.toLowerCase().endsWith('noise'))) {
      out = out.filter((t) => t.toLowerCase() !== 'noise');
    }
    if (out.some((t) => t.toLowerCase() === 'birdsong')) {
      out = out.filter((t) => t.toLowerCase() !== 'bird');
    }
  }
  return out;
}

function titleCategory(tag) {
  return TITLE_CATEGORY_OF.get(tag.toLowerCase()) || 'other';
}

function titleScore(tag) {
  const k = tag.toLowerCase();
  let base = TITLE_VOCAB.lead[k];
  if (base === undefined) base = TITLE_VOCAB.category_base[titleCategory(k)];
  if (base === undefined) base = 72;
  return base + (tag.includes(' ') ? 2 : 0);
}

export function albumTitle(tags, fallbackStem = 'audio') {
  const clean = cleanTitleTags(tags);
  if (!clean.length) {
    const fb = String(fallbackStem || '').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
    return fb || 'audio';
  }
  const ranked = clean
    .map((t, i) => ({ t, i, score: titleScore(t) }))
    .sort((a, b) => (b.score - a.score) || (a.i - b.i));
  const lead = ranked[0].t;
  const leadCat = titleCategory(lead);
  const comp = ranked.slice(1).find((r) => r.t.toLowerCase() !== lead.toLowerCase());
  const companion = comp ? comp.t : null;

  const key = clean.map((t) => t.toLowerCase()).sort().join('|');
  const h = BigInt('0x' + crypto.createHash('sha256').update(key).digest('hex'));
  const pick = (arr, shift) => arr[Number((h >> BigInt(shift)) % BigInt(arr.length))];

  const vocab = TITLE_VOCAB;
  const mod = pick(vocab.mods, 8);
  const tail = pick(vocab.tails[leadCat] || vocab.tails.other, 16);
  const scene = pick(vocab.scenes, 24);
  const at = pick(vocab.times, 32);
  const tape = pick(vocab.tape_nouns, 40);
  const song = pick(vocab.song_forms, 48);

  const forms = [
    () => `${mod} ${lead}`,
    () => `${mod} ${lead} ${tail}`,
    () => `${lead} in ${scene}`,
    () => `${lead} at ${at}`,
    () => `The ${lead} ${tape}`,
    () => `${lead} ${tail}`,
    () => `Songs for ${lead}`,
  ];
  if (companion) {
    forms.push(
      () => `${lead} & ${companion}`,
      () => `${lead} (${companion} Version)`,
      () => `A ${song} for ${lead}`,
    );
  }
  let title = forms[Number(h % BigInt(forms.length))]();
  title = title.replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, ' ');
  title = title.split(/\s+/).filter(Boolean).join(' ').replace(/^[ .]+|[ .]+$/g, '');
  if (title.length > 90) title = title.slice(0, 90).replace(/[ .—\-(]+$/g, '');
  return title || 'audio';
}

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function unavailable(message) {
  return Object.assign(new Error(message), { code: 'TAGGER_UNAVAILABLE', statusCode: 503 });
}

function validateTagInput({ name, buffer, threshold, maxTags }) {
  const ext = extensionOf(name);
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw badRequest(`unsupported audio format "${ext || '(no extension)'}" — supported: ${[...SUPPORTED_EXTENSIONS].join(', ')}`);
  }
  if (!buffer || !buffer.length) throw badRequest('file is empty');
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw badRequest(`file is ${buffer.length} bytes (max ${MAX_AUDIO_BYTES})`);
  }
  const t = threshold === undefined ? DEFAULT_THRESHOLD : Number(threshold);
  if (!Number.isFinite(t) || t <= 0 || t > 1) {
    throw badRequest('threshold must be a fraction greater than 0 and at most 1 (e.g. 0.08 for 8%)');
  }
  const m = maxTags === undefined ? DEFAULT_MAX_TAGS : Number(maxTags);
  if (!Number.isInteger(m) || m < 1 || m > MAX_TAGS) {
    throw badRequest(`maxTags must be an integer between 1 and ${MAX_TAGS}`);
  }
  return { threshold: t, maxTags: m };
}

export function createAudioTaggerClient(opts = {}) {
  const root = path.resolve(opts.root || REPO_ROOT);
  const projectDir = path.join(root, 'lib', 'audio-ai-tagger');
  const dataDir = path.resolve(
    opts.dataDir || process.env.AUDIO_TAGGER_DATA_DIR || path.join(root, 'data', 'audio-tagger')
  );
  const workRoot = path.join(dataDir, 'work');
  const outRoot = path.join(dataDir, 'out');
  const cachePath = path.join(dataDir, 'cache.json');
  const requestTimeoutMs = opts.requestTimeoutMs ?? Number(process.env.AUDIO_TAGGER_TIMEOUT_MS || 30 * 60 * 1000);
  const fakeModel = Boolean(opts.fakeModel || process.env.AUDIO_TAGGER_FAKE_MODEL === '1');

  // Song names: OnMusic Songwriter MCP first (title ideas from the tags),
  // local deterministic composer as the offline fallback. Disable with
  // AUDIO_TAGGER_MCP=off or mcpTitles:false; tests can inject titleProvider.
  const mcpOff = ['0', 'off', 'false'].includes(String(process.env.AUDIO_TAGGER_MCP || '').toLowerCase());
  const mcpEnabled = opts.mcpTitles !== undefined ? Boolean(opts.mcpTitles) : !mcpOff;
  async function defaultTitleProvider(tags) {
    const cues = cleanTitleTags(tags);
    if (!cues.length) return null;
    const got = await generateSongTitle(cues, {
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.mcpTimeoutMs,
      url: opts.mcpUrl,
      genre: opts.mcpGenre,
      noCache: opts.mcpNoCache,
    });
    if (!got || !got.title) return null;
    return { title: got.title, source: 'onmusic-mcp', candidates: got.candidates || [] };
  }
  const titleProvider = opts.titleProvider !== undefined
    ? opts.titleProvider
    : (mcpEnabled ? defaultTitleProvider : null);

  // Resolve the spawn argv once per call: opts.workerCommand > env override >
  // the project venv > "venv missing".
  function resolveWorker() {
    const explicit = opts.workerCommand
      || (process.env.AUDIO_TAGGER_WORKER_CMD ? parseWorkerCmd(process.env.AUDIO_TAGGER_WORKER_CMD) : null);
    if (explicit && explicit.length) return { command: explicit.map(String), source: 'override' };
    const venvPy = path.join(projectDir, '.venv', 'bin', 'python');
    if (!fs.existsSync(venvPy)) {
      const winPy = path.join(projectDir, '.venv', 'Scripts', 'python.exe');
      if (!fs.existsSync(winPy)) {
        return {
          missing: 'venv',
          hint: `The Audio AI Tagger environment is not installed yet. Run: ${SETUP_COMMAND} (or: npm run audio:tagger:setup), then restart the server.`,
        };
      }
    }
    const python = fs.existsSync(path.join(projectDir, '.venv', 'bin', 'python'))
      ? path.join(projectDir, '.venv', 'bin', 'python')
      : path.join(projectDir, '.venv', 'Scripts', 'python.exe');
    const args = [path.join(projectDir, 'worker.py'), '--data-dir', dataDir];
    if (fakeModel) args.push('--fake-model');
    return { command: [python, ...args], source: 'venv' };
  }

  function parseWorkerCmd(raw) {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) && arr.length ? arr : null;
    } catch {
      return raw.trim() ? raw.trim().split(/\s+/) : null;
    }
  }

  // ---- worker process -----------------------------------------------------

  let child = null;
  let childReady = null;
  let stdoutBuf = '';
  let stderrTail = '';
  let pending = new Map();
  let chain = Promise.resolve();
  let closed = false;

  function rejectAll(message) {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    pending = new Map();
  }

  function spawnWorker() {
    const resolved = resolveWorker();
    if (resolved.missing) {
      return Promise.reject(unavailable(resolved.hint));
    }
    const [cmd, ...args] = resolved.command;
    const proc = spawn(cmd, args, {
      cwd: root,
      env: {
        ...process.env,
        AUDIO_TAGGER_DATA_DIR: dataDir,
        PYTHONUNBUFFERED: '1',
        TRANSFORMERS_VERBOSITY: 'error',
        HF_HUB_DISABLE_PROGRESS_BARS: '1',
        TOKENIZERS_PARALLELISM: 'false',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new Promise((resolve, reject) => {
      let settled = false;
      proc.once('spawn', () => {
        settled = true;
        child = proc;
        stdoutBuf = '';
        stderrTail = '';
        resolve(proc);
      });
      proc.once('error', (err) => {
        if (!settled) {
          settled = true;
          const message = err && err.code === 'ENOENT'
            ? `tagger worker not found: ${cmd} — run ${SETUP_COMMAND}`
            : `tagger worker failed to start: ${err.message}`;
          reject(unavailable(message));
        }
      });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (!msg || msg.id === undefined) continue;
          const p = pending.get(msg.id);
          if (!p) continue;
          pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error || 'tagger worker reported an error'));
        }
      });
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
      });
      const onGone = (why) => {
        if (child === proc) child = null;
        if (childReady) childReady = null;
        const tail = stderrTail.trim().split('\n').slice(-3).join(' | ');
        rejectAll(`tagger worker ${why}${tail ? ` — ${tail}` : ''}`);
      };
      proc.once('exit', (code, signal) => onGone(`exited (${signal || code})`));
      proc.once('error', (err) => onGone(`error: ${err.message}`));
    });
  }

  async function ensureWorker() {
    if (closed) throw unavailable('tagger client is closed');
    if (child) return child;
    if (!childReady) {
      childReady = spawnWorker().catch((err) => {
        childReady = null;
        throw err;
      });
    }
    return childReady;
  }

  function send(command, { timeoutMs = requestTimeoutMs } = {}) {
    const run = chain.then(async () => {
      const proc = await ensureWorker();
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`tagger worker timed out after ${Math.round(timeoutMs / 1000)}s`));
          // A hung worker cannot be trusted with the next file either.
          try { proc.kill('SIGKILL'); } catch { /* already gone */ }
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          proc.stdin.write(JSON.stringify({ id, ...command }) + '\n', (err) => {
            if (err && pending.has(id)) {
              pending.delete(id);
              clearTimeout(timer);
              reject(new Error(`could not write to tagger worker: ${err.message}`));
            }
          });
        } catch (err) {
          pending.delete(id);
          clearTimeout(timer);
          reject(new Error(`could not write to tagger worker: ${err.message}`));
        }
      });
    });
    chain = run.catch(() => {});
    return run;
  }

  // ---- best-effort cleanup of old work/output dirs ------------------------

  async function pruneOld() {
    const cutoff = Date.now() - OUT_TTL_MS;
    for (const dir of [workRoot, outRoot]) {
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        try {
          const stat = await fsp.stat(full);
          if (stat.mtimeMs < cutoff) await fsp.rm(full, { recursive: true, force: true });
        } catch { /* best effort */ }
      }
    }
  }
  if (opts.prune !== false) pruneOld().catch(() => {});

  // ---- public API ---------------------------------------------------------

  async function status() {
    await fsp.mkdir(dataDir, { recursive: true }).catch(() => {});
    const resolved = resolveWorker();
    if (resolved.missing) {
      return {
        ready: false,
        missing: resolved.missing,
        hint: resolved.hint,
        fake: fakeModel,
        modelId: MODEL_ID,
        dataDir,
      };
    }
    try {
      const info = await send({ cmd: 'status' }, { timeoutMs: Math.min(requestTimeoutMs, 60000) });
      return { ...info, workerSource: resolved.source, modelId: info.modelId || MODEL_ID, dataDir };
    } catch (err) {
      return {
        ready: false,
        error: err && err.message ? err.message : String(err),
        hint: err && err.code === 'TAGGER_UNAVAILABLE'
          ? err.message
          : `The tagger worker did not answer. Check that it starts: ${SETUP_COMMAND}`,
        fake: fakeModel,
        modelId: MODEL_ID,
        dataDir,
      };
    }
  }

  async function tag({ name, buffer, threshold, maxTags, device = 'auto', rename = true }) {
    const doRename = rename !== false;
    const cleanName = safeName(name, 'audio.mp3');
    const settings = validateTagInput({ name: cleanName, buffer, threshold, maxTags });
    const uploadId = crypto.randomBytes(8).toString('hex');
    const fileId = crypto.randomBytes(10).toString('hex');
    const workDir = path.join(workRoot, uploadId);
    const workFile = path.join(workDir, cleanName);
    const outDir = path.join(outRoot, fileId);
    const outFile = path.join(outDir, cleanName);
    await fsp.mkdir(workDir, { recursive: true });
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.writeFile(workFile, buffer);
    try {
      const result = await send({
        cmd: 'tag',
        path: workFile,
        output: outFile,
        threshold: settings.threshold,
        maxTags: settings.maxTags,
        device,
      });
      // Optional rename: when `rename` is true the tagged copy is named after
      // its tags with the album-track composer; when false it keeps the
      // original filename. The worker's suggestedName is authoritative
      // (Python); albumTitle() above is the same rule for the fake worker.
      const ext = extensionOf(cleanName);
      const originalStem = cleanName.slice(0, cleanName.length - ext.length);
      let title = '';
      let titleSource = 'none';
      let finalName = cleanName;
      if (doRename) {
        // 1) OnMusic Songwriter MCP title ideas (network, short timeout).
        if (titleProvider) {
          try {
            const got = await titleProvider(result.tags || []);
            const cleanTitle = got && got.title ? sanitizeSongTitle(got.title) : '';
            if (cleanTitle) {
              title = cleanTitle;
              titleSource = got.source || 'onmusic-mcp';
            }
          } catch { /* MCP down/timeout -> local composer below */ }
        }
        // 2) Local deterministic composer (also what Python suggestedName is).
        if (!title) {
          title = result.title || albumTitle(result.tags || [], originalStem);
          titleSource = 'local';
        }
        const suggested = titleSource === 'local' && result.suggestedName
          ? safeName(result.suggestedName)
          : safeName(`${title}${ext}`);
        const extOfSuggested = extensionOf(suggested);
        finalName = safeName(extOfSuggested === ext ? suggested : `${title}${ext}`);
      }
      const finalPath = path.join(outDir, finalName);
      if (finalPath !== outFile) {
        await fsp.rename(outFile, finalPath);
      }
      const meta = {
        id: fileId,
        name: finalName,
        originalName: cleanName,
        albumTitle: doRename ? title : null,
        titleSource,
        renamed: doRename,
        size: result.outputBytes ?? (await fsp.stat(finalPath)).size,
        durationSec: result.durationSec,
        segmentCount: result.segmentCount,
        tags: result.tags || [],
        decisions: result.decisions || [],
        threshold: settings.threshold,
        maxTags: settings.maxTags,
        field: result.field,
        reused: Boolean(result.reused),
        model: result.model || null,
        createdAt: new Date().toISOString(),
      };
      await fsp.writeFile(path.join(outDir, 'meta.json'), JSON.stringify(meta));
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
      return { ...meta, downloadUrl: `/api/audio-tagger/file/${fileId}` };
    } catch (err) {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async function lookup(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16,64}$/.test(id)) return null;
    const dir = path.join(outRoot, id);
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));
      const filePath = path.join(dir, safeName(meta.name, 'audio.mp3'));
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) return null;
      return { meta, path: filePath, size: stat.size };
    } catch {
      return null;
    }
  }

  async function bundle(ids) {
    const unique = [...new Set((ids || []).filter(Boolean))];
    if (!unique.length) throw badRequest('ids must name at least one tagged file');
    if (unique.length > 200) throw badRequest('too many ids (max 200)');
    const entries = [];
    for (const id of unique) {
      const hit = await lookup(id);
      if (!hit) throw Object.assign(new Error(`tagged file not found: ${id}`), { statusCode: 404 });
      entries.push({ src: hit.path, name: hit.meta.name });
      // A cover (generated or a batch image) rides along in the zip too (it is
      // also embedded in the MP3 as ID3 APIC; this is the standalone image).
      if (hit.meta.cover) {
        const coverFile = path.join(path.dirname(hit.path), hit.meta.cover.file || 'cover.png');
        if (fs.existsSync(coverFile)) {
          const base = hit.meta.albumTitle || hit.meta.name.replace(/\.[^.]+$/, '');
          const ext = path.extname(coverFile) || '.png';
          entries.push({ src: coverFile, name: `${base}-cover${ext}` });
        }
      }
    }
    const bid = crypto.randomBytes(10).toString('hex');
    const outFile = path.join(outRoot, 'bundles', `${bid}.zip`);
    await fsp.mkdir(path.dirname(outFile), { recursive: true });
    try {
      const result = await send({ cmd: 'zip', output: outFile, entries });
      return { path: outFile, count: result.count, size: result.bytes ?? fs.statSync(outFile).size };
    } catch (err) {
      await fsp.rm(outFile, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function embedCover(audioPath, imagePath, mime = 'image/png') {
    if (!audioPath || !fs.existsSync(audioPath)) throw new Error('audio file not found');
    if (!imagePath || !fs.existsSync(imagePath)) throw new Error('cover image not found');
    return send({ cmd: 'embed-cover', audio: audioPath, image: imagePath, mime });
  }

  async function writeMeta(id, meta) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16,64}$/.test(id)) throw badRequest('invalid file id');
    const dir = path.join(outRoot, id);
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
  }

  async function close() {
    closed = true;
    const proc = child;
    child = null;
    childReady = null;
    rejectAll('tagger client closed');
    if (!proc) return;
    try { proc.stdin.write(JSON.stringify({ id: 'close', cmd: 'shutdown' }) + '\n'); } catch { /* gone */ }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* gone */ }
        resolve();
      }, 1000);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }

  return {
    root,
    dataDir,
    status,
    tag,
    lookup,
    bundle,
    embedCover,
    writeMeta,
    close,
    _send: send,
    _resolveWorker: resolveWorker,
  };
}
