// lib/api/audio-tagger-routes.test.mjs — tests for the dashboard's Audio AI Tagger API.
//
// No Python, no model, no network: the worker is e2e/fixtures/audio-tagger-fake-worker.mjs
// (same JSON-lines protocol as worker.py) driven through the real client.
// What is pinned here:
//
//   * it is LOCAL-ONLY — a LAN caller or a forwarded request gets 403;
//   * uploads are validated (format, size, threshold, maxTags) with 400s;
//   * tag -> download -> bundle round-trips bytes and headers;
//   * a crashed worker is reported honestly and the NEXT request respawns it;
//   * a missing venv is a 503 with the setup command, not a silent hang.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { createAudioTaggerRoutes } from './audio-tagger-routes.mjs';
import { createAudioTaggerClient } from '../audio-tagger-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const FAKE_WORKER = path.join(ROOT, 'e2e', 'fixtures', 'audio-tagger-fake-worker.mjs');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${e && e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeReq(method, { body = null, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const req = Readable.from(body === null ? [] : [Buffer.from(body)]);
  req.method = method;
  req.headers = headers;
  if (remoteAddress === null) req.socket = null;
  else req.socket = { remoteAddress };
  return req;
}

function makeRes() {
  const res = { statusCode: 0, headers: {}, chunks: [], ended: false };
  res.writeHead = (status, headers = {}) => { res.statusCode = status; res.headers = headers; };
  res.write = (chunk) => { res.chunks.push(Buffer.from(chunk)); return true; };
  res.end = (chunk = '') => {
    if (chunk) res.chunks.push(Buffer.from(chunk));
    res.ended = true;
  };
  Object.defineProperty(res, 'bodyBuffer', { get: () => Buffer.concat(res.chunks) });
  Object.defineProperty(res, 'body', { get: () => res.bodyBuffer.toString('utf8') });
  res.json = () => JSON.parse(res.body);
  return res;
}

const MP3_BYTES = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00' + 'FAKE-MP3-PAYLOAD-'.repeat(20));

async function call(handle, method, url, opts = {}) {
  const req = makeReq(method, opts);
  const res = makeRes();
  const handled = await handle(req, res, new URL(url, 'http://127.0.0.1'));
  return { handled, res };
}

async function postTag(handle, body, opts = {}) {
  return call(handle, 'POST', '/api/audio-tagger/tag', {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: JSON.stringify(body),
  });
}

const dataDir = tmpDir('aitag-routes-data-');
const routes = createAudioTaggerRoutes({
  root: ROOT,
  clientOptions: { dataDir, workerCommand: [process.execPath, FAKE_WORKER], prune: false },
});

