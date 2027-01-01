// HTTP API router — the SERVER set's public surface.
//
// ---------------------------------------------------------------------------
// HOW TO EXERCISE THIS ROUTER WITHOUT THE STATIC SERVER
// ---------------------------------------------------------------------------
// createApiRouter({ root, dbPath, creditsPerRender, adminKey }) → router
//
// router.handle(req, res, url) → Promise<boolean>
//   * req   : a node:http IncomingMessage (needs .method and .headers)
//   * res   : a node:http ServerResponse (needs .writeHead(), .end(), .write())
//   * url   : a WHATWG URL instance (or a string path — a URL is built for you)
//   * returns true when the request was handled, false when the caller should
//     fall through to the static file handler.
//
// Example (no server needed):
//
//   import { createApiRouter } from './lib/api/router.mjs';
//   const router = createApiRouter({ root: process.cwd(), dbPath: ':memory:',
//                                    creditsPerRender: 1, adminKey: 'k' });
//   const res = mockResponse();               // see mockResponse() below
//   const handled = await router.handle(
//     { method: 'GET', headers: {} },
//     res,
//     new URL('http://localhost/api/health')
//   );
//   console.log(res.statusCode, res.body);
//
// mockResponse() — a tiny stand-in for ServerResponse:
//   function mockResponse() {
//     return {
//       statusCode: 200, headers: {}, body: '',
//       writeHead(status, headers) { this.statusCode = status; this.headers = headers || {}; },
//       write(chunk) { this.body += chunk; },
//       end(chunk) { if (chunk) this.body += chunk; },
//       on() {}, once() {}, emit() {},
//     };
//   }
//
// The router never throws for client mistakes: it answers with a JSON body and
// a 4xx status. Server faults answer 500 with { error: '...' }.
// ---------------------------------------------------------------------------

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { openStore, newToken } from '../credits/store.mjs';
import { buildRenderPlan, buildThumbnailPlan, buildClipPlan } from '../render/plan.mjs';
import {
  ffmpegPath,
  ffmpegVersion,
  renderImagesToMp4,
  renderThumbnail,
  renderClip,
} from '../render/server.mjs';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { createHandoffRoutes } from './handoff-routes.mjs';
import { createAudioTaggerRoutes } from './audio-tagger-routes.mjs';

// The MJ console's store is CommonJS (lib/mj-console-store.js), so it is
// pulled in with createRequire rather than a static import. The router
// itself is an ES module; the require bridge is the same one the repo's
// .mjs modules already use.
const requireCjs = createRequire(import.meta.url);
const { createStore } = requireCjs('./../mj-console-store.js');
const { buildFullPrompt, splitAr } = requireCjs('./../mj-flags.js');
const { findViolations } = requireCjs('./../prompt-lint-core.js');
const { DEFAULT_ARGS } = requireCjs('./../mj-console-store.js');
const TREBLO_LINK = requireCjs('./../treblo-link.js');
const SERVE_GUARD = requireCjs('./../serve-guard.js');

const MAX_IMAGES = 40;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;      // 25 MB decoded per image
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;     // 200 MB decoded in total
const JOB_TTL_MS = 24 * 60 * 60 * 1000;        // delete job dirs older than 24h

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': body.length,
    // NO `access-control-allow-origin: *` (removed 2027-01-01). The pages
    // are same-origin and need no CORS; a wildcard let any website the
    // owner visits read the unauthenticated routes (e.g. /api/mj/prompts)
    // and call the preflight-allowed writes.
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

/**
 * Is this request from this machine? A forwarded request is refused (it was
 * proxied from somewhere else), and a request with no socket is a unit test
 * building a mock req — treated as local like audio-tagger-routes does.
 */
function isLocalCaller(req) {
  const h = (req && req.headers) || {};
  if (h['x-forwarded-for'] || h['X-Forwarded-For'] || h.forwarded) return false;
  const sock = req && req.socket;
  if (!sock || !sock.remoteAddress) return true;
  return SERVE_GUARD.isLoopbackAddress(sock.remoteAddress);
}

