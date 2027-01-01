// e2e/twin-security.spec.mjs — the 2027-01-01 sweep, as a live regression gate.
//
// The unit suites (lib/serve-paths.test.js, lib/api/router-security.test.mjs)
// pin the pure rules. This one spawns the REAL server and speaks HTTP to it:
// it is what makes sure the rules are actually wired into the running thing.
//
//   Static allowlist:     a page is 200; .git, data/credits.sqlite, config/,
//                         logs/, lib/api/ are 404.
//   Headers:              nosniff + referrer-policy on the responses.
//   Reflected XSS:        the directory-listing escape is a 404, not HTML.
//   /api/mj/* gate:       loopback answers; a forwarded (proxied) caller is
//                         403; a non-JSON write is 415.
//   No CORS wildcard:     no access-control-allow-origin on any response, and
//                         the OPTIONS preflight grants no access-control-*.
//   Health:               /api/health carries no absolute path.
//   Credits:              a random bearer token is 401, not a new user.
//   Secrets:              no in-repo swarm key file is servable.
//
// No browser needed — plain fetch. Runs on any machine (no macOS-only bits).

import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 6200 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;

const failures = [];
function check(name, ok, detail = '') {
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures.push(name);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
try {
    server = spawn(process.execPath, ['lib/serve.js', '--port', String(PORT), '--host', '127.0.0.1'], {
        cwd: ROOT,
        env: { ...process.env, ADMIN_KEY: 'e2e-admin', TWIN_SWARM_KEY: 'e2e-swarm-key-0123456789' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let exited = null;
    server.on('exit', (c) => { exited = c; });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
        if (exited !== null) break;
        try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* not yet */ }
        if (!up) await sleep(200);
    }
    check('the server starts on a random loopback port', up, exited !== null ? `exited ${exited}` : BASE);
    if (!up) throw new Error('server did not start');

    const status = async (path) => (await fetch(`${BASE}${path}`)).status;

    // ---- the static allowlist -------------------------------------------
    for (const p of ['/pages/twin-wiki.html', '/assets/skins/house.css', '/lib/skin.js',
        '/lib/render/audio-plan.mjs', '/vendor/ffmpeg/manifest.json', '/docs/GITHUB-WATCH.md']) {
        check(`allowed: ${p}`, (await status(p)) === 200);
    }
    for (const p of ['/.git/HEAD', '/.git/config', '/.secrets-baseline.json', '/.claude/settings.json',
        '/data/credits.sqlite', '/data/twin/swarm-key', '/data/twin/handoffs.json',
        '/config/twin-providers.json', '/logs/server.launchd.log', '/lib/api/router.mjs',
        '/lib/story/media/', '/scripts/mobile-serve.py', '/package.json', '/agents/persistent-agent-loop.py']) {
        check(`refused (404): ${p}`, (await status(p)) === 404);
    }

    // ---- the reflected-XSS escape that reached a directory --------------
    const xss = await fetch(`${BASE}/lib/render/%3Cimg%20src=x%20onerror=alert(1)%3E/..`);
    check('the directory-listing escape is a 404 (no reflected HTML)', xss.status === 404, `status ${xss.status}`);

    // ---- headers ----------------------------------------------------------
    const page = await fetch(`${BASE}/pages/twin-wiki.html`);
    check('nosniff header present', page.headers.get('x-content-type-options') === 'nosniff');
    check('referrer-policy header present', page.headers.get('referrer-policy') === 'no-referrer');
    check('frame-ancestors CSP present', /frame-ancestors/.test(page.headers.get('content-security-policy') || ''));

    // ---- no CORS wildcard -------------------------------------------------
    for (const p of ['/api/health', '/api/mj/prompts', '/api/credits/pricing']) {
        const r = await fetch(`${BASE}${p}`);
        check(`no access-control-allow-origin on ${p}`, !r.headers.get('access-control-allow-origin'),
            r.headers.get('access-control-allow-origin') || '');
    }
    const pre = await fetch(`${BASE}/api/mj/prompts/abc`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'DELETE' },
    });
    const acKeys = [...pre.headers.keys()].filter((k) => k.startsWith('access-control-'));
    check('the OPTIONS preflight grants no access-control-* header', acKeys.length === 0, acKeys.join(', '));

    // ---- /api/mj/* gate ---------------------------------------------------
    const mjLoop = await fetch(`${BASE}/api/mj/prompts`);
    const mjJson = await mjLoop.json().catch(() => null);
    check('a loopback caller reads the prompt library', mjLoop.status === 200 && mjJson && Array.isArray(mjJson.prompts));
    const mjFwd = await fetch(`${BASE}/api/mj/prompts`, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    check('a forwarded caller is refused the prompt library (403)', mjFwd.status === 403, `status ${mjFwd.status}`);
    const mjPlain = await fetch(`${BASE}/api/mj/prompts`, {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ title: 'x', prompt: 'x' }),
    });
    check('a text/plain write is refused (415) — the simple-POST CSRF path', mjPlain.status === 415, `status ${mjPlain.status}`);
    const mjDel = await fetch(`${BASE}/api/mj/prompts/does-not-exist`, { method: 'DELETE', headers: { 'content-type': 'application/json' } });
    check('a loopback JSON DELETE reaches the store (404, not 403)', mjDel.status === 404, `status ${mjDel.status}`);

    // ---- health carries no absolute paths ---------------------------------
    const health = await (await fetch(`${BASE}/api/health`)).text();
    check('/api/health leaks no absolute path', !health.includes('/Users/') && !health.includes('/opt/'), health.slice(0, 120));

    // ---- a random bearer token is a 401, not a new user -------------------
    const credits = await fetch(`${BASE}/api/credits`, { headers: { authorization: `Bearer random-${Date.now()}` } });
    check('a random bearer token on /api/credits is 401', credits.status === 401, `status ${credits.status}`);

    // ---- the swarm API still gates on its key, and the dashboard works ----
    const swarmNoKey = await fetch(`${BASE}/api/swarm`);
    check('/api/swarm without a key is 401', swarmNoKey.status === 401, `status ${swarmNoKey.status}`);
    const swarmQueryKey = await fetch(`${BASE}/api/swarm?key=e2e-swarm-key-0123456789`);
    check('/api/swarm with the key in the QUERY is 401 (header only)', swarmQueryKey.status === 401,
        `status ${swarmQueryKey.status}`);
    const swarmHeader = await fetch(`${BASE}/api/swarm`, { headers: { 'x-twin-key': 'e2e-swarm-key-0123456789' } });
    check('/api/swarm with the key in the header is 200', swarmHeader.status === 200, `status ${swarmHeader.status}`);

    const passed = failures.length === 0;
    console.log(`\n[twin-security.spec] ${passed ? 'OK — all checks passed' : `FAILED — ${failures.length} check(s)`}`);
    if (!passed) console.log(`  FAILED: ${failures.join('; ')}`);
    process.exitCode = passed ? 0 : 1;
} catch (e) {
    console.error(`[twin-security.spec] ERROR: ${e && e.message ? e.message : e}`);
    process.exitCode = 1;
} finally {
    try { if (server) server.kill('SIGKILL'); } catch { /* gone */ }
}
