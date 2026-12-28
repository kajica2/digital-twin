#!/usr/bin/env node
// lib/treblo.js — a client for the Treblo (formerly Sonauto) music API.
//
// https://treblo.com/developers/docs
//
// The contract this follows, in the API's own words:
//
//   POST /v1/generations/v3        → { task_id }
//   GET  /v1/generations/status/:id → { status }
//   GET  /v1/generations/:id        → { song_paths: [ … ] }
//
// Every v3 generation costs 100 credits. The song URLs EXPIRE, so a
// generation is not finished until the audio has been downloaded — a
// catalogue that only holds a URL is a catalogue of dead links.
//
// The API key is never in this repo. It is read from the environment
// (TREBLO_API_KEY) or from `~/.treblo-api-key` (0600, outside the
// repo, alongside the cookie jar). Nothing here ever prints it.
//
// Usage:
//   node lib/treblo.js --prompt-file <pack.md> --out <dir> [--instrumental]
//   node lib/treblo.js --prompt "<text>" --out <dir> [--dry-run]
//   node lib/treblo.js credits            # credits/balance
//
// The pack format is the repo's own: one top-level bullet per prompt,
// frontmatter / blockquotes / code fences ignored.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const API_BASE = 'https://api.treblo.com/v1';
const KEY_FILE = '.treblo-api-key';
const CREDITS_PER_GENERATION = 100;

// ---------------------------------------------------------------------
// credentials
// ---------------------------------------------------------------------

// The API key, from the environment or from `~/.treblo-api-key`.
// Throws a NO_KEY error with the fix when neither is usable — a
// missing key is a setup problem, not a network one, and the message
// should say so.
function apiKey(opts = {}) {
    const env = opts.env || process.env;
    const home = opts.home || os.homedir();
    const fromEnv = (env.TREBLO_API_KEY || '').trim();
    if (fromEnv) return fromEnv;

    const file = path.join(home, KEY_FILE);
    let raw = '';
    try {
        raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
        throw noKeyError(`no key at ${file}`);
    }
    // A stray literal backslash-n (a heredoc that ate its escape) is
    // how a key file usually breaks — strip it rather than sending a
    // key the server will reject as invalid.
    const key = raw.replace(/\\n/g, '').trim();
    if (!key) throw noKeyError(`${file} is empty`);
    return key;
}

function noKeyError(detail) {
    const e = new Error(`NO_KEY: ${detail}. Put the key in the TREBLO_API_KEY environment variable or in ~/${KEY_FILE}.`);
    e.code = 'NO_KEY';
    return e;
}

// ---------------------------------------------------------------------
// the pack reader
// ---------------------------------------------------------------------

// One prompt per top-level bullet. Frontmatter, blockquotes and code
// fences are skipped — the same convention the Midjourney packs use.
function readPrompts(md) {
    const out = [];
    const lines = String(md || '').split(/\r?\n/);
    let inFence = false;
    let inFrontmatter = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (i === 0 && line.trim() === '---') { inFrontmatter = true; continue; }
        if (inFrontmatter) { if (line.trim() === '---') inFrontmatter = false; continue; }
        if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
        if (inFence) continue;
        if (/^\s*>/.test(line)) continue;
        const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
        if (m) out.push(m[1].trim());
    }
    return out;
}

// The strengths, resolved against the documented invariant: exactly one
// of prompt_strength and style_scale must be greater than 1.0. The web
// app's create page exposes prompt strength 2.57 and no style scale, so
// the pair that reproduces it is (2.57, 1.0) — a client that sends only
// prompt_strength and leaves style_scale at its 2.3 default is rejected.
const DEFAULT_STYLE_SCALE = 2.3;