/** A JSON write from a browser MUST say application/json — cross-origin
 *  pages cannot send that header without a successful CORS preflight, and
 *  the preflight no longer grants anything. A text/plain "simple" POST is
 *  refused before the body is parsed. */
function isJsonWrite(req) {
  const ct = String((req.headers && (req.headers['content-type'] || req.headers['Content-Type'])) || '');
  return ct.toLowerCase().includes('application/json');
}

/** Read and JSON-parse a request body, with a size guard. */
function readJsonBody(req, limitBytes = MAX_TOTAL_BYTES * 2) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      fn(arg);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        finish(reject, Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return finish(resolve, {});
      try {
        finish(resolve, JSON.parse(raw));
      } catch {
        finish(reject, Object.assign(new Error('invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => finish(reject, err));
  });
}

function bearerToken(req) {
  const header = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Create the API router.
 * @param {{root?: string, dbPath?: string, creditsPerRender?: number, adminKey?: string,
 *          promptStorePath?: string}} [opts]
 */
export function createApiRouter(opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const rawDbPath = opts.dbPath || path.join(root, 'data', 'credits.sqlite');
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(rawDbPath);
  const creditsPerRender = Number.isFinite(Number(opts.creditsPerRender))
    ? Number(opts.creditsPerRender)
    : 1;
  const adminKey = String(opts.adminKey ?? 'dev-admin-key');
  const jobsDir = path.join(root, 'data', 'jobs');

  const store = openStore({ dbPath });
  fs.mkdirSync(jobsDir, { recursive: true });
  cleanupOldJobs(jobsDir);

  // The MJ console's saved-prompt library. Bound once — it holds no
  // state, just the path and the read/write helpers.
  //
  // `promptStorePath` lets a test (or a second instance) point the
  // library somewhere else, so the e2e spec never writes the artist's
  // real prompts.json.
  const promptStore = createStore(
    opts.promptStorePath
      ? path.resolve(opts.promptStorePath)
      : path.join(root, 'data', 'mj', 'prompts.json')
  );

  // The swarm's own surface — the agents, the handoff queue, the model
  // providers. It lives in its own module (lib/api/handoff-routes.mjs) so
  // this file stays a dispatcher; the routes are reachable from the local
  // network, which is what the phone dashboard is for, and they are gated
  // by the swarm key.
  const handoffRoutes = createHandoffRoutes({ root });

  // The local Audio AI Tagger tool on the dashboard (local-only, unmetered).
  // It spawns a persistent Python worker lazily, only when a route is hit.
  const audioTaggerRoutes = createAudioTaggerRoutes({ root });

  // In-process render queue: one job at a time.
  const queue = [];
  const inFlight = new Map(); // jobId -> job (queued or running)
  let running = false;

  // A fixed-window rate limit per remote address (added 2027-01-01: the
  // API had none). Generous for the pages' polling (once a second), a
  // bound on anything else. 300 requests a minute per address.
  const RATE_WINDOW_MS = 60 * 1000;
  const RATE_MAX = 300;
  const rateBuckets = new Map();
  function rateLimit(req) {
    const addr = (req && req.socket && req.socket.remoteAddress) || 'local';
    const now = Date.now();
    let b = rateBuckets.get(addr);
    if (!b || now >= b.resetAt) {
      b = { resetAt: now + RATE_WINDOW_MS, count: 0 };
      rateBuckets.set(addr, b);
    }
    b.count += 1;
    if (rateBuckets.size > 1024) {
      for (const [k, v] of rateBuckets) if (now >= v.resetAt) rateBuckets.delete(k);
    }
    return b.count <= RATE_MAX ? null : Math.max(1, Math.ceil((b.resetAt - now) / 1000));
  }

  async function cleanupOldJobs(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      try {
        const stat = await fsp.stat(full);
        if (stat.mtimeMs < cutoff) await fsp.rm(full, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  }

  function pump() {
    if (running || queue.length === 0) return;
    running = true;
    const job = queue.shift();
    runJob(job)
      .catch(() => { /* runJob never rejects; belt and braces */ })
      .finally(() => {
        running = false;
        pump();
      });
  }

  async function runJob(job) {
    const { jobId, userId, params, payload, cost } = job;
    store.updateJob(jobId, { status: 'running' });
    const workDir = path.join(jobsDir, jobId);
    await fsp.mkdir(workDir, { recursive: true });
    try {
      const onProgress = (progress) => {
        job.progress = Math.max(0, Math.min(1, progress));
      };
      let result;
      if (params.kind === 'thumbnail') {
        result = await renderThumbnail({
          image: payload.image,
          width: params.width,
          height: params.height,
          quality: params.quality,
          workDir,
          timeoutMs: params.timeoutMs,
          outputName: 'output.jpg',
          onProgress,
        });
      } else if (params.kind === 'clip') {
        result = await renderClip({
          video: payload.video,
          startSec: params.startSec,
          endSec: params.endSec,
          container: params.container,
          workDir,
          timeoutMs: params.timeoutMs,
          outputName: `output.${params.container}`,
          onProgress,
        });
      } else {
        result = await renderImagesToMp4({
          images: payload.images,
          fps: params.fps,
          duration: params.duration,
          kenBurns: params.kenBurns,
          width: params.width,
          height: params.height,
          workDir,
          timeoutMs: params.timeoutMs,
          outputName: `output.${params.container}`,
          onProgress,
        });
      }
      job.progress = 1;
      store.updateJob(jobId, {
        status: 'done',
        outputPath: result.outputPath,
        error: null,
      });
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      store.updateJob(jobId, { status: 'failed', error: message });
      // Failed renders must not cost the user credits.
      try {
        store.refund(userId, cost, 'refund:' + jobId);
      } catch {
        // refund is idempotent; ignore bookkeeping failures
      }
    } finally {
      inFlight.delete(jobId);
    }
  }

  /** Do these two strings match, in constant time? */
  function keyEquals(given, expected) {
    if (typeof given !== 'string' || !given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(String(expected));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Resolve the admin key from the request header. */
  function isAdmin(req) {
    const header = req.headers && (req.headers['x-admin-key'] || req.headers['X-Admin-Key']);
    if (!header) return false;
    return keyEquals(String(header), adminKey);
  }

  // The files the browser set needs at runtime. Their presence is what
  // "installed" means — the manifest only adds the hash pin.
  const REQUIRED_VENDOR_FILES = [
    'ffmpeg/0.12.10/esm/index.js',
    'core/0.12.6/esm/ffmpeg-core.js',
    'core/0.12.6/esm/ffmpeg-core.wasm',
    'util/0.12.1/esm/index.js',
  ];

  let vendorCache = null;

  function findManifest(vendorRoot) {
    const candidates = [
      path.join(vendorRoot, 'manifest.json'),
      path.join(root, 'vendor', 'manifest.json'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return candidates[0];
  }

  function vendorStatus() {
    if (vendorCache) return vendorCache;
    const vendorRoot = path.join(root, 'vendor', 'ffmpeg');
    const manifestPath = findManifest(vendorRoot);
    let installed = REQUIRED_VENDOR_FILES.every((rel) =>
      fs.existsSync(path.join(vendorRoot, rel))
    );
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
    // When the manifest pins files by hash, they must all be present and
    // match. The manifest may list them as an array or as a path → meta map.
    const entries = [];
    if (Array.isArray(manifest)) {
      for (const item of manifest) {
        entries.push(typeof item === 'string' ? { path: item } : item);
      }
    } else if (manifest && Array.isArray(manifest.files)) {
      for (const item of manifest.files) {
        entries.push(typeof item === 'string' ? { path: item } : item);
      }
    } else if (manifest && manifest.files && typeof manifest.files === 'object') {
      for (const [rel, meta] of Object.entries(manifest.files)) {
        entries.push({ path: rel, ...(meta || {}) });
      }
    }
    if (entries.length > 0) {
      installed =
        installed &&
        entries.every((entry) => {
          const rel = entry && entry.path;
          const expected = entry && (entry.sha256 || entry.hash || null);
          if (!rel) return false;
          const abs = path.join(vendorRoot, rel);
          if (!fs.existsSync(abs)) return false;
          if (!expected) return true;
          try {
            const actual = crypto
              .createHash('sha256')
              .update(fs.readFileSync(abs))
              .digest('hex');
            return actual === expected;
          } catch {
            return false;
          }
        });
    }
    // The manifest path is reported RELATIVE to the root — the absolute path
    // named the home directory on an unauthenticated endpoint (2027-01-01).
    vendorCache = { installed, manifestPath: path.relative(root, manifestPath) };
    return vendorCache;
  }

  async function handleHealth(res) {
    let version = null;
    let binary = null;
    try {
      version = ffmpegVersion();
      // The BASENAME only — /api/health is unauthenticated, and an absolute
      // path named the home directory and the database location (2027-01-01).
      binary = path.basename(ffmpegPath() || '');
    } catch {
      version = null;
    }
    sendJson(res, 200, {
      ok: true,
      ffmpeg: { version, binary },
      credits: { perRender: creditsPerRender },
      vendor: vendorStatus(),
    });
  }

  function jobView(job, progress) {
    return {
      id: job.id,
      status: job.status,
      kind: (job.params && job.params.kind) || job.kind || 'video',
      progress: job.status === 'done' ? 1 : Number(progress || 0),
      error: job.error,
      outputUrl: job.status === 'done' ? `/api/jobs/${job.id}/output` : null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  /** An error that maps to an HTTP status. */
  function httpError(status, message) {
    return Object.assign(new Error(message), { statusCode: status });
  }

  /** Content type for a rendered output, derived from its extension. */
  function outputContentType(filePath) {
    const ext = path.extname(String(filePath || '')).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.png') return 'image/png';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.mov') return 'video/quicktime';
    if (ext === '.webm') return 'video/webm';
    return 'video/mp4';
  }

  /** Decode one base64 upload into { name, buffer }, enforcing the size caps. */
  function decodeUpload(value, label) {
    if (!value || typeof value.dataBase64 !== 'string' || !value.dataBase64) {
      throw httpError(400, `${label} is missing dataBase64`);
    }
    const buffer = Buffer.from(value.dataBase64, 'base64');
    if (buffer.length === 0) {
      throw httpError(400, `${label} decoded to zero bytes`);
    }
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw httpError(400, `${label} is ${buffer.length} bytes (max ${MAX_IMAGE_BYTES})`);
    }
    return {
      name: typeof value.name === 'string' && value.name ? value.name : `${label}.bin`,
      buffer,
    };
  }

  /**
   * Create a job, charge the credits and put it on the render queue.
   * Shared by every render endpoint so the metering rules cannot drift apart.
   */
  function enqueueRenderJob(res, token, { kind, params, payload }) {
    // Read-only lookup: an unknown token is refused, NOT turned into a new
    // user row (a random bearer token used to create one on every call).
    const found = store.findUser(token);
    if (!found) {
      sendError(res, 401, 'unknown bearer token — no credits were granted for it');
      return true;
    }
    const { userId } = found;
    const cost = creditsPerRender;
    const jobId = 'job_' + crypto.randomBytes(10).toString('hex');
    try {
      store.createJob({ id: jobId, userId, params });
    } catch (err) {
      sendError(res, 500, `could not create job: ${err.message}`);
      return true;
    }
    let balance;
    try {
      balance = store.charge(userId, cost, 'job:' + jobId);
    } catch (err) {
      if (err.code === 'insufficient_credits') {
        store.updateJob(jobId, { status: 'failed', error: 'insufficient_credits' });
        sendJson(res, 402, { error: 'insufficient_credits', balance: store.balance(userId) });
        return true;
      }
      sendError(res, 500, `could not charge credits: ${err.message}`);
      return true;
    }

    const job = { jobId, userId, kind, params, payload, cost, progress: 0 };
    queue.push(job);
    inFlight.set(jobId, job);
    pump();

    sendJson(res, 202, {
      jobId,
      status: 'queued',
      kind,
      creditsCharged: cost,
      balance,
    });
    return true;
  }

  async function handle(req, res, url) {
    const parsed = url instanceof URL ? url : new URL(String(url), 'http://localhost');
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const method = (req.method || 'GET').toUpperCase();

    if (!pathname.startsWith('/api')) return false;

    // A preflight no longer grants anything: the pages are same-origin and
    // never preflight, so only a cross-origin caller sends OPTIONS. Answer
    // it without any Access-Control-* headers — the browser then blocks
    // the cross-origin request before it is made.
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }

    const retryAfter = rateLimit(req);
    if (retryAfter !== null) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(retryAfter) });
      res.end(JSON.stringify({ error: `too many requests — try again in ${retryAfter}s` }));
      return true;
    }

    try {
      // The swarm's routes answer first: they own /api/swarm, /api/handoffs,
      // /api/agents and /api/providers.
      if (await handoffRoutes(req, res, parsed)) return true;

      // The dashboard's local Audio AI Tagger: /api/audio-tagger/*.
      if (await audioTaggerRoutes(req, res, parsed)) return true;

      // ---- health -------------------------------------------------------
      if (pathname === '/api/health' && method === 'GET') {
        await handleHealth(res);
        return true;
      }

      // ---- treblo: the liked tracks of a pasted project link ------------
      //
      // The page posts { url } (a treblo.com/editor/<project>/<track> link)
      // and the local tool drives the signed-in Chrome over CDP, reads the
      // project's liked (heart) tracks, downloads each as MP3 to
      // data/treblo/downloads/liked-url/ and answers with links to them.
      //
      // TWO GATES, both load-bearing:
      //   - localhost only. The route reads the artist's Treblo session and
      //     writes files; the server also listens on the LAN (for the phone
      //     dashboard), so a LAN caller is refused with a sentence.
      //   - a custom header the page sends (`x-treblo-liked`). A page on
      //     another origin cannot send it: the router's CORS preflight does
      //     not allow that header, so the browser blocks the request before
      //     it arrives. (A cross-origin JSON POST is otherwise allowed by
      //     the shared `access-control-allow-origin: *`.)
      if (pathname === '/api/treblo/liked' && method === 'POST') {
        if (!SERVE_GUARD.isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
          sendError(res, 403, 'this route only answers on localhost — open http://127.0.0.1:5173/pages/treblo-liked.html');
          return true;
        }
        const marker = req.headers && (req.headers['x-treblo-liked'] || req.headers['X-Treblo-Liked']);
        if (String(marker || '') !== '1') {
          sendError(res, 400, 'missing the x-treblo-liked header — call it from pages/treblo-liked.html');
          return true;
        }
        const body = await readJsonBody(req);
        const link = TREBLO_LINK.parseTrebloLink(body && body.url);
        if (!link.ok) {
          sendError(res, 400, link.message);
          return true;
        }
        const result = await new Promise((resolve) => {
          execFile(
            process.execPath,
            [path.join(root, 'tools', 'treblo-bulk.js'), 'liked', '--url', link.url, '--format', 'mp3', '--json'],
            { cwd: root, timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
            (err, stdout, stderr) => {
              let doc = null;
              try { doc = JSON.parse(String(stdout || '').trim()); } catch { /* not JSON */ }
              resolve({ err, doc, stderr: String(stderr || '') });
            }
          );
        });
        if (!result.doc) {
          const tail = result.stderr.trim().split('\n').slice(-3).join(' | ');
          const why = result.err ? (result.err.message || String(result.err)) : 'the treblo tool printed no JSON';
          sendError(res, 502, `the Treblo tool failed: ${why}${tail ? ` — ${tail}` : ''}`);
          return true;
        }
        if (result.doc.ok === false) {
          sendError(res, 502, result.doc.error || 'the Treblo tool failed');
          return true;
        }
        const rel = path.relative(root, result.doc.outDir || path.join(root, 'data', 'treblo', 'downloads', 'liked-url'));
        const baseHref = '/' + rel.split(path.sep).filter(Boolean).map(encodeURIComponent).join('/');
        const files = (result.doc.files || []).map((f) => ({
          trackId: f.trackId,
          title: f.title,
          file: f.file,
          bytes: f.bytes,
          href: `${baseHref}/${encodeURIComponent(f.file)}`,
        }));
        sendJson(res, 200, {
          ok: true,
          projectId: result.doc.projectId || link.projectId,
          downloaded: result.doc.downloaded || 0,
          failed: result.doc.failed || 0,
          skipped: result.doc.skipped || 0,
          files,
        });
        return true;
      }

      // ---- credits ------------------------------------------------------
      if (pathname === '/api/credits/pricing' && method === 'GET') {
        sendJson(res, 200, {
          creditsPerRender,
          currencies: [{ code: 'credit', amount: creditsPerRender }],
        });
        return true;
      }

      if (pathname === '/api/credits' && method === 'GET') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const found = store.findUser(token);
        if (!found) {
          sendError(res, 401, 'unknown bearer token — no credits were granted for it');
          return true;
        }
        sendJson(res, 200, { userId: found.userId, balance: store.balance(found.userId) });
        return true;
      }

      if (pathname === '/api/credits/grant' && method === 'POST') {
        if (!isAdmin(req)) {
          sendError(res, 401, 'missing or invalid admin key');
          return true;
        }
        const body = await readJsonBody(req);
        const credits = Number(body.credits);
        if (!Number.isInteger(credits) || credits <= 0) {
          sendError(res, 400, 'credits must be a positive integer');
          return true;
        }
        let token = typeof body.token === 'string' ? body.token.trim() : '';
        let generatedToken = null;
        if (!token) {
          token = newToken();
          generatedToken = token;
        }
        const { userId, created } = store.userForToken(token);
        const balance = store.grant(userId, credits, body.reason || 'admin grant');
        const payload = { userId, balance };
        // The raw token is only echoed when the server generated it.
        if (generatedToken) payload.token = generatedToken;
        else payload.token = body.token;
        payload.created = created;
        sendJson(res, 200, payload);
        return true;
      }

      // ---- render -------------------------------------------------------
      if (pathname === '/api/render/images-to-mov' && method === 'POST') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const body = await readJsonBody(req);
        const images = body.images;
        if (!Array.isArray(images) || images.length === 0) {
          sendError(res, 400, 'images must be a non-empty array');
          return true;
        }
        if (images.length > MAX_IMAGES) {
          sendError(res, 400, `too many images: ${images.length} (max ${MAX_IMAGES})`);
          return true;
        }
        const decoded = [];
        let total = 0;
        for (let i = 0; i < images.length; i += 1) {
          const upload = decodeUpload(images[i], `image #${i}`);
          total += upload.buffer.length;
          if (total > MAX_TOTAL_BYTES) {
            sendError(res, 400, `total image size exceeds ${MAX_TOTAL_BYTES} bytes`);
            return true;
          }
          decoded.push({
            name: typeof images[i]?.name === 'string' && images[i].name ? images[i].name : `image-${i}.png`,
            buffer: upload.buffer,
          });
        }

        const params = {
          kind: 'video',
          fps: body.fps === undefined ? 30 : Number(body.fps),
          duration: body.duration === undefined ? 3 : Number(body.duration),
          kenBurns: body.kenBurns === undefined ? 'zoom-in' : String(body.kenBurns),
          width: body.width === undefined ? 1080 : Number(body.width),
          height: body.height === undefined ? 1080 : Number(body.height),
          // The output URL is fixed at /api/jobs/<id>/output, so the
          // container is fixed too.
          container: 'mp4',
          timeoutMs: 10 * 60 * 1000,
          imageCount: decoded.length,
        };

        // Validate through the plan module — its errors map to 400.
        try {
          buildRenderPlan({
            inputNames: decoded.map((_, i) => `img-${i}.png`),
            width: params.width,
            height: params.height,
            fps: params.fps,
            duration: params.duration,
            kenBurns: params.kenBurns,
            container: params.container,
          });
        } catch (err) {
          sendError(res, 400, err.message);
          return true;
        }

        return enqueueRenderJob(res, token, { kind: 'video', params, payload: { images: decoded } });
      }

      // ---- render: thumbnail -------------------------------------------
      if (pathname === '/api/render/thumbnail' && method === 'POST') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const body = await readJsonBody(req);
        const image = decodeUpload(body.image, 'image');
        const params = {
          kind: 'thumbnail',
          width: body.width === undefined ? 1080 : Number(body.width),
          height: body.height === undefined ? 1080 : Number(body.height),
          quality: body.quality === undefined ? 2 : Number(body.quality),
          timeoutMs: 5 * 60 * 1000,
        };
        try {
          buildThumbnailPlan({
            inputName: 'image.png',
            width: params.width,
            height: params.height,
            quality: params.quality,
          });
        } catch (err) {
          sendError(res, 400, err.message);
          return true;
        }
        return enqueueRenderJob(res, token, { kind: 'thumbnail', params, payload: { image } });
      }

      // ---- render: clip -------------------------------------------------
      if (pathname === '/api/render/clip' && method === 'POST') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const body = await readJsonBody(req);
        const video = decodeUpload(body.video, 'video');
        const params = {
          kind: 'clip',
          startSec: Number(body.startSec),
          endSec: Number(body.endSec),
          container: 'mp4',
          timeoutMs: 10 * 60 * 1000,
        };
        try {
          buildClipPlan({
            inputName: 'clip.mp4',
            startSec: params.startSec,
            endSec: params.endSec,
            container: params.container,
          });
        } catch (err) {
          sendError(res, 400, err.message);
          return true;
        }
        return enqueueRenderJob(res, token, { kind: 'clip', params, payload: { video } });
      }

      // ---- MJ console: the saved-prompt library ------------------------
      //
      // These routes are LOCAL by design. The prompt library is the
      // artist's private working material (data/mj/prompts.json is
      // gitignored), and the twin is local-first: nothing here talks to
      // a third-party service, and no credentials are involved.
      //
      // The routes are deliberately NOT metered: a render costs compute,
      // but writing a prompt to a local file costs nothing. The render
      // endpoints above are the metered surface.
      {
        // The MJ console's routes are LOCAL ONLY (added 2027-01-01). The
        // prompt library is the artist's private working material and
        // these routes had no auth at all: a LAN caller could read, add
        // and delete prompts; any website could reach them through the
        // old CORS wildcard. Now: loopback only, and a write must carry
        // application/json — which a cross-origin page cannot send
        // without a preflight that is no longer granted.
        if (pathname === '/api/mj' || pathname.startsWith('/api/mj/')) {
          if (!isLocalCaller(req)) {
            sendError(res, 403, 'this route only answers on localhost — open http://127.0.0.1:5173/pages/mj-console.html');
            return true;
          }
          if (method !== 'GET' && method !== 'HEAD' && !isJsonWrite(req)) {
            sendError(res, 415, 'a write must be application/json');
            return true;
          }
        }

        // The composer — no write, no side effect. The browser can do
        // this locally too (it loads the same lib/mj-flags.js), so this
        // route exists for the CLI and for any client that would rather
        // ask the server than duplicate the rules.
        if (pathname === '/api/mj/compose' && method === 'POST') {
          const body = await readJsonBody(req);
          const raw = String(body.prompt == null ? '' : body.prompt);
          const split = splitAr(raw);
          const ar = split.ar || (body.ar ? String(body.ar).trim() : '') || null;
          // The SAME defaults the store composes with. The caller may
          // override them (the CLI passes the config's own string), but
          // the default must not differ between the two paths — a
          // composed command that differs depending on which route made
          // it is exactly the "two sources of truth" bug this console
          // exists to avoid.
          const defaults = typeof body.defaults === 'string' ? body.defaults : DEFAULT_ARGS;
          const composed = buildFullPrompt(split.text, ar, defaults);
          const violations = findViolations(split.text);
          sendJson(res, 200, {
            composed,
            ar,
            prompt: split.text,
            violations,
            clean: violations.length === 0,
          });
          return true;
        }

        // The library.
        if (pathname === '/api/mj/prompts' && method === 'GET') {
          sendJson(res, 200, promptStore.list());
          return true;
        }

        if (pathname === '/api/mj/prompts' && method === 'POST') {
          const body = await readJsonBody(req);
          try {
            const saved = promptStore.add(body);
            sendJson(res, 201, { prompt: saved });
            return true;
          } catch (err) {
            const status = err && err.statusCode ? err.statusCode : 400;
            sendError(res, status, err && err.message ? err.message : 'could not save the prompt', {
              violations: (err && err.details && err.details.violations) || undefined,
            });
            return true;
          }
        }

        // Remove one prompt.
        const promptIdMatch = pathname.match(/^\/api\/mj\/prompts\/([^/]+)$/);
        if (promptIdMatch && method === 'DELETE') {
          const id = decodeURIComponent(promptIdMatch[1]);
          const removed = promptStore.remove(id);
          if (!removed) {
            sendError(res, 404, `no prompt with id ${id}`);
            return true;
          }
          sendJson(res, 200, { removed: true, id });
          return true;
        }

        // The library as a MJ prompt PACK — the file format the watcher
        // parses. This is the bridge from the console to the pipeline.
        if (pathname === '/api/mj/pack' && method === 'GET') {
          const title = parsed.searchParams.get('title') || 'Saved prompts';
          const ids = parsed.searchParams.get('ids');
          const selected = ids ? ids.split(',').filter(Boolean) : null;
          const pack = promptStore.toPack({ title, ids: selected });
          sendJson(res, 200, { pack, title, count: selected ? selected.length : promptStore.list().totals.prompts });
          return true;
        }
      }

      // ---- jobs ---------------------------------------------------------
      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (jobMatch && method === 'GET') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const found = store.findUser(token);
        if (!found) {
          sendError(res, 401, 'unknown bearer token');
          return true;
        }
        const job = store.getJob(jobMatch[1]);
        if (!job) {
          sendError(res, 404, 'job not found');
          return true;
        }
        if (job.userId !== found.userId) {
          sendError(res, 403, 'not your job');
          return true;
        }
        const pending = inFlight.get(job.id);
        const progress = pending ? pending.progress : job.status === 'done' ? 1 : 0;
        sendJson(res, 200, jobView(job, progress));
        return true;
      }

      const outputMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/output(\.[a-z0-9]+)?$/);
      if (outputMatch && method === 'GET') {
        const token = bearerToken(req);
        if (!token) {
          sendError(res, 401, 'missing bearer token');
          return true;
        }
        const found = store.findUser(token);
        if (!found) {
          sendError(res, 401, 'unknown bearer token');
          return true;
        }
        const job = store.getJob(outputMatch[1]);
        if (!job) {
          sendError(res, 404, 'job not found');
          return true;
        }
        if (job.userId !== found.userId) {
          sendError(res, 403, 'not your job');
          return true;
        }
        if (job.status !== 'done' || !job.outputPath) {
          sendError(res, 404, 'job output is not ready');
          return true;
        }
        let stat;
        try {
          stat = fs.statSync(job.outputPath);
        } catch {
          sendError(res, 404, 'job output file is missing');
          return true;
        }
        res.writeHead(200, {
          'content-type': outputContentType(job.outputPath),
          'content-length': stat.size,
        });
        // Written chunk by chunk (not via pipe) so the router also works with
        // a plain mock response object in tests.
        await new Promise((resolve, reject) => {
          const stream = fs.createReadStream(job.outputPath);
          stream.on('data', (chunk) => {
            res.write(chunk);
            if (typeof res.pause === 'function' && typeof res.once === 'function') {
              if (res.writableNeedDrain) {
                stream.pause();
                res.once('drain', () => stream.resume());
              }
            }
          });
          stream.on('error', reject);
          stream.on('end', resolve);
        });
        res.end();
        return true;
      }

      sendError(res, 404, `unknown API route: ${method} ${pathname}`);
      return true;
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      sendError(res, status, err && err.message ? err.message : 'internal error');
      return true;
    }
  }

  return {
    handle,
    store,
    root,
    dbPath,
    creditsPerRender,
    adminKey,
    jobsDir,
    /** Exposed for tests/cleanup. */
    close() {
      store.close();
      audioTaggerRoutes.close().catch(() => {});
    },
  };
}
