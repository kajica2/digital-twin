#!/usr/bin/env node
'use strict';
// lib/treblo-upload.js
//
// Batch-upload audio files to Treblo's developer API.
//
//     POST https://api.treblo.com/v1/uploads
//     Authorization: Bearer <TREBLO_API_KEY>
//     Content-Type: multipart/form-data   field: file
//     → { "audio_upload_id": "<uuid>" }
//
// WHY THIS EXISTS
//
// The 29 tracks cut from "Traditional Music of Western Serbia" (see
// `docs/AUDIO-SPLITTER.md`) need to reach Treblo so they can be used as
// references for new generations. The endpoint is documented and simple;
// what is not simple is doing it for a folder of files without losing
// track of what came back.
//
// So the tool reports every id, writes a JSON report, and refuses a
// flag it does not understand — a paid-quota CLI that silently ignores
// what it does not understand is how `--help` once started a real render
// in this repo.
//
// An upload costs no credits: it is a file being stored, not a song
// being generated. `GET /v1/credits/balance` is what moves.
//
// The key comes from TREBLO_API_KEY or ~/.treblo-api-key — never from
// the command line, where every process on the machine can read it.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const API_BASE = 'https://api.treblo.com/v1';
const DEFAULT_KEY_FILE = path.join(os.homedir(), '.treblo-api-key');
const REPORT_PATH = path.join('data', 'treblo', 'uploads.json');

/**
 * The API key: the environment first, then the key file.
 * @returns {string|null}
 */
function apiKey(env = process.env) {
    if (env.TREBLO_API_KEY) return env.TREBLO_API_KEY.trim();
    const file = env.TREBLO_API_FILE || DEFAULT_KEY_FILE;
    try {
        const value = fs.readFileSync(file, 'utf8').trim();
        return value || null;
    } catch (e) {
        return null;
    }
}

/**
 * Parse argv. An unknown flag is an error, never a no-op.
 * @returns {{files: string[], flags: object, error: string|null}}
 */
function parseArgs(argv) {
    const flags = { dryRun: false, json: false, out: REPORT_PATH, delayMs: 0 };
    const files = [];
    let error = null;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dry-run') { flags.dryRun = true; continue; }
        if (arg === '--json') { flags.json = true; continue; }
        if (arg === '--out' || arg === '--delay-ms') {
            const value = argv[++i];
            if (value === undefined) { error = `flag ${arg} needs a value`; continue; }
            if (arg === '--out') flags.out = value;
            else flags.delayMs = Number(value) || 0;
            continue;
        }
        if (arg.startsWith('-')) { error = `unknown flag: ${arg}`; continue; }
        files.push(arg);
    }
    return { files, flags, error };
}

/**
 * Upload one file.
 * @returns {Promise<{file: string, id: string|null, bytes: number, error: string|null}>}
 */
