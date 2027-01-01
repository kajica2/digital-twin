// lib/api/router-security.test.mjs — the API's hardening contract (2027-01-01 sweep).
//
// What must hold:
//
//   1. /api/mj/* answers loopback callers and REFUSES a LAN caller — the
//      prompt library is the artist's private working material and these
//      routes had no auth at all before the sweep.
//   2. A write must carry application/json — a cross-origin page cannot
//      send that header without a preflight, and the preflight no longer
//      grants anything.
//   3. No response carries `access-control-allow-origin: *` anymore, and
//      the OPTIONS preflight carries no Access-Control-* at all.
//
// No network: the router is called directly with fake request/response
// objects (the pattern the module's own header documents).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';

import { createApiRouter } from './router.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}`);
        console.log(`      ${e && e.message}`);
    }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-router-security-'));
const router = createApiRouter({
    root,
    dbPath: ':memory:',
    creditsPerRender: 1,
    adminKey: 'test-admin-key',
    promptStorePath: path.join(root, 'prompts.json'),
});

function makeReq(method, { body = null, headers = {}, remoteAddress = '127.0.0.1', socket = true } = {}) {
    const req = Readable.from(body === null ? [] : [Buffer.from(body)]);
    req.method = method;
    req.headers = headers;
    if (socket) req.socket = { remoteAddress };
    return req;
}
function makeRes() {
    const res = {
        statusCode: 0, headers: {}, body: '',
        writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers; },
        write(chunk) { this.body += String(chunk); },
        end(chunk) { if (chunk) this.body += String(chunk); },
        on() {}, once() {}, emit() {},
    };
    return res;
}
async function call(method, url, opts = {}) {
    const req = makeReq(method, opts);
    const res = makeRes();
    await router.handle(req, res, new URL(url, 'http://localhost'));
    let json = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { res, json };
}
const LAN = { remoteAddress: '192.168.1.37' };
const JSON_HEADERS = { 'content-type': 'application/json' };

await check('a loopback caller can read the prompt library', async () => {
    const { res, json } = await call('GET', '/api/mj/prompts');
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(json.prompts));
});

await check('a LAN caller is refused the prompt library (403, a sentence)', async () => {
    const { res, json } = await call('GET', '/api/mj/prompts', { ...LAN });
    assert.equal(res.statusCode, 403);
    assert.match(json.error, /localhost/i);
});

await check('a LAN caller cannot add a prompt', async () => {
    const { res } = await call('POST', '/api/mj/prompts', {
        socket: true, remoteAddress: '192.168.1.37',
        headers: JSON_HEADERS, body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(res.statusCode, 403);
});

await check('a LAN caller cannot delete a prompt', async () => {
    const { res } = await call('DELETE', '/api/mj/prompts/p1', { ...LAN, headers: JSON_HEADERS });
    assert.equal(res.statusCode, 403);
});

await check('the compose route is refused to a LAN caller too', async () => {
    const { res } = await call('POST', '/api/mj/compose', {
        ...LAN, headers: JSON_HEADERS, body: JSON.stringify({ prompt: 'x' }),
    });
    assert.equal(res.statusCode, 403);
});

await check('a forwarded request is treated as remote, not local', async () => {
    const { res } = await call('GET', '/api/mj/prompts', {
        headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    assert.equal(res.statusCode, 403);
});

await check('the pack export is refused to a LAN caller', async () => {
    const { res } = await call('GET', '/api/mj/pack?title=t', { ...LAN });
    assert.equal(res.statusCode, 403);
});

await check('a loopback write must be application/json (a text/plain simple POST is 415)', async () => {
    const { res, json } = await call('POST', '/api/mj/prompts', {
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ title: 'smuggled' }),
    });
    assert.equal(res.statusCode, 415);
    assert.match(json.error, /application\/json/i);
});

await check('a loopback JSON write still works: a prompt can be saved and deleted', async () => {
    const save = await call('POST', '/api/mj/prompts', {
        headers: JSON_HEADERS,
        body: JSON.stringify({ title: 'Security sweep test prompt', prompt: 'a test prompt for the sweep' }),
    });
    assert.equal(save.res.statusCode, 201, save.res.body);
    const id = save.json.prompt && save.json.prompt.id;
    assert.ok(id, 'the saved prompt has an id');
    const del = await call('DELETE', `/api/mj/prompts/${encodeURIComponent(id)}`, { headers: JSON_HEADERS });
    assert.equal(del.res.statusCode, 200, del.res.body);
});

await check('a loopback POST with application/json is not refused by the content-type gate', async () => {
    const { res } = await call('POST', '/api/mj/prompts', { headers: JSON_HEADERS, body: '{}' });
    // it reaches the store's validation (400 "title is required"), not 415
    assert.equal(res.statusCode, 400);
});

await check('no response carries access-control-allow-origin: * anymore', async () => {
    for (const [method, url] of [
        ['GET', '/api/health'],
        ['GET', '/api/credits/pricing'],
        ['GET', '/api/mj/prompts'],
    ]) {
        const { res } = await call(method, url);
        const acao = Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'access-control-allow-origin');
        assert.equal(acao, undefined, `${url} still sent ${acao && acao[0]}=${acao && acao[1]}`);
    }
});

await check('the OPTIONS preflight grants nothing', async () => {
    const res = makeRes();
    await router.handle(
        makeReq('OPTIONS', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'DELETE' } }),
        res,
        new URL('/api/mj/prompts/abc', 'http://localhost'),
    );
    const ac = Object.keys(res.headers).filter((k) => k.toLowerCase().startsWith('access-control-'));
    assert.deepEqual(ac, [], `preflight still sent ${ac.join(', ')}`);
});

await check('/api/health still answers on loopback', async () => {
    const { res, json } = await call('GET', '/api/health');
    assert.equal(res.statusCode, 200);
    assert.equal(json.ok, true);
});

router.close();
console.log(`\n[router-security.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
