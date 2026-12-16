// e2e/treblo-bulk.spec.mjs
//
// The PAGE-SIDE half of the Treblo bulk downloader and burst generator.
//
// lib/treblo-bulk.js holds two kinds of code: pure decisions, which
// lib/treblo-bulk.test.js pins with no browser at all, and page-side
// JavaScript that is evaluated INSIDE the Treblo page. This suite is for
// the second kind — it needs a DOM.
//
// The fixture (e2e/fixtures/treblo-bulk.html) is a Treblo-LIKE page,
// built by a script the way React builds it. It reproduces the four
// structures the ported code depends on:
//
//   1. the track rows, whose id lives in the React fiber on the row's
//      fourth ancestor (NOT in the DOM, and not in the title);
//   2. the NESTED Generate button — an inert outer wrapper around the real
//      leaf button, which is what document order hands you first;
//   3. the status badges that say a track is still generating;
//   4. the generation form: Radix tabs and switches, and React-controlled
//      inputs.
//
// The page-side code itself is NOT in the fixture: it is served as
// /__exprs.js, generated from lib/treblo-bulk.js, so the fixture can
// never drift from the code it exercises.
//
// It is a fixture, not the live site. The session jar on this machine does
// not decode any more, so the live page cannot be reached — the first live
// run is still the proof.
//
// Run:  cd e2e && node treblo-bulk.spec.mjs

import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BULK = require('../lib/treblo-bulk.js');

const PORT = process.env.PORT || '5191';
const BASE = `http://127.0.0.1:${PORT}`;
const ARTIFACTS = path.join(__dirname, 'artifacts');
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'treblo-bulk.html');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

