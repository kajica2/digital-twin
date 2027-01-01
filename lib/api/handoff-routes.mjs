// lib/api/handoff-routes.mjs — the swarm's API: agents, handoffs, providers.
//
// WHY THIS FILE EXISTS
//
//   The phone needs to SEE the swarm and TALK to it: which workers are
//   alive, what work is queued, who holds each lease, which model
//   providers are answering, and a way to pause the lot. That surface
//   lives here, as its own module, so `lib/api/router.mjs` stays a
//   dispatcher instead of growing a second job.
//
// THE KEY
//
//   These routes are reachable from the local network — that is the whole
//   point of the phone dashboard — so they are gated. The key lives in
//   `~/.digital-twin/swarm-key` (0600, outside the repo) or in
//   $TWIN_SWARM_KEY, and is sent as
//   `x-twin-key` or `Authorization: Bearer`. A missing key is a 401 with
//   a sentence saying so, never a silent empty list: an endpoint that
//   answers "[]" to an unauthorised caller is indistinguishable from a
//   swarm with no work.
//
// EVERY ANSWER IS A MEASUREMENT
//
//   The fleet comes from `launchctl list`, the workers from their
//   heartbeats on disk, the providers from their probes. A source that
//   could not be read says so in an `available` flag — the dashboard
//   shows "unknown", which is not the same as "zero".

import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const H = require('../twin-handoff.js');
const P = require('../twin-provider.js');
const { swarmKey, ensureSwarmKey } = require('../twin-swarm-key.js');
const QR = require('../twin-qr.js');
const INSTANCE = require('../twin-instance.js');
const RESOURCES = require('../twin-resources.js');
const NETWORK = require('../twin-network.js');

const PAUSE_FILE = path.join('data', 'twin', 'swarm-paused.json');
const WORKER_DIR = path.join('data', 'twin', 'workers');

const LAUNCHD_LABELS = [
    'com.kaidjuric.digital-twin.server',
    'com.kaidjuric.digital-twin.agent',
    'com.kaidjuric.digital-twin.chart-watcher',
    'com.kaidjuric.digital-twin.songs-watcher',
    'com.kaidjuric.digital-twin.mj-watcher',
    'com.kaidjuric.digital-twin.reel-watcher',
];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        // No `access-control-allow-origin: *` — the dashboard is
        // same-origin; a wildcard let any website the owner visits read
        // this surface (and got a probe-free GET through, 2027-01-01).
    });
    res.end(body);
}

function sendError(res, status, message) {
    sendJson(res, status, { error: message });
}

async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    const limit = 1024 * 512;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw Object.assign(new Error('request body too large'), { statusCode: 413 });
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) return {};
    try {
        return JSON.parse(raw);
    } catch {
        throw Object.assign(new Error('invalid JSON body'), { statusCode: 400 });
    }
}

/** The swarm key presented on the request: header or Bearer only.
 *
 *  A query-string key (`?key=`) is NOT accepted (removed 2027-01-01): a key
 *  in a URL ends up in browser history, logs and the Referer, and it let a
 *  plain <img src="...?key=..."> through with no header. The dashboard now
 *  reads the key from the URL fragment (#key=…, never sent to a server) and
 *  sends it as a header for everything, including the QR image. */
function presentedKey(req) {
    const header = req.headers && (req.headers['x-twin-key'] || req.headers['x-twin-key'.toUpperCase()]);
    if (typeof header === 'string' && header.trim()) return header.trim();
    const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (typeof auth === 'string') {
        const m = auth.match(/^Bearer\s+(.+)$/i);
        if (m) return m[1].trim();
    }
    return null;
}

// ---------------------------------------------------------------------------
// the fleet: what launchd is actually running
// ---------------------------------------------------------------------------

function readFleet() {
    const out = { agents: [], available: false, source: 'launchctl list' };
    let text = '';
    try {
        const { execFileSync } = require('node:child_process');
        text = execFileSync('/bin/launchctl', ['list'], {
            encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        });
    } catch {
        out.error = 'launchctl could not be read';
        return out;
    }
    out.available = true;
    const loaded = new Map();
    for (const line of text.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 3 && parts[2].startsWith('com.kaidjuric.')) {
            loaded.set(parts[2], { pid: parts[0], status: parts[1] });
        }
    }
    let installed = [];
    try {
        installed = fs.readdirSync(path.join(process.env.HOME || '', 'Library', 'LaunchAgents'))
            .filter((f) => f.startsWith('com.kaidjuric.digital-twin.') && f.endsWith('.plist'))
            .map((f) => f.replace(/\.plist$/, ''));
    } catch {
        installed = [];
    }
    out.agents = LAUNCHD_LABELS.map((label) => {
        const live = loaded.get(label);
        // `launchctl list` prints PID, STATUS, LABEL. The STATUS column is
        // the LAST EXIT STATUS, not the state of the process — a job that
        // is running right now can carry a non-zero status from the run
        // before it. The PID is the column that says "this is alive".
        //
        // Reading the status column instead made the dashboard say
        // "stopped" for an agent that was running, with its own worker
        // heartbeat saying "idle" a few lines further down the same
        // page. Two sections of one screen, disagreeing.
        const running = live && live.pid && live.pid !== '-';
        return {
            label,
            kind: 'launchd',
            status: running ? 'running' : (live ? 'stopped' : 'not-installed'),
            pid: running ? Number(live.pid) : null,
            source: 'launchctl list',
        };
    });
    out.installed = installed;
    return out;
}