function resolveStrengths(input = {}) {
    const hasPs = input.promptStrength !== undefined && input.promptStrength !== null;
    const hasSs = input.styleScale !== undefined && input.styleScale !== null;
    let promptStrength = hasPs ? Number(input.promptStrength) : 1.0;
    let styleScale = hasSs ? Number(input.styleScale) : DEFAULT_STYLE_SCALE;
    const notes = [];

    if (!Number.isFinite(promptStrength)) throw new Error(`prompt_strength must be a number, got ${input.promptStrength}`);
    if (!Number.isFinite(styleScale)) throw new Error(`style_scale must be a number, got ${input.styleScale}`);
    if (promptStrength < 1.0 || promptStrength > 4.0) {
        throw new Error(`prompt_strength must be 1.0 - 4.0, got ${promptStrength}`);
    }
    if (styleScale < 1.0 || styleScale > 12.0) {
        throw new Error(`style_scale must be 1.0 - 12.0, got ${styleScale}`);
    }

    // Both raised: the request is invalid, and prompt strength is the one
    // the caller asked for explicitly, so style scale drops to 1.0.
    if (promptStrength > 1.0 && styleScale > 1.0) {
        if (hasSs) notes.push(`prompt_strength ${promptStrength} and style_scale ${styleScale} cannot both be > 1.0 — style_scale set to 1.0`);
        else notes.push(`prompt_strength ${promptStrength} needs style_scale 1.0 (its default 2.3 would make the request invalid)`);
        styleScale = 1.0;
    }
    if (promptStrength === 1.0 && styleScale === 1.0) {
        notes.push('both strengths are 1.0 — the model is unconstrained');
    }

    return { promptStrength, styleScale, notes };
}

const OUTPUT_FORMATS = ['mp3', 'flac', 'wav', 'ogg', 'm4a'];
const LOSSY_BITRATES = [128, 192, 256, 320];

function validateOutput({ format, bitRate } = {}) {
    if (format !== undefined && format !== null && !OUTPUT_FORMATS.includes(String(format))) {
        throw new Error(`output_format must be one of ${OUTPUT_FORMATS.join(', ')}, got ${format}`);
    }
    if (bitRate !== undefined && bitRate !== null) {
        if (!LOSSY_BITRATES.includes(Number(bitRate))) {
            throw new Error(`output_bit_rate must be one of ${LOSSY_BITRATES.join(', ')}, got ${bitRate}`);
        }
        if (format && !['mp3', 'm4a'].includes(String(format))) {
            throw new Error(`output_bit_rate is only valid for mp3 and m4a, not ${format}`);
        }
    }
    return { format: format === undefined || format === null ? null : String(format), bitRate: bitRate == null ? null : Number(bitRate) };
}

// [min, max] seconds, both multiples of 30, min 0-270, max 30-300. A v3
// generation is capped at 285 s regardless.
function validateLengthRange(range) {
    if (range === undefined || range === null) return null;
    const pair = String(range).split(/[,:-]/).map((v) => Number(v.trim()));
    if (pair.length !== 2 || pair.some((n) => !Number.isFinite(n))) {
        throw new Error(`length_range must be "min,max" in seconds, got "${range}"`);
    }
    const [min, max] = pair;
    if (min % 30 !== 0 || max % 30 !== 0) throw new Error('length_range values must be multiples of 30');
    if (min < 0 || min > 270) throw new Error(`length_range min must be 0 - 270, got ${min}`);
    if (max < 30 || max > 300) throw new Error(`length_range max must be 30 - 300, got ${max}`);
    if (min >= max) throw new Error(`length_range min must be below max, got ${min},${max}`);
    return [min, max];
}

// A SUCCESS generation is not proof of a song: one real run came back
// 32 seconds long (the API reported SUCCESS, the audio was a fragment),
// and a catalogue that only records the task id would ship it. Every
// download is probed, the duration goes into the catalogue, and an
// implausibly short track is named instead of silently kept.
const MIN_PLAUSIBLE_SECONDS = 60;

// Audio already sitting in an --out directory.
//
// A generation is 100 credits and lands as `NN-<slug>.<ext>`, where the
// slug comes from the prompt. So a second run into the same directory
// does not overwrite the first: two prompts that share an index but not
// a slug leave TWO files called `02-…`, and whichever run finishes last
// rewrites catalog.json — the earlier track is orphaned and its task id
// is lost. That is how a real run lost 100 credits on 2026-10-25. The
// guard is checked before the submission, because a guard that fires
// after the credits are spent is a receipt, not a guard.
const AUDIO_EXT = /\.(mp3|ogg|flac|wav|m4a)$/i;

