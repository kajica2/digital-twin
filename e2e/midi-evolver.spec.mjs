// e2e/midi-evolver.spec.mjs — the MIDI Evolver dashboard page, end to end.
//
// WHAT THIS PAGE IS
//
//   pages/midi-evolver.html — the web desk for the midi-evolver service
//   (lib/midi-evolver): five sliders (complexity, speed, depth, chaos, glide),
//   four mood presets (Calm / Flow / Restless / Storm), bypass + reseed +
//   recenter + randomize, a live state readout and a pre-flight runner.
//   It talks to the local service at http://127.0.0.1:8765.
//
// WHAT IT MUST PROVE (hermetically — the evolver API is stubbed, so CI does
// not need the service, jackd or Synesthesia)
//
//   1. The page exists, loads, and names the MIDI Evolver.
//   2. It has exactly 5 sliders and 8 buttons (4 presets + 4 actions).
//   3. The state poll renders online + preset + targets.
//   4. Moving a slider POSTs the normalised value (0..1) to /api/params.
//   5. A preset button POSTs {action:'preset', value:N}.
//   6. Bypass POSTs {bypass:true} and reflects aria-pressed.
//   7. Pre-flight renders the PASS/WARN list from GET /api/preflight.
//   8. The dashboard links to midi-evolver.html (tile + TOOLS list).
//   9. 0 console errors.
//
// Run:  cd e2e && node midi-evolver.spec.mjs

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
const PAGE = `${BASE}/pages/midi-evolver.html`;
const API = 'http://127.0.0.1:8765';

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

// ---- the stubbed evolver API ------------------------------------------------
const stub = {
    complexity: 0.5, speed: 0.4, depth: 0.45, chaos: 0.3, glide: 0.5,
    bypass: false, preset: null, preset_name: null,
    events_sent: 1000, glitch: null,
};
const posted = [];

function stateJSON() {
    return {
        ok: true, service: 'midi-evolver', version: '1.1.0',
        complexity: stub.complexity, speed: stub.speed, depth: stub.depth, chaos: stub.chaos, glide: stub.glide,
        bypass: stub.bypass, preset: stub.preset, preset_name: stub.preset_name,
        glitch: stub.glitch,
        params: { complexity: stub.complexity, speed: stub.speed, depth: stub.depth, chaos: stub.chaos, glide: stub.glide, bypass: stub.bypass },
        smoothed: { complexity: stub.complexity, speed: stub.speed, depth: stub.depth, chaos: stub.chaos, glide: stub.glide, rate_hz: 0.25, active_fraction: 0.7, amplitude: 0.35, output_tau_s: 0.4, seed: 1 },
        targets: {
            count: 3, source: 'stub', pairs: [[0, 1], [0, 21], [1, 11]],
            values: [[0, 1, 64], [0, 21, 40], [1, 11, 90]], detail: [],
        },
        output: { backend: 'mididings/jack', client: 'midi-evolver', port_pattern: 'x', connected: true, events_sent: stub.events_sent, ticks: 5 },
        events_sent: stub.events_sent, ticks: 5, uptime_s: 12,
        sources: { http: 2, osc: 1, midi: 0, state: 0 }, last_input: null,
        midi_in: { connected_sources: ['stub'], channel: 15, cc: {}, messages: 0, cc_accepted: 0 },
        osc: { port: 9000, received: 1 }, http: { port: 8765 }, feedback: [], state_path: null, dry_run: false,
    };
}

const preflightJSON = {
    ok: true, passed: 3, failed: 0, warned: 1,
    checks: [
        { id: 'mididings', name: 'mididings installed (JACK backend)', ok: true, detail: "backends=['jack']" },
        { id: 'service_http', name: 'evolver HTTP API answers', ok: true, detail: 'v1.1.0' },
        { id: 'output_loopback', name: 'IAC Bus 1 carries evolver CC traffic', ok: true, detail: '48 CC messages in 1.0 s' },
        { id: 'synesthesia', name: 'Synesthesia is running', ok: false, warn: true, detail: 'not running', fix: 'open -a Synesthesia' },
    ],
};

function corsHeaders() {
    return {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
    };
}

