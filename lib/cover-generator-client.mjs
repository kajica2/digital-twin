// lib/cover-generator-client.mjs — Node side of the Cover Generator tool.
//
// Owns ONE long-lived Python worker (lib/cover-generator/worker.py) running in
// the flux2 renderer's venv, so the FLUX.2 klein-4B pipeline (15 GB) is loaded
// once for a whole batch of covers instead of once per MP3. The worker exits
// after 15 idle minutes to give the memory back.
//
// Generation goes through the repo's local FLUX.2 renderer on Apple MPS — no
// OpenAI key, no network, no cloud call. Override the worker with
// AUDIO_COVER_WORKER_CMD (JSON argv array) for tests/e2e; the e2e fake worker
// needs no Python at all. AUDIO_COVER_FAKE_RENDERER=1 makes the real Python
// worker write stdlib PNGs instead of loading the model.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

export const COVER_MODEL = 'FLUX.2-klein-4B';
export const COVER_WIDTH = 512;
export const COVER_HEIGHT = 512;
// FLUX.2 klein is step-wise distilled; 4 and 6 steps measured the same on MPS
// (~76-78 s warm, VAE/prompt encode dominates) with near-identical output.
export const COVER_STEPS = 4;
export const COVER_GUIDANCE = 3.5;
export const COVER_SEED = 0;
export const FLUX2_SETUP_HINT = 'Run: npm run flux2:setup (and make sure assets/flux2/FLUX.2-klein-4B is present)';

function unavailable(message) {
  return Object.assign(new Error(message), { code: 'COVER_UNAVAILABLE', statusCode: 503 });
}

function parseWorkerCmd(raw) {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) && arr.length ? arr : null;
  } catch {
    return raw && raw.trim() ? raw.trim().split(/\s+/) : null;
  }
}

