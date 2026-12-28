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
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
const COVER_FAKE_WORKER = join(__dirname, 'fixtures', 'cover-fake-worker.mjs');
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
            AUDIO_COVER_WORKER_CMD: JSON.stringify([process.execPath, COVER_FAKE_WORKER]),
            AUDIO_TAGGER_MCP: 'off',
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
    const coverPosts = [];
    let coverResponses = 0;
    page.on('request', (req) => {
        if (req.method() === 'POST' && /\/api\/audio-tagger\/cover$/.test(req.url())) {
            try { coverPosts.push(JSON.parse(req.postData() || '{}')); } catch { coverPosts.push({}); }
        }
    });
    page.on('response', (res) => {
        if (res.request().method() === 'POST' && /\/api\/audio-tagger\/cover$/.test(res.url())) coverResponses += 1;
    });

    await page.goto(PAGE, { waitUntil: 'networkidle0' });

    const section = await page.evaluate(() => {
        const sec = document.getElementById('audio-tagger');
        const drop = document.getElementById('taggerDrop');
        const r = drop ? drop.getBoundingClientRect() : null;
        const rename = document.getElementById('taggerRename');
        return {
            exists: Boolean(sec),
            dropVisible: Boolean(drop && r && r.width > 100 && r.height > 30),
            toolCard: Boolean(document.querySelector('a[href="#audio-tagger"]')),
            hasInput: Boolean(document.querySelector('#taggerInput[type="file"][multiple]')),
            renameToggle: Boolean(rename && rename.type === 'checkbox' && rename.checked),
        };
    });
    check('the Audio AI Tagger section exists on the dashboard', section.exists);
    check('the drop zone is visible', section.dropVisible);
    check('the file input accepts multiple files', section.hasInput);
    check('the tools grid links to the tagger', section.toolCard);
    check('the Rename from tags toggle exists and is on by default', section.renameToggle);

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
            && !document.getElementById('taggerSummary').hidden
            && document.querySelectorAll('#taggerQueue img.tagger-cover').length === 2
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].every((img) => img.complete && img.naturalWidth > 0),
        { timeout: 20000 },
    );

    const tagged = await page.evaluate(() => {
        const items = [...document.querySelectorAll('#taggerQueue .tagger-item')].map((li) => {
            const coverImg = li.querySelector('img.tagger-cover');
            return {
                name: li.querySelector('.tagger-name').textContent,
                chips: [...li.querySelectorAll('.tagger-chip')].map((c) => c.textContent),
                meta: li.querySelector('.tagger-meta')?.textContent || '',
                download: li.querySelector('a.tagger-link')?.getAttribute('href') || '',
                coverSrc: coverImg?.getAttribute('src') || '',
                coverNatural: coverImg ? coverImg.naturalWidth : 0,
                coverAlt: coverImg?.getAttribute('alt') || '',
                coverLinks: [...li.querySelectorAll('a.tagger-link')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent, download: a.getAttribute('download') })),
                coverInfo: li.textContent.includes('embedded as ID3 APIC front cover'),
                newCoverBtn: Boolean([...li.querySelectorAll('button.tagger-copy')].find((b) => /New cover/.test(b.textContent))),
            };
        });
        const summary = {
            title: document.getElementById('taggerSummaryTitle').textContent,
            rows: [...document.querySelectorAll('#taggerSummaryList .tagger-summary-row')].map((li) => ({
                name: li.querySelector('.tagger-name').textContent,
                cloud: li.querySelector('.tagger-cloud').textContent,
                copyBtn: Boolean(li.querySelector('button.tagger-copy')),
                thumb: li.querySelector('img.tagger-cover-mini')?.getAttribute('src') || '',
            })),
        };
        return { items, summary, status: document.getElementById('taggerStatus').textContent };
    });

    check('both files report tagged', tagged.items.every((it) => it.chips.length === 2));
    check('every tag written is displayed as a chip (Music, Speech)',
        tagged.items.every((it) => it.chips.join(',') === 'Music,Speech'),
        JSON.stringify(tagged.items.map((it) => it.chips)));
    check('the tagged files are renamed to album-track names from their tags',
        tagged.items.every((it) => it.name === 'Amber Voice Reverie.mp3'),
        JSON.stringify(tagged.items.map((it) => it.name)));
    check('the meta line says how many tags were written and the original filename',
        tagged.items.every((it) => /2 tags written to Amber Voice Reverie\.mp3/i.test(it.meta) && /renamed from pesma-/i.test(it.meta)),
        tagged.items[0].meta);
    check('each tagged file has a download link',
        tagged.items.every((it) => /^\/api\/audio-tagger\/file\/[a-f0-9]+$/.test(it.download)), tagged.items[0].download);

    check('the summary lists both tagged MP3s under their new names',
        /Tagged MP3s \(2\)/.test(tagged.summary.title) && tagged.summary.rows.length === 2
            && tagged.summary.rows.every((r) => r.name === 'Amber Voice Reverie.mp3'),
        JSON.stringify(tagged.summary.rows.map((r) => r.name)));
    check('the summary shows the full tag cloud for each file',
        tagged.summary.rows.every((r) => r.cloud === 'Music, Speech'),
        JSON.stringify(tagged.summary.rows.map((r) => r.cloud)));
    check('each summary row has a one-click copy button', tagged.summary.rows.every((r) => r.copyBtn));

    // ---- auto-generated cover art from the tags -----------------------------
    check('a cover is generated automatically from the tags for each file',
        tagged.items.every((it) => /^\/api\/audio-tagger\/cover\/[a-f0-9]+$/.test(it.coverSrc) && it.coverNatural === 512),
        JSON.stringify(tagged.items.map((it) => [it.coverSrc, it.coverNatural])));
    check('the cover says it is embedded as ID3 APIC front cover', tagged.items.every((it) => it.coverInfo));
    check('each cover has a PNG download link named after the track',
        tagged.items.every((it) => it.coverLinks.some((l) => /Cover PNG/.test(l.text) && /download=1$/.test(l.href) && /Amber Voice Reverie-cover\.png$/.test(l.download || ''))),
        JSON.stringify(tagged.items[0].coverLinks));
    check('each cover has a New cover (regenerate) button', tagged.items.every((it) => it.newCoverBtn));
    check('summary rows show cover thumbnails',
        tagged.summary.rows.every((r) => /^\/api\/audio-tagger\/cover\/[a-f0-9]+$/.test(r.thumb)),
        JSON.stringify(tagged.summary.rows.map((r) => r.thumb)));
    check('the final status reports the covers embedded', /2 covers embedded/.test(tagged.status), tagged.status);

    const coverRes = await fetch(`${BASE}${tagged.items[0].coverSrc}`);
    const coverBuf = Buffer.from(await coverRes.arrayBuffer());
    check('the cover route serves a real 512x512 PNG inline',
        coverRes.status === 200 && coverRes.headers.get('content-type') === 'image/png'
            && coverBuf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
            && coverBuf.readUInt32BE(16) === 512 && coverBuf.readUInt32BE(20) === 512,
        `status ${coverRes.status} len ${coverBuf.length}`);
    const coverDl = await fetch(`${BASE}${tagged.items[0].coverSrc}?download=1`);
    check('the cover downloads as an attachment named after the track',
        coverDl.status === 200 && (coverDl.headers.get('content-disposition') || '').includes(encodeURIComponent('Amber Voice Reverie-cover.png')),
        coverDl.headers.get('content-disposition') || '');

    // ---- regenerate one cover via its New cover button ----------------------
    const coverPostsBefore = coverPosts.length;
    const coverResponsesBefore = coverResponses;
    await page.evaluate(() => {
        const btn = [...document.querySelectorAll('#taggerQueue .tagger-item button.tagger-copy')].find((b) => /New cover/.test(b.textContent));
        btn.click();
    });
    for (let t = 0; t < 100 && coverResponses === coverResponsesBefore; t++) await sleep(100);
    const regenPosts = coverPosts.slice(coverPostsBefore);
    check('the New cover button asks the server to regenerate that file\'s cover',
        regenPosts.some((b) => b.regenerate === true && /^[a-f0-9]+$/.test(b.id || '')),
        JSON.stringify(regenPosts));
    // Let the page finish its re-render after the response before touching buttons.
    await page.waitForFunction(
        () => !/Drawing a cover/.test(document.getElementById('taggerQueue').textContent || '')
            && document.querySelectorAll('#taggerQueue img.tagger-cover').length === 2
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].every((img) => img.complete && img.naturalWidth > 0),
        { timeout: 15000 },
    );
    await sleep(100);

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
    const oneCd = one.headers.get('content-disposition') || '';
    check('downloading a tagged file returns its bytes as an attachment named from its tags',
        one.status === 200
            && oneCd.includes(encodeURIComponent('Amber Voice Reverie.mp3'))
            && oneBuf.equals(Buffer.from(mp3a, 'base64')),
        `status ${one.status} cd ${oneCd}`);

    const bundle = await fetch(`${BASE}/api/audio-tagger/bundle?ids=${idA},${idB}`);
    const zipBuf = Buffer.from(await bundle.arrayBuffer());
    check('the bundle is a valid zip holding both renamed files (deduped)',
        bundle.status === 200
            && bundle.headers.get('content-type') === 'application/zip'
            && zipBuf.readUInt32LE(0) === 0x04034b50
            && zipBuf.includes(Buffer.from('Amber Voice Reverie.mp3'))
            && zipBuf.includes(Buffer.from('Amber Voice Reverie-2.mp3'))
            && !zipBuf.includes(Buffer.from('pesma-jedan.mp3')),
        `status ${bundle.status} len ${zipBuf.length}`);

    // ---- threshold changes the tags, and re-tagging updates the summary -----
    await page.evaluate(() => { document.getElementById('taggerThreshold').value = '50'; });
    await page.click('#taggerRun');
    await page.waitForFunction(
        () => {
            const chips = [...document.querySelectorAll('#taggerQueue .tagger-chip')].map((c) => c.textContent);
            const imgs = [...document.querySelectorAll('#taggerQueue img.tagger-cover')];
            return chips.length === 2 && chips.every((c) => c === 'Music')
                && imgs.length === 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        },
        { timeout: 20000 },
    );
    const reTagged = await page.evaluate(() => ({
        clouds: [...document.querySelectorAll('#taggerSummaryList .tagger-cloud')].map((el) => el.textContent),
        chips: [...document.querySelectorAll('#taggerQueue .tagger-chip')].map((c) => c.textContent),
        names: [...document.querySelectorAll('#taggerSummaryList .tagger-name')].map((el) => el.textContent),
        covers: [...document.querySelectorAll('#taggerQueue img.tagger-cover')].map((img) => img.getAttribute('src')),
    }));
    check('raising the threshold to 50% drops Speech from chips, summary and the new name',
        reTagged.chips.join(',') === 'Music,Music' && reTagged.clouds.every((c) => c === 'Music')
            && reTagged.names.every((n) => n === 'The Music Tapes.mp3'),
        JSON.stringify(reTagged));
    check('re-tagging also regenerates fresh covers for the new tags',
        reTagged.covers.length === 2 && reTagged.covers.every((src) => /^\/api\/audio-tagger\/cover\/[a-f0-9]+$/.test(src) && !tagged.items.some((it) => it.coverSrc === src)),
        JSON.stringify(reTagged.covers));

    // ---- rename toggle off: original filenames are kept ---------------------
    await page.evaluate(() => { document.getElementById('taggerRename').checked = false; });
    await page.click('#taggerRun');
    await page.waitForFunction(
        () => {
            const names = [...document.querySelectorAll('#taggerQueue .tagger-badge.done')].map((b) => b.closest('.tagger-item').querySelector('.tagger-name').textContent);
            const imgs = [...document.querySelectorAll('#taggerQueue img.tagger-cover')];
            return names.length === 2 && names.join('|') === 'pesma-jedan.mp3|pesma-dva.mp3'
                && imgs.length === 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        },
        { timeout: 20000 },
    );
    const unrenamed = await page.evaluate(() => ({
        queue: [...document.querySelectorAll('#taggerQueue .tagger-name')].map((el) => el.textContent),
        summary: [...document.querySelectorAll('#taggerSummaryList .tagger-name')].map((el) => el.textContent),
        renamedMeta: document.getElementById('taggerQueue').textContent.includes('renamed from'),
        chips: [...document.querySelectorAll('#taggerQueue .tagger-chip')].map((c) => c.textContent),
    }));
    check('turning the rename toggle off keeps the original filenames (tags + covers still happen)',
        unrenamed.queue.join('|') === 'pesma-jedan.mp3|pesma-dva.mp3'
            && unrenamed.summary.join('|') === 'pesma-jedan.mp3|pesma-dva.mp3'
            && !unrenamed.renamedMeta
            && unrenamed.chips.join(',') === 'Music,Music',
        JSON.stringify(unrenamed));

    // ---- a batch cover image: ONE image for the whole batch -----------------
    const batchPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
    );
    const batchPngPath = join(DATA_DIR, 'batch-cover.png');
    writeFileSync(batchPngPath, batchPng);

    const batchUi = await page.evaluate(() => {
        const pick = document.getElementById('taggerCoverPick');
        const input = document.getElementById('taggerCoverImage');
        const preview = document.getElementById('taggerCoverPreview');
        const clear = document.getElementById('taggerCoverClear');
        return {
            pick: Boolean(pick),
            input: Boolean(input && input.type === 'file' && /image\/png/.test(input.accept || '')),
            previewHidden: Boolean(preview && preview.hidden),
            clearHidden: Boolean(clear && clear.hidden),
        };
    });
    check('the batch cover image control is on the page (hidden until set)',
        batchUi.pick && batchUi.input && batchUi.previewHidden && batchUi.clearHidden,
        JSON.stringify(batchUi));

    const batchInput = await page.$('#taggerCoverImage');
    await batchInput.uploadFile(batchPngPath);
    // The two already-tagged files are re-covered immediately with the image.
    await page.waitForFunction(
        () => /Applied the cover image to 2 tagged files/.test(document.getElementById('taggerStatus').textContent || '')
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].length === 2
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].every((img) => img.complete && img.naturalWidth > 0),
        { timeout: 15000 },
    );
    const afterPick = await page.evaluate(() => {
        const preview = document.getElementById('taggerCoverPreview');
        const name = document.getElementById('taggerCoverName');
        const clear = document.getElementById('taggerCoverClear');
        const infos = [...document.querySelectorAll('#taggerQueue .tagger-cover-side .tagger-meta')].map((el) => el.textContent);
        return {
            previewShown: Boolean(preview && !preview.hidden && preview.src.startsWith('data:image/png')),
            nameShown: Boolean(name && !name.hidden && name.textContent === 'batch-cover.png'),
            clearShown: Boolean(clear && !clear.hidden),
            infos,
        };
    });
    check('choosing an image previews it, names it and offers Clear',
        afterPick.previewShown && afterPick.nameShown && afterPick.clearShown, JSON.stringify(afterPick));
    check('the selected image replaces both existing covers (same image for the batch)',
        afterPick.infos.length >= 2 && afterPick.infos.filter((t) => /Cover image · batch-cover\.png/.test(t)).length === 2,
        JSON.stringify(afterPick.infos));

    // Tag again with the image set: the batch cover is applied to every song
    // instead of drawing new ones from the tags.
    const postsBeforeBatch = coverPosts.length;
    await page.click('#taggerRun');
    await page.waitForFunction(
        () => /2 covers embedded/.test(document.getElementById('taggerStatus').textContent || '')
            && document.querySelectorAll('#taggerQueue .tagger-badge.done').length === 2
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].length === 2
            && [...document.querySelectorAll('#taggerQueue img.tagger-cover')].every((img) => img.complete && img.naturalWidth > 0),
        { timeout: 20000 },
    );
    const batchRun = await page.evaluate(() => ({
        status: document.getElementById('taggerStatus').textContent,
        alts: [...document.querySelectorAll('#taggerQueue img.tagger-cover')].map((img) => img.getAttribute('alt') || ''),
        srcs: [...document.querySelectorAll('#taggerQueue img.tagger-cover')].map((img) => img.getAttribute('src') || ''),
        infos: [...document.querySelectorAll('#taggerQueue .tagger-cover-side .tagger-meta')].map((el) => el.textContent),
        downloads: [...document.querySelectorAll('#taggerQueue .tagger-cover-side a.tagger-link')].map((a) => ({ text: a.textContent, download: a.getAttribute('download') || '' })),
    }));
    check('the status reports the batch cover image was applied and embedded',
        /2 covers embedded/.test(batchRun.status) && !/Drawing a cover/.test(batchRun.status), batchRun.status);
    check('both songs show the batch cover image (alt + info name it)',
        batchRun.alts.length === 2 && batchRun.alts.every((alt) => /Batch cover image/.test(alt))
            && batchRun.infos.filter((t) => /Cover image · batch-cover\.png/.test(t)).length === 2,
        JSON.stringify({ alts: batchRun.alts, infos: batchRun.infos }));
    check('the cover download keeps the image format (.png)',
        batchRun.downloads.length === 2 && batchRun.downloads.every((d) => /Cover PNG/.test(d.text) && /-cover\.png$/.test(d.download)),
        JSON.stringify(batchRun.downloads));

    const batchPosts = coverPosts.slice(postsBeforeBatch);
    check('the cover requests carry the image bytes, not a generation request',
        batchPosts.filter((b) => b.imageBase64 === batchPng.toString('base64') && b.imageName === 'batch-cover.png').length === 2
            && batchPosts.every((b) => !b.regenerate),
        JSON.stringify(batchPosts.map((b) => ({ id: b.id, name: b.imageName, mime: b.imageMime, bytes: (b.imageBase64 || '').length }))));

    const batchCovers = [];
    for (const src of batchRun.srcs) {
        const r = await fetch(`${BASE}${src}`);
        batchCovers.push({ status: r.status, type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) });
    }
    check('the cover route serves the uploaded image bytes for both songs',
        batchCovers.every((c) => c.status === 200 && c.type === 'image/png' && c.buf.equals(batchPng)),
        JSON.stringify(batchCovers.map((c) => ({ status: c.status, type: c.type, bytes: c.buf.length }))));

    // Clearing the image returns the batch to tag-generated covers.
    await page.click('#taggerCoverClear');
    const afterClear = await page.evaluate(() => ({
        status: document.getElementById('taggerStatus').textContent,
        previewHidden: document.getElementById('taggerCoverPreview').hidden,
        nameHidden: document.getElementById('taggerCoverName').hidden,
        clearHidden: document.getElementById('taggerCoverClear').hidden,
    }));
    check('Clear image removes the batch cover selection',
        /Batch cover image cleared/.test(afterClear.status) && afterClear.previewHidden && afterClear.nameHidden && afterClear.clearHidden,
        JSON.stringify(afterClear));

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
