#!/usr/bin/env node
'use strict';
// lib/treblo-upload.test.js
//
// The upload tool's contract, with no network and no key.
//
// The upload itself is exercised for real against the live API in the
// sprint run; these tests pin the parts that decide what happens when a
// file is missing, a flag is wrong, or the server says no.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const submitter = require('./treblo-upload.js');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail) {
    if (cond) {
        passed++;
    } else {
        failed++;
        failures.push(`${name}${detail ? ': ' + detail : ''}`);
    }
}

(async () => {
    // ---- the key ---------------------------------------------------------

    // ---- the arguments ---------------------------------------------------

    const parsed = submitter.parseArgs(['a.mp3', '--json', 'b.mp3']);
    check('files and flags are told apart', parsed.files.length === 2 && parsed.flags.json === true);

    const bad = submitter.parseArgs(['--wat']);
    check('an unknown flag is refused, not ignored', Boolean(bad.error), bad.error);

    const noValue = submitter.parseArgs(['--out']);
    check('a flag with no value is an error', Boolean(noValue.error), noValue.error);

    check('the report path has a default', submitter.parseArgs([]).flags.out.endsWith(path.join('data', 'treblo', 'uploads.json')));

    // ---- the request -----------------------------------------------------

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-upload-'));
    const file = path.join(tmp, 'a.mp3');
    fs.writeFileSync(file, Buffer.from([1, 2, 3]));
    let seen = null;
    const okFetch = async (url, opts) => {
        seen = { url, opts };
        return { ok: true, status: 200, text: async () => JSON.stringify({ audio_upload_id: 'abc' }) };
    };
    const result = await submitter.uploadOne(file, 'sk-test', { fetchImpl: okFetch });
    check('the upload posts multipart to /uploads', seen.url.endsWith('/uploads'), seen.url);
    check('the upload carries the bearer key', seen.opts.headers.Authorization === 'Bearer sk-test');
    check('the upload sends a multipart body', seen.opts.body instanceof FormData);
    check('the upload sends the file field', Boolean(seen.opts.body.get('file')));
    check('the upload reads the audio_upload_id', result.id === 'abc', result.id);
    fs.rmSync(tmp, { recursive: true, force: true });

    const missing = await submitter.uploadOne('/nope/missing.mp3', 'sk-test', {
        fetchImpl: async () => { throw new Error('must not be called'); },
    });
    check('a missing file is reported, not uploaded', missing.id === null && /no such file/.test(missing.error));

    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-upload-'));
    const file2 = path.join(tmp2, 'b.mp3');
    fs.writeFileSync(file2, Buffer.from([1]));
    const serverError = await submitter.uploadOne(file2, 'sk-test', {
        fetchImpl: async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ detail: 'bad file' }) }),
    });
    check('a server error is reported with its detail', /HTTP 422: bad file/.test(serverError.error), serverError.error);

    const noId = await submitter.uploadOne(file2, 'sk-test', {
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    });
    check('a response with no id is a failure', noId.id === null && /no audio_upload_id/.test(noId.error));
    fs.rmSync(tmp2, { recursive: true, force: true });

    // ---- the batch -------------------------------------------------------

    const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-upload-'));
    const good = path.join(tmp3, 'good.mp3');
    fs.writeFileSync(good, Buffer.from([1]));
    const results = await submitter.uploadAll([good, '/nope/missing.mp3'], 'sk-test', {
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ audio_upload_id: 'x' }) }),
    });
    check('a batch continues past one failure', results.length === 2 && results[0].id === 'x' && Boolean(results[1].error));
    fs.rmSync(tmp3, { recursive: true, force: true });

    // ---- the connection check -------------------------------------------

    const state = await submitter.checkConnection({
        apiKey: 'sk-test',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ num_credits: 200 }) }),
        cookieFile: '/nope/no-jar',
    });
    check('the check reads the credits from the API', state.api.ok && state.api.credits === 200, JSON.stringify(state.api));
    check('a missing cookie jar is reported, not thrown', state.session.ok === false, JSON.stringify(state.session));

    const noKey = await submitter.checkConnection({
        apiKey: null,
        fetchImpl: async () => { throw new Error('must not be called'); },
        cookieFile: '/nope/no-jar',
    });
    check('no key is reported without a call', noKey.api.ok === false, JSON.stringify(noKey.api));

    // ---- the window -----------------------------------------------------
    //
    // The window is the decision that makes a long recording usable:
    // a piece of it, cut where the music is. These are pure functions,
    // so they are checked against levels measured from a real file.

    // 40 seconds of music, then a long silence, then music again.
    const levels = [
        ...Array(40).fill(-20),      // 0..39   music
        ...Array(60).fill(-60),      // 40..99  silence
        ...Array(40).fill(-20),      // 100..139 music
    ];
    const runs = submitter.musicRuns(levels);
    check('the runs of music are found', runs.runs.length === 2, JSON.stringify(runs.runs));
    check('the gaps between them are found', runs.gaps.length === 1 && runs.gaps[0].start === 40, JSON.stringify(runs.gaps));

    const window = submitter.pickWindow(levels, { mode: 'cover' });
    check('the window starts where the music starts', window && window.start === 0, JSON.stringify(window));
    check('the window is capped at the mode maximum', window && window.end <= 284.7, JSON.stringify(window));

    // A recording that is mostly silence has no window worth sending.
    const silent = submitter.pickWindow(Array(200).fill(-60), { mode: 'cover' });
    check('a silent recording has no window', silent === null, JSON.stringify(silent));

    // An explicit crop wins, and it is refused when it is out of range.
    const cropped = submitter.pickWindow(levels, { mode: 'cover', cropStart: 100, cropEnd: 139 });
    check('an explicit crop wins', cropped && cropped.start === 100 && cropped.end === 139, JSON.stringify(cropped));
    const tooShort = submitter.pickWindow(levels, { mode: 'cover', cropStart: 100, cropEnd: 105 });
    check('a crop below the minimum is refused', tooShort === null, JSON.stringify(tooShort));
    // 140s is INSIDE the cover range (12 - 284.7), so it is accepted.
    const inRange = submitter.pickWindow(levels, { mode: 'cover', cropStart: 0, cropEnd: 140 });
    check('a crop inside the range is accepted', inRange && inRange.start === 0 && inRange.end === 140, JSON.stringify(inRange));
    // 300s is OUTSIDE it, and is refused rather than quietly clamped.
    const tooLong = submitter.pickWindow(levels, { mode: 'cover', cropStart: 0, cropEnd: 300 });
    check('a crop above the maximum is refused', tooLong === null, JSON.stringify(tooLong));
    // A voice crop may not exceed 75 seconds.
    const voiceTooLong = submitter.pickWindow(levels, { mode: 'voice', cropStart: 0, cropEnd: 100 });
    check('a crop over the voice maximum is refused', voiceTooLong === null, JSON.stringify(voiceTooLong));
    const voiceOk = submitter.pickWindow(levels, { mode: 'voice', cropStart: 100, cropEnd: 139 });
    check('a voice crop inside the range is accepted', voiceOk && voiceOk.start === 100, JSON.stringify(voiceOk));

    // ---- the request ----------------------------------------------------

    const req = submitter.buildReferenceRequest({
        audioUploadId: 'uuid-1', mode: 'cover', prompt: 'a slow jazz trio', windowSeconds: 120,
    });
    check('the request carries the upload id', req.audio_upload_id === 'uuid-1');
    check('the request carries the mode', req.reference_mode === 'cover');
    check('the request carries the prompt', req.prompt === 'a slow jazz trio');
    check('a window over 90s sends the crop fields',
        req.reference_crop_start === 0 && req.reference_crop_end === 120, JSON.stringify(req));

    const short = submitter.buildReferenceRequest({
        audioUploadId: 'uuid-2', mode: 'cover', prompt: 'x', windowSeconds: 60,
    });
    check('a window under 90s sends no crop fields',
        short.reference_crop_start === undefined && short.reference_crop_end === undefined, JSON.stringify(short));

    const voice = submitter.buildReferenceRequest({
        audioUploadId: 'uuid-3', mode: 'voice', prompt: 'x', windowSeconds: 30, instrumental: true,
    });
    check('the voice mode is carried', voice.reference_mode === 'voice');
    check('the instrumental flag is carried', voice.instrumental === true);

    // ---- the credits ----------------------------------------------------

    const fits = submitter.checkCredits(2, 200);
    check('a plan that fits is allowed', fits.ok === true && fits.cost === 200, JSON.stringify(fits));
    const short2 = submitter.checkCredits(3, 200);
    check('a plan that does not fit is refused', short2.ok === false && short2.shortBy === 100, JSON.stringify(short2));

    // ---- the names ------------------------------------------------------

    const name = submitter.trackName('/tmp/Hubbard-Flute_2.mp3', { start: 0, end: 284 }, 'a slow jazz trio', 0);
    check('the track name carries the window', name.includes('0-284'), name);
    check('the track name carries the source', name.includes('Hubbard-Flute_2'), name);
    const other = submitter.trackName('/tmp/Hubbard-Flute_2.mp3', { start: 285, end: 569 }, 'a slow jazz trio', 1);
    check('two windows of one file do not collide', name !== other, `${name} vs ${other}`);

    // ---- the whole ladder ------------------------------------------------
    //
    // A recording in, a song on disk out — with no account, no network
    // and no ffmpeg. The measure, the cut and the upload are injected;
    // the client's transport is a fake.

    const { Treblo } = require('./treblo.js');

    // 400 seconds of a solo take: music with breath pauses every 30s.
    const take = [];
    for (let i = 0; i < 400; i++) take.push(i % 30 === 29 ? -60 : -20);

    const sent = [];
    const fakeFetch = async (url, init) => {
        sent.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
        const answer = (json) => ({
            ok: true, status: 200,
            text: async () => JSON.stringify(json),
            arrayBuffer: async () => Buffer.from([1, 2, 3, 4]),
        });
        if (url.includes('/generations/v3/reference')) return answer({ task_id: 'task-9' });
        if (url.includes('/generations/status/')) {
            return { ok: true, status: 200, text: async () => '"SUCCESS"', arrayBuffer: async () => Buffer.alloc(0) };
        }
        if (url.includes('/generations/task-9')) return answer({ song_paths: ['http://x/y.mp3'] });
        return answer({});
    };

    const client = new Treblo({ apiKey: 'sk-test', fetch: fakeFetch });
    const uploads = [];
    const cuts = [];
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-song-'));

    const song = await submitter.songFromAudio(client, '/tmp/take.mp3', {
        mode: 'cover',
        prompt: 'warm modal jazz trio, brushed drums, upright bass',
        measure: () => ({ seconds: 400, levels: take }),
        cut: (src, start, end, dest) => { cuts.push({ start, end, dest }); fs.writeFileSync(dest, 'cut'); return dest; },
        upload: async (f) => { uploads.push(f); return { id: 'upload-7' }; },
        cutPath: path.join(outDir, 'cut.mp3'),
        outDir,
        name: 'take-song',
    });

    check('the ladder cut the window it chose',
        cuts.length === 1 && cuts[0].start === 0 && cuts[0].end <= 284.7, JSON.stringify(cuts));
    check('the ladder uploaded the CUT, not the whole take',
        uploads.length === 1 && uploads[0].endsWith('cut.mp3'), JSON.stringify(uploads));
    check('the request carried the upload id',
        song.request.audio_upload_id === 'upload-7', JSON.stringify(song.request));
    check('the request carried the prompt',
        song.request.prompt === 'warm modal jazz trio, brushed drums, upright bass');
    check('the request carried the mode', song.request.reference_mode === 'cover');
    check('the request carried the crop window',
        song.request.reference_crop_end === song.window.seconds, JSON.stringify(song.request));
    check('the ladder reported the task', song.taskId === 'task-9', song.taskId);
    check('the ladder reported the status', song.status === 'SUCCESS', song.status);
    check('the ladder downloaded the song',
        song.files.length === 1 && song.files[0].bytes > 0, JSON.stringify(song.files));
    check('the reference request went to the right route',
        sent.some(s => s.url.includes('/generations/v3/reference')), JSON.stringify(sent.map(s => s.url)));

    // The failure paths, because a pipeline that only works when
    // everything succeeds is not a pipeline.
    let refused = null;
    try {
        await submitter.songFromAudio(client, '/tmp/silent.mp3', {
            mode: 'cover', prompt: 'x',
            measure: () => ({ seconds: 400, levels: Array(400).fill(-60) }),
            upload: async () => ({ id: 'x' }),
        });
    } catch (e) { refused = e.message; }
    check('a silent recording is refused, not uploaded',
        Boolean(refused) && /no window/i.test(refused), refused);

    let noUpload = null;
    try {
        await submitter.songFromAudio(client, '/tmp/take.mp3', {
            mode: 'cover', prompt: 'x',
            measure: () => ({ seconds: 400, levels: take }),
            upload: async () => ({ id: null, error: 'the account already holds this audio' }),
        });
    } catch (e) { noUpload = e.message; }
    check('a refused upload is reported', Boolean(noUpload) && /already holds/.test(noUpload), noUpload);

    let badMode = null;
    try {
        await submitter.songFromAudio(client, '/tmp/take.mp3', {
            mode: 'kazoo', prompt: 'x',
            measure: () => ({ seconds: 400, levels: take }),
            upload: async () => ({ id: 'x' }),
        });
    } catch (e) { badMode = e.message; }
    check('an unknown mode is refused', Boolean(badMode) && /unknown reference mode/.test(badMode), badMode);

    fs.rmSync(outDir, { recursive: true, force: true });

    console.log(`[treblo-upload.test] passed: ${passed}, failed: ${failed}`);
    if (failed) {
        for (const f of failures) console.log(`  ✗ ${f}`);
        process.exit(1);
    }
})();
