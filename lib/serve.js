#!/usr/bin/env node
// lib/serve.js
//
// Sprint 0.22 — minimal static file server for the repo root.
// Replaces `python3 -m http.server` as the LaunchAgent's program.
//
// Why: macOS TCC grants filesystem access per-binary. Under launchd,
// `node` (from ~/.hermes) is allowed to read ~/Documents, while
// /usr/bin/python3 and /bin/ls are not — a python-based server
// returns 404 for every path because its chdir() into the repo is
// denied with `Operation not permitted`. Node already has the grant,
// so serving from Node keeps the same port + contract with no
// extra permission setup and no dependencies.
//
// Usage:
//   node lib/serve.js                 # 0.0.0.0:5173, repo root
//   node lib/serve.js --port 8080
//   node lib/serve.js --root /path    # alternate doc root
//
// Pure Node, no deps. Read-only: GET/HEAD only.

'use strict';

const { parseRange } = require('./http-range.js');
// Which paths the static server may answer — an allowlist, not the whole
// repo tree. The server is reachable from the LAN (the phone), so the
// sweep of 2027-01-01 found /.git, data/credits.sqlite and friends being
// served. See lib/serve-paths.js for the rules and the evidence.
const { isServablePath, escapeHtml } = require('./serve-paths.js');

const http = require('node:http');
const fs   = require('node:fs');
const path = require('node:path');
const url  = require('node:url');

// Sent on every static response. nosniff stops a JSON/text file being
// sniffed into HTML and run; no-referrer keeps the URL (which may carry a
// key on the swarm page) out of outbound links; frame-ancestors keeps
// another origin from framing the twin's pages.
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "frame-ancestors 'self'",
};

const ROOT = path.resolve(__dirname, '..');

const ARGV = process.argv.slice(2);
function flag(names, fallback) {
  for (const name of names) {
    const i = ARGV.indexOf(name);
    if (i !== -1 && ARGV[i + 1]) return ARGV[i + 1];
  }
  return fallback;
}
const PORT = parseInt(flag(['--port'], process.env.PORT || '5173'), 10);
// `--bind` is accepted as an alias for `--host` so the LaunchAgent's
// python-era arguments keep working verbatim.
const HOST = flag(['--host', '--bind'], process.env.HOST || '0.0.0.0');
const DOC_ROOT = path.resolve(flag(['--root'], ROOT));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  // The vendored ffmpeg core is a .wasm file. WebAssembly.instantiateStreaming
  // refuses anything but application/wasm, so this MIME type is load-bearing.
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
  '.otf':  'font/otf',
  '.txt':  'text/plain; charset=utf-8',
  '.md':   'text/plain; charset=utf-8',
  '.csv':  'text/csv; charset=utf-8',
  '.mid':  'audio/midi',
  '.midi': 'audio/midi',
  '.mp3':  'audio/mpeg',
  '.wav':  'audio/wav',
  '.mp4':  'video/mp4',
  '.mov':  'video/quicktime',
  '.pdf':  'application/pdf',
  '.xml':  'application/xml; charset=utf-8',
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
};

function log(msg) { process.stdout.write(`[serve] ${msg}\n`); }

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  if (body == null) res.end();
  else res.end(body);
}

function notFound(res, pathname) {
  send(res, 404, { 'content-type': 'text/plain; charset=utf-8' },
    `404 Not Found: ${pathname}\n`);
}

// ---------------------------------------------------------------------------
// Metered media API (/api/...)
//
// The API is an ES module, so it is loaded with a dynamic import and created
// once, then reused for every request. The router owns its own method and
// auth checks; the static file server below only serves GET/HEAD.
// ---------------------------------------------------------------------------
const CREDITS_PER_RENDER = Number(process.env.CREDITS_PER_RENDER || 1);

// The admin key and the bind rule live in lib/serve-guard.js — a pure
// module, so the rule can be tested without a socket. See that file for
// why the server may be reachable from the network only with a REAL
// admin key.
const { resolveAdminKey, bindCheck, defaultKeyFile } = require('./serve-guard.js');

const ADMIN = resolveAdminKey();
const ADMIN_KEY = ADMIN.key;
const ADMIN_KEY_SOURCE = ADMIN.source;

let apiRouterPromise = null;

/** Load and create the API router exactly once. */
function getApiRouter() {
  if (!apiRouterPromise) {
    apiRouterPromise = import('./api/router.mjs').then(({ createApiRouter }) =>
      createApiRouter({
        root: DOC_ROOT,
        dbPath: path.join(DOC_ROOT, 'data', 'credits.sqlite'),
        creditsPerRender: CREDITS_PER_RENDER,
        adminKey: ADMIN_KEY,
        // The MJ console's prompt library. Overridable so the e2e spec
        // can point it at a scratch file instead of the artist's real
        // library.
        promptStorePath: process.env.MJ_PROMPT_STORE || undefined,
      })
    );
  }
  return apiRouterPromise;
}

