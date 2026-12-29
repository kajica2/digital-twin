#!/usr/bin/env node
'use strict';
// tools/treblo-bulk.js
//
// Download every track in a Treblo project, and generate in bursts — as
// twin commands, driven over the CDP browser the twin already uses.
//
// PORTED FROM github.com/masitings/Treblo-Downloader (MIT). See
// lib/treblo-bulk.js for what the port changed and what is not proven.
//
// USAGE
//   node tools/treblo-bulk.js scan     --url <project url> [options]
//   node tools/treblo-bulk.js download --url <project url> --out <dir> [options]
//   node tools/treblo-bulk.js liked    [--last <n> | --head <n>] [options]
//   node tools/treblo-bulk.js burst    --url <editor url> --prompt <text> [options]
//
// COMMON OPTIONS
//   --url <url>        the Treblo project page (scan, download) or editor
//                      page (burst). Required.
//   --port <n>         the CDP port of the running Chrome (default 9444)
//   --cookies <file>   the session cookie jar (default ~/.treblo-cookies.txt)
//   --json             print JSON instead of a table
//
// SCAN / DOWNLOAD OPTIONS
//   --out <dir>        where the audio lands (download only)
//   --format <fmt>     mp3 | wav | flac | ogg | m4a (default mp3)
//   --search <text>    only tracks whose title matches
//   --filter <state>   all | missing | done (default all)
//   --limit <n>        stop after n tracks
//   --expect <n>       refuse unless exactly n tracks are found
//   --scroll <n>       scroll the list n times before scanning, so a lazily
//                      rendered list gives up all of its rows
//   --dry-run          print the plan, spend nothing
//
// BURST OPTIONS
//   --prompt <text>    the Sound prompt (also the "Instrumental" prompt)
//   --count <n>        how many Generate clicks to send (default 10)
//   --budget <credits> refuse above this cost (default 2000)
//   --strength <x>     the prompt strength (default 4.50)
//   --min-duration <m> the minimum duration (default 4:30)
//   --no-instrumental  leave the Instrumental switch alone
//   --dry-run          print the plan, spend nothing
//
// LIKED OPTIONS
//   --last <n>         the last n liked tracks (the library is newest first,
//                      so this is the OLDEST n favourites)
//   --head <n>         the n most recently liked tracks
//   --url <link>       a Treblo EDITOR link (treblo.com/editor/<project>/<track>):
//                      downloads only the liked (heart) tracks of THAT project,
//                      instead of the library-wide favourites
//   --out <dir>        where the audio lands
//   --format <fmt>     mp3 (default), wav, flac, ogg, m4a
//   --dry-run          print the plan, download nothing
//   --json             print one JSON document on stdout (chatter goes to stderr)
//
// EXIT
//   0 ok · 2 bad input or refused · 3 runtime failure

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BULK = require('../lib/treblo-bulk.js');
const LINK = require('../lib/treblo-link.js');
const WEB = require('./treblo-web.js');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// the arguments
// ---------------------------------------------------------------------------

const VALUE_FLAGS = new Set([
    '--url', '--port', '--cookies', '--out', '--format', '--search', '--filter',
    '--limit', '--expect', '--scroll', '--prompt', '--count', '--budget',
    '--strength', '--min-duration', '--drain-timeout', '--last', '--head',
]);
const BOOL_FLAGS = new Set(['--json', '--dry-run', '--no-instrumental']);

