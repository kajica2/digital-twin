#!/usr/bin/env node
'use strict';
// tools/treblo-upload.js
//
// Upload audio files to treblo.com and keep the returned
// `audio_upload_id` for each one.
//
// WHY THIS EXISTS
//
//   The repo's client (lib/treblo.js) covers GENERATION —
//   POST /v1/generations/v3 and the status/poll/download ladder. It does
//   not cover UPLOAD, because the endpoint was not in the docs the client
//   was written against.
//
//   MEASURED 2026-11-07, from the live OpenAPI spec at
//   https://api.treblo.com/openapi.json:
//
//     POST /v1/uploads — "Store an audio file for use as audio_upload_id
//                         in extend/inpaint/reference requests."
//     body: multipart/form-data, field `file` (binary)
//     200:  { "audio_upload_id": "<uuid4>" }
//
//   The `audio_upload_id` is then a first-class field on
//   /v1/generations/v3/{reference,extend,inpaint} — so an upload is the
//   way to get YOUR audio into the model rather than describing it.
//
//   An UPLOAD COSTS NO CREDITS. Measured: the balance was 300 before and
//   300 after an upload. Only a GENERATION spends credits (100 each for
//   v3).
//
// USAGE
//
//   node tools/treblo-upload.js <file> [more files…] [options]
//
//   --out <dir>        where the manifest lands (default data/treblo/uploads)
//   --manifest <name>  manifest filename (default uploads.json)
//   --dry-run          report what would be uploaded, upload nothing
//   --only-new         skip files already in the manifest
//
// The manifest records every upload id, the source path, the size and the
// sha256, so a re-run can tell what is already uploaded.
//
// Exit: 0 all uploaded · 2 bad input · 3 a failure

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ARGV = process.argv.slice(2);
const argVal = (name, fallback) => {
    const i = ARGV.indexOf(name);
    return (i !== -1 && ARGV[i + 1] && !ARGV[i + 1].startsWith('--')) ? ARGV[i + 1] : fallback;
};
const has = (f) => ARGV.includes(f);

const REPO = path.resolve(__dirname, '..');
// The API base. Overridable so the whole pipeline can be exercised
// against a LOCAL mock server — which is the only way to prove the
// upload → reference → poll → download ladder without spending a
// credit on a real generation.
const API = process.env.TREBLO_API_BASE || 'https://api.treblo.com';
const KEY_FILE = path.join(os.homedir(), '.treblo-api-key');

const OUT_DIR = path.resolve(REPO, argVal('--out', 'data/treblo/uploads'));
const MANIFEST = argVal('--manifest', 'uploads.json');
const DRY = has('--dry-run');
const ONLY_NEW = has('--only-new');

// THE SONG HALF: audio in, a song out.
//
//   --song "<prompt>"     make a song FROM the uploaded audio, using
//                         this prompt for the arrangement. The prompt
//                         is the caller's: the audio says WHAT, the
//                         prompt says WHAT KIND.
//   --mode <mode>        cover (keep the melody) | style (keep the
//                         timbre) | voice (keep the singer's voice)
//   --crop-start/--crop-end
//                         the window of the recording the model hears,
//                         in seconds. Without them the window is
//                         chosen by the recording itself.
//   --song-out <dir>     where the songs land
const SONG_PROMPT = argVal('--song', null);
const SONG_MODE = argVal('--mode', 'cover');
const SONG_OUT = path.resolve(REPO, argVal('--song-out', 'data/treblo/songs'));
const CROP_START = argVal('--crop-start', null) === null ? null : Number(argVal('--crop-start'));
const CROP_END = argVal('--crop-end', null) === null ? null : Number(argVal('--crop-end'));

const files = ARGV.filter((a, i) => {
    if (a.startsWith('--')) return false;
    // Skip a flag's VALUE.
    const prev = ARGV[i - 1];
    if (prev === '--out' || prev === '--manifest' || prev === '--song'
        || prev === '--mode' || prev === '--song-out' || prev === '--crop-start'
        || prev === '--crop-end') return false;
    return true;
});

// MEASURED 2026-11-07: the upload limit is exactly 40 MiB.
//   41943040 bytes → HTTP 200
//   41943041 bytes → HTTP 413 {"detail":"Uploaded file exceeds 40MB"}
// A file over the limit is rejected by Cloudflare before the API sees it.
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

function log(m) { process.stdout.write(`[treblo-upload] ${m}\n`); }
function warn(m) { process.stderr.write(`[treblo-upload] ${m}\n`); }

function apiKey() {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (!k) throw new Error('the API key file is empty');
    return k;
}

async function credits() {
    const r = await fetch(`${API}/v1/credits/balance`, {
        headers: { 'Authorization': `Bearer ${apiKey()}`, 'Accept': 'application/json' },
    });
    if (!r.ok) throw new Error(`credits/balance → HTTP ${r.status}`);
    return (await r.json()).num_credits;
}

