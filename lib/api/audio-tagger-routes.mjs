// lib/api/audio-tagger-routes.mjs — the Audio AI Tagger tool's HTTP surface.
//
// LOCAL-ONLY, UNMETERED. Unlike the render API (bearer token + credits),
// this is a personal tool on 127.0.0.1:5173: the dashboard drags files in,
// the server tags them on this machine and hands the tagged copies back.
// Because it spends CPU and reads user files, it refuses any caller that is
// not on the loopback interface (and any request carrying a forwarding
// header — i.e. proxied from outside).
//
// Routes (all under /api/audio-tagger):
//   GET  /status            ready? venv? model cached? device? limits?
//   POST /tag               {name, dataBase64, threshold, maxTags} -> report
//   POST /cover             {id, regenerate?} -> generate cover art from the
//                           file's tags (local FLUX.2), embed it as ID3 APIC
//   GET  /cover/<id>        the generated cover PNG (inline; ?download=1)
//   GET  /file/<id>         the tagged MP3, under its album-track name
//   GET  /bundle?ids=a,b    one zip of the tagged files (+ cover PNGs)
//
// Mounted by lib/api/router.mjs in front of the other API routes.

import fs from 'node:fs';
import path from 'node:path';
import {
  createAudioTaggerClient,
  DEFAULT_THRESHOLD,
  DEFAULT_MAX_TAGS,
  MAX_TAGS,
  MAX_AUDIO_BYTES,
  SUPPORTED_EXTENSIONS,
} from '../audio-tagger-client.mjs';
import { createCoverGeneratorClient } from '../cover-generator-client.mjs';

const MAX_BUNDLE_IDS = 200;

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