function existingTracks(dir, readdirSyncImpl) {
    const read = readdirSyncImpl || require('node:fs').readdirSync;
    let names;
    try {
        names = read(dir);
    } catch {
        return [];
    }
    return names.filter((n) => /^\d{2}-/.test(n) && AUDIO_EXT.test(n)).sort();
}

// The refusal itself, pure: given a target directory and --force, decide
// whether this run may write there, and say why not.
function preflightOutDir(dir, force, readdirSyncImpl) {
    const already = existingTracks(dir, readdirSyncImpl);
    if (!already.length || force) return { ok: true, already };
    const shown = already.slice(0, 5).map((n) => `  ${n}`).join('\n');
    const more = already.length > 5 ? `\n  … and ${already.length - 5} more` : '';
    return {
        ok: false,
        already,
        message: `${dir} already holds ${already.length} track(s):\n${shown}${more}\n\n`
            + 'a second run into the same --out would leave two files sharing an index\n'
            + 'and rewrite catalog.json, orphaning the earlier track. Nothing was spent.\n'
            + 'use a new --out, or --force to write here anyway.\n',
    };
}

function probeDuration(file, spawnSyncImpl) {
    const spawn = spawnSyncImpl || require('node:child_process').spawnSync;
    const res = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    if (!res || res.status !== 0) return null;
    const seconds = Number(String(res.stdout || '').trim());
    return Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : null;
}

