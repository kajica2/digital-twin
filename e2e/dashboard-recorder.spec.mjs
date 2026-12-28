// e2e/dashboard-recorder.spec.mjs — the Sound Recorder on pages/dashboard.html, end to end.
//
// THE PROMISE ON THE PAGE
//
//   Press Record → the sound wave draws live as you speak → press Stop →
//   the take becomes an MP3 · 320 kbps and downloads itself.
//
// WHAT THIS SPEC DOES
//
//   Chrome's fake microphone (a steady beep) supplies the audio, so this is
//   the REAL recorder pipeline: MediaRecorder (webm/opus) → the page's
//   AnalyserNode waveform → the vendored ffmpeg.wasm core (libmp3lame) →
//   the anchor that clicks itself. The downloaded file is then MEASURED with
//   ffprobe: mp3, 320000 bit/s, and at least a second long.
//
//   A green check that only asserted "a download happened" would pass on a
//   file that is silent, or 128 kbps, or an empty blob. The measurement is
//   the contract.
//
// Usage:
//   cd e2e && node dashboard-recorder.spec.mjs
//   CHROME_PATH=... node dashboard-recorder.spec.mjs
//
// It spawns its own server on a random port (and kills it in finally), and
// writes downloads only to a temp directory — nothing in the repo changes.