function parseArgs(argv) {
    const opts = {};
    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) { positional.push(a); continue; }
        if (BOOL_FLAGS.has(a)) { opts[a.slice(2)] = true; continue; }
        if (!VALUE_FLAGS.has(a)) return { error: `unknown flag: ${a}` };
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value` };
        opts[a.slice(2)] = v;
        i++;
    }
    const command = positional[0] || null;
    if (positional.length > 1) return { error: `one command at a time, got: ${positional.join(', ')}` };
    return { command, opts };
}

function log(m) { process.stdout.write(`[treblo-bulk] ${m}\n`); }
function warn(m) { process.stderr.write(`[treblo-bulk] ${m}\n`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------

/**
 * Open the project page with a signed-in session.
 *
 * The cookie has to be in place BEFORE the page loads, or the app boots
 * signed out — the same order tools/treblo-web.js uses.
 */
async function openProject(url, opts) {
    const port = Number(opts.port || 9444);
    const jar = opts.cookies || path.join(os.homedir(), '.treblo-cookies.txt');

    // A stale jar is the common failure (its access_token expires; MEASURED
    // 2026-11-07). When it is missing, undecodable, or expired, capture the
    // live session from the signed-in browser profile — the same tool that
    // fixes it by hand (lib/treblo-cookie-capture.js) — once, then carry on.
    // If the capture fails, keep going with whatever jar is there: the
    // browser's own session may still work.
    let stale = !fs.existsSync(jar);
    if (!stale) {
        try {
            const { token, expiresAt } = WEB.sessionToken(jar);
            if (!token || (expiresAt && expiresAt * 1000 <= Date.now())) stale = true;
        } catch { stale = true; }
    }
    if (stale) {
        try {
            const captured = require('../lib/treblo-cookie-capture.js').capture({ out: jar });
            warn(`the cookie jar was stale — recaptured ${captured.cookies} cookie(s) from ${captured.browser}/${captured.profile}`);
        } catch (e) {
            warn(`the cookie jar is stale and could not be recaptured (${e.message}) — continuing with the browser's own session`);
        }
    }

    const tab = await WEB.openTab('https://treblo.com/', port);
    let session = 'the browser';
    if (fs.existsSync(jar)) {
        try {
            const installed = await WEB.installSession(tab, jar);
            session = `the jar (${installed.join(', ')})`;
        } catch (e) {
            warn(`the cookie jar could not be installed (${e.message}) — continuing with the browser's own session`);
        }
    } else {
        warn(`no cookie jar at ${jar} — continuing with the browser's own session`);
    }
    await tab.call('Page.navigate', { url }, { ms: 30000 });
    return { tab, port, jar, session };
}

/**
 * Wait for the track list, and return it.
 *
 * The wait polls and stops at the FIRST answer — the list is either there
 * or it is not, and a fixed 60-second sleep answers the same question
 * slower.
 */