async function uploadOne(file, key, { fetchImpl = globalThis.fetch, base = API_BASE } = {}) {
    const abs = path.resolve(file);
    let bytes = 0;
    try {
        bytes = fs.statSync(abs).size;
    } catch (e) {
        return { file, id: null, bytes: 0, error: `no such file: ${file}` };
    }
    const data = fs.readFileSync(abs);
    const form = new FormData();
    form.append('file', new Blob([data]), path.basename(abs));
    const res = await fetchImpl(`${base}/uploads`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${key}`,
            'Accept': 'application/json',
        },
        body: form,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    if (!res.ok) {
        const detail = (json && json.detail) ? String(json.detail) : text.slice(0, 200);
        return { file, id: null, bytes, error: `HTTP ${res.status}: ${detail}` };
    }
    const id = json && json.audio_upload_id ? json.audio_upload_id : null;
    return { file, id, bytes, error: id ? null : 'the response carried no audio_upload_id' };
}

/**
 * Upload a list of files, in order, and report every result.
 */
async function uploadAll(files, key, opts = {}) {
    const results = [];
    for (const file of files) {
        const result = await uploadOne(file, key, opts);
        results.push(result);
        if (opts.onResult) opts.onResult(result);
        if (opts.delayMs && result.error === null) {
            await new Promise(r => setTimeout(r, opts.delayMs));
        }
    }
    return results;
}

function usage() {
    return [
        'treblo-upload — batch-upload audio files to Treblo',
        '',
        'usage: node lib/treblo-upload.js <file...> [--out report.json] [--json]',
        '       node lib/treblo-upload.js --check',
        '',
        'the key comes from TREBLO_API_KEY or ~/.treblo-api-key (never from the command line)',
        'uploads cost no credits; only generation does',
    ].join('\n');
}

/**
 * The state of the connection to Treblo: the developer API (the key) and
 * the web session (the cookie jar), if there is one.
 */
async function checkConnection(opts = {}) {
    const out = { api: null, session: null, files: {} };
    // an explicit null means "no key"; only fall back when the option is absent
    const key = ('apiKey' in opts) ? opts.apiKey : apiKeyFromEnv();
    if (!key) {
        out.api = { ok: false, error: 'no key — set TREBLO_API_KEY or write ~/.treblo-api-key' };
    } else {
        const res = await (opts.fetchImpl || globalThis.fetch)(
            `${opts.base || API_BASE}/credits/balance`,
            { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } },
        );
        let body = null;
        try { body = await res.json(); } catch { /* not json */ }
        out.api = { ok: res.ok, status: res.status, credits: body ? body.num_credits : null };
    }
    const jar = opts.cookieFile || path.join(os.homedir(), '.treblo-cookies.txt');
    try {
        const text = fs.readFileSync(jar, 'utf8');
        const names = text.split('\n')
            .filter(l => l && !l.startsWith('#') && l.split('\t').length >= 7)
            .map(l => l.split('\t')[5]);
        const auth = names.find(n => n === 'sb-db-auth-token' || n.startsWith('sb-db-auth-token.'));
        out.session = {
            ok: Boolean(auth),
            file: jar,
            cookies: names.length,
            authCookie: auth || null,
            note: auth
                ? 'the session cookie is present — the app API is behind Cloudflare, so it needs a browser'
                : 'no session cookie — export one from a signed-in browser',
        };
    } catch (e) {
        out.session = { ok: false, file: jar, error: 'no cookie jar' };
    }
    return out;
}

function apiKeyFromEnv() {
    if (process.env.TREBLO_API_KEY) return process.env.TREBLO_API_KEY.trim();
    try {
        return fs.readFileSync(path.join(os.homedir(), '.treblo-api-key'), 'utf8').trim() || null;
    } catch (e) {
        return null;
    }
}

async function main(argv) {
    if (argv[0] === '--check') {
        const state = await checkConnection();
        process.stdout.write(JSON.stringify(state, null, 2) + '\n');
        return state.api && state.api.ok ? 0 : 1;
    }
    const { files, flags, error } = parseArgs(argv);
    if (error) {
        process.stderr.write(`treblo-upload: ${error}\n`);
        return 2;
    }
    if (!files.length) {
        process.stdout.write(usage() + '\n');
        return 0;
    }
    const key = apiKey();
    if (!key) {
        process.stderr.write(
            'treblo-upload: no API key.\n' +
            '  set TREBLO_API_KEY, or put the key in ~/.treblo-api-key (mode 0600)\n'
        );
        return 2;
    }
    if (flags.dryRun) {
        const plan = files.map(f => ({ file: f, bytes: fs.existsSync(f) ? fs.statSync(f).size : null }));
        if (flags.json) process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
        else {
            process.stdout.write(`treblo-upload: ${plan.length} file(s) would be uploaded\n`);
            for (const p of plan) process.stdout.write(`  ${p.file}  ${p.bytes ?? 'missing'} bytes\n`);
        }
        return 0;
    }
    const results = await uploadAll(files, key, {
        delayMs: flags.delayMs,
        onResult: (r) => {
            if (!flags.json) {
                process.stderr.write(`  ${r.error ? '✗' : '✓'} ${path.basename(r.file)}  ${r.id || r.error}\n`);
            }
        },
    });
    const ok = results.filter(r => r.id).length;
    const failed = results.length - ok;
    const report = {
        endpoint: `${API_BASE}/uploads`,
        uploadedAt: new Date().toISOString(),
        uploaded: ok,
        failed,
        results,
    };
    const outPath = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    if (flags.json) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
        process.stdout.write(`treblo-upload: ${ok} uploaded, ${failed} failed — report in ${outPath}\n`);
    }
    return failed ? 1 : 0;
}

// ---------------------------------------------------------------------
// the reference modes
// ---------------------------------------------------------------------
//
// What the model takes from YOUR audio, and how long a piece of it the
// model is willing to hear.
//
//   cover = keep the melody · style = keep the timbre · voice = keep
//          the singer's voice
//
// The window limits are MEASURED against the API's own validation (a
// 422 carries the accepted range in its detail), not guessed.

const REFERENCE_MODES = {
    cover: { min: 12, max: 284.7, keeps: 'the melody' },
    style: { min: 12, max: 284.7, keeps: 'the timbre' },
    voice: { min: 10, max: 75, keeps: "the singer's voice" },
};

const CREDITS_PER_GENERATION = 100;
const DEFAULT_WINDOW_FLOOR_DB = -38;
// How much worse than the best window the earliest window may be and
// still win. Without it, the window drifts to wherever the recording
// happens to be densest — and for a cover that is the wrong prize: the
// HEAD is where a solo recording states its tune.
const MIN_WINDOW_MUSIC_RATIO = 0.98;

// The per-second level series of a file, via ffmpeg's own RMS meter.
//
// One number per second, so a window can be measured rather than
// guessed. Returns [] when the file cannot be decoded.
function levelsPerSecond(file, spawnImpl) {
    const spawn = spawnImpl || require('node:child_process').spawnSync;
    let res;
    try {
        res = spawn('ffmpeg', [
            '-hide_banner', '-loglevel', 'info', '-i', file,
            '-af', 'asetnsamples=n=44100:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level',
            '-f', 'null', '-',
        ], { encoding: 'utf8' });
    } catch (e) {
        return [];
    }
    if (!res) return [];
    // ffmpeg's ametadata filter prints to STDERR, so the level series
    // lives in res.stderr — reading stdout alone returns nothing.
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    const levels = [];
    for (const line of out.split('\n')) {
        const m = /RMS_level=(-?[0-9.]+|-inf|nan)/.exec(line);
        if (!m) continue;
        const v = m[1];
        levels.push(v === '-inf' ? -120 : (v === 'nan' ? -120 : Number(v)));
    }
    return levels;
}

// The duration of a file in seconds (null when unreadable).
function probeSeconds(file, spawnImpl) {
    const spawn = spawnImpl || require('node:child_process').execFileSync;
    try {
        const out = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
            '-of', 'csv=p=0', file], { encoding: 'utf8' });
        const s = Number(String(out || '').trim());
        return Number.isFinite(s) ? s : null;
    } catch (e) {
        return null;
    }
}

// Split a per-second level series into the runs of music and the gaps
// between them. A second is music when it is at or above the floor.
function musicRuns(levelsDb, floor = DEFAULT_WINDOW_FLOOR_DB) {
    const runs = [];
    const gaps = [];
    let current = null;
    levelsDb.forEach((db, i) => {
        const loud = db > floor;
        if (loud && !current) current = { start: i, end: i + 1 };
        else if (loud && current) current.end = i + 1;
        else if (!loud && current) { runs.push(current); current = null; }
    });
    if (current) runs.push(current);
    let previous = 0;
    for (const run of runs) {
        if (run.start > previous) gaps.push({ start: previous, end: run.start });
        previous = run.end;
    }
    if (previous < levelsDb.length) gaps.push({ start: previous, end: levelsDb.length });
    return { runs, gaps };
}

// The window the model should hear.
//
// A long solo recording is longer than any window the model accepts, so
// a piece of it has to be chosen, and the cut has to land on MUSIC.
//
// The rule: score every onset's window by how much MUSIC it contains,
// and take the EARLIEST window that carries essentially as much music
// as the best one. Music content, not density — a window that is 100%
// music but only 40 seconds long teaches the model less than a window
// that is 80% music and four minutes long. Earliest, because in a solo
// recording the HEAD is where the tune states itself, and for a cover
// that is the melody the model has to keep.
//
// An explicit crop wins over all of it: the caller knows which bar of
// the take they meant. An explicit crop OUTSIDE the mode's range is
// refused rather than quietly clamped — a caller who asked for six
// minutes of a mode that takes four should be told, not given
// something else.
function pickWindow(levelsDb, opts = {}) {
    const mode = REFERENCE_MODES[opts.mode] || REFERENCE_MODES.cover;
    const floor = opts.floor == null ? DEFAULT_WINDOW_FLOOR_DB : opts.floor;
    const total = levelsDb.length;

    if (opts.cropStart != null && opts.cropEnd != null) {
        const start = opts.cropStart;
        const end = opts.cropEnd;
        if (start < 0 || start >= total) return null;
        const length = end - start;
        if (length < mode.min || length > mode.max) return null;
        return { start, end, reason: 'explicit --crop-start/--crop-end' };
    }
    if (!total) return null;

    const span = Math.min(mode.max, total);
    const isMusic = (i) => i >= 0 && i < total && levelsDb[i] > floor;

    // The onsets: seconds where the music starts.
    const onsets = [];
    for (let i = 0; i < total; i++) {
        if (isMusic(i) && !isMusic(i - 1)) onsets.push(i);
    }
    if (!onsets.length) return null;

    let bestMusic = 0;
    const candidates = [];
    for (const start of onsets) {
        const end = Math.min(total, start + span);
        const window = levelsDb.slice(start, end);
        const musicSeconds = window.filter(db => db > floor).length;
        if (musicSeconds > bestMusic) bestMusic = musicSeconds;
        candidates.push({ start, end, musicSeconds });
    }
    if (bestMusic < mode.min) return null;

    const threshold = bestMusic * MIN_WINDOW_MUSIC_RATIO;
    const chosen = candidates.find(c => c.musicSeconds >= threshold) || candidates[0];
    return {
        start: chosen.start,
        end: chosen.end,
        musicSeconds: chosen.musicSeconds,
        reason: `the earliest window carrying essentially as much music as the best one (${chosen.musicSeconds}s of music), capped at the ${mode.max}s ${opts.mode || 'cover'} maximum`,
    };
}

// Does the plan fit in the balance? Checked BEFORE anything is
// submitted, because the credits are gone the moment it is.
function checkCredits(count, balance, per = CREDITS_PER_GENERATION) {
    const cost = count * per;
    return { ok: cost <= balance, cost, balance, shortBy: cost > balance ? cost - balance : 0 };
}

// The body of POST /generations/v3/reference.
//
// The crop fields are the model's window INTO the uploaded file. When
// the file is exactly the window they are left out, because the API
// then listens to the first 90 seconds of its own accord, which is the
// documented default. When the window is longer than 90 seconds they
// are sent — otherwise the model would hear less than the window the
// caller chose.
function buildReferenceRequest(opts) {
    const body = {
        audio_upload_id: opts.audioUploadId,
        reference_mode: opts.mode || 'cover',
        prompt: opts.prompt,
    };
    if (opts.lyrics) body.lyrics = opts.lyrics;
    if (opts.instrumental) body.instrumental = true;
    if (opts.tags && opts.tags.length) body.tags = opts.tags;
    if (opts.lengthRange) body.length_range = opts.lengthRange;
    if (opts.outputFormat) body.output_format = opts.outputFormat;
    if (opts.outputBitRate) body.output_bit_rate = opts.outputBitRate;
    if (opts.promptStrength != null) body.prompt_strength = opts.promptStrength;
    if (opts.styleScale != null) body.style_scale = opts.styleScale;
    if (opts.balanceStrength != null) body.balance_strength = opts.balanceStrength;
    const seconds = Number(opts.windowSeconds) || 0;
    if (seconds > 90) {
        body.reference_crop_start = 0;
        body.reference_crop_end = seconds;
    }
    return body;
}

// A filename-safe stem for a prompt.
function slugify(text, max = 48) {
    const s = String(text || '').toLowerCase().replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return (s || 'prompt').slice(0, max).replace(/-+$/, '');
}

// The extension of an audio URL.
//
// From the URL that came BACK, not from the format that was asked
// for: the API answers with what it answers with, and a file named
// `.mp3` that is really an ogg container is a lie the player has to
// discover.
function extOf(url, fallback) {
    const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
    return (m && m[1].toLowerCase()) || fallback || 'mp3';
}

// The name of a generated track: source stem, window, slug of the
// prompt. Two windows of the same file must not collide, so the
// window is in the name.
function trackName(srcName, window, prompt, index) {
    const stem = String(srcName || 'audio').split('/').pop().replace(/\.[^.]+$/, '');
    const safe = stem.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const span = `${Math.round(window.start)}-${Math.round(window.end)}`;
    const number = String(index + 1).padStart(2, '0');
    return `${number}-${safe}-${span}-${slugify(prompt, 28)}`;
}

// The whole ladder: a recording in, a song on disk out.
//
//   measure → choose the window → cut → upload → reference →
//   wait → download
//
// The window is the decision that makes a long recording usable: the
// model will not hear more than 284.7 seconds, so a piece of it is
// chosen by where the music is — and the HEAD wins, because the head
// is where a solo recording states its tune.
//
// The IO that touches the disk (the level measurement, the cut) and
// the upload itself are injectable, so this whole function can be
// tested with no account, no network and no ffmpeg.
//
// @param {object} client a Treblo client (lib/treblo.js)
// @param {string} file the recording
// @param {object} opts
// @returns {Promise<object>}
async function songFromAudio(client, file, opts = {}) {
    const mode = opts.mode || 'cover';
    const limits = REFERENCE_MODES[mode];
    if (!limits) throw new Error(`unknown reference mode: ${mode}`);

    const measure = opts.measure || ((f) => ({
        seconds: probeSeconds(f),
        levels: levelsPerSecond(f),
    }));
    const cut = opts.cut || ((src, start, end, dest) => {
        // Re-encoded, never stream-copied: a copy that starts
        // mid-frame clicks.
        require('node:child_process').execFileSync('ffmpeg',
            ['-v', 'error', '-y', '-ss', String(start), '-to', String(end),
                '-i', src, '-c:a', 'libmp3lame', '-b:a', '192k', dest]);
        return dest;
    });

    const { seconds, levels } = measure(file);
    if (seconds == null) throw new Error(`cannot read the duration of ${file}`);
    if (!levels || !levels.length) throw new Error(`cannot measure the levels of ${file}`);

    const window = pickWindow(levels, {
        mode,
        cropStart: opts.cropStart,
        cropEnd: opts.cropEnd,
    });
    if (!window) {
        throw new Error(`${file}: no window of music long enough for a ${mode} `
            + `(${limits.min}s - ${limits.max}s). Try an explicit crop.`);
    }
    const windowSeconds = window.end - window.start;
    if (windowSeconds < limits.min) {
        throw new Error(`${file}: the chosen window is shorter than the ${limits.min}s minimum`);
    }

    // The cut comes FIRST, so the uploaded file is exactly the window
    // the model will hear. Uploading the whole take and cropping
    // afterwards would be 32 MB of upload to hear four minutes of it.
    let uploadPath = file;
    if (opts.cutPath) {
        cut(file, window.start, window.end, opts.cutPath);
        uploadPath = opts.cutPath;
    }

    if (typeof opts.upload !== 'function') {
        throw new Error('songFromAudio needs an upload function');
    }
    const upload = await opts.upload(uploadPath);
    // The upload may answer with an id, with { id, error }, or with
    // { error } alone — and an object is TRUTHY, so a failed upload
    // must be recognised by its missing id, not by its own truthiness.
    const audioUploadId = typeof upload === 'string'
        ? upload
        : (upload && upload.id ? upload.id : null);
    if (!audioUploadId) {
        throw new Error(`treblo upload ${uploadPath} → ${(upload && upload.error) || 'no audio_upload_id'}`);
    }

    const body = buildReferenceRequest({
        audioUploadId,
        mode,
        prompt: opts.prompt,
        windowSeconds,
        outputFormat: opts.outputFormat,
        outputBitRate: opts.outputBitRate,
        tags: opts.tags,
        lyrics: opts.lyrics,
        instrumental: opts.instrumental,
    });

    const task = await client.reference(body);
    const taskId = task && task.task_id;
    if (!taskId) throw new Error('treblo did not return a task_id');
    // The id is handed to the caller IMMEDIATELY: it is the only
    // handle on a paid-for song, and everything after this point can
    // still fail.
    if (opts.onTaskId) opts.onTaskId(taskId);

    const { status } = await client.waitFor(taskId, {
        intervalMs: opts.intervalMs,
        timeoutMs: opts.timeoutMs,
        onStatus: opts.onStatus,
    });
    if (status !== 'SUCCESS') throw new Error(`treblo task ${taskId} finished with status ${status}`);

    const gen = await client.generation(taskId);
    const urls = (gen && gen.song_paths) || [];
    if (!urls.length) throw new Error(`treblo task ${taskId} reported SUCCESS but carried no song_paths`);

    const files = [];
    for (let i = 0; i < urls.length; i++) {
        // The audio MUST be downloaded: the song URLs expire, so a
        // generation that is not fetched is not finished. A missing
        // outDir is therefore an error, not a reason to skip the
        // download — skipping it loses the song silently.
        if (!opts.outDir) {
            throw new Error(`songFromAudio needs an outDir — the song URL expires, so it has to be written to disk`);
        }
        const dest = path.join(opts.outDir,
            `${opts.name || 'song'}${urls.length > 1 ? `-${i + 1}` : ''}.${extOf(urls[i], 'mp3')}`);
        files.push(await client.download(urls[i], dest));
    }

    return {
        taskId,
        audioUploadId,
        status,
        window: { start: window.start, end: window.end, seconds: windowSeconds, reason: window.reason },
        request: body,
        files,
    };
}

module.exports = {
    apiKey, parseArgs, uploadOne, uploadAll, checkConnection, usage, API_BASE, REPORT_PATH,
    REFERENCE_MODES, CREDITS_PER_GENERATION, DEFAULT_WINDOW_FLOOR_DB, MIN_WINDOW_MUSIC_RATIO,
    levelsPerSecond, probeSeconds, musicRuns, pickWindow, checkCredits,
    buildReferenceRequest, slugify, trackName, songFromAudio, extOf,
};

if (require.main === module) {
    main(process.argv.slice(2)).then(code => process.exit(code));
}