// ---------------------------------------------------------------------------
// the workers: heartbeats on disk
// ---------------------------------------------------------------------------

function readWorkers(root) {
    const dir = path.join(root, WORKER_DIR);
    let files = [];
    try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
        return { workers: [], available: false };
    }
    const workers = [];
    for (const f of files) {
        try {
            const w = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
            // A heartbeat older than five minutes is a worker that died.
            const age = Date.now() - Date.parse(w.since || 0);
            workers.push({ ...w, stale: age > 5 * 60 * 1000 });
        } catch {
            /* a half-written heartbeat is not a worker */
        }
    }
    return { workers, available: true };
}

function readPause(root) {
    try {
        return JSON.parse(fs.readFileSync(path.join(root, PAUSE_FILE), 'utf8'));
    } catch {
        return { paused: false };
    }
}

function writePause(root, paused, who) {
    const file = path.join(root, PAUSE_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({
        paused: Boolean(paused),
        by: who || 'unknown',
        at: new Date().toISOString(),
    }, null, 2)}\n`);
}

/**
 * The caller's cloud identity, if they have one.
 *
 * This is a Firebase ID token: proof to the cloud of who the caller
 * is, obtained in the browser by signing in — anonymously, or with a
 * real provider. It is NOT the swarm key. The swarm key gates THIS
 * machine; the cloud token proves the caller to the cloud. They are
 * different layers and they travel in different headers, because
 * `Authorization: Bearer` is already the swarm key's.
 *
 * This machine never holds a Firebase credential of its own. The token
 * is the caller's, and the cloud checks it against its own rules.
 */
function firebaseToken(req) {
    const header = req.headers && (req.headers['x-firebase-token'] || req.headers['X-Firebase-Token']);
    if (typeof header === 'string' && header.trim()) return header.trim();
    return null;
}

// ---------------------------------------------------------------------------
// the routes
// ---------------------------------------------------------------------------

export function createHandoffRoutes({ root = process.cwd() } = {}) {
    const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });

    function authorised(req) {
        const key = swarmKey(root);
        if (!key) return { ok: false, status: 503, message: 'the swarm key has not been created yet — run npm run twin:swarm-key' };
        const given = presentedKey(req);
        // Constant-time compare (2027-01-01): `given !== key` leaks the
        // matching prefix through its timing.
        const a = Buffer.from(String(key));
        const b = Buffer.from(String(given || ''));
        const ok = Boolean(given) && a.length === b.length && crypto.timingSafeEqual(a, b);
        if (!ok) {
            return { ok: false, status: 401, message: 'missing or wrong swarm key' };
        }
        return { ok: true };
    }

    return async function handle(req, res, parsed) {
        const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
        const method = (req.method || 'GET').toUpperCase();
        if (!pathname.startsWith('/api/swarm')
            && !pathname.startsWith('/api/handoffs')
            && !pathname.startsWith('/api/providers')
            && !pathname.startsWith('/api/agents')
            && !pathname.startsWith('/api/instance')
            && !pathname.startsWith('/api/resources')
            && !pathname.startsWith('/api/network')
            && !pathname.startsWith('/api/qr.svg')) {
            return false;
        }

        const auth = authorised(req);
        if (!auth.ok) {
            sendError(res, auth.status, auth.message);
            return true;
        }

        try {
            // ---- this twin's identity, and its QR --------------------------
            if (pathname === '/api/instance' && method === 'GET') {
                const me = INSTANCE.instance(root);
                sendJson(res, 200, {
                    id: me.id,
                    host: me.host,
                    createdAt: me.createdAt,
                    url: INSTANCE.connectUrl(root),
                    qr: '/api/qr.svg',
                });
                return true;
            }
            if (pathname === '/api/qr.svg' && method === 'GET') {
                const url = INSTANCE.connectUrl(root);
                const svg = QR.toSvg(QR.encodeQr(url), { title: 'connect to this twin', scale: 8 });
                res.writeHead(200, {
                    'content-type': 'image/svg+xml; charset=utf-8',
                    'content-length': Buffer.byteLength(svg),
                    'cache-control': 'no-store',
                });
                res.end(svg);
                return true;
            }

            // ---- the whole swarm ------------------------------------------
            if (pathname === '/api/swarm' && method === 'GET') {
                const workers = readWorkers(root);
                const handoffs = H.listHandoffs(store);
                const queue = { open: 0, inProgress: 0, blocked: 0, done: 0, failed: 0 };
                for (const h of handoffs) {
                    if (h.status === 'open') queue.open++;
                    else if (h.status === 'in-progress') queue.inProgress++;
                    else if (h.status === 'blocked') queue.blocked++;
                    else if (h.status === 'done') queue.done++;
                    else if (h.status === 'failed') queue.failed++;
                }
                sendJson(res, 200, {
                    generatedAt: new Date().toISOString(),
                    workers: workers.workers,
                    workersAvailable: workers.available,
                    paused: readPause(root).paused,
                    queue,
                });
                return true;
            }

            // ---- pause / resume ------------------------------------------
            if (pathname === '/api/swarm/pause' && method === 'POST') {
                const body = await readJsonBody(req);
                writePause(root, true, body.by || body.worker || 'dashboard');
                sendJson(res, 200, { ok: true, paused: true });
                return true;
            }
            if (pathname === '/api/swarm/resume' && method === 'POST') {
                writePause(root, false, 'dashboard');
                sendJson(res, 200, { ok: true, paused: false });
                return true;
            }

            // ---- the fleet ------------------------------------------------
            if (pathname === '/api/agents' && method === 'GET') {
                sendJson(res, 200, readFleet());
                return true;
            }

            // ---- the providers --------------------------------------------
            if (pathname === '/api/providers' && method === 'GET') {
                sendJson(res, 200, { providers: P.providerReport(root) });
                return true;
            }
            if (pathname === '/api/providers/probe' && method === 'POST') {
                const body = await readJsonBody(req);
                const entries = P.loadPlugins(root)
                    .filter((e) => (body.provider ? e.id === body.provider : e.enabled !== false));
                const measured = [];
                for (const entry of entries) {
                    measured.push(await P.probeProvider(entry, { root, force: true }));
                }
                sendJson(res, 200, { checkedAt: new Date().toISOString(), providers: measured });
                return true;
            }

            // ---- what the machine is spending ----------------------------
            if (pathname === '/api/resources' && method === 'GET') {
                sendJson(res, 200, RESOURCES.measure(root));
                return true;
            }

            // ---- the network: who else is out there ---------------------
            if (pathname === '/api/network' && method === 'GET') {
                const result = await NETWORK.peers(root, { token: firebaseToken(req) });
                sendJson(res, 200, result);
                return true;
            }

            if (pathname === '/api/network/config' && method === 'GET') {
                // The Firebase WEB config. It is not a secret — it ships
                // inside every client app that talks to the project — but
                // it is still the owner's, so it is served only when
                // there is one, and never invented.
                const config = NETWORK.firebaseConfig(root);
                sendJson(res, 200, {
                    configured: Boolean(config),
                    config: config
                        ? {
                            apiKey: config.apiKey,
                            authDomain: config.authDomain,
                            projectId: config.projectId,
                            appId: config.appId,
                            messagingSenderId: config.messagingSenderId,
                        }
                        : null,
                });
                return true;
            }

            if (pathname === '/api/network/publish' && method === 'POST') {
                const body = await readJsonBody(req);
                const result = await NETWORK.publish(root, { token: firebaseToken(req) });
                sendJson(res, 200, { ...result, by: body.by || 'dashboard' });
                return true;
            }

            // ---- the queue -------------------------------------------------
            if (pathname === '/api/handoffs' && method === 'GET') {
                sendJson(res, 200, { handoffs: H.listHandoffs(store) });
                return true;
            }
            if (pathname === '/api/handoffs' && method === 'POST') {
                const body = await readJsonBody(req);
                const created = H.createHandoff(store, {
                    goal: body.goal,
                    owner: body.owner,
                    acceptance: body.acceptance,
                    evidence: body.evidence,
                    twin: body.twin || { host: 'dashboard' },
                });
                sendJson(res, 201, { handoff: created });
                return true;
            }

            const idMatch = pathname.match(/^\/api\/handoffs\/([^/]+)(\/(claim|release|complete|block))?$/);
            if (idMatch) {
                const id = decodeURIComponent(idMatch[1]);
                const action = idMatch[3];

                if (!action && method === 'GET') {
                    const h = H.getHandoff(store, id);
                    if (!h) { sendError(res, 404, `no handoff with id ${id}`); return true; }
                    sendJson(res, 200, { handoff: h });
                    return true;
                }
                if (!action && method === 'DELETE') {
                    sendError(res, 405, 'a handoff is not deleted; block it instead');
                    return true;
                }

                if (action && method === 'POST') {
                    const body = await readJsonBody(req);
                    const holder = body.holder || 'dashboard';
                    try {
                        let h;
                        if (action === 'claim') h = H.claimHandoff(store, id, { holder, leaseSeconds: body.leaseSeconds });
                        else if (action === 'release') h = H.releaseHandoff(store, id, { holder, reason: body.reason });
                        else if (action === 'complete') h = H.completeHandoff(store, id, { holder, evidence: body.evidence, summary: body.summary });
                        else h = H.blockHandoff(store, id, { holder, reason: body.reason });
                        sendJson(res, 200, { handoff: h });
                    } catch (err) {
                        sendError(res, err.code === 'not_found' ? 404 : 409, err.message);
                    }
                    return true;
                }
            }

            sendError(res, 404, `no route for ${method} ${pathname}`);
            return true;
        } catch (err) {
            sendError(res, err.statusCode || 500, err.message);
            return true;
        }
    };
}