async function scanTracks(tab, { timeoutMs = 30000, pollMs = 1000, scroll = 0 } = {}) {
    const scans = [];
    const deadline = Date.now() + timeoutMs;
    let tracks = [];

    while (Date.now() < deadline) {
        const found = await WEB.evaluate(tab, BULK.expr(BULK.pageScanTracks));
        if (Array.isArray(found) && found.length) { tracks = found; break; }
        await sleep(pollMs);
    }

    scans.push(tracks);
    for (let i = 0; i < scroll; i++) {
        await WEB.evaluate(tab, BULK.expr(BULK.pageScrollToBottom));
        const found = await WEB.evaluate(tab, BULK.expr(BULK.pageScanTracks));
        if (Array.isArray(found) && found.length) scans.push(found);
    }
    return BULK.mergeScans(scans);
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

function printTracks(tracks) {
    if (!tracks.length) { log('no tracks found on the page'); return; }
    const width = Math.max(...tracks.map((t) => t.title.length), 5);
    for (const t of tracks) {
        log(`${t.title.padEnd(width)}  ${(t.duration || '--:--').padEnd(6)}  ${t.trackId}`);
    }
}

async function cmdScan(opts) {
    const url = opts.url;
    if (!url) { warn('scan needs --url'); return 2; }
    const { tab } = await openProject(url, opts);
    try {
        const tracks = await scanTracks(tab, { scroll: Number(opts.scroll || 0) });
        if (opts.json) {
            process.stdout.write(JSON.stringify(tracks, null, 2) + '\n');
            return 0;
        }
        log(`${tracks.length} track(s) found`);
        printTracks(tracks);
        return 0;
    } finally {
        tab.close();
    }
}

/**
 * Stamp an MP3 with its ID3v2.3 tag (artist Kai Djuric, title, album artist).
 *
 * ffmpeg copies the audio untouched; the tag is written to a sibling temp
 * file which then replaces the original, so a failed tag never leaves a
 * half-written download behind.
 */
function tagMp3(filePath, title) {
    const tmp = `${filePath}.tag.mp3`;
    const args = BULK.id3TagArgs(filePath, tmp, { title, artist: BULK.DEFAULT_ARTIST });
    const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
    if (r.error) { try { fs.rmSync(tmp, { force: true }); } catch (e) { /* best-effort */ } throw r.error; }
    if (r.status !== 0) {
        try { fs.rmSync(tmp, { force: true }); } catch (e) { /* best-effort */ }
        const why = (r.stderr || '').trim().split('\n').pop() || `ffmpeg exited ${r.status}`;
        throw new Error(why);
    }
    fs.renameSync(tmp, filePath);
}

/**
 * Download a list of tracks, one file each, and fold them into the
 * manifest. Shared by `download` (a project page) and `liked` (the
 * account's favourites).
 */
async function downloadTracks(tab, chosen, { format, outDir, manifest, manifestPath, say = log }) {
    fs.mkdirSync(outDir, { recursive: true });
    const saveManifest = () => {
        fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    };
    const existingFiles = {};
    for (const [id, row] of Object.entries((manifest && manifest.tracks) || {})) {
        if (row && row.file) existingFiles[id] = row.file;
    }
    const names = BULK.assignFileNames(chosen, format, existingFiles);
    let done = 0;
    let failed = 0;
    for (const t of chosen) {
        const file = names[t.trackId] || BULK.trackFileName(t.title, format);
        let res;
        try {
            // The URL is produced by a server-side transcode; a slow track
            // can take longer than the 30 s default evaluate budget.
            res = await WEB.evaluate(
                tab, BULK.expr(BULK.pageRequestAudioUrl, t.trackId, format), 120000
            );
        } catch (e) {
            warn(`no URL for "${t.title}" (${e.message})`);
            failed++;
            continue;
        }
        if (!res || !res.ok) {
            warn(`no URL for "${t.title}" (${(res && res.reason) || 'unknown'})`);
            failed++;
            continue;
        }
        try {
            const r = await fetch(res.url);
            if (!r.ok) { warn(`"${t.title}" → HTTP ${r.status}`); failed++; continue; }
            const buf = Buffer.from(await r.arrayBuffer());
            if (!buf.length) { warn(`"${t.title}" → empty file`); failed++; continue; }
            fs.writeFileSync(path.join(outDir, file), buf);
            if (format === 'mp3') {
                try {
                    tagMp3(path.join(outDir, file), t.title);
                } catch (e) {
                    warn(`"${t.title}" saved, but the ID3 tag was not written (${e.message})`);
                }
            }
            manifest = BULK.mergeDownloadManifest(manifest, {
                trackId: t.trackId,
                title: t.title,
                format,
                file,
                bytes: buf.length,
                duration: t.duration || '',
                downloadedAt: new Date().toISOString(),
            });
            // Saved per track, not at the end of the run: a run that dies
            // halfway still leaves its progress on disk to resume from.
            saveManifest();
            say(`saved  ${file}  (${buf.length} bytes)`);
            done++;
        } catch (e) {
            warn(`"${t.title}" → ${e.message}`);
            failed++;
        }
    }
    saveManifest();
    return { done, failed, manifest };
}

/** The manifest on disk, or a fresh one. */
function readManifest(manifestPath) {
    if (!fs.existsSync(manifestPath)) return BULK.emptyManifest();
    try { return JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
    catch (e) {
        warn(`the manifest at ${manifestPath} could not be read (${e.message}) — starting a new one`);
        return BULK.emptyManifest();
    }
}

async function cmdDownload(opts) {
    const url = opts.url;
    if (!url) { warn('download needs --url'); return 2; }

    const format = String(opts.format || BULK.DEFAULT_FORMAT).toLowerCase();
    if (!BULK.FORMATS.includes(format)) {
        warn(`unknown format: ${format} (${BULK.FORMATS.join(', ')})`);
        return 2;
    }
    const outDir = path.resolve(opts.out || path.join(ROOT, 'data', 'treblo', 'downloads', 'audio'));
    const manifestPath = path.resolve(
        opts.manifest || path.join(ROOT, 'data', 'treblo', 'downloads', 'downloads.json')
    );

    const { tab } = await openProject(url, opts);
    let manifest = {};
    try {
        manifest = readManifest(manifestPath);
        const known = BULK.downloadedIds(manifest);

        const tracks = await scanTracks(tab, { scroll: Number(opts.scroll || 0) });
        if (opts.expect !== undefined) {
            const want = Number(opts.expect);
            if (tracks.length !== want) {
                warn(`the page holds ${tracks.length} track(s), not the ${want} expected — refusing`);
                warn('the list may be rendered lazily; try --scroll');
                return 2;
            }
        }
        log(`${tracks.length} track(s) on the page`);

        const chosen = BULK.selectTracks(tracks, {
            search: opts.search || '',
            filter: opts.filter || 'all',
            limit: Number(opts.limit || 0),
            downloadedIds: known,
        });
        log(`${chosen.length} selected (${opts.filter || 'all'}${opts.search ? `, matching "${opts.search}"` : ''})`);

        if (opts['dry-run']) {
            for (const t of chosen) log(`would download  ${t.title}  →  ${BULK.trackFileName(t.title, format)}`);
            log('dry run — nothing was downloaded');
            return 0;
        }

        const res = await downloadTracks(tab, chosen, { format, outDir, manifest, manifestPath });
        log(`${res.done} downloaded, ${res.failed} failed — manifest: ${manifestPath}`);
        return res.failed ? 3 : 0;
    } finally {
        tab.close();
    }
}

/**
 * The account's LIKED tracks — the favourites in the library.
 *
 * MEASURED 2026-12-13: the library's own endpoint is
 * `GET /api/v1/tracks?pageSize=50[&cursor=…]` and it holds every track the
 * account owns; the liked ones are the ones with `favorite: true`. The
 * app's "/liked-songs" page is a different thing (liked POSTS) and it
 * answers empty for this account.
 *
 * The list is NEWEST FIRST, so `--last N` is the tail (the oldest N
 * favourites) and `--head N` is the N most recently liked.
 */
async function cmdLiked(opts) {
    const format = String(opts.format || BULK.DEFAULT_FORMAT).toLowerCase();
    if (!BULK.FORMATS.includes(format)) {
        warn(`unknown format: ${format} (${BULK.FORMATS.join(', ')})`);
        return 2;
    }
    const last = Number(opts.last || 0);
    const head = Number(opts.head || 0);
    if (last < 0 || head < 0) { warn('--last and --head cannot be negative'); return 2; }

    // --json: stdout is ONE JSON document. Every human line goes to stderr.
    const say = opts.json ? warn : log;
    const emitJson = (doc) => { if (opts.json) process.stdout.write(JSON.stringify(doc, null, 2) + '\n'); };

    // ---- by link: the liked tracks of ONE project ----------------------
    if (opts.url) {
        const link = LINK.parseTrebloLink(opts.url);
        if (!link.ok) {
            warn(link.message);
            emitJson({ ok: false, error: link.message });
            return 2;
        }
        const outDir = path.resolve(opts.out || path.join(ROOT, 'data', 'treblo', 'downloads', 'liked-url'));
        const manifestPath = path.resolve(
            opts.manifest || path.join(ROOT, 'data', 'treblo', 'downloads', 'liked-url.json')
        );
        const { tab } = await openProject(link.url, opts);
        try {
            const manifest = readManifest(manifestPath);
            const known = BULK.downloadedIds(manifest);

            say(`project ${link.projectId} — reading its liked tracks…`);
            const res = await WEB.evaluate(
                tab, BULK.expr(BULK.pageProjectLikedTracks, { projectId: link.projectId, pageSize: 50 }), 600000
            );
            if (!res || !res.ok) {
                const why = `the project could not be read (${(res && res.reason) || 'unknown'})`;
                warn(why);
                emitJson({ ok: false, error: why, projectId: link.projectId });
                return 3;
            }
            const chosen = res.liked || [];
            say(`walked ${res.seen} liked track(s), ${chosen.length} in this project`);

            if (!chosen.length) {
                if (opts.json) {
                    say('nothing liked in this project');
                    emitJson({ ok: true, projectId: link.projectId, format, downloaded: 0, failed: 0, skipped: 0, files: [], outDir, manifestPath });
                } else {
                    warn('nothing liked in this project');
                }
                return 0;
            }

            if (opts['dry-run']) {
                for (const t of chosen) say(`would download  ${t.title}  →  ${BULK.trackFileName(t.title, format)}`);
                say('dry run — nothing was downloaded');
                emitJson({
                    ok: true, projectId: link.projectId, format, dryRun: true,
                    wouldDownload: chosen.map((t) => ({ trackId: t.trackId, title: t.title })),
                    outDir, manifestPath,
                });
                return 0;
            }

            const skip = opts.resume === false ? [] : known;
            const todo = chosen.filter((t) => !skip.includes(t.trackId));
            const already = chosen.filter((t) => skip.includes(t.trackId));
            if (already.length) say(`${already.length} already in the manifest — skipping them`);

            const out = await downloadTracks(tab, todo, { format, outDir, manifest, manifestPath, say });
            const tracks = out.manifest.tracks || {};
            const files = chosen
                .map((t) => {
                    const row = tracks[t.trackId];
                    if (!row) return null;
                    return {
                        trackId: t.trackId,
                        title: t.title,
                        file: row.file,
                        bytes: row.bytes,
                        downloadedAt: row.downloadedAt,
                    };
                })
                .filter(Boolean);
            say(`${out.done} downloaded, ${out.failed} failed — manifest: ${manifestPath}`);
            emitJson({
                ok: out.failed === 0,
                projectId: link.projectId,
                format,
                downloaded: out.done,
                failed: out.failed,
                skipped: already.length,
                files,
                outDir,
                manifestPath,
            });
            return out.failed ? 3 : 0;
        } finally {
            tab.close();
        }
    }

    // ---- library-wide (no link): the account's favourites --------------
    const outDir = path.resolve(opts.out || path.join(ROOT, 'data', 'treblo', 'downloads', 'liked'));
    const manifestPath = path.resolve(
        opts.manifest || path.join(ROOT, 'data', 'treblo', 'downloads', 'liked.json')
    );

    const { tab } = await openProject('https://treblo.com/library', opts);
    try {
        const manifest = readManifest(manifestPath);
        const known = BULK.downloadedIds(manifest);

        say('walking the library…');
        const res = await WEB.evaluate(
            tab, BULK.expr(BULK.pageLikedTracks, { pageSize: 50 }), 600000
        );
        if (!res || !res.ok) {
            warn(`the library could not be read (${(res && res.reason) || 'unknown'})`);
            return 3;
        }
        say(`walked ${res.seen} track(s), ${res.liked.length} liked`);

        const all = res.liked;
        const chosen = BULK.selectLiked(all, { last, head });
        const which = head > 0 ? `the ${head} most recently liked` : (last > 0 ? `the last ${last} liked` : 'every liked track');
        say(`${chosen.length} selected — ${which}`);
        if (!chosen.length) { warn('nothing to download'); return 0; }

        if (opts['dry-run']) {
            for (const t of chosen) say(`would download  ${t.title}  →  ${BULK.trackFileName(t.title, format)}`);
            say('dry run — nothing was downloaded');
            return 0;
        }

        const skip = opts.resume === false ? [] : known;
        const todo = chosen.filter((t) => !skip.includes(t.trackId));
        if (todo.length !== chosen.length) {
            say(`${chosen.length - todo.length} already in the manifest — skipping them`);
        }

        const out = await downloadTracks(tab, todo, { format, outDir, manifest, manifestPath, say });
        say(`${out.done} downloaded, ${out.failed} failed — manifest: ${manifestPath}`);
        return out.failed ? 3 : 0;
    } finally {
        tab.close();
    }
}

async function cmdBurst(opts) {
    const url = opts.url;
    if (!url) { warn('burst needs --url (the project EDITOR page)'); return 2; }
    const prompt = opts.prompt || '';
    if (!prompt) { warn('burst needs --prompt'); return 2; }

    const count = Math.max(1, Math.min(100, Number(opts.count || 10)));
    const budget = opts.budget === undefined ? 2000 : Number(opts.budget);
    const check = BULK.burstBudgetCheck(count, budget);
    if (!check.ok) { warn(check.reason); warn('nothing was generated'); return 2; }

    log(`a burst of ${count} click(s) projects ${check.cost} credits `
        + `(${count} × ${BULK.TRACKS_PER_CLICK} tracks × ${BULK.CREDITS_PER_TRACK} credits)`);

    if (opts['dry-run']) {
        log(`would configure the form: instrumental=${opts['no-instrumental'] ? 'off' : 'on'}, `
            + `strength=${opts.strength || '4.50'}, min duration=${opts['min-duration'] || '4:30'}`);
        log(`would send ${count} Generate click(s) to ${url}`);
        log('dry run — nothing was generated');
        return 0;
    }

    const { tab } = await openProject(url, opts);
    try {
        const cfg = {
            prompt,
            instrumental: !opts['no-instrumental'],
            autoTags: true,
            strength: opts.strength || '4.50',
            minDuration: opts['min-duration'] || '4:30',
        };
        log('configuring the generation form…');
        const configured = await WEB.evaluate(tab, BULK.expr(BULK.pageConfigureForm, cfg));
        if (!configured || !configured.ok) {
            warn(`the form could not be configured: ${JSON.stringify((configured && configured.steps) || configured)}`);
            warn('the page has to be a Treblo EDITOR page — nothing was generated');
            return 3;
        }
        for (const s of configured.steps || []) log(`  ${s.step}: ${s.ok ? 'ok' : 'FAILED'}`);

        const state = {
            sent: 0, total: count, clicksInBurst: 0, inFlight: 0,
            lastPreClickInFlight: 0, cooldownDue: false, stopped: false,
        };
        const pollMs = 8000;
        const betweenMs = 3000;

        while (true) {
            const inflight = await WEB.evaluate(tab, BULK.expr(BULK.pageInFlight));
            state.inFlight = (inflight && inflight.inFlight) || 0;
            if (inflight && !inflight.found) {
                warn('the Generate button is not on this page — stopping');
                break;
            }

            const action = BULK.nextBurstAction(state);
            if (action.action === 'done') break;
            if (action.action === 'stop') break;

            if (action.action === 'cooldown') {
                const ms = BULK.cooldownDelayMs();
                log(`the batch is full — waiting ${Math.round(ms / 1000)}s before the next one`);
                await sleep(ms);
                state.cooldownDue = false;
                state.clicksInBurst = 0;
                continue;
            }
            if (action.action === 'wait-slot') {
                log(`waiting for a free slot (${state.inFlight}/${BULK.MAX_CONCURRENT_GENERATIONS} still generating)`);
                await sleep(pollMs);
                continue;
            }

            const pre = state.inFlight;
            const res = await WEB.evaluate(tab, BULK.expr(BULK.pageClickGenerate));
            if (!res || !res.ok) {
                warn(`the click was refused (${(res && res.reason) || 'unknown'}) — waiting before trying again`);
                await sleep(15000);
                continue;
            }
            state.sent++;
            state.clicksInBurst++;
            state.lastPreClickInFlight = pre;
            state.cooldownDue = BULK.burstCooldownDue(state);
            log(`generate ${state.sent}/${count} sent`);

            // The count of generating tracks is read from the badges the
            // page renders, and a click's tracks do not carry their badge
            // for a moment. Without this wait the next poll reads the OLD
            // count and the burst sends one click too many.
            await sleep(betweenMs);
            await waitForInFlight(tab, pre + BULK.TRACKS_PER_CLICK, 20000);
        }

        // The app's generation is a STREAMING flow. MEASURED 2026-10: the
        // tab was closed six seconds after the click and the two tracks
        // stayed frozen at GENERATING_STREAMING_READY for twenty minutes,
        // with the credit already spent. So the tab is drained first.
        const drained = await drain(tab, Number(opts['drain-timeout'] || 20 * 60 * 1000));
        if (!drained) {
            warn('the generation is still running — the tab is left OPEN');
            warn('closing it now would freeze the tracks (measured 2026-10), and the credit is spent either way');
            return 3;
        }
        log(`${state.sent} generate(s) sent, the generation drained — closing the tab`);
        return 0;
    } finally {
        tab.close();
    }
}

/** Wait until the page shows at least `min` tracks still generating. */
async function waitForInFlight(tab, min, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const s = await WEB.evaluate(tab, BULK.expr(BULK.pageInFlight));
        if ((s && s.inFlight) >= min) return true;
        await sleep(1000);
    }
    return false;
}

/** Wait until nothing is generating any more. */
async function drain(tab, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let last = -1;
    while (Date.now() < deadline) {
        const s = await WEB.evaluate(tab, BULK.expr(BULK.pageInFlight));
        const n = (s && s.inFlight) || 0;
        if (n !== last) { log(`draining: ${n} track(s) still generating`); last = n; }
        if (n === 0) return true;
        await sleep(10000);
    }
    return false;
}

// ---------------------------------------------------------------------------

async function main() {
    const { command, opts, error } = parseArgs(process.argv.slice(2));
    if (error) { warn(error); return 2; }
    try {
        if (command === 'scan') return await cmdScan(opts);
        if (command === 'download') return await cmdDownload(opts);
        if (command === 'liked') return await cmdLiked(opts);
        if (command === 'burst') return await cmdBurst(opts);
        warn('a command is needed: scan, download, liked, burst');
        return 2;
    } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        if (/ECONNREFUSED/.test(msg) && /:9444/.test(msg)) {
            warn('no Chrome with CDP on :9444 — start the signed-in Chrome with --remote-debugging-port=9444 (the browser the Treblo tools drive), then run again');
        }
        warn(`failed: ${msg}`);
        return 3;
    }
}

if (require.main === module) {
    main().then((code) => process.exit(code));
}

module.exports = { parseArgs };
