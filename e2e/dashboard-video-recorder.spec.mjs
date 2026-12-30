// e2e/dashboard-video-recorder.spec.mjs — the Camera Recorder on pages/dashboard.html.
//
// THE PROMISE ON THE PAGE
//
//   Camera on → live preview through 5 sliders (Contrast, Brightness,
//   Posterize, Grain, Vignette) that act on the recorded stream → the
//   sound wave draws while it records → Stop → MP4 · H.264/AAC → the
//   file downloads itself.
//
// Chrome's fake camera (a rolling test pattern + a beep) supplies the
// media, so the whole pipeline is real: drawImage with ctx.filter →
// applyLookToRgba (posterize / grain / vignette) → canvas.captureStream(30)
// + mic track → MediaRecorder → vendored ffmpeg.wasm (libx264 + aac) → a
// self-clicking anchor. The downloaded file is then measured with ffprobe.
//
// Usage:
//   cd e2e && node dashboard-video-recorder.spec.mjs
//
// It spawns its own server on a random port (killed in finally) and writes
// downloads only to a temp directory — nothing in the repo changes.

import puppeteer from 'puppeteer';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const ARTIFACTS = join(__dirname, 'artifacts');
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = `${BASE}/pages/dashboard.html`;
const DOWNLOAD_DIR = mkdtempSync(join(tmpdir(), 'dashboard-video-dl-'));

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

function probe(file) {
    const res = spawnSync('ffprobe', [
        '-v', 'error',
        '-show_entries', 'stream=codec_name,codec_type,bit_rate,pix_fmt,duration',
        '-show_entries', 'format=format_name,duration',
        '-of', 'json', file,
    ], { encoding: 'utf8' });
    try {
        const j = JSON.parse(res.stdout || '{}');
        const streams = j.streams || [];
        const v = streams.find((s) => s.codec_type === 'video') || {};
        const a = streams.find((s) => s.codec_type === 'audio') || {};
        return {
            videoCodec: v.codec_name,
            videoPixFmt: v.pix_fmt,
            audioCodec: a.codec_name,
            duration: Number((j.format && j.format.duration) || v.duration || a.duration),
            format: String((j.format && j.format.format_name) || ''),
        };
    } catch {
        return {};
    }
}

let server = null;
let browser = null;