async function handleStub(req) {
    const url = req.url();
    const method = req.method();
    if (method === 'OPTIONS') {
        return req.respond({ status: 204, headers: corsHeaders(), body: '' });
    }
    if (url.endsWith('/api/state') && method === 'GET') {
        return req.respond({ status: 200, headers: { ...corsHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(stateJSON()) });
    }
    if (url.endsWith('/api/preflight') && method === 'GET') {
        return req.respond({ status: 200, headers: { ...corsHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(preflightJSON) });
    }
    if (url.endsWith('/api/params') && method === 'POST') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
        posted.push(body);
        if (body.action === 'preset') {
            const presets = {
                1: { name: 'Calm', complexity: 0.20, speed: 0.15, depth: 0.25, chaos: 0.00, glide: 0.90 },
                2: { name: 'Flow', complexity: 0.50, speed: 0.40, depth: 0.45, chaos: 0.30, glide: 0.50 },
                3: { name: 'Restless', complexity: 0.75, speed: 0.75, depth: 0.60, chaos: 0.65, glide: 0.35 },
                4: { name: 'Storm', complexity: 0.95, speed: 0.90, depth: 0.90, chaos: 0.90, glide: 0.10 },
            };
            const p = presets[body.value];
            if (p) { Object.assign(stub, p); stub.preset = body.value; stub.preset_name = p.name; }
        } else if (typeof body.bypass === 'boolean') {
            stub.bypass = body.bypass;
        } else if (body.action === 'glitch') {
            stub.glitch = { kind: body.value, t: 0.1, duration: 0.4, progress: 0.25 };
        } else if (body.action === 'reseed' || body.action === 'center' || body.action === 'randomize') {
            // action recorded, state unchanged
        } else {
            for (const k of ['complexity', 'speed', 'depth', 'chaos', 'glide']) {
                if (typeof body[k] === 'number') { stub[k] = body[k]; stub.preset = null; stub.preset_name = null; }
            }
        }
        return req.respond({ status: 200, headers: { ...corsHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, changed: body, state: stateJSON() }) });
    }
    return req.respond({ status: 404, headers: corsHeaders(), body: '{}' });
}

let server = null;
let browser = null;