let puppeteer;
try { puppeteer = require('puppeteer'); }
catch { console.error('puppeteer missing: cd e2e && npm install'); process.exit(1); }

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push({ name, ok });
    if (ok) console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`);
    else { failed++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// ---------------------------------------------------------------------------
// the fixture, and the page-side code it runs
// ---------------------------------------------------------------------------

const FIXTURE = fs.readFileSync(FIXTURE_PATH, 'utf8');

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_TWICE = '55555555-5555-4555-8555-555555555555';
const ID_TWICE_2 = '66666666-6666-4666-8666-666666666666';

/** The page-side functions, as strings the fixture can eval. */
const EXPRS = {
    scan: BULK.pageScanTracks.toString(),
    inFlight: BULK.pageInFlight.toString(),
    clickGenerate: BULK.pageClickGenerate.toString(),
    requestAudioUrl: BULK.pageRequestAudioUrl.toString(),
    configureForm: BULK.pageConfigureForm.toString(),
    scrollToBottom: BULK.pageScrollToBottom.toString(),
};

const BUNDLE = `
window.__BULK = ${JSON.stringify(EXPRS)};
window.__scan = () => eval('(' + window.__BULK.scan + ')()');
window.__inFlight = () => eval('(' + window.__BULK.inFlight + ')()');
window.__clickGenerate = () => eval('(' + window.__BULK.clickGenerate + ')()');
window.__requestAudioUrl = (id, fmt) => eval('(' + window.__BULK.requestAudioUrl + ')(' + JSON.stringify(id) + ',' + JSON.stringify(fmt) + ')');
window.__configureForm = (cfg) => eval('(' + window.__BULK.configureForm + ')(' + JSON.stringify(cfg) + ')');
window.__scrollToBottom = () => eval('(' + window.__BULK.scrollToBottom + ')()');
`;

function startServer() {
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/__exprs.js')) {
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
            res.end(BUNDLE);
            return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(FIXTURE);
    });
    return new Promise((resolve) => server.listen(Number(PORT), '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------------------

(async () => {
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    const server = await startServer();

    let browser;
    let connected = false;
    // The house preference is the system Chrome, with puppeteer's own
    // Chrome for Testing as the fallback. The fallback matters here: the
    // twin drives the machine's Chrome over CDP, so that profile is
    // usually LOCKED and a second instance on it aborts.
    //
    // CDP_URL points the suite at a Chrome that is ALREADY running — the
    // twin's own, on :9444 — instead of starting one. The tab it opens
    // is closed again; the browser is left alone.
    const launch = (executablePath) => puppeteer.launch({
        headless: 'new',
        ...(executablePath ? { executablePath } : {}),
        userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-bulk-e2e-')),
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--hide-scrollbars'],
    });
    if (process.env.CDP_URL) {
        browser = await puppeteer.connect({ browserURL: process.env.CDP_URL });
        connected = true;
    } else {
        try {
            browser = await launch(fs.existsSync(CHROME) ? CHROME : undefined);
        } catch (e) {
            console.log('note: the system Chrome would not start (' + e.message.split('\n')[0] + ') — using the bundled one');
            try {
                browser = await launch(undefined);
            } catch (e2) {
                console.error('could not launch Chrome: ' + e2.message);
                server.close();
                process.exit(1);
            }
        }
    }

    const page = await browser.newPage();

    // The download endpoint is answered locally, so no request leaves the
    // machine and the assertion can look at what was actually sent.
    const seen = [];
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        const url = req.url();
        if (url.includes('p.treblo.com/process/download_audio')) {
            seen.push({ url, method: req.method(), headers: req.headers(), body: req.postData() });
            const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
            if (req.method() === 'OPTIONS') {
                req.respond({ status: 204, headers: cors });
                return;
            }
            req.respond({
                status: 200,
                headers: { ...cors, 'content-type': 'application/json' },
                body: JSON.stringify({ audio_url: 'https://cdn.example.test/audio/track.mp3' }),
            });
            return;
        }
        req.continue();
    });

    try { await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
    catch (e) { console.error('page load failed: ' + e.message); server.close(); process.exit(1); }

    // ---- the scan --------------------------------------------------------

    const tracks = await page.evaluate(() => window.__scan());

    check('scan: the tracks are found', Array.isArray(tracks) && tracks.length === 4,
        JSON.stringify((tracks || []).map((t) => t.title)));
    check('scan: the title comes from the page',
        tracks[0] && tracks[0].title === 'Acknowledgement Ostinato', tracks[0] && tracks[0].title);
    check('scan: the id comes from the fiber, not the DOM',
        tracks[0] && tracks[0].trackId === ID_A, tracks[0] && tracks[0].trackId);
    check('scan: the duration is read too',
        tracks[0] && tracks[0].duration === '2:12', tracks[0] && tracks[0].duration);
    check('scan: the second track is found',
        tracks[1] && tracks[1].trackId === ID_B, tracks[1] && tracks[1].trackId);
    // The upstream code walked six ancestors up for the duration, which
    // leaves the track and finds the FIRST track's duration. Measured
    // here: four tracks, and all four said "2:12".
    check('scan: each track reports ITS OWN duration',
        tracks[1] && tracks[1].duration === '3:44', tracks[1] && tracks[1].duration);
    check('scan: the third track has its own duration too',
        tracks[2] && tracks[2].duration === '4:05', tracks[2] && tracks[2].duration);
    check('scan: two tracks with the same title are two tracks',
        tracks.filter((t) => t.title === 'Coltrane Dawn').length === 2,
        String(tracks.filter((t) => t.title === 'Coltrane Dawn').length));
    check('scan: the row with no id is skipped',
        !tracks.some((t) => t.title === 'No Id At All'));

    // ---- the slot check --------------------------------------------------

    const inflight = await page.evaluate(() => window.__inFlight());
    check('inflight: the generating tracks are counted',
        inflight && inflight.inFlight === 4, inflight && String(inflight.inFlight));
    check('inflight: the real Generate button is found',
        inflight && inflight.found === true);
    check('inflight: four generating means there is still room',
        inflight && inflight.canClick === true);

    // ---- the click -------------------------------------------------------

    await page.evaluate(() => { window.__clicks = []; window.__failNext = false; });
    const clicked = await page.evaluate(() => window.__clickGenerate());
    const targets = await page.evaluate(() => window.__clicks);
    check('click: the click is accepted', clicked && clicked.ok === true, JSON.stringify(clicked));
    check('click: it landed on the LEAF button, not the inert wrapper',
        targets.includes('gen-real') && !targets.includes('gen-outer'), JSON.stringify(targets));

    await page.evaluate(() => { window.__clicks = []; window.__failNext = true; });
    const refused = await page.evaluate(() => window.__clickGenerate());
    check('click: a refusal in the toast is reported, not swallowed',
        refused && refused.ok === false && /concurrent/i.test(refused.reason || ''),
        JSON.stringify(refused));

    // ---- the form --------------------------------------------------------

    const configured = await page.evaluate(() => window.__configureForm({
        prompt: 'modal jazz, trumpet, sparse',
        instrumental: true,
        autoTags: true,
        strength: '4.50',
        minDuration: '4:30',
    }));
    check('form: every step is reported ok',
        configured && configured.ok === true, JSON.stringify(configured));
    const formState = await page.evaluate(() => ({
        instrumental: document.getElementById('sw-instrumental').getAttribute('data-state'),
        autoTags: document.getElementById('sw-autotags').getAttribute('data-state'),
        duration: document.getElementById('sw-duration').getAttribute('data-state'),
        sound: document.getElementById('sound').value,
        strength: document.getElementById('strength').value,
        minDuration: document.getElementById('min-duration').value,
        advancedVisible: document.getElementById('panel-advanced').style.display !== 'none',
    }));
    check('form: Instrumental is on', formState.instrumental === 'checked', formState.instrumental);
    check('form: Auto Tags is on', formState.autoTags === 'checked', formState.autoTags);
    check('form: Duration Control is on', formState.duration === 'checked', formState.duration);
    check('form: the Sound prompt is in the field',
        formState.sound === 'modal jazz, trumpet, sparse', formState.sound);
    check('form: the prompt strength is set',
        formState.strength === '4.50', formState.strength);
    check('form: the minimum duration is set',
        formState.minDuration === '4:30', formState.minDuration);
    check('form: the Advanced tab is the one in front', formState.advancedVisible === true);

    // ---- the audio URL ---------------------------------------------------

    // The session token is CHUNKED across two cookies, the way Supabase
    // hands it out. The page has to join them before it can decode.
    const b64 = Buffer.from(JSON.stringify({ access_token: 'tok-abc-123', expires_at: 1893456000 })).toString('base64');
    await page.evaluate((half) => {
        document.cookie = 'sb-db-auth-token.0=' + half[0];
        document.cookie = 'sb-db-auth-token.1=' + half[1];
    }, [b64.slice(0, Math.ceil(b64.length / 2)), b64.slice(Math.ceil(b64.length / 2))]);

    const audio = await page.evaluate((id) => window.__requestAudioUrl(id, 'mp3'), ID_A);
    check('audio: the url comes back', audio && audio.ok === true, JSON.stringify(audio));
    check('audio: the url is the one the endpoint answered',
        audio && audio.url === 'https://cdn.example.test/audio/track.mp3', audio && audio.url);
    // The preflight is captured too, so the assertions look at the POST.
    const posts = seen.filter((r) => r.method === 'POST');
    check('audio: the endpoint is Treblo\'s own download endpoint',
        posts.length === 1 && posts[0].url === 'https://p.treblo.com/process/download_audio',
        posts.length ? posts[0].url : 'no request');
    check('audio: the session token is the Bearer',
        posts.length === 1 && posts[0].headers.authorization === 'Bearer tok-abc-123',
        posts.length ? posts[0].headers.authorization : 'no request');
    check('audio: the track id is sent',
        posts.length === 1 && posts[0].body.includes(ID_A), posts.length ? posts[0].body : 'no request');
    check('audio: the format is sent',
        posts.length === 1 && posts[0].body.includes('"format":"mp3"'), posts.length ? posts[0].body : 'no request');

    await page.evaluate(() => {
        document.cookie = 'sb-db-auth-token.0=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
        document.cookie = 'sb-db-auth-token.1=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    });
    const missing = await page.evaluate((id) => window.__requestAudioUrl(id, 'mp3'), ID_A);
    check('audio: no session token is reported, not faked',
        missing && missing.ok === false && missing.reason === 'no_session_token',
        JSON.stringify(missing));

    // ---- the scroll ------------------------------------------------------

    const scrolled = await page.evaluate(() => window.__scrollToBottom());
    check('scroll: the scrollable container is found',
        scrolled && scrolled.scrolled >= 1, JSON.stringify(scrolled));

    // ---- the artifacts ---------------------------------------------------

    // The screenshot is an ARTIFACT, not an assertion. It is taken
    // best-effort: a Chrome that is busy with other tabs can refuse it,
    // and an artifact must never be the thing that fails a suite.
    try {
        await page.screenshot({ path: path.join(ARTIFACTS, 'treblo-bulk-fixture.png'), fullPage: true });
    } catch (e) {
        console.log('note: the screenshot was not taken (' + e.message.split('\n')[0] + ')');
    }

    await page.close();
    if (connected) await browser.disconnect();
    else await browser.close();
    server.close();

    console.log(`\n${results.length - failed}/${results.length} passed`);
    if (failed) {
        console.log('\nFAILED:');
        for (const r of results.filter((r) => !r.ok)) console.log('  - ' + r.name);
        process.exit(1);
    }
    console.log('treblo-bulk (e2e): all green');
})();
