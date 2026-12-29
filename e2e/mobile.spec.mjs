// e2e/mobile.spec.mjs — Twin Mobile (pages/mobile.html), the phone controller, end to end.
//
// WHAT THIS PAGE IS
//
//   pages/mobile.html — the mobile PWA: Desk (Synesthesia / MIDI Evolver: 4 moods,
//   5 sliders, 8 glitch pads, bypass, reseed/recenter/randomize), Motion (gyroscope:
//   tilt → two evolver controls, shake → random glitch), Audio (microphone level →
//   an evolver control + links to the auditory tools), Learn (Harmonic Study Engine,
//   SoloKit, twin guides). Manifest + service worker for Add to Home Screen.
//
// WHAT IT MUST PROVE (hermetically — the evolver API on 127.0.0.1:8765 is stubbed;
// motion events are dispatched synthetically, no real sensors needed)
//
//   1. The page answers 200, loads, names Twin Mobile; manifest + SW + icon are served.
//   2. Four tabs; tapping Motion/Audio/Learn switches the visible section.
//   3. Desk: 4 mood chips · 5 sliders · 8 glitch pads · bypass → online after the poll.
//   4. Slider input POSTs the normalised value; a mood chip POSTs {action:'preset'}.
//   5. A glitch pad POSTs {action:'glitch', value:<kind>} and flashes.
//   6. Motion: Enable → synthetic tilt (gamma 20, beta 60) POSTs the mapped controls
//      (complexity ≈ 0.75 at γ +20° from the baseline); shake → glitch POST.
//   7. Audio tab: mic button + audio tool links (Audio Tagger … Audio Toolkit).
//   8. Learn tab: Harmonic Study Engine + SoloKit URL fields + open links.
//   9. The dashboard tools grid links to mobile.html (tile + TOOLS list).
//  10. 0 console errors.
//
// Run:  cd e2e && node mobile.spec.mjs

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
const PAGE = `${BASE}/pages/mobile.html`;
const API = 'http://127.0.0.1:8765';

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// click after centring the element (the fixed bottom tab bar can sit over buttons near the fold)
async function clickSel(page, sel) {
    await page.evaluate((s) => { const el = document.querySelector(s); if (el) { el.scrollIntoView({ block: 'center' }); el.click(); } }, sel);
    await sleep(45);
}

function findChrome() {
    if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (existsSync(sys)) return sys;
    return null;
}

// ---- the stubbed evolver API -------------------------------------------------
const stub = { complexity: 0.5, speed: 0.4, depth: 0.45, chaos: 0.3, glide: 0.5, bypass: false, preset: null, preset_name: null, glitch: null };
const posted = [];
const ccPosts = [];
const PAIRS = [[0, 1], [0, 2], [0, 3], [0, 4], [0, 8], [0, 21], [0, 22], [0, 23], [0, 24], [0, 25], [0, 26], [0, 27], [0, 28], [0, 29], [0, 30], [0, 31], [0, 32], [1, 11], [1, 23]];

function stateJSON() {
    return {
        ok: true, service: 'midi-evolver', version: '1.1.0',
        complexity: stub.complexity, speed: stub.speed, depth: stub.depth, chaos: stub.chaos, glide: stub.glide,
        bypass: stub.bypass, preset: stub.preset, preset_name: stub.preset_name, glitch: stub.glitch,
        params: { complexity: stub.complexity, speed: stub.speed, depth: stub.depth, chaos: stub.chaos, glide: stub.glide, bypass: stub.bypass },
        smoothed: { rate_hz: 0.25, active_fraction: 0.7, amplitude: 0.35, output_tau_s: 0.4, seed: 1 },
        targets: { count: 19, source: 'stub', pairs: PAIRS, values: PAIRS.map((p) => [p[0], p[1], 64]), detail: [] },
        output: { backend: 'mididings/jack', client: 'midi-evolver', connected: true, events_sent: 1234, ticks: 60 },
        events_sent: 1234, ticks: 60, uptime_s: 10,
        sources: { http: 1, osc: 0, midi: 0, state: 0 }, last_input: null,
        midi_in: { connected_sources: [], channel: 15, cc: {}, messages: 0, cc_accepted: 0 },
        osc: { port: 9000, received: 0 }, http: { port: 8765 }, feedback: [], state_path: null, dry_run: false,
    };
}

