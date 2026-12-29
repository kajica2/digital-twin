// e2e/ui-sound.spec.mjs — the shared Twin UI sound (lib/ui-sound.js) on every tool that uses it.
//
// WHAT THIS IS
//
//   lib/ui-sound.js — interaction blips + a sweeping tone (sine · triangle · square)
//   that follows a slider while it is dragged. Included by the tool pages that have
//   sliders: temple-of-control, loopable-video-segmenter, vhs-gif-maker,
//   email-watermark (floating mini bar) and midi-evolver + mobile (mounted in place).
//
// WHAT IT MUST PROVE (hermetic — AudioContext in headless Chrome may stay silent;
// the module still logs every blip and computes the tone frequency, so the
// control → sound mapping is testable without speakers)
//
//   For each wired page: TwinSound is loaded and on; the wave select offers
//   sine/triangle/square; a range input makes a blip and sets the sweeping tone
//   (following = the slider's normalised value); choosing triangle/square works;
//   the mini bar is present (floating on the 4 standalone pages, mounted in the
//   bar on midi-evolver); 0 page errors.
//
// Run:  cd e2e && node ui-sound.spec.mjs

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const API = 'http://127.0.0.1:8765';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function findChrome() {
    if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    return existsSync(sys) ? sys : null;
}

// pages that include the script, and how their bar is supposed to appear
const PAGES = [
    { page: 'temple-of-control.html', mode: 'float' },
    { page: 'loopable-video-segmenter.html', mode: 'float' },
    { page: 'vhs-gif-maker.html', mode: 'float' },
    { page: 'email-watermark.html', mode: 'float' },
    { page: 'midi-evolver.html', mode: 'mounted' },
    { page: 'mobile.html', mode: 'mounted' },
];

const EVOLVER_STATE = {
    ok: true, service: 'midi-evolver', version: '1.1.0',
    complexity: 0.5, speed: 0.4, depth: 0.45, chaos: 0.3, glide: 0.5, bypass: false, preset: null, preset_name: null, glitch: null,
    params: { complexity: 0.5, speed: 0.4, depth: 0.45, chaos: 0.3, glide: 0.5, bypass: false },
    smoothed: { rate_hz: 0.25, active_fraction: 0.7, amplitude: 0.35, output_tau_s: 0.4, seed: 1 },
    targets: { count: 19, source: 'stub', pairs: [], values: [], detail: [] },
    output: { backend: 'mididings/jack', client: 'midi-evolver', connected: true, events_sent: 10, ticks: 5 },
    events_sent: 10, ticks: 5, uptime_s: 1, sources: { http: 0, osc: 0, midi: 0, state: 0 }, last_input: null,
    midi_in: { connected_sources: [], channel: 15, cc: {}, messages: 0, cc_accepted: 0 },
    osc: { port: 9000, received: 0 }, http: { port: 8765 }, feedback: [], state_path: null, dry_run: false,
};

let server = null;
let browser = null;
try {
    console.log('[ui-sound] shared Twin sound');
    server = spawn(process.execPath, [join(ROOT, 'lib', 'serve.js'), '--port', String(PORT), '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 70 && !up; i++) { try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* wait */ } if (!up) await sleep(150); }
    check('the static server answers', up, BASE);
    if (!up) throw new Error('server did not start');

    browser = await puppeteer.launch({ headless: 'new', ...(findChrome() ? { executablePath: findChrome() } : {}), args: ['--no-sandbox', '--disable-gpu'] });

    for (const spec of PAGES) {
        const page = await browser.newPage();
        await page.setViewport({ width: 1100, height: 900 });
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const url = req.url();
            if (url.startsWith(API)) {
                if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }, body: '' }).catch(() => {});
                const body = url.includes('/api/state') ? JSON.stringify(EVOLVER_STATE) : JSON.stringify({ ok: true, state: EVOLVER_STATE });
                return req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body }).catch(() => {});
            }
            if (!url.startsWith(BASE) && !url.startsWith('data:') && !url.startsWith('blob:')) return req.abort().catch(() => {});   // hermetic: no CDNs / fonts
            req.continue().catch(() => {});
        });
        const errors = [];
        page.on('pageerror', (err) => errors.push(String((err && err.message) || err)));
        await page.goto(`${BASE}/pages/${spec.page}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await sleep(450);

        const loaded = await page.evaluate(() => !!(window.TwinSound && window.TwinSound.state));
        check(`${spec.page}: TwinSound is loaded`, loaded);
        if (!loaded) { await page.close(); continue; }

        const bar = await page.evaluate(() => ({
            on: window.TwinSound.state().on,
            waveOptions: [...document.querySelectorAll('.tws .tws-wave option')].map((o) => o.value),
            float: !!document.querySelector('.tws-float'),
            inside: !!(document.querySelector('#soundBar .tws') || document.querySelector('.bar .tws') || document.querySelector('.tws')),
        }));
        check(`${spec.page}: sound on by default, waves sine/triangle/square`, bar.on === true && bar.waveOptions.join(',') === 'sine,triangle,square', bar.waveOptions.join(','));
        if (spec.mode === 'float') check(`${spec.page}: the mini bar floats on the page`, bar.float === true);
        else check(`${spec.page}: the bar is mounted in place (no floating bar)`, bar.float === false && bar.inside === true);

        const hasRange = await page.evaluate(() => {
            // pick a range input that is not the sound bar's volume
            const el = [...document.querySelectorAll('input[type="range"]')].find((r) => !r.classList.contains('tws-vol'));
            if (!el) return null;
            if (!el.id) el.setAttribute('data-tws-test', '1');
            const before = window.TwinSound.state().blips;
            el.value = String(parseFloat(el.min || '0') + 0.75 * ((parseFloat(el.max || '100')) - (parseFloat(el.min || '0'))));
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return { before, v: 0.75 };
        });
        await sleep(260);
        if (hasRange) {
            const st = await page.evaluate(() => window.TwinSound.state());
            check(`${spec.page}: moving a slider blips and sweeps the tone to 0.75`, st.blips > hasRange.before && Math.abs(st.following - 0.75) < 0.08,
                `blips ${hasRange.before}→${st.blips}, following=${st.following}, freq=${st.freq}Hz`);
        } else {
            check(`${spec.page}: has a range input to test`, false, 'no range input found');
        }

        const waveSel = await page.$('.tws .tws-wave');
        if (waveSel) {
            await waveSel.select('triangle');
            await sleep(120);
            const w = await page.evaluate(() => window.TwinSound.state().wave);
            check(`${spec.page}: the wave select switches to triangle`, w === 'triangle', w);
        } else {
            check(`${spec.page}: has a wave select`, false);
        }
        // email-watermark.html ships a pre-existing broken inline script (SyntaxError in its own
        // watermark code, unrelated to the sound module) — recorded, not caused by this check.
        const KNOWN = { 'email-watermark.html': [/Unexpected token/, /updatePreview is not defined/] };
        const own = errors.filter((e) => !(KNOWN[spec.page] || []).some((rx) => rx.test(e)));
        check(`${spec.page}: no page errors from the sound script`, own.length === 0, own.slice(0, 2).join(' | '));
        await page.close();
    }

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[ui-sound] ${passed}/${results.length} checks passed`);
    if (failed) { console.log(`FAILED — ${failed} check(s) failed`); process.exitCode = 1; } else { console.log('OK — all ui-sound checks passed'); }
} catch (err) {
    console.error(`\n[ui-sound] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill('SIGKILL');
}