import puppeteer from 'puppeteer';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const ARTIFACTS = join(__dirname, 'artifacts');
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = `${BASE}/pages/dashboard.html`;
const DOWNLOAD_DIR = mkdtempSync(join(tmpdir(), 'dashboard-recorder-dl-'));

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
    const child = spawn(process.execPath, [join(ROOT, 'lib', 'serve.js'), '--port', String(PORT), '--host', '127.0.0.1'], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    return child;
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

function probe(file) {
    const res = spawnSync('ffprobe', [
        '-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=codec_name,bit_rate,duration,channels,sample_rate',
        '-of', 'json', file,
    ], { encoding: 'utf8' });
    try {
        const j = JSON.parse(res.stdout || '{}');
        const s = (j.streams && j.streams[0]) || {};
        return {
            codec: s.codec_name,
            bitRate: Number(s.bit_rate),
            duration: Number(s.duration),
            channels: Number(s.channels),
        };
    } catch {
        return {};
    }
}

let server = null;
let browser = null;

try {
    console.log(`[dashboard-recorder] ${PAGE}`);

    server = startServer();
    let stderr = '';
    server.stderr.on('data', (d) => { stderr += d.toString(); });
    const up = await waitForServer(`${BASE}/api/health`);
    check('the server answers on a random local port', up, up ? BASE : stderr.slice(0, 200));
    if (!up) throw new Error('server did not start');

    browser = await puppeteer.launch({
        headless: 'new',
        ...(await findChrome() ? { executablePath: await findChrome() } : {}),
        args: [
            '--no-sandbox',
            '--disable-gpu',
            '--hide-scrollbars',
            // A steady fake beep instead of a microphone, and no permission prompt.
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
        ],
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    // Downloads go to a temp dir, never the user's Downloads folder.
    const cdp = await page.createCDPSession();
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });

    const consoleErrors = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const text = msg.text();
            // Fonts come from a third-party CDN; a blocked CDN is not a page fault.
            if (/fonts\.(googleapis|gstatic)\.com/.test(text)) return;
            consoleErrors.push(text);
        }
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err && err.message || err)));

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // ---- 1. the page loads and the recorder is on it --------------------
    check('title is the Dashboard', /Dashboard/i.test(await page.title()));

    const hasControls = await page.evaluate(() => ({
        btn: !!document.getElementById('recBtn'),
        wave: !!document.getElementById('recWave'),
        time: !!document.getElementById('recTime'),
        status: !!document.getElementById('recStatus'),
        waveSize: (() => {
            const c = document.getElementById('recWave');
            return c ? { w: c.clientWidth, h: c.clientHeight } : null;
        })(),
    }));
    check('the recorder is on the page', hasControls.btn && hasControls.wave && hasControls.time && hasControls.status);
    check('the waveform canvas has real geometry', !!hasControls.waveSize && hasControls.waveSize.w > 200 && hasControls.waveSize.h >= 80,
        JSON.stringify(hasControls.waveSize));
    const initialStatus = await page.$eval('#recStatus', (el) => el.textContent);
    check('the status promises MP3 · 320 kbps and auto-download', /MP3 · 320 kbps/.test(initialStatus) && /download/i.test(initialStatus),
        initialStatus);

    // Baseline: how much of the canvas is inked before recording (the centre line).
    const inkBefore = await page.evaluate(() => {
        const c = document.getElementById('recWave');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
        return n;
    });

    // ---- 2. record ------------------------------------------------------
    await page.click('#recBtn');
    await page.waitForFunction(() => /Recording…/.test(document.getElementById('recStatus').textContent), { timeout: 10000 });
    check('pressing Record starts — the status says Recording', true);

    // The button flips to Stop.
    const btnRecording = await page.$eval('#recBtn', (el) => ({ text: el.textContent.trim(), cls: el.className }));
    check('the button flips to Stop while recording', /Stop/.test(btnRecording.text) && /recording/.test(btnRecording.cls), btnRecording.text);

    // Give it ~1.6s of the fake beep.
    await sleep(1600);

    // During recording: the clock moved, and the wave is being drawn.
    const during = await page.evaluate(() => {
        const c = document.getElementById('recWave');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++;
        return { time: document.getElementById('recTime').textContent, ink };
    });
    check('the clock is counting while recording', /^0:0[1-9]\.\d$/.test(during.time) || /^0:[1-5]\d\.\d$/.test(during.time), during.time);
    check('the sound wave is drawn live on the canvas', during.ink > inkBefore * 1.5,
        `inked pixels ${inkBefore} → ${during.ink}`);

    await page.screenshot({ path: join(ARTIFACTS, 'dashboard-recorder-recording.png'), clip: await page.$eval('#recorder', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
    }) });

    // ---- 3. stop → MP3 · 320 kbps → download ---------------------------
    await page.click('#recBtn');
    await page.waitForFunction(
        () => /MP3 · 320 kbps ·/.test(document.getElementById('recStatus').textContent),
        { timeout: 90000 },
    );
    const finalStatus = await page.$eval('#recStatus', (el) => el.textContent);
    check('after Stop the status reports MP3 · 320 kbps with the take length', /✓ MP3 · 320 kbps · \d+\.\d+ s · \d+ KB — downloaded recording-\d{8}-\d{6}\.mp3/.test(finalStatus),
        finalStatus);

    // The download lands in the temp dir.
    let files = [];
    for (let i = 0; i < 60; i++) {
        files = readdirSync(DOWNLOAD_DIR).filter((f) => /^recording-\d{8}-\d{6}\.mp3$/.test(f));
        if (files.length && !files.some((f) => f.endsWith('.crdownload'))) break;
        await sleep(250);
    }
    check('the MP3 downloaded itself with the timestamped name', files.length === 1, files.join(', '));

    if (files.length) {
        const file = join(DOWNLOAD_DIR, files[0]);
        const size = statSync(file).size;
        check('the downloaded file is a real file (not a stub)', size > 8000, `${size} bytes`);

        const head = readFileSync(file).subarray(0, 3);
        const isId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
        const isSync = head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
        check('the downloaded file starts like an MP3 (ID3 tag or frame sync)', isId3 || isSync,
            isId3 ? 'ID3' : isSync ? '0xFFEx' : head.toString('hex'));

        const p = probe(file);
        check('ffprobe says the codec is mp3', p.codec === 'mp3', String(p.codec));
        check('ffprobe says the bitrate is 320 kbps (320000 bit/s)', p.bitRate === 320000, String(p.bitRate));
        check('ffprobe says the take is at least a second long', p.duration >= 1.0, `${p.duration}s`);

        // Keep the evidence for the human reading the artifacts.
        rmSync(join(ARTIFACTS, files[0]), { force: true });
        await import('node:fs/promises').then((fs) => fs.copyFile(file, join(ARTIFACTS, files[0])));
    }

    await page.screenshot({ path: join(ARTIFACTS, 'dashboard-recorder.png'), clip: await page.$eval('#recorder', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
    }) });

    // ---- 4. once more — a fresh recording still works after one finished --
    await page.click('#recBtn');
    await page.waitForFunction(() => /Recording…/.test(document.getElementById('recStatus').textContent), { timeout: 10000 });
    await sleep(600);
    await page.click('#recBtn');
    await page.waitForFunction(
        () => /MP3 · 320 kbps ·/.test(document.getElementById('recStatus').textContent),
        { timeout: 90000 },
    );
    let second = [];
    for (let i = 0; i < 60; i++) {
        second = readdirSync(DOWNLOAD_DIR).filter((f) => /^recording-\d{8}-\d{6}\.mp3$/.test(f));
        if (second.length >= 2) break;
        await sleep(250);
    }
    check('a second recording also completes and downloads', second.length >= 2, second.join(', '));

    // ---- 5. no console errors -------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[dashboard-recorder] ${passed}/${results.length} checks passed`);
    if (failed) {
        console.log(`FAILED — ${failed} check(s) failed`);
        process.exitCode = 1;
    } else {
        console.log('OK — all dashboard-recorder checks passed');
    }
} catch (err) {
    console.error(`\n[dashboard-recorder] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    try { if (browser) await browser.close(); } catch { /* already closed */ }
    try { if (server) { server.kill('SIGTERM'); } } catch { /* already gone */ }
    try { rmSync(DOWNLOAD_DIR, { recursive: true, force: true }); } catch { /* already gone */ }
}