try {
    console.log(`[dashboard-video-recorder] ${PAGE}`);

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
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
        ],
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    const cdp = await page.createCDPSession();
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });

    const consoleErrors = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const text = msg.text();
            if (/fonts\.(googleapis|gstatic)\.com/.test(text)) return;
            consoleErrors.push(text);
        }
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err && err.message || err)));

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // The sliders are built after the page's async module imports resolve
    // (video-plan.mjs + audio-plan.mjs -> buildSliders()). Evaluate runs at
    // domcontentloaded, which can win that race on a slow CI runner — wait
    // for the slider container to fill (a timeout still fails the check).
    await page.waitForFunction(
        () => document.querySelectorAll('#vidSliders input[type=range]').length > 0,
        { timeout: 15000 },
    ).catch(() => {});

    // ---- 1. the controls exist and there are FIVE sliders ---------------
    const ui = await page.evaluate(() => {
        const inputs = [...document.querySelectorAll('#vidSliders input[type=range]')];
        return {
            cam: !!document.getElementById('camToggle'),
            btn: !!document.getElementById('vidBtn'),
            preview: !!document.getElementById('vidPreview'),
            wave: !!document.getElementById('vidWave'),
            sliders: inputs.map((i) => i.dataset.slider),
            labels: inputs.map((i) => i.getAttribute('aria-label')),
            btnDisabled: document.getElementById('vidBtn').disabled,
        };
    });
    check('the camera recorder is on the page', ui.cam && ui.btn && ui.preview && ui.wave);
    check('there are exactly 5 sliders', ui.sliders.length === 5, ui.sliders.join(', '));
    check('the 5 sliders are contrast, brightness, posterize, grain, vignette',
        JSON.stringify(ui.sliders) === JSON.stringify(['contrast', 'brightness', 'posterize', 'grain', 'vignette']),
        ui.sliders.join(', '));
    check('the labels read Contrast, Brightness, Posterize, Grain, Vignette',
        JSON.stringify(ui.labels) === JSON.stringify(['Contrast', 'Brightness', 'Posterize', 'Grain', 'Vignette']),
        ui.labels.join(', '));
    check('Record is disabled until the camera is on', ui.btnDisabled === true);

    // ---- 2. camera on — the preview draws --------------------------------
    await page.click('#camToggle');
    await page.waitForFunction(() => /Camera on/.test(document.getElementById('vidStatus').textContent), { timeout: 15000 });

    // Wait until the preview canvas has real camera pixels (not a blank one).
    const previewInfo = await page.evaluate(async () => {
        const c = document.getElementById('vidPreview');
        const t0 = Date.now();
        let ink = 0;
        while (Date.now() - t0 < 5000) {
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            ink = 0;
            for (let i = 0; i < d.length; i += 16) if (d[i] > 8 || d[i + 1] > 8 || d[i + 2] > 8) ink++;
            if (ink > 50) break;
            await new Promise((r) => setTimeout(r, 100));
        }
        return { w: c.width, h: c.height, ink, btnDisabled: document.getElementById('vidBtn').disabled };
    });
    check('the preview canvas takes the camera dimensions', previewInfo.w >= 320 && previewInfo.h >= 240,
        `${previewInfo.w}×${previewInfo.h}`);
    check('the preview draws real camera pixels', previewInfo.ink > 50, `ink samples ${previewInfo.ink}`);
    check('Record is enabled once the camera is on', previewInfo.btnDisabled === false);

    // ---- 3. the sliders really act on the stream -------------------------
    // (a) Posterize 4: every channel value on the canvas collapses to the
    //     4 LUT levels {0, 85, 170, 255}.
    async function distinctRedValues() {
        return page.evaluate(() => {
            const c = document.getElementById('vidPreview');
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            const s = new Set();
            for (let i = 0; i < d.length; i += 16) s.add(d[i]);
            return [...s].sort((a, b) => a - b);
        });
    }
    const before = await distinctRedValues();
    check('with every slider at rest the preview has many red levels', before.length > 8, `${before.length} distinct`);

    await page.evaluate(() => {
        const el = document.getElementById('vid-slider-posterize');
        el.value = '4';
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(400);
    const after = await distinctRedValues();
    const allowed = [0, 85, 170, 255];
    check('Posterize 4 collapses the preview to exactly 4 levels',
        after.length > 1 && after.every((v) => allowed.includes(v)), after.join(', '));

    // (b) Vignette 100: the corners go darker than the centre.
    //     Measured as the mean grey of a 24×24 block at the top-left corner
    //     vs a 24×24 block at the centre — a single pixel of a test pattern
    //     proves nothing.
    await page.evaluate(() => {
        const p = document.getElementById('vid-slider-posterize');
        p.value = '0';
        p.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(150);
    const blockLuma = () => page.evaluate(() => {
        const c = document.getElementById('vidPreview');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const block = (x0, y0) => {
            let sum = 0, n = 0;
            for (let y = y0; y < y0 + 24; y++) {
                for (let x = x0; x < x0 + 24; x++) {
                    const p = (y * c.width + x) * 4;
                    sum += (d[p] + d[p + 1] + d[p + 2]) / 3;
                    n++;
                }
            }
            return sum / n;
        };
        const cx = Math.floor(c.width / 2) - 12, cy = Math.floor(c.height / 2) - 12;
        return { corner: block(0, 0), centre: block(cx, cy) };
    });
    const lumaNoVig = await blockLuma();
    await page.evaluate(() => {
        const el = document.getElementById('vid-slider-vignette');
        el.value = '100';
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(400);
    const lumaVig = await blockLuma();
    // The fake camera ANIMATES — the absolute centre brightness moves between
    // samples, so the corner/centre RATIO is the measurement: vignette pulls
    // the ratio down by an order of magnitude; an animated pattern does not.
    const ratioNoVig = lumaNoVig.corner / Math.max(1, lumaNoVig.centre);
    const ratioVig = lumaVig.corner / Math.max(1, lumaVig.centre);
    check('Vignette 100 collapses the corner/centre brightness ratio',
        ratioVig < ratioNoVig * 0.3,
        `ratio ${ratioNoVig.toFixed(2)} → ${ratioVig.toFixed(2)} (corner ${lumaNoVig.corner.toFixed(0)} → ${lumaVig.corner.toFixed(0)})`);

    // Reset the look to its defaults before recording.
    await page.evaluate(() => {
        for (const id of ['contrast', 'brightness', 'posterize', 'grain', 'vignette']) {
            const el = document.getElementById('vid-slider-' + id);
            el.value = el.defaultValue || (id === 'contrast' || id === 'brightness' ? '1' : '0');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
    await sleep(200);

    // ---- 4. record: the sound wave draws and the clock runs ---------------
    const inkBefore = await page.evaluate(() => {
        const c = document.getElementById('vidWave');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
        return n;
    });

    await page.click('#vidBtn');
    await page.waitForFunction(() => /Recording…/.test(document.getElementById('vidStatus').textContent), { timeout: 10000 });
    await sleep(1600);

    const during = await page.evaluate(() => {
        const c = document.getElementById('vidWave');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++;
        return { time: document.getElementById('vidTime').textContent, ink };
    });
    check('the clock is counting the video take', /^0:0[1-9]\.\d$/.test(during.time) || /^0:[1-5]\d\.\d$/.test(during.time), during.time);
    check('the sound wave draws live while the video records', during.ink > inkBefore * 1.5,
        `inked pixels ${inkBefore} → ${during.ink}`);

    await (await page.$('#video-recorder')).screenshot({ path: join(ARTIFACTS, 'dashboard-video-recorder.png') });

    // ---- 5. stop → MP4 · H.264/AAC → download -----------------------------
    await page.click('#vidBtn');
    await page.waitForFunction(
        () => /MP4 · H\.264\/AAC ·/.test(document.getElementById('vidStatus').textContent),
        { timeout: 180000 },
    );
    const finalStatus = await page.$eval('#vidStatus', (el) => el.textContent);
    check('after Stop the status reports MP4 · H.264/AAC and the take length',
        /✓ MP4 · H\.264\/AAC · \d+\.\d+ s · \d+ KB — downloaded camera-\d{8}-\d{6}\.mp4/.test(finalStatus),
        finalStatus);

    let files = [];
    for (let i = 0; i < 80; i++) {
        files = readdirSync(DOWNLOAD_DIR).filter((f) => /^camera-\d{8}-\d{6}\.mp4$/.test(f));
        if (files.length && !files.some((f) => f.endsWith('.crdownload'))) break;
        await sleep(250);
    }
    check('the MP4 downloaded itself with the timestamped name', files.length === 1, files.join(', '));

    if (files.length) {
        const file = join(DOWNLOAD_DIR, files[0]);
        const size = statSync(file).size;
        check('the downloaded MP4 is a real file', size > 5000, `${size} bytes`);

        const p = probe(file);
        check('ffprobe says the video codec is h264', p.videoCodec === 'h264', String(p.videoCodec));
        check('ffprobe says the pixel format is yuv420p', p.videoPixFmt === 'yuv420p', String(p.videoPixFmt));
        check('ffprobe says the audio codec is aac', p.audioCodec === 'aac', String(p.audioCodec));
        check('ffprobe says the MP4 is at least a second long', p.duration >= 1.0, `${p.duration}s`);
        check('ffprobe says it is an MP4 container', p.format.includes('mp4'), p.format);

        // Keep the evidence for the human reading the artifacts.
        rmSync(join(ARTIFACTS, files[0]), { force: true });
        await import('node:fs/promises').then((fs) => fs.copyFile(file, join(ARTIFACTS, files[0])));
    }

    // ---- 6. camera off -----------------------------------------------
    await page.click('#camToggle');
    await page.waitForFunction(() => /Camera off\./.test(document.getElementById('vidStatus').textContent), { timeout: 5000 });
    const offState = await page.$eval('#camToggle', (el) => el.textContent);
    const offDisabled = await page.$eval('#vidBtn', (el) => el.disabled);
    check('camera off returns to the placeholder and disables Record',
        /Camera on/.test(offState) && offDisabled === true, offState);

    // ---- 7. no console errors -------------------------------------------
    check('the page logs 0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[dashboard-video-recorder] ${passed}/${results.length} checks passed`);
    if (failed) {
        console.log(`FAILED — ${failed} check(s) failed`);
        process.exitCode = 1;
    } else {
        console.log('OK — all dashboard-video-recorder checks passed');
    }
} catch (err) {
    console.error(`\n[dashboard-video-recorder] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    try { if (browser) await browser.close(); } catch { /* already closed */ }
    try { if (server) { server.kill('SIGTERM'); } } catch { /* already gone */ }
    try { rmSync(DOWNLOAD_DIR, { recursive: true, force: true }); } catch { /* already gone */ }
}