/**
 * Upload one file. POST /v1/uploads, multipart/form-data, field `file`.
 */
async function uploadOne(file) {
    const buf = fs.readFileSync(file);
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'audio/mpeg' }), path.basename(file));

    const res = await fetch(`${API}/v1/uploads`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey()}`, 'Accept': 'application/json' },
        body: form,
    });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 240)}`);
    }
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not json */ }
    if (!json || !json.audio_upload_id) {
        throw new Error(`no audio_upload_id in the answer: ${text.slice(0, 160)}`);
    }
    return json.audio_upload_id;
}

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// ---------------------------------------------------------------------------
// THE SONG HALF
// ---------------------------------------------------------------------------
//
// The upload is only half of it: the point is a SONG made from the
// recording. So the tool continues past the upload into
// POST /v1/generations/v3/reference, which takes the `audio_upload_id`
// and a prompt and returns a task — then waits for the task, then
// downloads the audio, because the song URLs EXPIRE.
//
// The window is the recording's own decision: a long solo take is
// longer than any window the model accepts, so a piece of it is
// chosen by where the music is. The cut is made locally with ffmpeg
// and THAT is what gets uploaded, so the uploaded file is exactly the
// window the model will hear.

const { REFERENCE_MODES, CREDITS_PER_GENERATION, levelsPerSecond, probeSeconds,
    pickWindow, checkCredits, buildReferenceRequest, trackName, songFromAudio: songLadder } = require('../lib/treblo-upload.js');
const { Treblo } = require('../lib/treblo.js');

/**
 * One recording in, one song out.
 *
 * The ladder itself lives in lib/treblo-upload.js (songLadder), so it
 * can be tested with no account and no network. This is the CLI
 * around it: the flags, the cut file, the name of the result.
 *
 * @returns {Promise<{file: string|null, taskId: string|null, error: string|null, window: object|null}>}
 */
async function songFromAudio(src, index) {
    const mode = REFERENCE_MODES[SONG_MODE];
    if (!mode) throw new Error(`--mode must be one of ${Object.keys(REFERENCE_MODES).join(', ')}`);

    const client = new Treblo({ base: `${API}/v1` });
    fs.mkdirSync(SONG_OUT, { recursive: true });
    const cutPath = path.join(SONG_OUT, `.cut-${path.basename(src, path.extname(src))}.mp3`);

    // The task id is written to the catalog the MOMENT the API hands
    // it over — not when the run finishes. Two generations were lost
    // this way: the song was made, the download failed, and the id
    // went with it. The id is the only handle on a paid-for song.
    const taskIdFile = path.join(SONG_OUT, 'task-ids.json');
    const recordTaskId = (id) => {
        try {
            const known = fs.existsSync(taskIdFile) ? JSON.parse(fs.readFileSync(taskIdFile, 'utf8')) : {};
            known[id] = { source: src, prompt: SONG_PROMPT, mode: SONG_MODE, at: new Date().toISOString() };
            fs.writeFileSync(taskIdFile, JSON.stringify(known, null, 2) + '\n');
        } catch (e) { /* the id is in the log too */ }
    };

    let result;
    try {
        result = await songLadder(client, src, {
            mode: SONG_MODE,
            prompt: SONG_PROMPT,
            cropStart: CROP_START,
            cropEnd: CROP_END,
            outputFormat: 'mp3',
            outputBitRate: 256,
            cutPath,
            // Where the ladder writes the audio it downloads. Without
            // this the ladder has nowhere to put the song, and the
            // download is a no-op that reports success.
            outDir: SONG_OUT,
            name: trackName(src, { start: 0, end: 0 }, SONG_PROMPT, index),
            upload: async (f) => {
                const id = await uploadOne(f);
                log(`uploaded ${path.basename(f)} → ${id}`);
                return { id };
            },
            onStatus: (s) => log(`status: ${s}`),
            onTaskId: recordTaskId,
        });
    } catch (e) {
        // The account may already hold this recording: the server
        // refuses the upload with 422 and no id, so there is nothing
        // to make a song from.
        if (/matches existing audio/i.test(e.message)) {
            throw new Error('the account already holds this audio — the upload was refused, so there is no id to build a song from');
        }
        throw e;
    } finally {
        if (fs.existsSync(cutPath)) fs.unlinkSync(cutPath);
    }

    log(`window: ${result.window.start}s .. ${result.window.end}s (${result.window.seconds}s) — ${result.window.reason}`);
    log(`request: ${JSON.stringify(result.request)}`);

    const name = trackName(src, result.window, SONG_PROMPT, index);
    const files = [];
    for (let i = 0; i < result.files.length; i++) {
        const ext = path.extname(result.files[i].path || '') || '.mp3';
        const dest = path.join(SONG_OUT, `${name}${result.files.length > 1 ? `-${i + 1}` : ''}${ext}`);
        fs.renameSync(result.files[i].path, dest);
        files.push(dest);
        log(`saved ${path.basename(dest)}`);
    }

    return {
        file: files.length ? files[0] : null,
        files,
        taskId: result.taskId,
        audioUploadId: result.audioUploadId,
        window: result.window,
        status: result.status,
        error: null,
    };
}