function cors() {
    return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
}

async function handleStub(req) {
    const url = req.url();
    const method = req.method();
    if (method === 'OPTIONS') return req.respond({ status: 204, headers: cors(), body: '' });
    if (url.endsWith('/api/state') && method === 'GET') {
        return req.respond({ status: 200, headers: { ...cors(), 'Content-Type': 'application/json' }, body: JSON.stringify(stateJSON()) });
    }
    if (url.endsWith('/api/cc') && method === 'POST') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
        ccPosts.push(body);
        return req.respond({ status: 200, headers: { ...cors(), 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, sent: (body.ccs || []).length }) });
    }
    if (url.endsWith('/api/params') && method === 'POST') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
        posted.push(body);
        if (body.action === 'glitch') {
            stub.glitch = { kind: body.value, t: 0.1, duration: 0.4, progress: 0.25 };
        } else if (body.action === 'preset') {
            const presets = { 1: 'Calm', 2: 'Flow', 3: 'Restless', 4: 'Storm', 5: 'Meditate' };
            const vals = { 1: [0.2, 0.15, 0.25, 0, 0.9], 2: [0.5, 0.4, 0.45, 0.3, 0.5], 3: [0.75, 0.75, 0.6, 0.65, 0.35], 4: [0.95, 0.9, 0.9, 0.9, 0.1], 5: [0.22, 0.07, 0.55, 0.05, 0.95] };
            const v = vals[body.value];
            if (v) { [stub.complexity, stub.speed, stub.depth, stub.chaos, stub.glide] = v; stub.preset = body.value; stub.preset_name = presets[body.value]; }
        } else if (typeof body.bypass === 'boolean') {
            stub.bypass = body.bypass;
        } else {
            for (const k of ['complexity', 'speed', 'depth', 'chaos', 'glide']) {
                if (typeof body[k] === 'number') { stub[k] = body[k]; stub.preset = null; stub.preset_name = null; }
            }
        }
        return req.respond({ status: 200, headers: { ...cors(), 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, changed: body, state: stateJSON() }) });
    }
    return req.respond({ status: 404, headers: cors(), body: '{}' });
}

let server = null;
let browser = null;