export function createCoverGeneratorClient(opts = {}) {
  const root = path.resolve(opts.root || REPO_ROOT);
  const projectDir = path.join(root, 'lib', 'cover-generator');
  const fluxVenvPython = path.join(root, 'lib', 'flux2-renderer', '.venv', 'bin', 'python');
  const modelDir = path.resolve(
    opts.modelDir || process.env.FLUX2_MODEL_PATH || path.join(root, 'assets', 'flux2', 'FLUX.2-klein-4B')
  );
  const dataDir = path.resolve(
    opts.dataDir || process.env.AUDIO_TAGGER_DATA_DIR || path.join(root, 'data', 'audio-tagger')
  );
  const fakeRenderer = Boolean(opts.fakeRenderer || process.env.AUDIO_COVER_FAKE_RENDERER === '1');
  const requestTimeoutMs = opts.requestTimeoutMs ?? Number(process.env.AUDIO_COVER_TIMEOUT_MS || 15 * 60 * 1000);
  const defaults = {
    width: Number(opts.width || process.env.AUDIO_COVER_SIZE || COVER_WIDTH),
    height: Number(opts.height || process.env.AUDIO_COVER_SIZE || COVER_HEIGHT),
    steps: Number(opts.steps || process.env.AUDIO_COVER_STEPS || COVER_STEPS),
    seed: opts.seed ?? Number(process.env.AUDIO_COVER_SEED || COVER_SEED),
    guidance: Number(opts.guidance || process.env.AUDIO_COVER_GUIDANCE || COVER_GUIDANCE),
  };

  function resolveWorker() {
    const explicit = opts.workerCommand
      || (process.env.AUDIO_COVER_WORKER_CMD ? parseWorkerCmd(process.env.AUDIO_COVER_WORKER_CMD) : null);
    if (explicit && explicit.length) return { command: explicit.map(String), source: 'override' };
    if (!fs.existsSync(fluxVenvPython)) {
      return {
        missing: 'venv',
        hint: `The FLUX.2 renderer environment is not installed (${fluxVenvPython}). ${FLUX2_SETUP_HINT}`,
      };
    }
    const args = [path.join(projectDir, 'worker.py'), '--model-dir', modelDir];
    if (fakeRenderer) args.push('--fake-renderer');
    return { command: [fluxVenvPython, ...args], source: 'flux2-venv' };
  }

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
    if (resolved.missing) return Promise.reject(unavailable(resolved.hint));
    const [cmd, ...args] = resolved.command;
    const proc = spawn(cmd, args, {
      cwd: root,
      env: {
        ...process.env,
        AUDIO_TAGGER_DATA_DIR: dataDir,
        PYTHONUNBUFFERED: '1',
        PYTORCH_ENABLE_MPS_FALLBACK: '1',
        HF_HUB_DISABLE_PROGRESS_BARS: '1',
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
          reject(unavailable(err && err.code === 'ENOENT'
            ? `cover worker not found: ${cmd} — ${FLUX2_SETUP_HINT}`
            : `cover worker failed to start: ${err.message}`));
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
          else p.reject(new Error(msg.error || 'cover worker reported an error'));
        }
      });
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
      });
      const onGone = (why) => {
        if (child === proc) child = null;
        if (childReady) childReady = null;
        const tail = stderrTail.trim().split('\n').slice(-2).join(' | ');
        rejectAll(`cover worker ${why}${tail ? ` — ${tail}` : ''}`);
      };
      proc.once('exit', (code, signal) => onGone(`exited (${signal || code})`));
      proc.once('error', (err) => onGone(`error: ${err.message}`));
    });
  }

  async function ensureWorker() {
    if (closed) throw unavailable('cover client is closed');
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
          reject(new Error(`cover worker timed out after ${Math.round(timeoutMs / 1000)}s`));
          try { proc.kill('SIGKILL'); } catch { /* already gone */ }
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          proc.stdin.write(JSON.stringify({ id, ...command }) + '\n', (err) => {
            if (err && pending.has(id)) {
              pending.delete(id);
              clearTimeout(timer);
              reject(new Error(`could not write to cover worker: ${err.message}`));
            }
          });
        } catch (err) {
          pending.delete(id);
          clearTimeout(timer);
          reject(new Error(`could not write to cover worker: ${err.message}`));
        }
      });
    });
    chain = run.catch(() => {});
    return run;
  }

  async function status() {
    const resolved = resolveWorker();
    if (resolved.missing) {
      return {
        ready: false,
        missing: resolved.missing,
        hint: resolved.hint,
        fake: fakeRenderer,
        model: COVER_MODEL,
        modelDir,
      };
    }
    try {
      const info = await send({ cmd: 'status' }, { timeoutMs: Math.min(requestTimeoutMs, 60000) });
      return { ...info, workerSource: resolved.source, modelDir: info.modelDir || modelDir };
    } catch (err) {
      return {
        ready: false,
        error: err && err.message ? err.message : String(err),
        hint: err && err.code === 'COVER_UNAVAILABLE' ? err.message : 'The cover worker did not answer.',
        fake: fakeRenderer,
        model: COVER_MODEL,
        modelDir,
      };
    }
  }

  async function generate({ tags, title = '', out, width, height, steps, seed, guidance } = {}) {
    if (!out) throw Object.assign(new Error('out path is required'), { statusCode: 400 });
    if (!Array.isArray(tags) || !tags.some((t) => String(t).trim())) {
      throw Object.assign(new Error('no tags — nothing to draw a cover from'), { statusCode: 400 });
    }
    const req = {
      cmd: 'generate',
      tags,
      title,
      out: path.resolve(out),
      width: Number(width || defaults.width),
      height: Number(height || defaults.height),
      steps: Number(steps || defaults.steps),
      seed: seed === undefined ? defaults.seed : Number(seed),
      guidance: Number(guidance || defaults.guidance),
    };
    try {
      return await send(req);
    } catch (err) {
      if (err && err.code === 'COVER_UNAVAILABLE') throw err;
      if (/worker not found|failed to start|exited \(/.test(err.message || '')) {
        throw unavailable(`${err.message} — ${FLUX2_SETUP_HINT}`);
      }
      throw err;
    }
  }

  async function close() {
    closed = true;
    const proc = child;
    child = null;
    childReady = null;
    rejectAll('cover client closed');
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

  return { root, modelDir, dataDir, defaults, status, generate, close, _send: send, _resolveWorker: resolveWorker };
}
