// e2e/beatcanvas.spec.mjs — the BeatCanvas Studio tool page, end to end.
//
// WHAT THIS PAGE IS
//
//   pages/beatcanvas.html — a separate tool page in the twin that embeds
//   the external BeatCanvas Studio (https://beatcanvas-studio.tamepapaya1.chatgpt.site)
//   in an iframe, with an "open in new tab" link and a reload button.
//   The dashboard's Tools grid links to this page as "BeatCanvas".
//
// WHAT IT MUST PROVE (hermetically — the external site is stubbed, so
// CI does not depend on someone else's uptime)
//
//   1. The page exists, loads, and names BeatCanvas.
//   2. The iframe points at the exact studio URL.
//   3. The new-tab link carries target="_blank" + rel="noopener".
//   4. The reload button replaces the iframe (fresh document).
//   5. The dashboard links to the page as a tool tile called BeatCanvas.
//   6. 0 console errors.
//
// Run:  cd e2e && node beatcanvas.spec.mjs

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
const PAGE = `${BASE}/pages/beatcanvas.html`;
const BEATCANVAS_URL = 'https://beatcanvas-studio.tamepapaya1.chatgpt.site';

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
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
            if (res.ok) return true;
        } catch { /* not up yet */ }
        await sleep(150);
    }
    return false;
}

let server = null;
let browser = null;

try {
    console.log(`[beatcanvas] ${PAGE}`);

    server = startServer();
    let stderr = '';
    server.stderr.on('data', (d) => { stderr += d.toString(); });
    const up = await waitForServer(`${BASE}/api/health`);
    check('the server answers on a random local port', up, up ? BASE : stderr.slice(0, 200));
    if (!up) throw new Error('server did not start');

    browser = await puppeteer.launch({
        headless: 'new',
        ...(findChrome() ? { executablePath: findChrome() } : {}),
        args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    // Hermetic: the external studio is stubbed so CI never depends on it.
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        if (req.url().startsWith(BEATCANVAS_URL)) {
            req.respond({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: '<!doctype html><html><head><title>BeatCanvas stub</title></head><body><h1>BeatCanvas</h1></body></html>',
            });
        } else {
            req.continue();
        }
    });

    const consoleErrors = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const text = msg.text();
            if (/fonts\.(googleapis|gstatic)\.com/.test(text)) return;
            if (/Failed to load resource/.test(text)) return;
            consoleErrors.push(text);
        }
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err && err.message || err)));

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // ---- 1. the page -----------------------------------------------------
    const status = await fetch(PAGE);
    check('the BeatCanvas page answers 200', status.status === 200, String(status.status));
    check('title names BeatCanvas Studio', /BeatCanvas Studio/i.test(await page.title()));
    const h1 = await page.$eval('h1', (el) => el.textContent);
    check('the heading names BeatCanvas Studio', /BeatCanvas Studio/i.test(h1), h1.trim());

    // ---- 2. the iframe ---------------------------------------------------
    const frame = await page.evaluate(() => {
        const f = document.getElementById('beatcanvasFrame');
        return f ? { src: f.getAttribute('src'), title: f.getAttribute('title') } : null;
    });
    check('the studio iframe is on the page', !!frame);
    check('the iframe points at the BeatCanvas Studio URL', frame && frame.src === BEATCANVAS_URL, frame && frame.src);
    check('the iframe has a title for screen readers', !!(frame && frame.title), frame && frame.title);

    // ---- 3. the new-tab link --------------------------------------------
    const links = await page.evaluate(() =>
        [...document.querySelectorAll('a')].filter((a) => a.getAttribute('href') === 'https://beatcanvas-studio.tamepapaya1.chatgpt.site')
            .map((a) => ({ target: a.getAttribute('target'), rel: a.getAttribute('rel') || '' }))
    );
    check('an open-in-new-tab link to the studio exists', links.length >= 1, `${links.length} link(s)`);
    check('the new-tab link carries target=_blank and rel=noopener',
        links.some((l) => l.target === '_blank' && /\bnoopener\b/.test(l.rel)),
        JSON.stringify(links[0] || null));

    // ---- 4. the reload button -------------------------------------------
    await page.evaluate(() => { window.__oldFrame = document.getElementById('beatcanvasFrame'); });
    await page.click('#bcReload');
    await sleep(200);
    const reloaded = await page.evaluate(() => {
        const f = document.getElementById('beatcanvasFrame');
        return {
            replaced: !!f && f !== window.__oldFrame,
            src: f ? f.getAttribute('src') : '',
        };
    });
    check('Reload replaces the iframe with a fresh document', reloaded.replaced);
    check('the reloaded iframe still points at the studio host',
        reloaded.src.startsWith(BEATCANVAS_URL), reloaded.src);

    await page.screenshot({ path: join(ARTIFACTS, 'beatcanvas.png'), fullPage: false });

    // ---- 5. the dashboard links to it ------------------------------------
    const dash = await (await fetch(`${BASE}/pages/dashboard.html`)).text();
    const dashLinks = (dash.match(/href="beatcanvas\.html"/g) || []).length;
    check('the dashboard tools grid links to beatcanvas.html', dashLinks >= 1, `${dashLinks} link(s)`);
    const tile = dash.match(/<a href="beatcanvas\.html" class="tool-item">[\s\S]*?<\/a>/);
    check('the dashboard tile is named BeatCanvas', !!tile && /BeatCanvas/.test(tile[0]),
        tile ? tile[0].replace(/\s+/g, ' ').slice(0, 120) : 'missing');
    check('the dashboard TOOLS list carries BeatCanvas too',
        /\{name:'BeatCanvas'[^}]*url:'beatcanvas\.html'\}/.test(dash));

    // ---- 6. no console errors -------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[beatcanvas] ${passed}/${results.length} checks passed`);
    if (failed) {
        console.log(`FAILED — ${failed} check(s) failed`);
        process.exitCode = 1;
    } else {
        console.log('OK — all beatcanvas checks passed');
    }
} catch (err) {
    console.error(`\n[beatcanvas] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill('SIGKILL');
}
