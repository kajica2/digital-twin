// e2e/treblo-liked.spec.mjs — the "paste a Treblo link" tool, end to end.
//
// WHAT THIS PAGE IS
//
//   pages/treblo-liked.html — paste a Treblo editor link
//   (treblo.com/editor/<project>/<track>) and download the liked (♥)
//   tracks of that project as MP3. The page POSTs the link to
//   /api/treblo/liked, which drives the local Treblo tool.
//
// WHAT IT MUST PROVE (without a Treblo session, which CI does not have)
//
//   1. The page exists, loads, and has the input + button + status.
//   2. An empty submit says "Paste a Treblo link first." — client-side.
//   3. A link that is not treblo.com is refused by the API with a SENTENCE,
//      and the page shows it.
//   4. The route has its two gates: it refuses a request without the page's
//      `x-treblo-liked` header, and the CORS preflight does NOT allow that
//      header (so another origin cannot make the call).
//   5. Nothing logs a console error.
//
// It does NOT call the real Treblo session path (that needs the artist's
// Chrome on :9444) — the unit suite (lib/treblo-link.test.js) pins the
// walk against a stubbed fetch.
//
// Run:  cd e2e && node treblo-liked.spec.mjs

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const ARTIFACTS = join(__dirname, 'artifacts');
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = `${BASE}/pages/treblo-liked.html`;

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findChrome() {
    if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (existsSync(sys)) return sys;
    return null;
}

function startServer() {
    return spawn(process.execPath, [join(ROOT, 'lib', 'serve.js'), '--port', String(PORT), '--host', '127.0.0.1'], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

async function waitForServer(url, timeoutMs = 10000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        try {
            const res = await fetch(url);
            if (res.status === 200) return true;
        } catch { /* not up yet */ }
        await sleep(150);
    }
    return false;
}

let server = null;
let browser = null;

try {
    console.log(`[treblo-liked] ${PAGE}`);

    server = startServer();
    let stderr = '';
    server.stderr.on('data', (d) => { stderr += d.toString(); });
    const up = await waitForServer(`${BASE}/api/health`);
    check('the server answers on a random local port', up, up ? BASE : stderr.slice(0, 200));
    if (!up) throw new Error('server did not start');

    browser = await puppeteer.launch({
        headless: 'new',
        ...(await findChrome() ? { executablePath: await findChrome() } : {}),
        args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 900 });

    const consoleErrors = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const text = msg.text();
            if (/fonts\.(googleapis|gstatic)\.com/.test(text)) return;
            // Chrome logs every non-2xx fetch as a console "error" — the
            // deliberate 400 below is the contract being tested, not a fault.
            if (/Failed to load resource/.test(text)) return;
            consoleErrors.push(text);
        }
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err && err.message || err)));

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // ---- 1. the page and its controls -----------------------------------
    check('title says Treblo Liked Songs', /Treblo Liked Songs/i.test(await page.title()));

    // The dashboard is how a human finds it: Tools menu, Quick Actions, Tools grid.
    const dash = await (await fetch(`${BASE}/pages/dashboard.html`)).text();
    const dashLinks = (dash.match(/href="treblo-liked\.html"/g) || []).length;
    check('the dashboard links to the tool (menu, quick actions, tools grid)', dashLinks >= 3, `${dashLinks} link(s)`);
    const ui = await page.evaluate(() => ({
        input: !!document.getElementById('trebloUrl'),
        btn: !!document.getElementById('trebloLikedGo'),
        status: !!document.getElementById('trebloStatus'),
        placeholder: (document.getElementById('trebloUrl') || {}).placeholder || '',
        details: document.querySelector('details') ? document.querySelector('details').textContent : '',
    }));
    check('the link input, button and status are on the page', ui.input && ui.btn && ui.status);
    check('the placeholder shows the editor link shape', /treblo\.com\/editor\//.test(ui.placeholder), ui.placeholder);
    check('the page explains that it only reads liked tracks (no credits)',
        /liked/i.test(ui.details) && /credits/i.test(ui.details));

    // ---- 2. empty submit ------------------------------------------------
    await page.click('#trebloLikedGo');
    await sleep(200);
    const emptyStatus = await page.$eval('#trebloStatus', (el) => el.textContent);
    check('an empty submit says to paste a link first', /Paste a Treblo link first/i.test(emptyStatus), emptyStatus);

    // ---- 3. a non-treblo link is refused with a sentence ----------------
    await page.type('#trebloUrl', 'https://example.com/editor/not/here');
    await page.click('#trebloLikedGo');
    await page.waitForFunction(
        () => /✗/.test(document.getElementById('trebloStatus').textContent),
        { timeout: 10000 },
    );
    const badStatus = await page.$eval('#trebloStatus', (el) => el.textContent);
    check('a non-treblo link is refused with a sentence naming treblo.com', /treblo\.com/i.test(badStatus), badStatus);
    await page.screenshot({ path: join(ARTIFACTS, 'treblo-liked.png'), fullPage: true });

    // ---- 4. the route's gates -------------------------------------------
    const noHeader = await fetch(`${BASE}/api/treblo/liked`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://treblo.com/editor/74a040a5-6b32-4c2e-945c-812a27907429/0b0fd4c5-f77a-401a-8955-9dc5e44ae8fd' }),
    });
    const noHeaderBody = await noHeader.json().catch(() => ({}));
    check('the route refuses a call without the x-treblo-liked header',
        noHeader.status === 400 && /x-treblo-liked/.test(noHeaderBody.error || ''), `${noHeader.status} ${noHeaderBody.error || ''}`);

    const badLink = await fetch(`${BASE}/api/treblo/liked`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-treblo-liked': '1' },
        body: JSON.stringify({ url: 'https://treblo.com/library' }),
    });
    const badLinkBody = await badLink.json().catch(() => ({}));
    check('the route refuses a treblo.com link that is not an editor link',
        badLink.status === 400 && /editor link/i.test(badLinkBody.error || ''), `${badLink.status} ${badLinkBody.error || ''}`);

    const preflight = await fetch(`${BASE}/api/treblo/liked`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-treblo-liked' },
    });
    const allowedHeaders = preflight.headers.get('access-control-allow-headers') || '';
    check('the CORS preflight does NOT allow x-treblo-liked (another origin cannot call it)',
        !/x-treblo-liked/i.test(allowedHeaders), allowedHeaders);

    // ---- 5. no console errors -------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[treblo-liked] ${passed}/${results.length} checks passed`);
    if (failed) {
        console.log(`FAILED — ${failed} check(s) failed`);
        process.exitCode = 1;
    } else {
        console.log('OK — all treblo-liked checks passed');
    }
} catch (err) {
    console.error(`\n[treblo-liked] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    try { if (browser) await browser.close(); } catch { /* already closed */ }
    try { if (server) server.kill('SIGTERM'); } catch { /* already gone */ }
}