function listDir(res, dirPath, pathname) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    .filter(e => !e.name.startsWith('.'))
    .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));

  // The pathname is printed into the heading. It is decoded from the URL,
  // so it is attacker-controlled text: escape it (a sweep showed
  // /lib/render/%3Cimg…%3E/.. rendered a live <img onerror>).
  const safePath = escapeHtml(pathname);
  const base = pathname.endsWith('/') ? pathname : pathname + '/';
  const rows = entries.map(e => {
    const name = e.name + (e.isDirectory() ? '/' : '');
    const href = base + encodeURIComponent(e.name) + (e.isDirectory() ? '/' : '');
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(name)}</a></li>`;
  }).join('\n');

  const html = `<!doctype html>
<meta charset="utf-8">
<title>${safePath}</title>
<style>
  body { font: 14px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 2rem; }
  h1 { font-size: 1rem; font-weight: 600; }
  ul { list-style: none; padding: 0; }
  li { padding: 2px 0; }
  a { text-decoration: none; }
  a:hover { text-decoration: underline; }
</style>
<h1>Index of ${safePath}</h1>
<ul>
${rows}
</ul>`;
  send(res, 200, {
    'content-type': 'text/html; charset=utf-8',
    // A listing is text, links and a small inline style — nothing else.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
  }, html);
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(url.parse(req.url).pathname || '/');
  } catch {
    send(res, 400, { 'content-type': 'text/plain' }, 'Bad Request\n');
    return;
  }

  // The API handles its own methods (POST for jobs, GET for reads) and its own
  // auth, so it is routed before the static server's GET/HEAD restriction.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    try {
      const router = await getApiRouter();
      const handled = await router.handle(req, res, new URL(req.url, 'http://localhost'));
      if (!handled) notFound(res, pathname);
    } catch (err) {
      const message = err && err.message ? err.message : 'internal error';
      send(res, 500, { 'content-type': 'application/json' }, JSON.stringify({ error: message }));
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { 'content-type': 'text/plain', allow: 'GET, HEAD' }, 'Method Not Allowed\n');
    return;
  }

  // The static allowlist. Anything not on the list is a 404 — not a 403,
  // so the answer does not confirm what local state exists. The requested
  // pathname is checked, and the resolved target is checked again below.
  if (!isServablePath(pathname)) {
    notFound(res, pathname);
    return;
  }

  // Resolve inside DOC_ROOT; reject traversal outside it.
  const target = path.resolve(DOC_ROOT, '.' + pathname);
  if (target !== DOC_ROOT && !target.startsWith(DOC_ROOT + path.sep)) {
    send(res, 403, { 'content-type': 'text/plain' }, 'Forbidden\n');
    return;
  }
  // Belt and braces: the resolved path relative to DOC_ROOT must pass the
  // same allowlist (a bit of URL folding can turn a clean-looking request
  // into a target the first check did not see).
  const relTarget = path.relative(DOC_ROOT, target).split(path.sep).join('/');
  if (relTarget && !isServablePath('/' + relTarget)) {
    notFound(res, pathname);
    return;
  }

  let stat;
  try { stat = fs.statSync(target); }
  catch { notFound(res, pathname); return; }

  if (stat.isDirectory()) {
    const index = path.join(target, 'index.html');
    if (fs.existsSync(index)) {
      // Serve the directory index.
      stat = fs.statSync(index);
      const body = req.method === 'HEAD' ? null : fs.readFileSync(index);
      send(res, 200, {
        'content-type': MIME['.html'],
        'content-length': stat.size,
        'cache-control': 'no-cache',
      }, body);
      return;
    }
    if (req.method === 'HEAD') {
      send(res, 200, { 'content-type': MIME['.html'] });
      return;
    }
    listDir(res, target, pathname);
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  // Catalogs are rebuilt by the watchers; never let a proxy or the
  // browser serve a stale one. The panel also cache-busts with ?_=...
  const cache = ext === '.json' ? 'no-store' : 'no-cache';

  // Range requests. Every real host (GitHub Pages, Vercel) answers
  // `Range: bytes=...` with 206; without it a <video>/<audio> element
  // aborts its own request mid-stream and logs a console error. So the
  // local server has to do the same or it is not a faithful stand-in.
  // Parsing lives in lib/http-range.js so it is testable without a socket.
  const range = parseRange(req.headers.range, stat.size);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
    res.end();
    return;
  }

  if (range) {
    res.writeHead(206, {
      ...SECURITY_HEADERS,
      'content-type': type,
      'content-length': range.end - range.start + 1,
      'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'accept-ranges': 'bytes',
      'cache-control': cache,
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const rs = fs.createReadStream(target, { start: range.start, end: range.end });
    rs.on('error', () => { try { res.destroy(); } catch {} });
    rs.pipe(res);
    res.on('close', () => { try { rs.destroy(); } catch {} });
    return;
  }

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': type,
    'content-length': stat.size,
    'accept-ranges': 'bytes',
    'cache-control': cache,
  });
  if (req.method === 'HEAD') { res.end(); return; }

  const stream = fs.createReadStream(target);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);

  res.on('close', () => { try { stream.destroy(); } catch {} });
});


server.on('error', (err) => {
  log(`FATAL: ${err.code || ''} ${err.message}`);
  process.exit(1);
});

// The bind check, BEFORE the listen. A server that cannot be reached
// from the network is a limitation; a server that CAN, with the default
// admin key, is a hole.
const bind = bindCheck({
  host: HOST,
  adminKey: ADMIN_KEY,
  adminKeySource: ADMIN_KEY_SOURCE,
  keyFile: process.env.ADMIN_KEY_FILE || defaultKeyFile(),
});
if (!bind.ok) {
  log(`FATAL: ${bind.reason}`);
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  log(`serving ${DOC_ROOT} on http://${HOST}:${PORT}`);
  log(`API base URL: http://${HOST}:${PORT}/api (admin key source: ${ADMIN_KEY_SOURCE})`);
  // Create the router at startup so the first request does not pay for the
  // module load, and so a broken configuration is reported immediately.
  getApiRouter().catch((err) => {
    log(`API router failed to start: ${err && err.message ? err.message : err}`);
  });
});

let shuttingDown = false;
function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`stopping (${sig})`);
  server.close(() => process.exit(0));
  // Don't hang on keep-alive sockets.
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