try {
    console.log(`[mobile] ${PAGE}`);
    server = spawn(process.execPath, [join(ROOT, 'lib', 'serve.js'), '--port', String(PORT), '--host', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    server.stderr.on('data', (d) => { stderr += d.toString(); });
    let up = false;
    for (let i = 0; i < 70 && !up; i++) { try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* not yet */ } if (!up) await sleep(150); }
    check('the server answers on a random local port', up, up ? BASE : stderr.slice(0, 200));
    if (!up) throw new Error('server did not start');

    browser = await puppeteer.launch({ headless: 'new', ...(findChrome() ? { executablePath: findChrome() } : {}), args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        if (req.url().startsWith(API)) handleStub(req).catch(() => {});
        else req.continue();
    });
    const consoleErrors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') { const t = msg.text(); if (!/fonts\.(googleapis|gstatic)\.com|Failed to load resource/.test(t)) consoleErrors.push(t); } });
    page.on('pageerror', (err) => consoleErrors.push(String((err && err.message) || err)));

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // ---- 1. page + PWA assets ------------------------------------------------
    check('the Twin Mobile page answers 200', (await fetch(PAGE)).status === 200);
    check('title names Twin Mobile', /Twin Mobile/i.test(await page.title()));
    const manifest = await (await fetch(`${BASE}/pages/mobile.webmanifest`)).json();
    check('the manifest is served and names the app', manifest.short_name === 'Twin' && manifest.display === 'standalone');
    check('the manifest icon resolves', (await fetch(`${BASE}/pages/mobile-icon.svg`)).status === 200);
    check('the service worker is served', (await fetch(`${BASE}/pages/mobile-sw.js`)).status === 200);

    // ---- 2. tabs -----------------------------------------------------------------
    const tabs = await page.evaluate(() => [...document.querySelectorAll('nav.tabs button')].map((b) => b.getAttribute('data-tab')));
    check('four tabs: desk, motion, audio, learn', tabs.join(',') === 'desk,motion,audio,learn', tabs.join(','));
    await page.click('nav.tabs button[data-tab="motion"]');
    const motionShown = await page.evaluate(() => document.getElementById('tab-motion').classList.contains('active') && !document.getElementById('tab-desk').classList.contains('active'));
    check('tapping Motion shows the motion section', motionShown);
    await page.click('nav.tabs button[data-tab="desk"]');

    // ---- 3. desk layout + poll -----------------------------------------------------
    await sleep(900);
    const desk = await page.evaluate(() => ({
        presets: document.querySelectorAll('[data-preset]').length,
        sliders: document.querySelectorAll('#sliders input[type="range"]').length,
        pads: [...document.querySelectorAll('[data-glitch]')].map((p) => p.getAttribute('data-glitch')),
        bypass: !!document.getElementById('btnBypass'),
        conn: document.getElementById('connPill').textContent,
        offline: document.body.classList.contains('offline'),
        stats: document.getElementById('deskStats').textContent,
    }));
    check('desk has 4 mood chips, 5 sliders, 8 glitch pads and bypass', desk.presets === 4 && desk.sliders === 5 && desk.bypass, `${desk.presets}/${desk.sliders}/${desk.pads.length}`);
    check('glitch pads are snap jump stutter chop flicker invert shuffle crush', desk.pads.join(',') === 'snap,jump,stutter,chop,flicker,invert,shuffle,crush', desk.pads.join(','));
    check('the poll renders the evolver as online', /online/.test(desk.conn) && !desk.offline, desk.conn);
    check('the stats line shows targets + events', /19 targets/.test(desk.stats) && /1234 CC events/.test(desk.stats), desk.stats);

    // ---- 4. slider + preset POST ---------------------------------------------------
    posted.length = 0;
    await page.evaluate(() => { const el = document.getElementById('in-speed'); el.value = '800'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(350);
    check('moving the speed slider POSTs {speed: 0.8}', posted.some((p) => Math.abs((p.speed || 0) - 0.8) < 1e-6), JSON.stringify(posted[0] || null));
    posted.length = 0;
    await page.click('[data-preset="4"]');
    await sleep(300);
    check('the Storm chip POSTs {action:"preset", value:4}', posted.some((p) => p.action === 'preset' && p.value === 4));

    // ---- 5. glitch pad ------------------------------------------------------------------
    posted.length = 0;
    await page.click('[data-glitch="stutter"]');
    await sleep(250);
    check('the Stutter pad POSTs {action:"glitch", value:"stutter"}', posted.some((p) => p.action === 'glitch' && p.value === 'stutter'));
    await sleep(700);

    // ---- 5b. sound: interaction blips + a sweeping tone (lib/ui-sound.js) --------------------
    const snd0 = await page.evaluate(() => (window.TwinSound ? window.TwinSound.state() : null));
    check('TwinSound is loaded, on by default, sine wave', !!snd0 && snd0.on === true && snd0.wave === 'sine', JSON.stringify(snd0 ? { on: snd0.on, wave: snd0.wave } : null));
    const waveOpts = await page.evaluate(() => [...document.querySelectorAll('#soundBar .tws-wave option')].map((o) => o.value));
    check('the sound bar offers sine, triangle, square', waveOpts.join(',') === 'sine,triangle,square', waveOpts.join(','));
    check('the sound bar is mounted in the Sound card (no floating bar)', await page.evaluate(() => !!document.querySelector('#soundBar .tws') && !document.querySelector('.tws-float')));

    const b0 = await page.evaluate(() => window.TwinSound.state().blips);
    await page.click('[data-glitch="snap"]');
    await sleep(180);
    const afterPad = await page.evaluate((n) => ({ d: window.TwinSound.state().blips - n, log: window.TwinSound.state().log.slice(-3) }), b0);
    check('tapping a glitch pad makes a sound (a blip is logged)', afterPad.d >= 1, `+${afterPad.d} blip(s)`);

    posted.length = 0;
    await page.evaluate(() => { const el = document.getElementById('in-complexity'); el.value = '900'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(320);
    const snd1 = await page.evaluate(() => window.TwinSound.state());
    const wantHz = 98 * Math.pow(2, 3 * 0.9);
    check('dragging complexity sweeps the tone to that value (~637 Hz at 0.90)', Math.abs(snd1.freq - wantHz) < 25 && Math.abs(snd1.following - 0.9) < 0.02,
        `freq=${snd1.freq}Hz want≈${Math.round(wantHz)}Hz following=${snd1.following}`);

    await page.select('#soundBar .tws-wave', 'triangle');
    await sleep(150);
    const snd2 = await page.evaluate(() => window.TwinSound.state());
    check('choosing triangle changes the wave', snd2.wave === 'triangle', snd2.wave);
    await page.select('#soundBar .tws-wave', 'square');
    await sleep(120);
    check('choosing square works too', (await page.evaluate(() => window.TwinSound.state().wave)) === 'square');

    // ---- 6. motion: the weather field (3D breathing field · drag-aimed wind · gust · media channels)
    await clickSel(page, 'nav.tabs button[data-tab="motion"]');
    await clickSel(page, '#btnMotion');
    await sleep(200);
    const live = await page.$eval('#motionState', (el) => el.textContent);
    check('Enable motion sensors attaches the listeners', /sensors live/.test(live), live);
    const w0 = await page.evaluate(() => window.__twinWeather.state());
    check('the weather starts calm (gust ≈ 0, dimension 1)', w0.intensity < 0.05 && w0.dim === 1, `gust ${w0.intensity.toFixed(2)} dim ${w0.dim}`);

    const br = await page.evaluate(() => [0.18, 0.25, 0.40, 0.43, 0.69, 0.96].map((u) => +window.__twinWeather.breath(u).toFixed(3)));
    check('breath = lungs: inhale 0.62 → tiny recoil 0.55 → fill 1.0 → hold 1.0 → exhale 0.5 → rest 0',
        br[0] > br[1] && br[2] > br[0] && br[2] === br[3] && Math.abs(br[4] - 0.5) < 0.01 && br[5] === 0, br.join(' → '));
    check('TwinMutation (the shared algorithm) is loaded with its roles', await page.evaluate(() => !!window.TwinMutation && window.TwinMutation.ROLES.join(',') === 'free,grow,posterize,outline,transparency'));

    // simulated phone motion → gust rises, dimension grows, evolver params are POSTed
    posted.length = 0;
    await page.evaluate(() => {
        for (let i = 0; i < 6; i++) {
            window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
                accelerationIncludingGravity: { x: 1, y: 2, z: 10.5 }, acceleration: { x: 2, y: 3, z: 4 },
                rotationRate: { alpha: 40, beta: 160, gamma: 60 }, interval: 16,
            }));
        }
        window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 40, gamma: 15 }));
    });
    await sleep(450);
    const w1 = await page.evaluate(() => window.__twinWeather.state());
    check('moving the phone raises the gust and wakes a new dimension', w1.intensity > 0.15 && w1.dim >= 2, `gust ${w1.intensity.toFixed(2)} dim ${w1.dim}`);
    const paramPost = posted.find((p) => typeof p.complexity === 'number' || typeof p.speed === 'number' || typeof p.depth === 'number' || typeof p.chaos === 'number');
    check('the weather field POSTs evolver params (0..1)', !!paramPost && Object.keys(paramPost).every((k) => ['complexity', 'speed', 'depth', 'chaos', 'glide'].includes(k) && paramPost[k] >= 0 && paramPost[k] <= 1), JSON.stringify(paramPost || null));

    // Gust / Calm
    await clickSel(page, '#btnGust'); await clickSel(page, '#btnGust'); await sleep(300);
    const wGust = await page.evaluate(() => window.__twinWeather.state());
    check('Gust raises the gust and the dimension', wGust.intensity > w1.intensity && wGust.dim >= 3, `gust ${wGust.intensity.toFixed(2)} dim ${wGust.dim}`);
    await clickSel(page, '#btnCalm'); await sleep(800);
    const wCalm = await page.evaluate(() => window.__twinWeather.state());
    check('Calm lets the gust settle back down', wCalm.intensity < wGust.intensity * 0.5, `${wCalm.intensity.toFixed(2)} vs ${wGust.intensity.toFixed(2)}`);

    // drag on the field → aim the wind by hand (the angle the whole feel takes)
    await page.evaluate(() => document.getElementById('weatherCanvas').scrollIntoView({ block: 'center' }));
    await sleep(150);
    const rect = await page.evaluate(() => { const r = document.getElementById('weatherCanvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const beforeDrag = await page.evaluate(() => window.__twinWeather.state());
    const px = rect.x + rect.w * ((185 + 120) / 640), py = rect.y + rect.h * (205 / 410);
    await page.mouse.move(px, py); await page.mouse.down(); await page.mouse.move(px + 3, py - 2); await page.mouse.up();
    await sleep(250);
    const aimed = await page.evaluate(() => window.__twinWeather.state());
    check('dragging the field aims the wind by hand (manual, new angle)', aimed.manual === true && (aimed.angle !== beforeDrag.angle || !beforeDrag.manual), `angle ${beforeDrag.angle}° → ${aimed.angle}° · wind ${aimed.wind.join(',')}`);
    await clickSel(page, '#btnAutoWind'); await sleep(120);
    check('Auto wind returns the direction to gravity/orientation', (await page.evaluate(() => window.__twinWeather.state().manual)) === false);

    // shake → random glitch
    posted.length = 0;
    await page.evaluate(() => window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: { x: 0, y: 0, z: 28 } })));
    await sleep(300);
    const shakePost = posted.find((p) => p.action === 'glitch');
    check('a shake fires a random glitch POST', !!shakePost && ['snap', 'jump', 'stutter', 'chop', 'flicker', 'invert', 'shuffle', 'crush'].includes(shakePost.value), JSON.stringify(shakePost || null));

    // media channels: add with look roles → raw CCs via /api/cc + refresh-proportionate mutations
    ccPosts.length = 0;
    const targetOpts = await page.evaluate(() => [...document.querySelectorAll('#mediaTarget option')].map((o) => o.value));
    check('the media channel target list is the 19 Synesthesia CCs', targetOpts.length === 19 && targetOpts.includes('0:21'), `${targetOpts.length} options`);
    for (const [tgt, role, cc] of [['0:21', 'grow', 21], ['0:22', 'posterize', 22], ['0:23', 'outline', 23], ['0:24', 'transparency', 24]]) {
        await page.select('#mediaTarget', tgt); await page.select('#mediaRole', role); await clickSel(page, '#btnAddChannel'); await sleep(90);
    }
    const chState = await page.evaluate(() => window.__twinWeather.state().channels);
    check('4 media channels added with roles grow/posterize/outline/transparency', chState.length === 4 && chState.map((c) => c.role).join(',') === 'grow,posterize,outline,transparency', chState.map((c) => `${c.cc}:${c.role}`).join(' '));
    await sleep(500);
    check('the channels stream raw CCs to POST /api/cc (0..127)', ccPosts.length > 0 && ccPosts.some((b) => Array.isArray(b.ccs) && b.ccs.length > 0 && b.ccs.every((c) => c.channel === 0 && c.cc >= 21 && c.cc <= 24 && c.value >= 0 && c.value <= 127)), JSON.stringify(ccPosts[0] || null).slice(0, 100));
    const mut0 = await page.evaluate(() => window.__twinWeather.state().mutations);
    for (let i = 0; i < 3; i++) { await clickSel(page, '#btnGust'); await sleep(240); }
    await sleep(500);
    const wMut = await page.evaluate(() => window.__twinWeather.state());
    check('refresh-proportionate mutations fire at high gust (poses move)', wMut.mutations > mut0 && wMut.channels.some((c) => Math.abs(c.pose - 0.5) > 0.02), `mutations ${mut0} → ${wMut.mutations}`);
    const rows = await page.evaluate(() => document.querySelectorAll('#chanList .chan').length);
    check('channel rows are listed (value bars + mutation flash class)', rows === 4);

    // keyboard shortcuts: 5 / M = Meditate preset, 1-4 moods, G gust, B bypass
    posted.length = 0;
    await clickSel(page, 'nav.tabs button[data-tab="desk"]');
    await page.keyboard.press('5');
    await sleep(300);
    check('keyboard 5 triggers preset 5 (Meditate)', posted.some((p) => p.action === 'preset' && p.value === 5), JSON.stringify(posted[0] || null));
    posted.length = 0;
    await page.keyboard.press('3');
    await sleep(300);
    check('keyboard 3 triggers preset 3 (Restless)', posted.some((p) => p.action === 'preset' && p.value === 3));
    posted.length = 0;
    await page.keyboard.press('b');
    await sleep(300);
    check('keyboard B toggles bypass', posted.some((p) => typeof p.bypass === 'boolean'));
    const g0 = await page.evaluate(() => window.__twinWeather.state().gust);
    await page.keyboard.press('g');
    await sleep(120);
    const g1 = await page.evaluate(() => window.__twinWeather.state().gust);
    check('keyboard G pulses a gust', g1 > g0, `${g0.toFixed(2)} → ${g1.toFixed(2)}`);
    await clickSel(page, '#btnCalm'); await sleep(50);
    await clickSel(page, 'nav.tabs button[data-tab="motion"]');

    // ---- 7. audio tab ------------------------------------------------------------------------
    await page.click('nav.tabs button[data-tab="audio"]');
    const audio = await page.evaluate(() => ({
        mic: !!document.getElementById('btnMic'),
        mapOptions: [...document.querySelectorAll('#mapMic option')].map((o) => o.value),
        tools: [...document.querySelectorAll('#tab-audio .tool b')].map((b) => b.textContent),
    }));
    check('audio tab has the microphone sensor button + a mapping select', audio.mic && audio.mapOptions.includes('depth') && audio.mapOptions.includes('off'));
    check('audio tab lists the auditory tools (Audio Tagger, Segmenter, Mixer, Audio Splitter, HeartMuLa, Audio Toolkit)',
        ['Audio Tagger', 'Loopable Video Segmenter', 'GarageBand Mixer', 'Audio Splitter', 'HeartMuLa', 'Audio Toolkit'].every((n) => audio.tools.includes(n)), audio.tools.join(', '));

    // ---- 8. learn tab ---------------------------------------------------------------------------
    await page.click('nav.tabs button[data-tab="learn"]');
    const learn = await page.evaluate(() => ({
        hs: document.getElementById('url-hs').value,
        solokit: document.getElementById('url-solokit').value,
        hsHref: document.getElementById('open-hs').getAttribute('href'),
        solokitHref: document.getElementById('open-solokit').getAttribute('href'),
        guides: [...document.querySelectorAll('#tab-learn .tool b')].map((b) => b.textContent),
    }));
    check('learn tab has Harmonic Study Engine on :5173 and SoloKit on :8000', /:5173$/.test(learn.hs) && /:8000$/.test(learn.solokit), `${learn.hs} · ${learn.solokit}`);
    check('learn open links follow the URL fields', learn.hsHref === learn.hs && learn.solokitHref === learn.solokit);
    check('learn tab links the twin guides', learn.guides.includes('The Playbook') && learn.guides.includes('MIDI Evolver desk'), learn.guides.join(', '));

    await page.click('nav.tabs button[data-tab="desk"]');
    await sleep(300);
    await page.screenshot({ path: join(ARTIFACTS, 'mobile.png'), fullPage: false });

    // ---- 9. dashboard link -------------------------------------------------------------------------
    const dash = await (await fetch(`${BASE}/pages/dashboard.html`)).text();
    check('the dashboard tools grid links to mobile.html', /href="mobile\.html"/.test(dash));
    check('the dashboard TOOLS list carries Twin Mobile', /\{name:'Twin Mobile'[^}]*url:'mobile\.html'\}/.test(dash));

    // ---- 10. console errors -----------------------------------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[mobile] ${passed}/${results.length} checks passed`);
    if (failed) { console.log(`FAILED — ${failed} check(s) failed`); process.exitCode = 1; } else { console.log('OK — all mobile checks passed'); }
} catch (err) {
    console.error(`\n[mobile] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill('SIGKILL');
}
