// lib/api/handoff-routes.test.mjs — tests for the swarm's API.
//
// The phone talks to this surface, over the local network. So the things
// that matter most are:
//
//   1. It is GATED. A caller without the key gets a 401 with a sentence,
//      never an empty list that looks like "there is no work".
//   2. The answers are MEASUREMENTS: the queue counts come from the
//      handoffs that exist, the fleet comes from launchd, the providers
//      come from their probes.
//   3. The handoff lifecycle works over HTTP: create, list, claim (with a
//      lease), complete — and a second claim of a leased handoff fails.
//
// No network and no launchd required: the routes are called directly with
// a fake request and a fake response.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import { createHandoffRoutes } from './handoff-routes.mjs';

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

function tmpRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-swarm-'));
    fs.mkdirSync(path.join(dir, 'data', 'twin', 'workers'), { recursive: true });
    return dir;
}

function makeReq(method, { body = null, headers = {} } = {}) {
    const chunks = body === null ? [] : [Buffer.from(body)];
    return {
        method,
        headers,
        async *[Symbol.asyncIterator]() {
            for (const chunk of chunks) yield chunk;
        },
    };
}

function makeRes() {
    const res = { statusCode: 0, headers: {}, body: '' };
    res.writeHead = (status, headers = {}) => { res.statusCode = status; res.headers = headers; };
    res.end = (body = '') => { res.body = body; };
    return res;
}

function parsed(path, base = 'http://127.0.0.1') {
    return new URL(path, base);
}

// ---------------------------------------------------------------------------

const root = tmpRoot();
const key = 'test-swarm-key-0123456789';
// The key moved out of the repo tree (~/.digital-twin/swarm-key) on
// 2027-01-01 — the environment is the test's key source now.
process.env.TWIN_SWARM_KEY = key;
const handle = createHandoffRoutes({ root });

async function call(method, url, { body = null, withKey = true } = {}) {
    const headers = withKey ? { 'x-twin-key': key } : {};
    const req = makeReq(method, { body, headers });
    const res = makeRes();
    const handled = await handle(req, res, parsed(url));
    let json = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON: an SVG or empty */ }
    return { handled, res, json };
}

await check('a caller without the key is refused, with a sentence', async () => {
    const { res, json } = await call('GET', '/api/swarm', { withKey: false });
    assert.equal(res.statusCode, 401);
    assert.ok(json && json.error, 'there is an error, not an empty list');
    assert.ok(/key/i.test(json.error));
});

await check('a wrong key is refused', async () => {
    const req = makeReq('GET', { headers: { 'x-twin-key': 'wrong' } });
    const res = makeRes();
    await handle(req, res, parsed('/api/swarm'));
    assert.equal(res.statusCode, 401);
});

await check('a key in the query string is refused (the header is the only way)', async () => {
    const { res, json } = await call('GET', `/api/swarm?key=${encodeURIComponent(key)}`, { withKey: false });
    assert.equal(res.statusCode, 401);
    assert.match(json.error, /key/i);
});

await check('the bearer form works too', async () => {
    const req = makeReq('GET', { headers: { authorization: `Bearer ${key}` } });
    const res = makeRes();
    await handle(req, res, parsed('/api/swarm'));
    assert.equal(res.statusCode, 200);
});

await check('the swarm answers with workers, a queue and a pause state', async () => {
    const { res, json } = await call('GET', '/api/swarm');
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(json.workers));
    assert.equal(typeof json.paused, 'boolean');
    assert.deepEqual(Object.keys(json.queue).sort(),
        ['blocked', 'done', 'failed', 'inProgress', 'open']);
});

await check('a handoff can be created, listed, claimed and completed', async () => {
    const created = await call('POST', '/api/handoffs', {
        body: JSON.stringify({
            goal: 'Re-run the deploy-test loop against the deployed URL',
            owner: 'SWR-Twin',
            acceptance: ['the landing spec passes'],
            evidence: ['e2e/artifacts/landing-deploy.png'],
        }),
    });
    assert.equal(created.res.statusCode, 201);
    const id = created.json.handoff.id;
    assert.ok(id);

    const listed = await call('GET', '/api/handoffs');
    assert.equal(listed.json.handoffs.length, 1);
    assert.equal(listed.json.handoffs[0].goal, 'Re-run the deploy-test loop against the deployed URL');

    const claimed = await call('POST', `/api/handoffs/${id}/claim`, {
        body: JSON.stringify({ holder: 'phone', leaseSeconds: 600 }),
    });
    assert.equal(claimed.res.statusCode, 200);
    assert.equal(claimed.json.handoff.status, 'in-progress');
    assert.equal(claimed.json.handoff.lease.holder, 'phone');

    const done = await call('POST', `/api/handoffs/${id}/complete`, {
        body: JSON.stringify({ holder: 'phone', evidence: ['e2e/artifacts/landing-deploy.png'], summary: 'green' }),
    });
    assert.equal(done.json.handoff.status, 'done');
    assert.deepEqual(done.json.handoff.evidenceFound, ['e2e/artifacts/landing-deploy.png']);
});

