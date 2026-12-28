// e2e/audio-tagger.spec.mjs — the Audio AI Tagger drop zone on pages/dashboard.html.
//
// THE PROMISE ON THE PAGE
//
//   Drag MP3s onto the drop zone → press Tag files → every tag written into
//   each file's ID3 metadata is shown as a chip AND listed in the
//   "Tagged MP3s" summary → the tag cloud copies to the clipboard in one
//   click → the tagged files download individually or as one zip.
//
// WHAT THIS SPEC DOES
//
//   Spawns its own server on a random port with AUDIO_TAGGER_WORKER_CMD
//   pointed at e2e/fixtures/audio-tagger-fake-worker.mjs (the same JSON-lines
//   protocol as worker.py, no Python/torch/model needed) and a temp data dir.
//   The REAL browser path runs: synthetic drop (DataTransfer) → the page's
//   FileReader/base64 → POST /api/audio-tagger/tag → the real Node client →
//   the worker protocol → response → chips/summary → download + zip.
//
// Usage:
//   cd e2e && node audio-tagger.spec.mjs

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const ARTIFACTS = join(__dirname, 'artifacts');
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = `${BASE}/pages/dashboard.html`;
const FAKE_WORKER = join(__dirname, 'fixtures', 'audio-tagger-fake-worker.mjs');
const DATA_DIR = mkdtempSync(join(tmpdir(), 'audio-tagger-e2e-'));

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
        env: {
            ...process.env,
            AUDIO_TAGGER_WORKER_CMD: JSON.stringify([process.execPath, FAKE_WORKER]),
            AUDIO_TAGGER_DATA_DIR: DATA_DIR,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

async function waitForServer(url, timeoutMs = 15000) {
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

async function dropAudio(page, files) {
    // Build File objects in the page and dispatch the same DragEvent a real
    // drag-and-drop produces, with a real DataTransfer carrying the files.
    await page.evaluate((specs) => {
        const dt = new DataTransfer();
        for (const s of specs) {
            const bytes = Uint8Array.from(atob(s.b64), (c) => c.charCodeAt(0));
            dt.items.add(new File([bytes], s.name, { type: s.type || 'audio/mpeg' }));
        }
        const zone = document.getElementById('taggerDrop');
        zone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, files);
}

let server = null;
let browser = null;

try {
    console.log(`[audio-tagger] ${PAGE}`);

    server = startServer();
    let stderr = '';
    server.stderr.on('data', (d) => { stderr += d.toString(); });
    const up = await waitForServer(`${BASE}/api/health`);
    check('the server answers on a random local port', up, up ? BASE : stderr.slice(0, 300));
    if (!up) throw new Error('server did not start');

    const statusRes = await fetch(`${BASE}/api/audio-tagger/status`);
    const statusJson = await statusRes.json();
    check('the tagger status route is mounted and sees the fake worker',
        statusRes.status === 200 && statusJson.ready === true && statusJson.fake === true,
        JSON.stringify(statusJson).slice(0, 200));

    browser = await puppeteer.launch({
        headless: 'new',
        ...(await findChrome() ? { executablePath: await findChrome() } : {}),
        args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1100 });

    // Deterministic clipboard spy: records every writeText call.
    await page.evaluateOnNewDocument(() => {
        window.__copied = [];
        try {
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: { writeText: async (t) => { window.__copied.push(String(t)); } },
            });
        } catch { /* fallback path still works */ }
    });

    const consoleErrors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => consoleErrors.push(String(err && err.message ? err.message : err)));

    await page.goto(PAGE, { waitUntil: 'networkidle0' });

    const section = await page.evaluate(() => {
        const sec = document.getElementById('audio-tagger');
        const drop = document.getElementById('taggerDrop');
        const r = drop ? drop.getBoundingClientRect() : null;
        return {
            exists: Boolean(sec),
            dropVisible: Boolean(drop && r && r.width > 100 && r.height > 30),
            toolCard: Boolean(document.querySelector('a[href="#audio-tagger"]')),
            hasInput: Boolean(document.querySelector('#taggerInput[type="file"][multiple]')),
        };
    });
    check('the Audio AI Tagger section exists on the dashboard', section.exists);
    check('the drop zone is visible', section.dropVisible);
    check('the file input accepts multiple files', section.hasInput);
    check('the tools grid links to the tagger', section.toolCard);

    await page.waitForFunction(
        () => /fake test model|Model ready|downloads on first tag/.test(document.getElementById('taggerModelStatus').textContent || ''),
        { timeout: 10000 },
    );
    const modelText = await page.$eval('#taggerModelStatus', (el) => el.textContent);
    check('the status line reports the worker ready', /fake test model/.test(modelText), modelText);

    // ---- drop two MP3s ------------------------------------------------------
    const mp3a = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00' + 'E2E-MP3-ONE-'.repeat(30)).toString('base64');
    const mp3b = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00' + 'E2E-MP3-TWO-'.repeat(30)).toString('base64');
    await dropAudio(page, [
        { name: 'pesma-jedan.mp3', b64: mp3a, type: 'audio/mpeg' },
        { name: 'pesma-dva.mp3', b64: mp3b, type: 'audio/mpeg' },
    ]);
    await page.waitForFunction(() => document.querySelectorAll('#taggerQueue .tagger-item').length === 2, { timeout: 5000 });
    const afterDrop = await page.evaluate(() => ({
        runDisabled: document.getElementById('taggerRun').disabled,
        runText: document.getElementById('taggerRun').textContent,
        names: [...document.querySelectorAll('#taggerQueue .tagger-name')].map((el) => el.textContent),
    }));
    check('dropping two MP3s lists both files', afterDrop.names.join('|') === 'pesma-jedan.mp3|pesma-dva.mp3', afterDrop.names.join('|'));
    check('the Tag button enables and counts the files', !afterDrop.runDisabled && /Tag 2 files/.test(afterDrop.runText), afterDrop.runText);

    // A non-audio file is ignored, with a sentence saying so.
    await dropAudio(page, [{ name: 'notes.txt', b64: Buffer.from('hello').toString('base64'), type: 'text/plain' }]);
    await page.waitForFunction(() => /Ignored 1 file/.test(document.getElementById('taggerStatus').textContent || ''), { timeout: 3000 });
    check('a non-audio drop is ignored with a message',
        (await page.$eval('#taggerStatus', (el) => el.textContent)).includes('Ignored 1 file')
        && (await page.$$eval('#taggerQueue .tagger-item', (els) => els.length)) === 2);

    // ---- tag ----------------------------------------------------------------
    await page.click('#taggerRun');
    await page.waitForFunction(
        () => document.querySelectorAll('#taggerQueue .tagger-badge.done').length === 2
            && !document.getElementById('taggerSummary').hidden,
        { timeout: 15000 },
    );

    const tagged = await page.evaluate(() => {
        const items = [...document.querySelectorAll('#taggerQueue .tagger-item')].map((li) => ({
            name: li.querySelector('.tagger-name').textContent,
            chips: [...li.querySelectorAll('.tagger-chip')].map((c) => c.textContent),
            meta: li.querySelector('.tagger-meta')?.textContent || '',
            download: li.querySelector('a.tagger-link')?.getAttribute('href') || '',
        }));
        const summary = {
            title: document.getElementById('taggerSummaryTitle').textContent,
            rows: [...document.querySelectorAll('#taggerSummaryList .tagger-summary-row')].map((li) => ({
                name: li.querySelector('.tagger-name').textContent,
                cloud: li.querySelector('.tagger-cloud').textContent,
                copyBtn: Boolean(li.querySelector('button.tagger-copy')),
            })),
        };
        return { items, summary, status: document.getElementById('taggerStatus').textContent };
    });

    check('both files report tagged', tagged.items.every((it) => it.chips.length === 2));
    check('every tag written is displayed as a chip (Music, Speech)',
        tagged.items.every((it) => it.chips.join(',') === 'Music,Speech'),
        JSON.stringify(tagged.items.map((it) => it.chips)));
    check('the meta line says how many tags were written to the file',
        tagged.items.every((it) => /2 tags written to /i.test(it.meta)), tagged.items[0].meta);
    check('each tagged file has a download link',
        tagged.items.every((it) => /^\/api\/audio-tagger\/file\/[a-f0-9]+$/.test(it.download)), tagged.items[0].download);

    check('the summary lists both tagged MP3s', /Tagged MP3s \(2\)/.test(tagged.summary.title) && tagged.summary.rows.length === 2,
        tagged.summary.title);
    check('the summary shows the full tag cloud for each file',
        tagged.summary.rows.every((r) => r.cloud === 'Music, Speech'),
        JSON.stringify(tagged.summary.rows.map((r) => r.cloud)));
    check('each summary row has a one-click copy button', tagged.summary.rows.every((r) => r.copyBtn));

    // ---- one-click copy to clipboard ----------------------------------------
    await page.click('#taggerSummaryList .tagger-summary-row button.tagger-copy');
    await page.waitForFunction(() => window.__copied && window.__copied.length === 1, { timeout: 3000 });
    const copyOne = await page.evaluate(() => ({
        copied: window.__copied.slice(),
        btnText: document.querySelector('#taggerSummaryList .tagger-summary-row button.tagger-copy').textContent,
    }));
    check('clicking Copy tags puts that file\'s tag cloud on the clipboard',
        copyOne.copied[0] === 'Music, Speech', JSON.stringify(copyOne.copied));
    check('the copy button confirms with ✓ Copied', /Copied/.test(copyOne.btnText), copyOne.btnText);

    await page.click('#taggerCopyAll');
    await page.waitForFunction(() => window.__copied && window.__copied.length === 2, { timeout: 3000 });
    const copyAll = await page.evaluate(() => window.__copied.slice());
    check('Copy all tags puts the unique combined tag cloud on the clipboard',
        copyAll[1] === 'Music, Speech', JSON.stringify(copyAll));

    // ---- downloads ----------------------------------------------------------
    const idA = tagged.items[0].download.split('/').pop();
    const idB = tagged.items[1].download.split('/').pop();
    const one = await fetch(`${BASE}${tagged.items[0].download}`);
    const oneBuf = Buffer.from(await one.arrayBuffer());
    check('downloading a tagged file returns its bytes as an attachment',
        one.status === 200
            && one.headers.get('content-disposition').includes('pesma-jedan.mp3')
            && oneBuf.equals(Buffer.from(mp3a, 'base64')),
        `status ${one.status} len ${oneBuf.length}`);

    const bundle = await fetch(`${BASE}/api/audio-tagger/bundle?ids=${idA},${idB}`);
    const zipBuf = Buffer.from(await bundle.arrayBuffer());
    check('the bundle is a valid zip holding both tagged names',
        bundle.status === 200
            && bundle.headers.get('content-type') === 'application/zip'
            && zipBuf.readUInt32LE(0) === 0x04034b50
            && zipBuf.includes(Buffer.from('pesma-jedan.mp3'))
            && zipBuf.includes(Buffer.from('pesma-dva.mp3')),
        `status ${bundle.status} len ${zipBuf.length}`);

    // ---- threshold changes the tags, and re-tagging updates the summary -----
    await page.evaluate(() => { document.getElementById('taggerThreshold').value = '50'; });
    await page.click('#taggerRun');
    await page.waitForFunction(
        () => {
            const chips = [...document.querySelectorAll('#taggerQueue .tagger-chip')].map((c) => c.textContent);
            return chips.length === 2 && chips.every((c) => c === 'Music');
        },
        { timeout: 15000 },
    );
    const reTagged = await page.evaluate(() => ({
        clouds: [...document.querySelectorAll('#taggerSummaryList .tagger-cloud')].map((el) => el.textContent),
        chips: [...document.querySelectorAll('#taggerQueue .tagger-chip')].map((c) => c.textContent),
    }));
    check('raising the threshold to 50% drops Speech from chips and summary',
        reTagged.chips.join(',') === 'Music,Music' && reTagged.clouds.every((c) => c === 'Music'),
        JSON.stringify(reTagged));

    await page.screenshot({ path: join(ARTIFACTS, 'audio-tagger.png'), fullPage: true });
    check('no console errors fired', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    console.log(`\n[audio-tagger] ${results.length - failed}/${results.length} checks passed`);
} catch (err) {
    failed += 1;
    console.error('[audio-tagger] FAILED:', err && err.stack ? err.stack : err);
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server) {
        server.kill('SIGTERM');
        await sleep(200);
        if (!server.killed) server.kill('SIGKILL');
    }
    rmSync(DATA_DIR, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