try {
  console.log('\n[audio-tagger-routes.test]');

  await check('status answers ready with the fake worker and limits', async () => {
    const { handled, res } = await call(routes, 'GET', '/api/audio-tagger/status');
    assert(handled === true, 'route not handled');
    assert(res.statusCode === 200, `status ${res.statusCode}`);
    const j = res.json();
    assert(j.ready === true && j.fake === true, `not ready: ${JSON.stringify(j)}`);
    assert(j.modelId === 'MIT/ast-finetuned-audioset-10-10-0.4593', 'model id');
    assert(j.limits.defaultThreshold === 0.08 && j.limits.defaultMaxTags === 24, 'defaults');
    assert(j.limits.maxTags === 30 && j.limits.extensions.includes('.mp3'), 'limits');
  });

  await check('a route outside the prefix is not claimed', async () => {
    const { handled } = await call(routes, 'GET', '/api/health');
    assert(handled === false, 'claimed a foreign route');
  });

  await check('a LAN caller is refused with 403 and a sentence', async () => {
    const { res } = await call(routes, 'GET', '/api/audio-tagger/status', { remoteAddress: '192.168.1.42' });
    assert(res.statusCode === 403, `status ${res.statusCode}`);
    assert(/local-only/.test(res.json().error), res.body);
  });

  await check('a forwarded request is refused even from loopback', async () => {
    const { res } = await call(routes, 'GET', '/api/audio-tagger/status', {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    assert(res.statusCode === 403, `status ${res.statusCode}`);
  });

  await check('loopback v4, v6-mapped and ::1 are accepted', async () => {
    for (const addr of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
      const { res } = await call(routes, 'GET', '/api/audio-tagger/status', { remoteAddress: addr });
      assert(res.statusCode === 200, `${addr} -> ${res.statusCode}`);
    }
  });

  await check('missing dataBase64 is a 400', async () => {
    const { res } = await postTag(routes, { name: 'a.mp3' });
    assert(res.statusCode === 400 && /dataBase64/.test(res.json().error), res.body);
  });

  await check('a non-audio extension is a 400 naming the supported formats', async () => {
    const { res } = await postTag(routes, { name: 'notes.txt', dataBase64: MP3_BYTES.toString('base64') });
    assert(res.statusCode === 400 && /unsupported audio format/.test(res.json().error), res.body);
    assert(/\.mp3/.test(res.json().error), 'should list .mp3');
  });

  await check('bad threshold and maxTags are 400s', async () => {
    const b64 = MP3_BYTES.toString('base64');
    for (const bad of [{ threshold: 0 }, { threshold: 1.5 }, { threshold: 'x' }]) {
      const { res } = await postTag(routes, { name: 'a.mp3', dataBase64: b64, ...bad });
      assert(res.statusCode === 400 && /threshold/.test(res.json().error), `threshold ${JSON.stringify(bad)} -> ${res.statusCode} ${res.body}`);
    }
    for (const bad of [{ maxTags: 0 }, { maxTags: 31 }, { maxTags: 1.5 }]) {
      const { res } = await postTag(routes, { name: 'a.mp3', dataBase64: b64, ...bad });
      assert(res.statusCode === 400 && /maxTags/.test(res.json().error), `maxTags ${JSON.stringify(bad)} -> ${res.statusCode} ${res.body}`);
    }
  });

  await check('invalid JSON is a 400', async () => {
    const { res } = await call(routes, 'POST', '/api/audio-tagger/tag', { body: '{not json', headers: { 'content-type': 'application/json' } });
    assert(res.statusCode === 400 && /invalid JSON/.test(res.json().error), res.body);
  });

  await check('an oversized upload is a 400 (maxBytes override)', async () => {
    const small = createAudioTaggerRoutes({
      root: ROOT,
      maxBytes: 64,
      clientOptions: { dataDir: tmpDir('aitag-small-'), workerCommand: [process.execPath, FAKE_WORKER], prune: false },
    });
    try {
      const { res } = await postTag(small, { name: 'big.mp3', dataBase64: MP3_BYTES.toString('base64') });
      assert(res.statusCode === 400 && /max 64/.test(res.json().error), res.body);
    } finally {
      await small.close();
    }
  });

  let id1 = null;
  let taggedBytes = null;

  await check('tag returns tags + decisions + a download URL (default 8%)', async () => {
    const { res } = await postTag(routes, { name: 'Muzika — ž.mp3', dataBase64: MP3_BYTES.toString('base64') });
    assert(res.statusCode === 200, `status ${res.statusCode} ${res.body}`);
    const j = res.json();
    assert(Array.isArray(j.tags) && j.tags.join(',') === 'Music,Speech', `tags ${JSON.stringify(j.tags)}`);
    assert(j.decisions.some((d) => d.label === 'Dog' && d.accepted === false), 'rejected label present');
    assert(j.decisions.some((d) => d.label === 'Music' && d.accepted === true), 'accepted label present');
    assert(/^[a-f0-9]{20}$/.test(j.id), `id ${j.id}`);
    assert(j.downloadUrl === `/api/audio-tagger/file/${j.id}`, j.downloadUrl);
    assert(j.field === 'ID3 COMM + TXXX' && j.name === 'Muzika — ž.mp3', 'meta');
    id1 = j.id;
  });

  await check('a higher threshold writes fewer tags', async () => {
    const { res } = await postTag(routes, { name: 'a.mp3', dataBase64: MP3_BYTES.toString('base64'), threshold: 0.5, maxTags: 1 });
    assert(res.statusCode === 200, res.body);
    assert(res.json().tags.join(',') === 'Music', `tags ${JSON.stringify(res.json().tags)}`);
  });

  await check('download returns the tagged bytes under the original filename', async () => {
    const { res } = await call(routes, 'GET', `/api/audio-tagger/file/${id1}`);
    assert(res.statusCode === 200, `status ${res.statusCode}`);
    assert(res.headers['content-type'] === 'audio/mpeg', res.headers['content-type']);
    const cd = res.headers['content-disposition'] || '';
    assert(/attachment; filename="/.test(cd), cd);
    assert(cd.includes(`filename*=UTF-8''${encodeURIComponent('Muzika — ž.mp3')}`), cd);
    assert(res.bodyBuffer.equals(MP3_BYTES), 'bytes differ from what was uploaded');
    taggedBytes = res.bodyBuffer;
  });

  await check('HEAD on a download answers headers with no body', async () => {
    const { res } = await call(routes, 'HEAD', `/api/audio-tagger/file/${id1}`);
    assert(res.statusCode === 200 && res.bodyBuffer.length === 0, `status ${res.statusCode} len ${res.bodyBuffer.length}`);
    assert(res.headers['content-disposition'].includes('attachment'), 'disposition');
  });

  await check('an unknown / malformed file id is a 404, never a file', async () => {
    const a = await call(routes, 'GET', '/api/audio-tagger/file/aaaaaaaaaaaaaaaaaaaa');
    assert(a.res.statusCode === 404, `unknown id -> ${a.res.statusCode}`);
    const b = await call(routes, 'GET', '/api/audio-tagger/file/..%2F..%2Fetc%2Fpasswd');
    assert(b.res.statusCode === 404, `traversal -> ${b.res.statusCode}`);
    assert(!b.res.body.includes('root:'), 'leaked a file');
  });

  await check('bundle zips the tagged files (valid zip signatures + names)', async () => {
    const second = await postTag(routes, { name: 'second.mp3', dataBase64: Buffer.from('OTHER-MP3-BYTES-'.repeat(10)).toString('base64') });
    assert(second.res.statusCode === 200, second.res.body);
    const id2 = second.res.json().id;
    const { res } = await call(routes, 'GET', `/api/audio-tagger/bundle?ids=${id1},${id2}`);
    assert(res.statusCode === 200, `status ${res.statusCode} ${res.body}`);
    assert(res.headers['content-type'] === 'application/zip', res.headers['content-type']);
    assert(res.headers['x-audio-tagger-count'] === '2', res.headers['x-audio-tagger-count']);
    const buf = res.bodyBuffer;
    assert(buf.readUInt32LE(0) === 0x04034b50, 'missing local file header');
    assert(buf.includes(Buffer.from('Muzika — ž.mp3')), 'missing first name in zip');
    assert(buf.includes(Buffer.from('second.mp3')), 'missing second name in zip');
    assert(buf.length >= taggedBytes.length, 'zip smaller than one member');
  });

  await check('bundle with no ids is 400, unknown id is 404', async () => {
    const a = await call(routes, 'GET', '/api/audio-tagger/bundle?ids=');
    assert(a.res.statusCode === 400, `empty -> ${a.res.statusCode}`);
    const b = await call(routes, 'GET', '/api/audio-tagger/bundle?ids=ffffffffffffffffffff');
    assert(b.res.statusCode === 404, `unknown -> ${b.res.statusCode}`);
  });

  await check('unknown route under the prefix is a JSON 404', async () => {
    const { res } = await call(routes, 'GET', '/api/audio-tagger/nope');
    assert(res.statusCode === 404 && /unknown audio-tagger route/.test(res.json().error), res.body);
  });

  // ---- worker failure modes ------------------------------------------------

  await check('a crashed worker is reported, and the next request respawns it', async () => {
    const crashDir = tmpDir('aitag-crash-');
    const crashRoutes = createAudioTaggerRoutes({
      root: ROOT,
      clientOptions: { dataDir: crashDir, workerCommand: [process.execPath, FAKE_WORKER], prune: false },
    });
    process.env.FAKE_WORKER_CRASH_ONCE = '1';
    try {
      const first = await postTag(crashRoutes, { name: 'crash.mp3', dataBase64: MP3_BYTES.toString('base64') });
      assert(first.res.statusCode === 500, `first -> ${first.res.statusCode}`);
      assert(/tagger worker exited/.test(first.res.json().error), first.res.body);
      // The respawned worker would crash once too if the env stayed set.
      delete process.env.FAKE_WORKER_CRASH_ONCE;
      const second = await postTag(crashRoutes, { name: 'ok.mp3', dataBase64: MP3_BYTES.toString('base64') });
      assert(second.res.statusCode === 200, `second -> ${second.res.statusCode} ${second.res.body}`);
      assert(second.res.json().tags.length > 0, 'tags after respawn');
    } finally {
      delete process.env.FAKE_WORKER_CRASH_ONCE;
      await crashRoutes.close();
    }
  });

  await check('a worker error message reaches the caller as a 500 (not a hang)', async () => {
    const failDir = tmpDir('aitag-fail-');
    const failRoutes = createAudioTaggerRoutes({
      root: ROOT,
      clientOptions: {
        dataDir: failDir,
        workerCommand: [process.execPath, FAKE_WORKER],
        prune: false,
      },
    });
    process.env.FAKE_WORKER_FAIL_ALL = '1';
    try {
      const { res } = await postTag(failRoutes, { name: 'fail.mp3', dataBase64: MP3_BYTES.toString('base64') });
      assert(res.statusCode === 500 && /decode failed on purpose/.test(res.json().error), `${res.statusCode} ${res.body}`);
    } finally {
      delete process.env.FAKE_WORKER_FAIL_ALL;
      await failRoutes.close();
    }
  });

  await check('a missing venv is a 503 with the setup command (no silent install)', async () => {
    const saved = process.env.AUDIO_TAGGER_WORKER_CMD;
    delete process.env.AUDIO_TAGGER_WORKER_CMD;
    const bareRoot = tmpDir('aitag-bare-root-');
    const bare = createAudioTaggerRoutes({
      root: bareRoot,
      clientOptions: { dataDir: tmpDir('aitag-bare-data-'), prune: false },
    });
    try {
      const st = await call(bare, 'GET', '/api/audio-tagger/status');
      assert(st.res.statusCode === 200, `status ${st.res.statusCode}`);
      const j = st.res.json();
      assert(j.ready === false && j.missing === 'venv', JSON.stringify(j));
      assert(/uv sync --project lib\/audio-ai-tagger/.test(j.hint), j.hint);
      const tg = await postTag(bare, { name: 'a.mp3', dataBase64: MP3_BYTES.toString('base64') });
      assert(tg.res.statusCode === 503, `tag -> ${tg.res.statusCode}`);
      assert(/uv sync --project lib\/audio-ai-tagger/.test(tg.res.json().error), tg.res.body);
    } finally {
      if (saved !== undefined) process.env.AUDIO_TAGGER_WORKER_CMD = saved;
      await bare.close();
    }
  });

  await check('a worker that exits is cleaned up by close()', async () => {
    const c = createAudioTaggerClient({
      root: ROOT,
      dataDir: tmpDir('aitag-close-'),
      workerCommand: [process.execPath, FAKE_WORKER],
      prune: false,
    });
    const st = await c.status();
    assert(st.ready === true, JSON.stringify(st));
    await c.close();
    const after = await c.status();
    assert(after.ready === false, 'status after close should not be ready');
  });

  await check('safeName strips path traversal but keeps unicode', async () => {
    const { safeName } = await import('../audio-tagger-client.mjs');
    assert(safeName('../../etc/passwd.mp3') === 'passwd.mp3', safeName('../../etc/passwd.mp3'));
    assert(safeName('C:\\tmp\\pesma.mp3') === 'pesma.mp3', safeName('C:\\tmp\\pesma.mp3'));
    assert(safeName('Muzika — ž.mp3') === 'Muzika — ž.mp3', safeName('Muzika — ž.mp3'));
    assert(safeName('') === 'audio.mp3', safeName(''));
  });
} finally {
  await routes.close();
}

console.log(`\n[audio-tagger-routes.test] passed: ${passed}, failed: ${failed}`);
if (failed) process.exit(1);