await check('a leased handoff cannot be claimed by somebody else', async () => {
    const created = await call('POST', '/api/handoffs', { body: JSON.stringify({ goal: 'second task' }) });
    const id = created.json.handoff.id;
    await call('POST', `/api/handoffs/${id}/claim`, { body: JSON.stringify({ holder: 'twin@a' }) });
    const second = await call('POST', `/api/handoffs/${id}/claim`, { body: JSON.stringify({ holder: 'twin@b' }) });
    assert.equal(second.res.statusCode, 409);
    assert.ok(/leased/i.test(second.json.error));
});

await check('a handoff that does not exist is a 404, not a crash', async () => {
    const { res, json } = await call('GET', '/api/handoffs/h-9999-nope');
    assert.equal(res.statusCode, 404);
    assert.ok(json.error);
});

await check('the queue counts are measurements of what exists', async () => {
    const { json } = await call('GET', '/api/swarm');
    assert.equal(json.queue.open + json.queue.inProgress + json.queue.done, 2);
});

await check('the providers are reported with what was measured', async () => {
    const { res, json } = await call('GET', '/api/providers');
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(json.providers));
    const gateway = json.providers.find((p) => p.id === 'minimax-gateway');
    assert.ok(gateway, 'the chosen pool is in the report');
    assert.equal(typeof gateway.local, 'boolean');
});

await check('this twin has an identity and a QR that points at it', async () => {
    const { res, json } = await call('GET', '/api/instance');
    assert.equal(res.statusCode, 200);
    assert.ok(json.id, 'an instance id');
    assert.ok(json.url.includes('twin-swarm.html'), 'the URL is the dashboard');
    assert.ok(json.url.includes(`i=${json.id}`), 'the instance id is in the URL');
    assert.equal(json.qr, '/api/qr.svg');
});

await check('the QR is served as an SVG', async () => {
    const { res } = await call('GET', '/api/qr.svg');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /image\/svg\+xml/);
    assert.ok(res.body.startsWith('<svg'), 'it is an SVG');
    assert.ok(res.body.includes('<path'), 'with the modules drawn');
});

await check('the swarm can be paused and resumed', async () => {
    const paused = await call('POST', '/api/swarm/pause', { body: JSON.stringify({ all: true }) });
    assert.equal(paused.json.paused, true);
    const state = await call('GET', '/api/swarm');
    assert.equal(state.json.paused, true);
    const resumed = await call('POST', '/api/swarm/resume', { body: '{}' });
    assert.equal(resumed.json.paused, false);
});

await check('the fleet is read from launchd, and says when it cannot be', async () => {
    const { res, json } = await call('GET', '/api/agents');
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(json.agents));
    if (!json.available) {
        // No launchd here (a Linux CI runner). The answer must say so
        // rather than pretending the fleet is empty — the same contract
        // the next check already holds the route to.
        assert.ok(json.error, 'an unreadable fleet says why');
        return;
    }
    assert.ok(json.agents.length, 'the twin knows its own fleet');
});

await check('a job with a pid is running, and one without is not', async () => {
    // `launchctl list` prints PID, STATUS, LABEL — and the STATUS column
    // is the LAST EXIT STATUS, not the state of the process. A job that
    // is running right now can carry a non-zero status from the run
    // before it. Reading that column made the dashboard say "stopped"
    // for an agent that was running, a few lines above its own worker
    // heartbeat saying "idle".
    //
    // So the invariant is the PID: a job with a pid is running, and a
    // job without one is not.
    const { json } = await call('GET', '/api/agents');
    if (!json.available) {
        // No launchd here (a Linux CI runner). The answer must say so
        // rather than pretending the fleet is empty.
        assert.ok(json.error, 'an unreadable fleet says why');
        return;
    }
    for (const agent of json.agents) {
        if (agent.pid) {
            assert.equal(agent.status, 'running',
                `${agent.label} has pid ${agent.pid} but says ${agent.status}`);
        } else {
            assert.notEqual(agent.status, 'running',
                `${agent.label} says running with no pid`);
        }
    }
});

console.log(`\n[handoff-routes.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