// A filename-safe slug for a prompt.
function slugify(text, max = 48) {
    const s = String(text || '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return (s || 'prompt').slice(0, max).replace(/-+$/, '');
}

// ---------------------------------------------------------------------
// the client
// ---------------------------------------------------------------------

// The states that mean "the task is over".
//
// The vocabulary is a PIPELINE, not a pair: a live run showed
// RECEIVED → PROMPT → GENERATING → SAVING → SUCCESS. Treating every
// unknown state as terminal (the first fix) killed five live
// generations the moment they reported "PROMPT". Treating only
// SUCCESS/FAILURE as terminal (the original) hung on a body that
// carried no status at all. So: a KNOWN terminal state ends the poll,
// and everything else keeps going — with the timeout as the backstop.
const TERMINAL = new Set(['SUCCESS', 'FAILURE', 'FAILED', 'ERROR', 'CANCELLED', 'CANCELED',
    'EXPIRED', 'REJECTED', 'REFUSED']);

// The states known to mean "still working". Kept for reporting and for
// the tests; the DECISION is made by TERMINAL, not by this list.
const IN_PROGRESS = new Set(['RECEIVED', 'PROMPT', 'PENDING', 'QUEUED', 'GENERATING', 'SAVING',
    'PROCESSING', 'IN_PROGRESS', 'RUNNING', 'RETRYING']);

// How many consecutive UNREADABLE answers end the poll. A body that
// cannot be parsed once may be a glitch; one that never parses will
// never parse, and the poll must not wait for it forever.
const UNREADABLE_LIMIT = 3;

// A status arrives as a bare JSON string ("GENERATING") or as an object
// ({ status: "GENERATING" }) depending on the endpoint and the version.
// Both are normalized to a string, and an unreadable answer is reported
// rather than silently becoming "undefined".
function normalizeStatus(res) {
    if (typeof res === 'string') return res.trim();
    if (res && typeof res === 'object') {
        if (typeof res.status === 'string') return res.status.trim();
        if (typeof res.state === 'string') return res.state.trim();
    }
    return 'UNKNOWN';
}

class Treblo {
    constructor(opts = {}) {
        this.base = (opts.base || API_BASE).replace(/\/+$/, '');
        this.fetch = opts.fetch || ((...a) => globalThis.fetch(...a));
        this._key = opts.apiKey || null;
    }

    key() {
        if (!this._key) this._key = apiKey();
        return this._key;
    }

    async request(method, url, body) {
        const headers = {
            'Authorization': `Bearer ${this.key()}`,
            'Accept': 'application/json',
        };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await this.fetch(url.startsWith('http') ? url : `${this.base}${url}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
        if (!res.ok) {
            let detail = json && json.detail ? String(json.detail) : text.slice(0, 200);
            let code = null;
            if (res.status === 402) {
                code = 'OUT_OF_CREDITS';
                detail = `${detail} — the account has no credits; activate the free trial at https://treblo.com/developers/account`;
            }
            // The MESSAGE carries the fix, not only the detail: the CLI
            // prints the message, so a hint that lives in `detail` is a
            // hint nobody reads.
            const err = new Error(`treblo ${method} ${url} → HTTP ${res.status}: ${detail}`);
            err.status = res.status;
            err.detail = detail;
            if (code) err.code = code;
            throw err;
        }
        return json;
    }

    // POST /generations/v3 → { task_id }
    //
    // The recommended call is prompt-only: the model infers tags,
    // lyrics and the strength settings. `instrumental: true` and NO
    // lyrics is the documented way to ask for an instrumental.
    generate(opts = {}) {
        const payload = { prompt: opts.prompt };
        if (opts.instrumental) payload.instrumental = true;
        if (opts.lyrics) payload.lyrics = opts.lyrics;
        if (opts.tags && opts.tags.length) payload.tags = opts.tags;
        if (opts.negativeTags && opts.negativeTags.length) payload.negative_tags = opts.negativeTags;
        if (opts.lengthRange) payload.length_range = opts.lengthRange;
        if (opts.outputFormat) payload.output_format = opts.outputFormat;
        if (opts.outputBitRate) payload.output_bit_rate = opts.outputBitRate;
        if (opts.styleScale !== undefined) payload.style_scale = opts.styleScale;
        if (opts.promptStrength !== undefined) payload.prompt_strength = opts.promptStrength;
        if (opts.webhookUrl) payload.webhook_url = opts.webhookUrl;
        // An instrumental must not carry lyrics.
        if (payload.instrumental) delete payload.lyrics;
        return this.request('POST', '/generations/v3', payload);
    }

    // POST /generations/v3/reference → { task_id }
    //
    // The request that turns YOUR audio into a song: an
    // `audio_upload_id` (from POST /uploads), a `reference_mode`
    // (cover = keep the melody, style = keep the timbre, voice = keep
    // the singer's voice), and a prompt saying what the new song
    // should be. The crop fields are the model's window INTO the
    // uploaded file; leave them out and it listens to the first 90
    // seconds, which is the documented default.
    //
    // The body is PREPARED by the caller — buildReferenceRequest() in
    // lib/treblo-upload.js owns the field list, so there is one place
    // that decides what a request looks like.
    reference(body = {}) {
        return this.request('POST', '/generations/v3/reference', body);
    }

    // GET /generations/status/:id → the task's status.
    //
    // The endpoint answers with a BARE JSON STRING ("GENERATING"), not
    // an object — so `body.status` is undefined and a client that reads
    // the object shape polls forever. The status is therefore normalized
    // here, once, and the rest of the client only ever sees a string.
    status(taskId) {
        return this.request('GET', `/generations/status/${encodeURIComponent(taskId)}`)
            .then((res) => normalizeStatus(res));
    }

    // GET /credits/balance → { num_credits, num_credits_payg }
    credits() {
        return this.request('GET', '/credits/balance');
    }

    // GET /generations/:id → { song_paths: [ … ] }
    generation(taskId) {
        return this.request('GET', `/generations/${encodeURIComponent(taskId)}`);
    }

    // Poll until the task reports SUCCESS or FAILURE.
    async waitFor(taskId, opts = {}) {
        const intervalMs = opts.intervalMs || 5000;
        const timeoutMs = opts.timeoutMs || 15 * 60 * 1000;
        const onStatus = opts.onStatus || (() => {});
        const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        const started = Date.now();
        let last = null;
        let unreadable = 0;
        for (;;) {
            const st = await this.status(taskId);
            last = st;
            onStatus(st, st);
            const up = String(st).toUpperCase();
            if (TERMINAL.has(up)) return { status: st, raw: st };
            if (up === 'UNKNOWN') {
                // A body that never parses will never parse.
                unreadable++;
                if (unreadable >= UNREADABLE_LIMIT) {
                    const e = new Error(`treblo task ${taskId} reported an unreadable status ${unreadable} times in a row (last: ${last})`);
                    e.code = 'UNREADABLE_STATUS';
                    throw e;
                }
            } else {
                unreadable = 0;
            }
            if (Date.now() - started > timeoutMs) {
                const e = new Error(`treblo task ${taskId} timed out after ${Math.round((Date.now() - started) / 1000)}s (last status: ${last})`);
                e.code = 'TIMEOUT';
                throw e;
            }
            await sleep(intervalMs);
        }
    }

    // Download a song URL to disk. The URLs expire, so this is not
    // optional in a pipeline.
    async download(url, dest) {
        const res = await this.fetch(url);
        if (!res.ok) throw new Error(`treblo download ${url} → HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
        return { path: dest, bytes: buf.length };
    }
}

// ---------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------

// One prompt → one song, downloaded. Returns the catalogue entry.
// The extension comes from the URL that came BACK, not from the
// requested format.
//
// The API returns what it returns: a run requested as mp3 can answer
// with an .ogg URL, and a file named `.mp3` that is really an ogg
// container is a lie the player has to discover. (The same class as
// the MJ grid files that were named `.png` while the CDN served WebP.)
function extOf(url, fallback) {
    const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
    return (m && m[1].toLowerCase()) || fallback || 'mp3';
}

async function generateOne(client, prompt, opts = {}) {
    const index = opts.index || 0;
    const outDir = opts.outDir;
    const instrumental = opts.instrumental !== false;
    const format = opts.format || 'mp3';

    const task = await client.generate({
        prompt,
        instrumental,
        promptStrength: opts.promptStrength,
        styleScale: opts.styleScale,
        lengthRange: opts.lengthRange,
        outputFormat: opts.outputFormat,
        outputBitRate: opts.outputBitRate,
        negativeTags: opts.negativeTags,
    });
    const taskId = task && task.task_id;
    if (!taskId) throw new Error('treblo did not return a task_id');

    const { status } = await client.waitFor(taskId, {
        intervalMs: opts.intervalMs,
        timeoutMs: opts.timeoutMs,
        onStatus: (st) => opts.onStatus && opts.onStatus(st),
    });
    if (status !== 'SUCCESS') {
        const e = new Error(`treblo task ${taskId} finished with status ${status}`);
        e.code = 'GENERATION_FAILED';
        throw e;
    }

    const gen = await client.generation(taskId);
    const urls = (gen && gen.song_paths) || [];
    if (!urls.length) throw new Error(`treblo task ${taskId} reported SUCCESS but carried no song_paths`);

    const entry = {
        index,
        prompt,
        taskId,
        instrumental,
        format,
        songPaths: urls,
        status,
    };

    if (outDir && opts.download !== false) {
        const base = `${String(index + 1).padStart(2, '0')}-${slugify(prompt)}`;
        const dest = path.join(outDir, `${base}.${extOf(urls[0], format)}`);
        const saved = await client.download(urls[0], dest);
        entry.file = saved.path;
        entry.bytes = saved.bytes;
        entry.format = extOf(urls[0], format);
        entry.durationSec = probeDuration(saved.path, opts.spawnSync);
        if (entry.durationSec !== null && entry.durationSec < MIN_PLAUSIBLE_SECONDS) {
            entry.shortTrack = true;
            process.stderr.write(`    ! ${path.basename(saved.path)} is only ${entry.durationSec}s`
                + ` — the API said SUCCESS, but that is a fragment, not a song\n`);
        }
    }
    return entry;
}

// Adopt a task that is ALREADY RUNNING.
//
// A run that dies (or a client that gives up on a live task) leaves
// generations in flight that the account has already paid for. The
// task id is enough to finish them: no new submission, no new credits.
// The prompt is read back from the generation record, so the file is
// named after what was actually asked for.
async function adoptOne(client, taskId, opts = {}) {
    const outDir = opts.outDir;
    const format = opts.format || 'mp3';
    const index = opts.index || 0;

    const gen = await client.generation(taskId);
    const prompt = (gen && gen.prompt) || `task-${taskId.slice(0, 8)}`;

    const { status } = await client.waitFor(taskId, {
        intervalMs: opts.intervalMs,
        timeoutMs: opts.timeoutMs,
        onStatus: (st) => opts.onStatus && opts.onStatus(st),
    });
    if (status !== 'SUCCESS') {
        const e = new Error(`treblo task ${taskId} finished with status ${status}`);
        e.code = 'GENERATION_FAILED';
        throw e;
    }

    const final = await client.generation(taskId);
    const urls = (final && final.song_paths) || [];
    if (!urls.length) throw new Error(`treblo task ${taskId} reported SUCCESS but carried no song_paths`);

    const entry = { index, prompt, taskId, instrumental: true, format, songPaths: urls, status, adopted: true };
    if (outDir && opts.download !== false) {
        const base = `${String(index + 1).padStart(2, '0')}-${slugify(prompt)}`;
        const dest = path.join(outDir, `${base}.${extOf(urls[0], format)}`);
        const saved = await client.download(urls[0], dest);
        entry.file = saved.path;
        entry.bytes = saved.bytes;
        entry.format = extOf(urls[0], format);
        entry.durationSec = probeDuration(saved.path, opts.spawnSync);
        if (entry.durationSec !== null && entry.durationSec < MIN_PLAUSIBLE_SECONDS) {
            entry.shortTrack = true;
            process.stderr.write(`    ! ${path.basename(saved.path)} is only ${entry.durationSec}s`
                + ` — the API said SUCCESS, but that is a fragment, not a song\n`);
        }
    }
    return entry;
}

// ---------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------

function parseArgs(argv) {
    const out = { limit: 0, instrumental: true, format: 'mp3', download: true, adopt: [], credits: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const val = () => argv[++i];
        if (a === '--prompt-file') out.promptFile = val();
        else if (a === '--prompt') out.prompt = val();
        else if (a === '--out') out.outDir = val();
        else if (a === '--limit') out.limit = parseInt(val(), 10) || 0;
        else if (a === '--instrumental') out.instrumental = true;
        else if (a === '--prompt-strength') out.promptStrength = parseFloat(val());
        else if (a === '--style-scale') out.styleScale = parseFloat(val());
        else if (a === '--length-range') out.lengthRange = val();
        else if (a === '--output-format') out.outputFormat = val();
        else if (a === '--output-bit-rate') out.outputBitRate = parseInt(val(), 10);
        else if (a === '--negative-tags') out.negativeTags = String(val()).split(',').map((t) => t.trim()).filter(Boolean);
        else if (a === '--vocal') out.instrumental = false;
        else if (a === '--format') out.format = val();
        else if (a === '--dry-run') out.dryRun = true;
        else if (a === '--force') out.force = true;
        else if (a === '--no-download') out.download = false;
        else if (a === '--adopt') out.adopt.push(val());
        else if (a === '--credits') out.credits = true;
        else if (a === '--json') out.json = true;
        else if (a === '--help' || a === '-h') out.help = true;
    }
    return out;
}

const USAGE = `treblo — generate songs with the Treblo (Melodia v3) API

  node lib/treblo.js --prompt-file <pack.md> --out <dir> [--instrumental]
  node lib/treblo.js --prompt "<text>" --out <dir> [--dry-run]
  node lib/treblo.js credits           # credits/balance

  --prompt-file <file>   a pack: one top-level bullet per prompt
  --prompt "<text>"      a single prompt
  --out <dir>            where the audio + catalog.json are written
  --instrumental         instrumental (the default)
  --prompt-strength <n>  prompt_strength, 1.0 - 4.0 (the app's v3 default is 2.57)
  --style-scale <n>      style_scale, 1.0 - 12.0; exactly one of the two may be > 1.0
  --length-range a,b     target length hint in seconds (multiples of 30, a<b)
  --output-format <fmt>  mp3 | flac | wav | ogg | m4a (default: the API's ogg)
  --output-bit-rate <n>  128 | 192 | 256 | 320 (mp3 and m4a only)
  --negative-tags a,b    style tags the model should avoid
  --vocal                allow lyrics (the model writes them)
  --format <fmt>         mp3 (default) | ogg | flac | wav | m4a
  --limit <n>            only the first n prompts
  --adopt <taskId>      finish a generation that is ALREADY running
                        (repeatable; no new submission, no new credits)
  --no-download          do not fetch the audio (the URLs expire)
  --force                write into a --out that already holds tracks
  --dry-run              show the plan, spend nothing
  --json                 machine-readable output

The key comes from $TREBLO_API_KEY or ~/${KEY_FILE}. Never in the repo.`;

async function main(argv = process.argv.slice(2)) {
    const args = parseArgs(argv);
    if (args.help) { process.stdout.write(USAGE + '\n'); return 0; }

    if (args.credits) {
        const bal = await new Treblo().credits();
        if (args.json) process.stdout.write(JSON.stringify(bal, null, 2) + '\n');
        else process.stdout.write(`credits: ${bal && bal.num_credits} subscription · ${bal && bal.num_credits_payg} pay-as-you-go\n`);
        return 0;
    }

    // The app's create page exposes prompt strength and no style scale,
    // so the pair that reproduces it is resolved here once, before any
    // submission: exactly one of the two may be above 1.0.
    let strengths = null;
    try {
        strengths = resolveStrengths({ promptStrength: args.promptStrength, styleScale: args.styleScale });
        args.lengthRange = validateLengthRange(args.lengthRange);
        const out = validateOutput({ format: args.outputFormat, bitRate: args.outputBitRate });
        args.outputFormat = out.format;
        args.outputBitRate = out.bitRate;
        // One format knob: --output-format decides the API format AND the
        // local extension, so a file never claims a container it is not.
        if (out.format) args.format = out.format;
    } catch (e) {
        process.stderr.write(`treblo: ${e.message}\n`);
        return 2;
    }
    for (const note of strengths.notes) process.stderr.write(`treblo: ${note}\n`);

    let prompts = [];
    if (args.promptFile) {
        const abs = path.resolve(args.promptFile);
        if (!fs.existsSync(abs)) {
            process.stderr.write(`treblo: no such pack: ${abs}\n`);
            return 2;
        }
        prompts = readPrompts(fs.readFileSync(abs, 'utf8'));
    }
    if (args.prompt) prompts.push(args.prompt);
    // ADOPT needs no prompt: the task id is the whole instruction.
    if (!prompts.length && !args.adopt.length) {
        process.stderr.write('treblo: nothing to generate — pass --prompt-file, --prompt or --adopt <taskId>\n');
        return 2;
    }
    if (args.limit > 0) prompts = prompts.slice(0, args.limit);

    if (args.dryRun && prompts.length) {
        const plan = prompts.map((p, i) => ({
            index: i + 1,
            prompt: p,
            instrumental: args.instrumental,
            format: args.outputFormat || args.format,
            promptStrength: strengths.promptStrength,
            styleScale: strengths.styleScale,
            lengthRange: args.lengthRange,
            negativeTags: args.negativeTags || null,
        }));
        if (args.json) { process.stdout.write(JSON.stringify(plan, null, 2) + '\n'); return 0; }
        for (const p of plan) process.stdout.write(`${p.index}. ${p.prompt.slice(0, 90)}…\n`);
        process.stdout.write(`\n${plan.length} prompt(s) — ${plan.length * CREDITS_PER_GENERATION} credits (dry run, nothing spent)\n`);
        return 0;
    }

    const outDir = path.resolve(args.outDir || path.join(process.cwd(), 'data', 'treblo', 'out'));
    fs.mkdirSync(outDir, { recursive: true });

    // Refuse BEFORE spending credits. See preflightOutDir().
    const pre = preflightOutDir(outDir, args.force);
    if (!pre.ok) {
        process.stderr.write(pre.message);
        return 2;
    }

    const client = new Treblo();
    const entries = [];

    // ADOPT: finish generations that are ALREADY running. No new
    // submission, no new credits — the account has already paid for
    // these, and a task id is enough to finish them.
    if (args.adopt.length) {
        for (let i = 0; i < args.adopt.length; i++) {
            const taskId = args.adopt[i];
            process.stdout.write(`[${i + 1}/${args.adopt.length}] adopting ${taskId}\n`);
            try {
                const entry = await adoptOne(client, taskId, {
                    index: i,
                    outDir,
                    format: args.format,
                    download: args.download,
                    onStatus: (st) => process.stdout.write(`    status: ${st}\n`),
                });
                entries.push(entry);
                process.stdout.write(`    ✓ ${entry.taskId}${entry.file ? ` → ${path.basename(entry.file)} (${entry.bytes} bytes)` : ''}\n`);
            } catch (e) {
                process.stderr.write(`    ✗ ${e.message}\n`);
                entries.push({ index: i + 1, taskId, error: e.message });
            }
        }
        const adopted = {
            generatedAt: new Date().toISOString(),
            source: 'adopted',
            count: entries.length,
            items: entries,
        };
        fs.writeFileSync(path.join(outDir, 'catalog.json'), JSON.stringify(adopted, null, 2));
        if (args.json) process.stdout.write(JSON.stringify(adopted, null, 2) + '\n');
        else process.stdout.write(`\n${entries.filter((e) => !e.error).length}/${entries.length} adopted → ${outDir}\n`);
        return entries.some((e) => e.error) ? 1 : 0;
    }
    for (let i = 0; i < prompts.length; i++) {
        const prompt = prompts[i];
        process.stdout.write(`[${i + 1}/${prompts.length}] ${prompt.slice(0, 72)}…\n`);
        try {
            const entry = await generateOne(client, prompt, {
                index: i,
                outDir,
                instrumental: args.instrumental,
                format: args.format,
                promptStrength: strengths.promptStrength,
                styleScale: strengths.styleScale,
                lengthRange: args.lengthRange || undefined,
                outputFormat: args.outputFormat || undefined,
                outputBitRate: args.outputBitRate || undefined,
                negativeTags: args.negativeTags || undefined,
                download: args.download,
                onStatus: (st) => process.stdout.write(`    status: ${st}\n`),
            });
            entries.push(entry);
            process.stdout.write(`    ✓ ${entry.taskId}${entry.file ? ` → ${path.basename(entry.file)} (${entry.bytes} bytes)` : ''}\n`);
        } catch (e) {
            process.stderr.write(`    ✗ ${e.message}\n`);
            if (e.code === 'OUT_OF_CREDITS') {
                process.stderr.write('    the account has no credits — a v3 generation costs 100.\n');
                return 3;
            }
            entries.push({ index: i + 1, prompt, error: e.message });
        }
    }

    const catalog = {
        generatedAt: new Date().toISOString(),
        source: args.promptFile ? path.basename(args.promptFile) : 'inline',
        instrumental: args.instrumental,
        format: args.format,
        count: entries.length,
        items: entries,
    };
    fs.writeFileSync(path.join(outDir, 'catalog.json'), JSON.stringify(catalog, null, 2));
    if (args.json) process.stdout.write(JSON.stringify(catalog, null, 2) + '\n');
    else process.stdout.write(`\n${entries.filter((e) => !e.error).length}/${entries.length} generated → ${outDir}\n`);
    return entries.some((e) => e.error) ? 1 : 0;
}

module.exports = {
    Treblo, apiKey, readPrompts, slugify, generateOne, adoptOne, parseArgs, extOf,
    resolveStrengths, validateLengthRange, validateOutput, OUTPUT_FORMATS, LOSSY_BITRATES,
    probeDuration, existingTracks, preflightOutDir, MIN_PLAUSIBLE_SECONDS,
    normalizeStatus, IN_PROGRESS, TERMINAL,
    API_BASE, CREDITS_PER_GENERATION,
};

if (require.main === module) {
    main().then((code) => process.exit(code)).catch((e) => {
        process.stderr.write(`treblo: ${e.message}\n`);
        process.exit(1);
    });
}