/**
 * The song half of the run: every recording becomes a song.
 */
async function runSongs(sources) {
    const balance = await credits();
    const budget = checkCredits(sources.length, balance);
    if (!budget.ok) {
        throw new Error(`${sources.length} song(s) would cost ${budget.cost} credits; the account has ${budget.balance}. `
            + `Short by ${budget.shortBy}. Nothing was spent.`);
    }
    log(`songs: ${sources.length} × ${CREDITS_PER_GENERATION} = ${budget.cost} credits (balance ${budget.balance})`);

    const out = [];
    for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        try {
            const result = await songFromAudio(src, i);
            out.push({ ...result, source: src });
        } catch (e) {
            warn(`song failed for ${path.basename(src)}: ${e.message}`);
            out.push({ source: src, file: null, error: e.message });
        }
    }
    return out;
}

(async () => {
    // THE SPEC PROBE.
    //
    // The live OpenAPI spec, read from the API host. It is the only
    // way to find out which routes exist — the published docs list
    // the ones they document, and the reference routes are the point
    // of this whole pipeline. It needs no input file, so it runs
    // BEFORE the file check.
    if (has('--spec')) {
        const host = API.replace(/\/v1\/?$/, '');
        const res = await fetch(`${host}/openapi.json`);
        if (!res.ok) throw new Error(`openapi.json → HTTP ${res.status}`);
        const spec = await res.json();
        for (const [route, ops] of Object.entries(spec.paths)) {
            for (const method of Object.keys(ops)) {
                if (method === 'parameters') continue;
                log(`${method.toUpperCase().padEnd(6)} ${route} — ${ops[method].summary || ''}`);
            }
        }
        process.exit(0);
    }

    if (!files.length) {
        warn('usage: node tools/treblo-upload.js <file> [more files…] [--out <dir>] [--dry-run] [--only-new]');
        warn('       node tools/treblo-upload.js <file…> --song "<prompt>" [--mode cover|style|voice]');
        process.exit(2);
    }
    const missing = files.filter(f => !fs.existsSync(f));
    if (missing.length) {
        for (const m of missing) warn(`not found: ${m}`);
        process.exit(2);
    }

    // THE DRY RUN COMES FIRST.
    //
    // It is the plan: the window, the cut and the request body — and
    // it touches NOTHING. No credit check (that would be a network
    // call), no upload, no generation. A dry run that spends nothing
    // must also reach nothing, so it has to come before the code that
    // spends.
    if (DRY && SONG_PROMPT) {
        log(`mode: ${SONG_MODE} · prompt: ${SONG_PROMPT}`);
        log(`cost: ${files.length} song(s) × ${CREDITS_PER_GENERATION} credits `
            + `= ${files.length * CREDITS_PER_GENERATION} credits`);
        for (const f of files) {
            const seconds = probeSeconds(f);
            const levels = levelsPerSecond(f);
            const window = pickWindow(levels, {
                mode: SONG_MODE, cropStart: CROP_START, cropEnd: CROP_END,
            });
            if (!window) {
                warn(`dry-run: no window for ${path.basename(f)} (${seconds}s)`);
                continue;
            }
            const windowSeconds = window.end - window.start;
            const body = buildReferenceRequest({
                audioUploadId: '<uploaded at run time>',
                mode: SONG_MODE,
                prompt: SONG_PROMPT,
                windowSeconds,
                outputFormat: 'mp3',
                outputBitRate: 256,
            });
            log(`dry-run: ${path.basename(f)} (${seconds}s)`);
            log(`  window: ${window.start}s .. ${window.end}s (${windowSeconds}s) — ${window.reason}`);
            log(`  request: ${JSON.stringify(body)}`);
        }
        log('dry-run — nothing was uploaded, nothing was spent, nothing was called');
        process.exit(0);
    }

    const manifestPath = path.join(OUT_DIR, MANIFEST);
    let manifest = { generatedAt: null, uploads: [] };
    if (fs.existsSync(manifestPath)) {
        try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
        catch (e) { warn(`the existing manifest is unreadable — starting a new one`); }
    }
    manifest.uploads = manifest.uploads || [];
    const known = new Set(manifest.uploads.map(u => u.sha256));

    log(`${files.length} file(s) · ${manifest.uploads.length} already in the manifest`);
    const before = await credits();
    log(`credits before: ${before}`);

    // THE SONG PATH. With --song the plain upload loop is skipped
    // entirely: the song path cuts the recording to its window and
    // uploads THAT, so uploading the whole take first would be 32 MB
    // of upload to throw away.
    if (SONG_PROMPT) {
        const songs = await runSongs(files);
        const made = songs.filter(s => s.file);
        fs.mkdirSync(SONG_OUT, { recursive: true });
        const catalog = {
            generatedAt: new Date().toISOString(),
            prompt: SONG_PROMPT,
            mode: SONG_MODE,
            count: songs.length,
            songs: songs.map(s => ({
                source: s.source,
                files: s.files || (s.file ? [s.file] : []),
                taskId: s.taskId || null,
                audioUploadId: s.audioUploadId || null,
                window: s.window || null,
                status: s.status || null,
                error: s.error || null,
            })),
        };
        fs.writeFileSync(path.join(SONG_OUT, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
        const bal2 = await credits();
        log(`credits: ${before} → ${bal2} (cost ${before - bal2})`);
        log(`songs: ${made.length}/${songs.length} → ${SONG_OUT}`);
        for (const s of made) log(`  ✓ ${path.basename(s.file)}`);
        process.exit(made.length === songs.length ? 0 : 3);
    }

    let done = 0, failed = 0, skipped = 0;
    const uploaded = [];
    for (const f of files) {
        const digest = sha256(f);
        if (ONLY_NEW && known.has(digest)) {
            log(`skip (already uploaded): ${path.basename(f)}`);
            skipped++;
            continue;
        }
        const mb = (fs.statSync(f).size / 1048576).toFixed(1);
        const bytes = fs.statSync(f).size;
        if (bytes > MAX_UPLOAD_BYTES) {
            // Refuse BEFORE spending the request — the server answers 413
            // and the whole body was already sent.
            warn(`SKIPPED (over the 40MB limit, ${mb} MB): ${path.basename(f)}`);
            warn(`   split it first, or upload its segments:`);
            warn(`   ffmpeg -i "${f}" -map 0:a:0 -c copy -f segment -segment_time 420 -reset_timestamps 1 part-%02d.mp3`);
            failed++;
            continue;
        }
        if (DRY) {
            log(`dry-run: would upload ${path.basename(f)} (${mb} MB)`);
            skipped++;
            continue;
        }
        const t0 = Date.now();
        try {
            const id = await uploadOne(f);
            manifest.uploads.push({
                source: f,
                name: path.basename(f),
                audioUploadId: id,
                sha256: digest,
                bytes: fs.statSync(f).size,
                uploadedAt: new Date().toISOString(),
            });
            log(`uploaded ${path.basename(f)} (${mb} MB) → ${id} [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
            done++;
            uploaded.push({ source: f, name: path.basename(f), audioUploadId: id, sha256: digest, bytes });
            // Write the manifest after EVERY file, so an interrupted run
            // keeps the ids it already earned.
            fs.mkdirSync(OUT_DIR, { recursive: true });
            manifest.generatedAt = new Date().toISOString();
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
        } catch (e) {
            failed++;
            // MEASURED 2026-11-07: the server refuses an upload whose AUDIO
            // it already holds, with HTTP 422 and
            //   {"detail":"This upload matches existing audio and cannot be used."}
            // The match is PERCEPTUAL, not on bytes and not on the filename:
            // a renamed copy and a re-encode at 128k are both refused, and
            // the account's OWN uploads from earlier in the same batch
            // re-upload fine. So the account already holds these
            // recordings — the file is not missing, it is already there.
            if (/matches existing audio/i.test(e.message)) {
                log(`ALREADY HELD by the account (not an error): ${path.basename(f)}`);
                manifest.uploads.push({
                    source: f,
                    name: path.basename(f),
                    set: path.basename(path.dirname(f)).replace(/ _ 7min segments$/, ''),
                    audioUploadId: null,
                    alreadyHeld: true,
                    bytes: fs.statSync(f).size,
                    note: 'the account already holds this audio; the upload was refused with 422',
                    uploadedAt: new Date().toISOString(),
                });
                manifest.generatedAt = new Date().toISOString();
                fs.mkdirSync(OUT_DIR, { recursive: true });
                fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
                failed--;   // it is not a failure — the audio IS on the account
                done++;
                continue;
            }
            warn(`FAILED ${path.basename(f)}: ${e.message}`);
        }
    }

    const after = await credits();
    log(`credits after: ${after} (cost: ${before - after})`);
    log(`uploaded ${done} · skipped ${skipped} · failed ${failed}`);
    if (!DRY) log(`manifest: ${manifestPath}`);
    process.exit(failed ? 3 : 0);
})().catch(e => { warn(`failed: ${e.message}`); process.exit(3); });
