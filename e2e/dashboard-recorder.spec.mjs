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
    check('the waveform canvas is a tall canvas (not a 120px strip)',
        !!hasControls.waveSize && hasControls.waveSize.w > 200 && hasControls.waveSize.h >= 200,
        JSON.stringify(hasControls.waveSize));
    const initialStatus = await page.$eval('#recStatus', (el) => el.textContent);
    check('the status promises MP3 · 320 kbps kept in the browser — not an automatic download',
        /MP3 · 320 kbps/.test(initialStatus) && /kept in this browser/i.test(initialStatus) && !/downloads? automatically/i.test(initialStatus),
        initialStatus);

    // ---- 1b. the source picker — which microphone the take comes from ---
    await page.waitForFunction(() => {
        const sel = document.getElementById('recSource');
        return sel && sel.options.length >= 1;
    }, { timeout: 5000 });
    const source = await page.evaluate(() => {
        const sel = document.getElementById('recSource');
        return {
            label: (document.querySelector('label[for="recSource"]') || {}).textContent || '',
            options: [...sel.options].map((o) => ({ value: o.value, text: o.text })),
            disabled: sel.disabled,
        };
    });
    check('the recorder has a Source picker whose first option is Default microphone',
        /Source/i.test(source.label) && source.options[0] && source.options[0].value === '' && /Default microphone/.test(source.options[0].text),
        JSON.stringify(source));
    // The fake device set offers labelled inputs — the same list a real
    // browser shows after the microphone permission is granted.
    let sourceWait = true;
    try {
        await page.waitForFunction(() => document.getElementById('recSource').options.length >= 2, { timeout: 5000 });
    } catch { sourceWait = false; }
    const sourceOptions = await page.$$eval('#recSource option', (os) => os.map((o) => ({ value: o.value, text: o.text })));
    check('the connected audio inputs are listed as options', sourceWait && sourceOptions.length >= 2,
        sourceOptions.map((o) => o.text).join(', '));
    check('no duplicate or bare "default" entries', sourceOptions.every((o) => o.value !== 'default')
        && new Set(sourceOptions.map((o) => o.value)).size === sourceOptions.length,
        JSON.stringify(sourceOptions.map((o) => o.value)));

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

    // ---- 3. stop → MP3 · 320 kbps → SAVED, not auto-downloaded ----------
    await page.click('#recBtn');
    await page.waitForFunction(
        () => /MP3 · 320 kbps ·/.test(document.getElementById('recStatus').textContent),
        { timeout: 90000 },
    );
    const finalStatus = await page.$eval('#recStatus', (el) => el.textContent);
    check('after Stop the status reports MP3 · 320 kbps saved in this browser',
        /✓ MP3 · 320 kbps · \d+\.\d+ s · \d+ KB — saved in this browser as recording-\d{8}-\d{6}\.mp3/.test(finalStatus),
        finalStatus);

    // Stopping must NOT hand the browser a file. Give any stray download a
    // second to appear — then prove the temp dir is still empty.
    await sleep(1000);
    const strayDownloads = readdirSync(DOWNLOAD_DIR).filter((f) => /^recording-/.test(f));
    check('stopping does NOT download automatically', strayDownloads.length === 0, strayDownloads.join(', '));

    // Now the per-take ⬇ Download button is the way a file leaves this page.
    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length === 1, { timeout: 5000 }).catch(() => {});
    await page.click('#recTakes .rec-take:first-child [data-act="download"]');
    let files = [];
    for (let i = 0; i < 60; i++) {
        files = readdirSync(DOWNLOAD_DIR).filter((f) => /^recording-\d{8}-\d{6}\.mp3$/.test(f));
        if (files.length && !files.some((f) => f.endsWith('.crdownload'))) break;
        await sleep(250);
    }
    check('the per-take Download button downloads the MP3 with the timestamped name', files.length === 1, files.join(', '));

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

    // ---- 3b. the take is saved in this browser (IndexedDB) ---------------
    const readTakes = () => page.evaluate(() => new Promise((resolve, reject) => {
        const req = indexedDB.open('dt-recordings', 1);
        req.onerror = () => reject(req.error || new Error('could not open dt-recordings'));
        req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('takes')) { db.close(); resolve([]); return; }
            const tx = db.transaction('takes', 'readonly');
            const all = tx.objectStore('takes').getAll();
            all.onsuccess = () => {
                db.close();
                resolve(all.result.map((t) => ({
                    id: t.id, name: t.name, size: t.size, durationSec: t.durationSec,
                    type: t.blob && t.blob.type, blobSize: t.blob && t.blob.size,
                })));
            };
            all.onerror = () => { db.close(); reject(all.error); };
        };
    }));
    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length >= 1, { timeout: 5000 }).catch(() => {});
    const savedAfterFirst = await readTakes();
    check('the take is saved in this browser (IndexedDB) with its MP3 blob',
        savedAfterFirst.length === 1 && savedAfterFirst[0].blobSize > 8000 && savedAfterFirst[0].type === 'audio/mpeg',
        JSON.stringify(savedAfterFirst));
    const listAfterFirst = await page.$$eval('#recTakes .rec-take .rec-take-name', (els) => els.map((e) => e.textContent));
    check('the saved take appears in the Saved takes list', listAfterFirst.length === 1
        && /^recording-\d{8}-\d{6}\.mp3$/.test(listAfterFirst[0]), listAfterFirst.join(', '));
    check('"Download all" is enabled once there is a take',
        await page.$eval('#recTakesDownloadAll', (b) => !b.disabled));

    await page.screenshot({ path: join(ARTIFACTS, 'dashboard-recorder.png'), clip: await page.$eval('#recorder', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
    }) });

    // ---- 4. once more — FROM A CHOSEN SOURCE ---------------------------
    const chosen = await page.evaluate(() => {
        const sel = document.getElementById('recSource');
        const real = [...sel.options].find((o) => o.value && o.value !== 'default');
        if (!real) return null;
        sel.value = real.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        // Spy on getUserMedia so the constraint is MEASURED, not assumed.
        const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.__recGum = [];
        navigator.mediaDevices.getUserMedia = (c) => { window.__recGum.push(c); return orig(c); };
        return { value: real.value, text: real.text, stored: localStorage.getItem('dt-rec-source') };
    });
    check('a real audio input can be chosen in the picker', !!chosen && chosen.value.length > 0, JSON.stringify(chosen));
    check('the choice is remembered (localStorage dt-rec-source)', !!chosen && chosen.stored === chosen.value,
        chosen && chosen.stored);

    await page.click('#recBtn');
    await page.waitForFunction(() => /Recording…/.test(document.getElementById('recStatus').textContent), { timeout: 10000 });
    const gum = await page.evaluate(() => window.__recGum && window.__recGum[0]);
    check('getUserMedia is asked for the chosen device (deviceId exact)',
        !!gum && gum.audio && gum.audio.deviceId && gum.audio.deviceId.exact === chosen.value,
        JSON.stringify(gum));
    await sleep(600);
    await page.click('#recBtn');
    await page.waitForFunction(
        () => /MP3 · 320 kbps ·/.test(document.getElementById('recStatus').textContent),
        { timeout: 90000 },
    );
    check('a second recording from the chosen source reports saved (no download)',
        /saved in this browser as recording-\d{8}-\d{6}\.mp3/.test(await page.$eval('#recStatus', (el) => el.textContent)),
        await page.$eval('#recStatus', (el) => el.textContent));

    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length === 2, { timeout: 5000 }).catch(() => {});
    const savedAfterSecond = await readTakes();
    check('both takes are saved in the browser', savedAfterSecond.length === 2,
        JSON.stringify(savedAfterSecond.map((t) => t.name)));
    const stillOneDownload = readdirSync(DOWNLOAD_DIR).filter((f) => /^recording-\d{8}-\d{6}\.mp3$/.test(f)).length;
    check('the second stop did not add a download either', stillOneDownload === 1, `${stillOneDownload} file(s)`);

    // ---- 4a. Download all is ONE zip holding every saved take -----------
    await page.click('#recTakesDownloadAll');
    let zips = [];
    for (let i = 0; i < 80; i++) {
        zips = readdirSync(DOWNLOAD_DIR)
            .filter((f) => /^recording-takes-\d{8}-\d{6}\.zip$/.test(f) && !f.includes('.crdownload'));
        if (zips.length) break;
        await sleep(200);
    }
    check('"Download all" downloads a zip', zips.length === 1, zips.join(', '));
    if (zips.length) {
        const zipPath = join(DOWNLOAD_DIR, zips[0]);
        const py = spawnSync('python3', ['-c',
            'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"bad": z.testzip(), "files": [{"name": i.filename, "size": i.file_size} for i in z.infolist()]}))',
            zipPath], { encoding: 'utf8' });
        let zinfo = null;
        try { zinfo = JSON.parse(py.stdout); } catch { /* unreadable output */ }
        const stored = (await readTakes()).map((t) => ({ name: t.name, size: t.size }))
            .sort((a, b) => a.name.localeCompare(b.name));
        const zipped = zinfo ? zinfo.files.map((f) => ({ name: f.name, size: f.size }))
            .sort((a, b) => a.name.localeCompare(b.name)) : [];
        check('the zip holds every saved take, byte-for-byte (CRC verified)',
            !!zinfo && zinfo.bad === null && JSON.stringify(zipped) === JSON.stringify(stored),
            JSON.stringify({ zipped, stored, bad: zinfo && zinfo.bad }));
    }

    // ---- 4b. the choice survives a reload --------------------------------
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction((id) => {
        const sel = document.getElementById('recSource');
        return sel && sel.options.length >= 2 && sel.value === id;
    }, { timeout: 8000 }, chosen.value).catch(() => {});
    const afterReload = await page.$eval('#recSource', (el) => ({ value: el.value, text: el.selectedOptions[0] ? el.selectedOptions[0].text : '' }));
    check('after a reload the chosen source is still selected', afterReload.value === chosen.value,
        JSON.stringify(afterReload));

    // ---- 4c. the library survives the reload: play, rename, delete --------
    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length === 2, { timeout: 8000 }).catch(() => {});
    const listedAfterReload = await page.$$eval('#recTakes .rec-take .rec-take-name', (els) => els.map((e) => e.textContent));
    check('both saved takes are still listed after a reload', listedAfterReload.length === 2,
        listedAfterReload.join(', '));

    await page.click('#recTakes .rec-take:first-child [data-act="play"]');
    let played = null;
    try {
        await page.waitForFunction(() => {
            const p = document.getElementById('recPlayer');
            return p && !p.hidden && !!p.src && !p.paused && p.currentTime > 0.15;
        }, { timeout: 8000 });
        played = await page.evaluate(() => {
            const p = document.getElementById('recPlayer');
            return { scheme: p.src.split(':')[0], paused: p.paused, currentTime: p.currentTime, duration: p.duration };
        });
    } catch { played = null; }
    check('a saved take plays back in the browser (audio element, time advancing)',
        !!played && played.scheme === 'blob' && played.paused === false
            && played.currentTime > 0.15 && played.duration >= 0.5,
        JSON.stringify(played));
    await page.evaluate(() => { try { document.getElementById('recPlayer').pause(); } catch { /* none */ } });

    page.once('dialog', (d) => { d.accept('named take'); });
    await page.click('#recTakes .rec-take:first-child [data-act="rename"]');
    await page.waitForFunction(() => {
        const n = document.querySelector('#recTakes .rec-take .rec-take-name');
        return n && n.textContent === 'named take.mp3';
    }, { timeout: 5000 }).catch(() => {});
    const renamedInList = await page.evaluate(() => document.querySelector('#recTakes .rec-take .rec-take-name').textContent);
    const takesAfterRename = await readTakes();
    check('renaming a take updates the list and the stored record',
        renamedInList === 'named take.mp3' && takesAfterRename.some((t) => t.name === 'named take.mp3'),
        JSON.stringify({ renamedInList, stored: takesAfterRename.map((t) => t.name) }));

    await page.click('#recTakes .rec-take:first-child [data-act="delete"]');
    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length === 1, { timeout: 5000 }).catch(() => {});
    const afterDelete = await readTakes();
    const listedAfterDelete = await page.$$eval('#recTakes .rec-take .rec-take-name', (els) => els.map((e) => e.textContent));
    check('deleting a take removes it from the list and the browser store',
        afterDelete.length === 1 && listedAfterDelete.length === 1 && listedAfterDelete[0] !== 'named take.mp3',
        JSON.stringify({ stored: afterDelete.map((t) => t.name), listed: listedAfterDelete }));

    await page.click('#recTakes .rec-take:first-child [data-act="delete"]');
    await page.waitForFunction(() => document.querySelectorAll('#recTakes .rec-take').length === 0, { timeout: 5000 }).catch(() => {});
    const emptyState = await page.evaluate(() => ({
        visible: document.getElementById('recTakesEmpty').style.display !== 'none',
        allDisabled: document.getElementById('recTakesDownloadAll').disabled,
    }));
    check('with no takes left the empty state shows and Download all is disabled',
        emptyState.visible && emptyState.allDisabled, JSON.stringify(emptyState));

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