try {
    console.log(`[midi-evolver] ${PAGE}`);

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
    await page.setViewport({ width: 1280, height: 1100 });

    // Hermetic: the evolver API is stubbed on 127.0.0.1:8765 (CORS preflight included).
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        if (req.url().startsWith(API)) {
            handleStub(req).catch(() => {});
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

    // ---- 1. the page -------------------------------------------------------
    const status = await fetch(PAGE);
    check('the MIDI Evolver page answers 200', status.status === 200, String(status.status));
    check('title names the MIDI Evolver', /MIDI Evolver/i.test(await page.title()));
    const h1 = await page.$eval('h1', (el) => el.textContent);
    check('the heading names the MIDI Evolver', /MIDI Evolver/i.test(h1), h1.trim());

    // ---- 2. 5 sliders + 8 buttons -------------------------------------------
    const layout = await page.evaluate(() => {
        const sliders = [...document.querySelectorAll('.desk input[type="range"]')].map((el) => el.id);
        const presets = document.querySelectorAll('[data-preset]').length;
        const actions = ['btnBypass', 'btnReseed', 'btnCenter', 'btnRandomize'].filter((id) => document.getElementById(id)).length;
        const glitches = [...document.querySelectorAll('[data-glitch]')].map((el) => el.getAttribute('data-glitch'));
        const heads = [...document.querySelectorAll('.slider-label')].map((el) => el.textContent.trim());
        return { sliders, presets, actions, glitches, heads };
    });
    check('there are exactly 5 sliders', layout.sliders.length === 5, layout.sliders.join(','));
    check('sliders are complexity, speed, depth, chaos, glide',
        ['in-complexity', 'in-speed', 'in-depth', 'in-chaos', 'in-glide'].every((id) => layout.sliders.includes(id)) &&
        layout.heads.join(',') === 'complexity,speed,depth,chaos,glide', layout.heads.join(','));
    check('there are 8 presets+actions buttons (4 + 4)', layout.presets === 4 && layout.actions === 4,
        `${layout.presets} presets + ${layout.actions} actions`);
    check('the glitch row has 8 buttons: snap jump stutter chop flicker invert shuffle crush',
        layout.glitches.join(',') === 'snap,jump,stutter,chop,flicker,invert,shuffle,crush', layout.glitches.join(','));

    // ---- 3. state poll renders online -----------------------------------------
    await sleep(1100);
    const rendered = await page.evaluate(() => ({
        conn: document.getElementById('connPill').textContent,
        mode: document.getElementById('modePill').textContent,
        preset: document.getElementById('presetPill').textContent,
        targets: document.getElementById('stTargets').textContent,
        ccCells: document.querySelectorAll('#ccgrid .cc').length,
        offline: document.body.classList.contains('offline'),
        valComplexity: document.getElementById('val-complexity').textContent,
    }));
    check('the poll renders the service as online', /online/.test(rendered.conn) && !rendered.offline, rendered.conn);
    check('the state targets render (3 stub CCs)', /3 CCs/.test(rendered.targets) && rendered.ccCells === 3,
        `${rendered.targets} · ${rendered.ccCells} cells`);
    check('the slider readout starts at the stub value 0.50', rendered.valComplexity === '0.50', rendered.valComplexity);

    // ---- 4. moving a slider POSTs the normalised value -------------------------
    posted.length = 0;
    await page.evaluate(() => {
        const el = document.getElementById('in-complexity');
        el.value = '900';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(450);
    const sliderPost = posted.find((p) => typeof p.complexity === 'number');
    check('moving the complexity slider POSTs {complexity: 0.9}', !!sliderPost && Math.abs(sliderPost.complexity - 0.9) < 1e-6,
        JSON.stringify(sliderPost || null));
    const readout = await page.$eval('#val-complexity', (el) => el.textContent);
    check('the slider readout follows the move (0.90)', readout === '0.90', readout);

    // ---- 5. preset button POSTs action preset -----------------------------------
    posted.length = 0;
    await page.click('[data-preset="4"]');
    await sleep(350);
    const presetPost = posted.find((p) => p.action === 'preset');
    check('the Storm button POSTs {action:"preset", value:4}', !!presetPost && presetPost.value === 4, JSON.stringify(presetPost || null));
    const afterPreset = await page.evaluate(() => ({
        pressed: document.querySelector('[data-preset="4"]').getAttribute('aria-pressed'),
        preset: document.getElementById('presetPill').textContent,
        comp: document.getElementById('val-complexity').textContent,
    }));
    check('the Storm button shows as pressed and the preset label updates',
        afterPreset.pressed === 'true' && /Storm/.test(afterPreset.preset), JSON.stringify(afterPreset));
    check('preset feedback moved the complexity slider to 0.95', afterPreset.comp === '0.95', afterPreset.comp);

    // ---- 6. bypass toggle --------------------------------------------------------
    posted.length = 0;
    await page.click('#btnBypass');
    await sleep(350);
    const bypassPost = posted.find((p) => p.bypass === true);
    check('Bypass POSTs {bypass:true}', !!bypassPost, JSON.stringify(posted[0] || null));
    const bypassUi = await page.evaluate(() => ({
        pressed: document.getElementById('btnBypass').getAttribute('aria-pressed'),
        pill: !document.getElementById('bypassPill').hidden,
    }));
    check('Bypass shows aria-pressed=true and the holding pill', bypassUi.pressed === 'true' && bypassUi.pill, JSON.stringify(bypassUi));

    // ---- 6b. glitch row ---------------------------------------------------------
    posted.length = 0;
    await page.click('[data-glitch="snap"]');
    await sleep(350);
    const glitchPost = posted.find((p) => p.action === 'glitch');
    check('the SNAP button POSTs {action:"glitch", value:"snap"}', !!glitchPost && glitchPost.value === 'snap',
        JSON.stringify(glitchPost || null));
    const glitchUi = await page.evaluate(() => ({
        pill: !document.getElementById('glitchPill').hidden,
        text: document.getElementById('glitchPill').textContent,
    }));
    check('the active glitch shows in the pill (glitch: snap)', glitchUi.pill && /glitch: snap/.test(glitchUi.text), glitchUi.text);

    // ---- 7. pre-flight -------------------------------------------------------------
    await page.click('#btnPreflight');
    await sleep(500);
    const pf = await page.evaluate(() => ({
        pill: document.getElementById('preflightPill').textContent,
        items: [...document.querySelectorAll('#preflightList li')].map((li) => li.textContent),
    }));
    check('pre-flight renders the check list (4 stub checks)', pf.items.length === 4, `${pf.items.length} items`);
    check('pre-flight shows PASS / WARN marks and the OK summary',
        /OK — 3 passed, 1 warnings/.test(pf.pill) && pf.items.filter((t) => /^PASS/.test(t)).length === 3 &&
        pf.items.some((t) => /^WARN/.test(t)), pf.pill);

    await page.screenshot({ path: join(ARTIFACTS, 'midi-evolver.png'), fullPage: false });

    // ---- 8. the dashboard links to it ------------------------------------------------
    const dash = await (await fetch(`${BASE}/pages/dashboard.html`)).text();
    const dashLinks = (dash.match(/href="midi-evolver\.html"/g) || []).length;
    check('the dashboard tools grid links to midi-evolver.html', dashLinks >= 1, `${dashLinks} link(s)`);
    check('the dashboard TOOLS list carries MIDI Evolver too',
        /\{name:'MIDI Evolver'[^}]*url:'midi-evolver\.html'\}/.test(dash));

    // ---- 9. no console errors ---------------------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[midi-evolver] ${passed}/${results.length} checks passed`);
    if (failed) {
        console.log(`FAILED — ${failed} check(s) failed`);
        process.exitCode = 1;
    } else {
        console.log('OK — all midi-evolver checks passed');
    }
} catch (err) {
    console.error(`\n[midi-evolver] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill('SIGKILL');
}