function readJsonBody(req, limitBytes) {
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
        try { req.destroy(); } catch { /* mock req */ }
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

function isLoopbackAddress(addr) {
  if (!addr) return false;
  const a = String(addr);
  return a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.');
}

/** Default locality rule for a real request; overridable for tests. */
export function defaultIsLocal(req) {
  const headers = req && req.headers ? req.headers : {};
  const fwd = headers['x-forwarded-for'] || headers['X-Forwarded-For'] || headers.forwarded;
  if (fwd) return false;
  const sock = req && req.socket;
  // A real node request always carries a socket. Requests built by unit
  // tests without one are treated as local; real network callers are not.
  if (!sock || !sock.remoteAddress) return true;
  return isLoopbackAddress(sock.remoteAddress);
}

function contentDisposition(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(String(name))}`;
}

function audioContentType(name) {
  const ext = String(name).toLowerCase().slice(String(name).lastIndexOf('.'));
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav' || ext === '.wave') return 'audio/wav';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.m4a' || ext === '.mp4') return 'audio/mp4';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.aif' || ext === '.aiff') return 'audio/aiff';
  return 'application/octet-stream';
}

async function streamFile(res, filePath, headers) {
  const stat = await fs.promises.stat(filePath);
  res.writeHead(200, { ...headers, 'content-length': stat.size, 'cache-control': 'no-store' });
  // Chunked write rather than pipe so a plain mock response works in tests.
  for await (const chunk of fs.createReadStream(filePath)) {
    res.write(chunk);
  }
  res.end();
}

export function createAudioTaggerRoutes(opts = {}) {
  const root = opts.root || process.cwd();
  const maxBytes = opts.maxBytes ?? MAX_AUDIO_BYTES;
  const bodyLimit = Math.ceil(maxBytes * 1.4) + 64 * 1024;
  const isLocal = opts.isLocal || defaultIsLocal;
  const tagger = opts.client || createAudioTaggerClient({ root, ...(opts.clientOptions || {}) });
  const coverClient = opts.coverClient || createCoverGeneratorClient({
    root,
    dataDir: tagger.dataDir,
    ...(opts.coverClientOptions || {}),
  });

  async function handle(req, res, url) {
    const parsed = url instanceof URL ? url : new URL(String(url), 'http://localhost');
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const method = (req.method || 'GET').toUpperCase();
    if (pathname !== '/api/audio-tagger' && !pathname.startsWith('/api/audio-tagger/')) return false;

    if (!isLocal(req)) {
      sendError(res, 403, 'this tool is local-only — open http://127.0.0.1:5173/pages/dashboard.html on the machine running the server');
      return true;
    }

    try {
      if (pathname === '/api/audio-tagger/status' && method === 'GET') {
        const state = await tagger.status();
        sendJson(res, 200, {
          ...state,
          limits: {
            maxBytes,
            maxTags: MAX_TAGS,
            defaultThreshold: DEFAULT_THRESHOLD,
            defaultMaxTags: DEFAULT_MAX_TAGS,
            extensions: [...SUPPORTED_EXTENSIONS],
          },
        });
        return true;
      }

      if (pathname === '/api/audio-tagger/tag' && method === 'POST') {
        const body = await readJsonBody(req, bodyLimit);
        const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'audio.mp3';
        if (typeof body.dataBase64 !== 'string' || !body.dataBase64) {
          sendError(res, 400, 'missing dataBase64');
          return true;
        }
        const buffer = Buffer.from(body.dataBase64, 'base64');
        if (buffer.length === 0) {
          sendError(res, 400, 'dataBase64 decoded to zero bytes');
          return true;
        }
        if (buffer.length > maxBytes) {
          sendError(res, 400, `file is ${buffer.length} bytes (max ${maxBytes})`);
          return true;
        }
        const threshold = body.threshold === undefined ? DEFAULT_THRESHOLD : Number(body.threshold);
        const maxTags = body.maxTags === undefined ? DEFAULT_MAX_TAGS : Number(body.maxTags);
        let result;
        try {
          result = await tagger.tag({ name, buffer, threshold, maxTags, rename: body.rename !== false });
        } catch (err) {
          if (err && err.code === 'TAGGER_UNAVAILABLE') {
            sendError(res, 503, err.message, { hint: err.message });
            return true;
          }
          throw err;
        }
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/audio-tagger/cover' && method === 'POST') {
        const body = await readJsonBody(req, 64 * 1024);
        const id = typeof body.id === 'string' ? body.id : '';
        if (!/^[a-f0-9]{16,64}$/.test(id)) {
          sendError(res, 400, 'id of a tagged file is required');
          return true;
        }
        const hit = await tagger.lookup(id);
        if (!hit) {
          sendError(res, 404, 'tagged file not found (it may have expired) — tag the file again');
          return true;
        }
        const meta = hit.meta;
        if (meta.cover && !body.regenerate) {
          sendJson(res, 200, {
            coverUrl: meta.cover.url,
            downloadUrl: meta.cover.downloadUrl,
            prompt: meta.cover.prompt,
            model: meta.cover.model,
            width: meta.cover.width,
            height: meta.cover.height,
            seed: meta.cover.seed,
            fake: Boolean(meta.cover.fake),
            embedded: Boolean(meta.cover.embedded),
            cached: true,
          });
          return true;
        }
        if (!Array.isArray(meta.tags) || !meta.tags.length) {
          sendError(res, 400, 'this file has no tags — raise the threshold or tag it again; a cover is drawn from the tags');
          return true;
        }
        const coverFile = path.join(path.dirname(hit.path), 'cover.png');
        let result;
        try {
          result = await coverClient.generate({
            tags: meta.tags,
            title: meta.albumTitle || meta.name.replace(/\.[^.]+$/, ''),
            out: coverFile,
            width: body.width,
            height: body.height,
            steps: body.steps,
            seed: body.seed === undefined ? undefined : Number(body.seed),
            guidance: body.guidance,
          });
        } catch (err) {
          if (err && err.code === 'COVER_UNAVAILABLE') {
            sendError(res, 503, err.message, { hint: err.message });
            return true;
          }
          throw err;
        }
        let embed = { embedded: false, reason: 'not embedded' };
        try {
          embed = await tagger.embedCover(hit.path, coverFile, 'image/png');
        } catch (err) {
          // The cover image exists; report honestly that embedding failed.
          embed = { embedded: false, reason: err && err.message ? err.message : String(err) };
        }
        meta.cover = {
          file: 'cover.png',
          url: `/api/audio-tagger/cover/${id}`,
          downloadUrl: `/api/audio-tagger/cover/${id}?download=1`,
          prompt: result.prompt,
          model: result.model,
          width: result.width,
          height: result.height,
          seed: result.seed,
          fake: Boolean(result.fake),
          embedded: Boolean(embed.embedded),
          embedField: embed.field || embed.reason || '',
          generatedAt: new Date().toISOString(),
        };
        await tagger.writeMeta(id, meta);
        sendJson(res, 200, {
          coverUrl: meta.cover.url,
          downloadUrl: meta.cover.downloadUrl,
          prompt: meta.cover.prompt,
          model: meta.cover.model,
          width: meta.cover.width,
          height: meta.cover.height,
          seed: meta.cover.seed,
          fake: meta.cover.fake,
          embedded: meta.cover.embedded,
          cached: false,
        });
        return true;
      }

      const coverMatch = pathname.match(/^\/api\/audio-tagger\/cover\/([a-f0-9]{16,64})$/);
      if (coverMatch && (method === 'GET' || method === 'HEAD')) {
        const hit = await tagger.lookup(coverMatch[1]);
        if (!hit) {
          sendError(res, 404, 'tagged file not found (it may have expired) — tag the file again');
          return true;
        }
        const coverFile = hit.meta.cover
          ? path.join(path.dirname(hit.path), hit.meta.cover.file || 'cover.png')
          : '';
        if (!coverFile || !fs.existsSync(coverFile)) {
          sendError(res, 404, 'no cover has been generated for this file yet');
          return true;
        }
        const download = parsed.searchParams.get('download') === '1';
        const coverName = `${hit.meta.albumTitle || hit.meta.name.replace(/\.[^.]+$/, '')}-cover.png`;
        const headers = { 'content-type': 'image/png' };
        if (download) headers['content-disposition'] = contentDisposition(coverName);
        if (method === 'HEAD') {
          res.writeHead(200, { ...headers, 'content-length': fs.statSync(coverFile).size });
          res.end();
          return true;
        }
        await streamFile(res, coverFile, headers);
        return true;
      }

      const fileMatch = pathname.match(/^\/api\/audio-tagger\/file\/([a-f0-9]{16,64})$/);
      if (fileMatch && (method === 'GET' || method === 'HEAD')) {
        const hit = await tagger.lookup(fileMatch[1]);
        if (!hit) {
          sendError(res, 404, 'tagged file not found (it may have expired) — tag the file again');
          return true;
        }
        if (method === 'HEAD') {
          res.writeHead(200, {
            'content-type': audioContentType(hit.meta.name),
            'content-length': hit.size,
            'content-disposition': contentDisposition(hit.meta.name),
          });
          res.end();
          return true;
        }
        await streamFile(res, hit.path, {
          'content-type': audioContentType(hit.meta.name),
          'content-disposition': contentDisposition(hit.meta.name),
          'x-audio-tagger-id': hit.meta.id,
        });
        return true;
      }

      if (pathname === '/api/audio-tagger/bundle' && (method === 'GET' || method === 'HEAD')) {
        const ids = (parsed.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) {
          sendError(res, 400, 'ids must name at least one tagged file');
          return true;
        }
        if (ids.length > MAX_BUNDLE_IDS) {
          sendError(res, 400, `too many ids (max ${MAX_BUNDLE_IDS})`);
          return true;
        }
        let bundle;
        try {
          bundle = await tagger.bundle(ids);
        } catch (err) {
          if (err && err.code === 'TAGGER_UNAVAILABLE') {
            sendError(res, 503, err.message);
            return true;
          }
          throw err;
        }
        if (method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': bundle.size,
            'content-disposition': contentDisposition('tagged-audio.zip'),
          });
          res.end();
          return true;
        }
        await streamFile(res, bundle.path, {
          'content-type': 'application/zip',
          'content-disposition': contentDisposition('tagged-audio.zip'),
          'x-audio-tagger-count': String(bundle.count),
        });
        return true;
      }

      if (pathname === '/api/audio-tagger' || pathname === '/api/audio-tagger/') {
        sendJson(res, 200, {
          tool: 'audio-ai-tagger',
          routes: ['GET /api/audio-tagger/status', 'POST /api/audio-tagger/tag', 'GET /api/audio-tagger/file/<id>', 'GET /api/audio-tagger/bundle?ids=…'],
        });
        return true;
      }

      sendError(res, 404, `unknown audio-tagger route: ${method} ${pathname}`);
      return true;
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      sendError(res, status, err && err.message ? err.message : 'internal error');
      return true;
    }
  }

  return Object.assign(handle, {
    handle,
    client: tagger,
    coverClient,
    async close() {
      await Promise.allSettled([tagger.close(), coverClient.close()]);
    },
  });
}
