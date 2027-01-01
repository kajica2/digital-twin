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

await check('/api/health leaks no absolute paths', async () => {
    const { res, json } = await call('GET', '/api/health');
    assert.ok(!res.body.includes('/Users/') && !res.body.includes('/opt/'), res.body.slice(0, 200));
    assert.equal(json.credits.dbPath, undefined);
    assert.ok(!('path' in json.ffmpeg), 'ffmpeg.path is gone');
});

// ---- 2027-01-01: a random bearer token no longer creates a user row ------

await check('a random bearer token on /api/credits is a 401 — not a new user', async () => {
    const { res, json } = await call('GET', '/api/credits', {
        headers: { authorization: `Bearer random-token-${Date.now()}` },
    });
    assert.equal(res.statusCode, 401);
    assert.match(json.error, /unknown bearer token/i);
});

await check('a random bearer token on a render route is a 401 — not a new user', async () => {
    const { res } = await call('POST', '/api/render/thumbnail', {
        headers: { 'content-type': 'application/json', authorization: `Bearer another-random-${Date.now()}` },
        body: JSON.stringify({ image: { dataBase64: Buffer.from('x').toString('base64') } }),
    });
    assert.equal(res.statusCode, 401);
});

await check('the store: findUser does not create; only userForToken does', async () => {
    const { openStore } = await import('../credits/store.mjs');
    const st = openStore({ dbPath: ':memory:' });
    assert.equal(st.findUser('never-granted'), null);
    const first = st.userForToken('granted-token');
    assert.equal(first.created, true);
    assert.equal(st.findUser('granted-token').userId, first.userId);
    st.close();
});

await check('an admin grant makes a token work (the normal path still works)', async () => {
    const grant = await call('POST', '/api/credits/grant', {
        headers: { 'content-type': 'application/json', 'x-admin-key': 'test-admin-key' },
        body: JSON.stringify({ token: 'granted-by-test', credits: 2 }),
    });
    assert.equal(grant.res.statusCode, 200, grant.res.body);
    assert.equal(grant.json.balance, 2);
    const read = await call('GET', '/api/credits', { headers: { authorization: 'Bearer granted-by-test' } });
    assert.equal(read.res.statusCode, 200);
    assert.equal(read.json.balance, 2);
});

await check('the API is rate limited per address (429 with retry-after past 300/min)', async () => {
    const addr = '10.9.9.9';
    let last = null;
    for (let i = 0; i < 301; i++) {
        last = await call('GET', '/api/health', { remoteAddress: addr });
    }
    assert.equal(last.res.statusCode, 429);
    assert.ok(last.res.headers['retry-after'], 'a retry-after header');
    assert.match(last.json.error, /too many/i);
    // and a different address is unaffected
    const other = await call('GET', '/api/health', { remoteAddress: '10.9.9.10' });
    assert.equal(other.res.statusCode, 200);
});

router.close();
console.log(`\n[router-security.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
