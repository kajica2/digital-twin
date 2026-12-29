#!/usr/bin/env node
'use strict';
// lib/treblo-bulk.test.js
//
// The bulk-download and burst-generate core, with no browser and no
// network.
//
// The page-side code is NOT tested here — it needs a DOM. It is tested
// against a Treblo-like fixture in e2e/treblo-bulk.spec.mjs. What is
// tested here is everything that decides WHAT happens: the names, the
// selection, the manifest, and the burst state machine.
//
// The burst machine is the part worth pinning. Upstream it lived in a
// 170-line while loop inside a Chrome side panel, so the only way to
// learn whether it clicked the right number of times was to spend credits
// and watch. Here it is a pure function, and the sequence below is the
// same one the upstream loop produced.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const BULK = require('./treblo-bulk.js');
const TOOL = require('../tools/treblo-bulk.js');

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

const TRACKS = [
    { title: 'Acknowledgement Ostinato', duration: '2:12', trackId: 'aa-1' },
    { title: 'Underground River Prayer', duration: '3:44', trackId: 'bb-2' },
    { title: 'Coltrane Dawn', duration: '4:05', trackId: 'cc-3' },
];

// ---------------------------------------------------------------------------

(async () => {
    // ---- the names --------------------------------------------------------

    check('a slash in a title cannot escape the directory',
        BULK.sanitizeFilename('a/b') === 'a_b', BULK.sanitizeFilename('a/b'));
    check('the other illegal characters are replaced',
        BULK.sanitizeFilename('a:b*c?d"e<f>g|h') === 'a_b_c_d_e_f_g_h',
        BULK.sanitizeFilename('a:b*c?d"e<f>g|h'));
    check('an empty title is still a name', BULK.sanitizeFilename('') === 'track');
    check('a title of whitespace is still a name', BULK.sanitizeFilename('   ') === 'track');
    check('a null title is still a name', BULK.sanitizeFilename(null) === 'track');
    check('a control character is dropped',
        BULK.sanitizeFilename('a\u0000b') === 'ab', BULK.sanitizeFilename('a\u0000b'));
    check('a long title is cut, not rejected',
        BULK.sanitizeFilename('x'.repeat(400)).length === 120,
        String(BULK.sanitizeFilename('x'.repeat(400)).length));
    check('the file name ends in the format',
        BULK.trackFileName('Coltrane Dawn', 'mp3') === 'Coltrane Dawn.mp3');
    check('the format is lowercased',
        BULK.trackFileName('Coltrane Dawn', 'WAV') === 'Coltrane Dawn.wav');

    // ---- the file name assignment -----------------------------------------

    const plainNames = BULK.assignFileNames(TRACKS, 'mp3');
    check('distinct titles keep the plain names',
        plainNames['aa-1'] === 'Acknowledgement Ostinato.mp3'
        && plainNames['bb-2'] === 'Underground River Prayer.mp3'
        && plainNames['cc-3'] === 'Coltrane Dawn.mp3');

    const twins = [
        { trackId: 'e503b022-2b45-49f1-94db-fc8132042200', title: 'ffsgd (Reference 1)', duration: '3:38' },
        { trackId: 'd61626c9-7b78-44c1-8184-0dc6a8ed2c95', title: 'ffsgd (Reference 1)', duration: '3:55' },
        { trackId: '56f736c3-d307-463c-8aae-d47ef2bf9faf', title: 'ffsgd (Reference 1)', duration: '4:45' },
        { trackId: 'f8431be6-9761-4d3b-9256-9e910fec1393', title: 'ffsgd (Reference 2)', duration: '3:49' },
    ];
    const twinNames = BULK.assignFileNames(twins, 'mp3');
    const twinValues = twins.map((t) => twinNames[t.trackId]);
    check('a duplicated title gets one distinct file per track',
        new Set(twinValues.map((s) => s.toLowerCase())).size === twins.length,
        twinValues.join(', '));
    check('the first track with a title keeps the plain name',
        twinNames['e503b022-2b45-49f1-94db-fc8132042200'] === 'ffsgd (Reference 1).mp3',
        twinNames['e503b022-2b45-49f1-94db-fc8132042200']);
    check('a duplicate is disambiguated by track id, not a counter',
        twinNames['d61626c9-7b78-44c1-8184-0dc6a8ed2c95'] === 'ffsgd (Reference 1) [d61626c9].mp3',
        twinNames['d61626c9-7b78-44c1-8184-0dc6a8ed2c95']);
    check('a different title is unaffected by its neighbours',
        twinNames['f8431be6-9761-4d3b-9256-9e910fec1393'] === 'ffsgd (Reference 2).mp3');

    const withManifest = BULK.assignFileNames(
        [{ trackId: 'new-1', title: 'Coltrane Dawn' }, { trackId: 'cc-3', title: 'Coltrane Dawn' }],
        'mp3',
        { 'cc-3': 'Coltrane Dawn.mp3' }
    );
    check('a manifest-named track keeps its recorded file name',
        withManifest['cc-3'] === 'Coltrane Dawn.mp3', withManifest['cc-3']);
    check('a new track cannot take a name the manifest already owns',
        withManifest['new-1'] === 'Coltrane Dawn [new1].mp3', withManifest['new-1']);

    const mixedCase = BULK.assignFileNames(
        [{ trackId: 'x1', title: 'Foo' }, { trackId: 'x2', title: 'foo' }], 'mp3'
    );
    check('the collision check is case-insensitive',
        mixedCase['x1'] === 'Foo.mp3' && mixedCase['x2'] === 'foo [x2].mp3',
        `${mixedCase['x1']} / ${mixedCase['x2']}`);

    const noIds = BULK.assignFileNames([{ title: 'Orphan' }], 'mp3');
    check('a track with no id gets no entry', Object.keys(noIds).length === 0);

    // ---- the ID3 tag -------------------------------------------------------

    check('the default artist is Kai Djuric', BULK.DEFAULT_ARTIST === 'Kai Djuric', BULK.DEFAULT_ARTIST);
    const tagArgs = BULK.id3TagArgs('/x/a.mp3', '/x/a.tag.mp3', { title: 'Super Daj Trube' });
    check('the tag write does not re-encode the audio',
        tagArgs[tagArgs.indexOf('-c') + 1] === 'copy', tagArgs.join(' '));
    check('the tag is pinned to ID3v2.3',
        tagArgs[tagArgs.indexOf('-id3v2_version') + 1] === '3', tagArgs.join(' '));
    check('the artist metadata is Kai Djuric',
        tagArgs.includes('artist=Kai Djuric'), tagArgs.join(' '));
    check('the album artist metadata is Kai Djuric too',
        tagArgs.includes('album_artist=Kai Djuric'), tagArgs.join(' '));
    check('the track title goes into the title frame',
        tagArgs.includes('title=Super Daj Trube'), tagArgs.join(' '));
    check('the output path is the last argument',
        tagArgs[tagArgs.length - 1] === '/x/a.tag.mp3', tagArgs[tagArgs.length - 1]);
    check('an empty title writes no title frame',
        !BULK.id3TagArgs('/x/a.mp3', '/x/b.mp3', { title: '' }).includes('title='));

    // ffmpeg for real — a 0.3 s silent MP3, tagged, then read back.
    const ff = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    if (ff.status === 0) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'treblo-tag-'));
        const raw = path.join(dir, 'a.mp3');
        const out = path.join(dir, 'b.mp3');
        const mk = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '0.3', '-c:a', 'libmp3lame', raw]);
        const tg = spawnSync('ffmpeg', BULK.id3TagArgs(raw, out, { title: 'T' }));
        check('ffmpeg writes the tagged file', mk.status === 0 && tg.status === 0,
            String(tg.stderr || mk.stderr || '').slice(0, 200));
        const head = fs.existsSync(out) ? fs.readFileSync(out).subarray(0, 4) : Buffer.alloc(0);
        check('the tagged file opens with an ID3v2.3 header',
            head.length === 4 && head.subarray(0, 3).toString() === 'ID3' && head[3] === 3,
            head.toString('hex'));
        const pr = spawnSync('ffprobe', ['-v', 'error', '-show_entries',
            'format_tags=artist,album_artist,title', '-of', 'json', out], { encoding: 'utf8' });
        let tags = {};
        try { tags = JSON.parse(pr.stdout).format.tags || {}; } catch (e) { tags = {}; }
        check('ffprobe reads the artist back as Kai Djuric',
            tags.artist === 'Kai Djuric', JSON.stringify(tags));
        check('ffprobe reads the title back', tags.title === 'T', JSON.stringify(tags));
        check('ffprobe reads the album artist back',
            tags.album_artist === 'Kai Djuric', JSON.stringify(tags));
        fs.rmSync(dir, { recursive: true, force: true });
    } else {
        console.log('  (ffmpeg write/read check skipped — ffmpeg is not on PATH)');
    }

    // ---- the selection ----------------------------------------------------

    check('every track is selected by default',
        BULK.selectTracks(TRACKS).length === 3);
    check('"missing" drops the ones already downloaded',
        BULK.selectTracks(TRACKS, { filter: 'missing', downloadedIds: ['bb-2'] }).length === 2);
    check('"done" keeps only the ones already downloaded',
        BULK.selectTracks(TRACKS, { filter: 'done', downloadedIds: ['bb-2'] }).length === 1);
    check('"done" returns the right track',
        BULK.selectTracks(TRACKS, { filter: 'done', downloadedIds: ['bb-2'] })[0].trackId === 'bb-2');
    check('an unknown filter is refused, not ignored', (() => {
        try { BULK.selectTracks(TRACKS, { filter: 'nope' }); return false; } catch (e) { return true; }
    })());
    check('the search ignores case',
        BULK.selectTracks(TRACKS, { search: 'COLTRANE' }).length === 1);
    check('the search matches a substring',
        BULK.selectTracks(TRACKS, { search: 'dawn' }).length === 1);
    check('the search that matches nothing selects nothing',
        BULK.selectTracks(TRACKS, { search: 'nothing' }).length === 0);
    check('the limit stops the list',
        BULK.selectTracks(TRACKS, { limit: 2 }).length === 2);
    check('a track with no id is skipped',
        BULK.selectTracks([{ title: 'no id' }, ...TRACKS]).length === 3);

    // ---- the scan merge ---------------------------------------------------

    const merged = BULK.mergeScans([
        TRACKS.slice(0, 2),
        TRACKS.slice(1),
        [null, { title: 'no id' }],
    ]);
    check('the same track seen twice is one track', merged.length === 3, String(merged.length));
    check('the first row seen for a track is the one kept',
        merged[1].title === 'Underground River Prayer', merged[1].title);
    check('a track with no id never enters the merge',
        merged.every((t) => t.trackId));

    // ---- the manifest -----------------------------------------------------

    let manifest = BULK.emptyManifest('2026-12-13T00:00:00.000Z');
    check('the empty manifest names the endpoint',
        manifest.endpoint === 'https://p.treblo.com/process/download_audio', manifest.endpoint);
    manifest = BULK.mergeDownloadManifest(manifest,
        { trackId: 'aa-1', title: 'A', format: 'mp3', file: 'A.mp3', bytes: 10 },
        '2026-12-13T00:00:01.000Z');
    manifest = BULK.mergeDownloadManifest(manifest,
        { trackId: 'aa-1', title: 'A', format: 'mp3', file: 'A.mp3', bytes: 20 },
        '2026-12-13T00:00:02.000Z');
    check('a re-download replaces the row, it does not append one',
        Object.keys(manifest.tracks).length === 1, String(Object.keys(manifest.tracks).length));
    check('the replacement carries the newer size',
        manifest.tracks['aa-1'].bytes === 20, String(manifest.tracks['aa-1'].bytes));
    check('the manifest says when it was updated',
        manifest.updatedAt === '2026-12-13T00:00:02.000Z', manifest.updatedAt);
    check('the downloaded ids come back',
        BULK.downloadedIds(manifest).join(',') === 'aa-1');
    check('the manifest holds no absolute path',
        !JSON.stringify(manifest).includes('/Users/'));

    // ---- the burst --------------------------------------------------------

    check('the first thing the burst does is click',
        BULK.nextBurstAction({ sent: 0, total: 3 }).action === 'click');
    check('six generating tracks means wait for a slot',
        BULK.nextBurstAction({ sent: 1, total: 3, inFlight: 6 }).action === 'wait-slot');
    check('five generating tracks means wait for a slot',
        BULK.nextBurstAction({ sent: 1, total: 3, inFlight: 5 }).action === 'wait-slot');
    check('four generating tracks still leaves room for a click',
        BULK.nextBurstAction({ sent: 1, total: 3, inFlight: 4 }).action === 'click');
    check('a due pause is asked for',
        BULK.nextBurstAction({ sent: 1, total: 3, cooldownDue: true }).action === 'cooldown');
    check('the pause is asked for once, not forever',
        BULK.nextBurstAction({ sent: 1, total: 3, cooldownDue: false, inFlight: 4 }).action === 'click');
    check('the run is over when the count is reached',
        BULK.nextBurstAction({ sent: 3, total: 3 }).action === 'done');
    check('a stop ends the run',
        BULK.nextBurstAction({ sent: 0, total: 3, stopped: true }).action === 'stop');

    check('three clicks in a burst earn the pause',
        BULK.burstCooldownDue({ sent: 3, clicksInBurst: 3, lastPreClickInFlight: 0 }) === true);
    check('two clicks in a burst do not',
        BULK.burstCooldownDue({ sent: 2, clicksInBurst: 2, lastPreClickInFlight: 0 }) === false);
    check('a click made with four generating earns the pause',
        BULK.burstCooldownDue({ sent: 1, clicksInBurst: 1, lastPreClickInFlight: 4 }) === true);
    check('a click made with two generating does not',
        BULK.burstCooldownDue({ sent: 1, clicksInBurst: 1, lastPreClickInFlight: 2 }) === false);
    check('before the first click no pause is owed',
        BULK.burstCooldownDue({ sent: 0, clicksInBurst: 0, lastPreClickInFlight: 0 }) === false);

    // The whole upstream sequence, walked through the machine: three clicks
    // in a burst, then the long pause, then the wait for the slots.
    const walk = [];
    const st = {
        sent: 0, total: 10, clicksInBurst: 0, inFlight: 0,
        lastPreClickInFlight: 0, cooldownDue: false,
    };
    const inFlightAfter = [2, 4, 6, 6, 2, 4];
    let poll = 0;
    for (let step = 0; step < 40 && walk.length < 8; step++) {
        const action = BULK.nextBurstAction(st);
        walk.push(action.action);
        if (action.action === 'click') {
            const pre = st.inFlight;
            st.sent++;
            st.clicksInBurst++;
            st.lastPreClickInFlight = pre;
            st.cooldownDue = BULK.burstCooldownDue(st);
            st.inFlight = inFlightAfter[poll++] ?? 0;
        } else if (action.action === 'cooldown') {
            st.cooldownDue = false;
            st.clicksInBurst = 0;
            st.inFlight = inFlightAfter[poll++] ?? 0;
        } else if (action.action === 'wait-slot') {
            st.inFlight = 0;
        } else if (action.action === 'done') {
            break;
        }
    }
    check('the burst clicks three times, then pauses',
        walk.slice(0, 4).join(',') === 'click,click,click,cooldown', walk.slice(0, 4).join(','));
    check('after the pause it waits for the slots to clear',
        walk[4] === 'wait-slot', walk[4]);
    check('and then it clicks again',
        walk[5] === 'click', walk[5]);

    // ---- the budget -------------------------------------------------------

    check('a click costs two tracks at a hundred credits each',
        BULK.projectedCost(1) === 200, String(BULK.projectedCost(1)));
    check('ten clicks project two thousand credits',
        BULK.projectedCost(10) === 2000, String(BULK.projectedCost(10)));
    check('a burst inside the budget is allowed',
        BULK.burstBudgetCheck(10, 2000).ok === true);
    check('a burst over the budget is refused',
        BULK.burstBudgetCheck(11, 2000).ok === false);
    check('the refusal says what it would cost',
        BULK.burstBudgetCheck(11, 2000).cost === 2200, String(BULK.burstBudgetCheck(11, 2000).cost));
    check('a burst with no budget at all is allowed',
        BULK.burstBudgetCheck(100, null).ok === true);

    // ---- the pause --------------------------------------------------------

    const low = BULK.cooldownDelayMs(() => 0);
    const high = BULK.cooldownDelayMs(() => 0.999999);
    check('the pause is at least four minutes', low === 4 * 60 * 1000, String(low));
    check('the pause is at most five minutes', high === 5 * 60 * 1000, String(high));
    check('the pause stays inside the window',
        BULK.cooldownDelayMs(() => 0.5) === 4.5 * 60 * 1000, String(BULK.cooldownDelayMs(() => 0.5)));

    // ---- the liked selection ----------------------------------------------

    const mix = [
        { trackId: 'a', title: 'A' },
        { trackId: 'b', title: 'B', favorite: true },
        { trackId: 'c', title: 'C' },
        { trackId: 'd', title: 'D', favorite: true },
        { trackId: 'e', title: 'E', favorite: true },
        { trackId: 'f', title: 'F' },
    ];
    // The lib answer is NEWEST FIRST, filter preserves order, so the
    // favourites in `all`, in array order, are: b, d, e, g, h (5 total).
    const all = mix.concat([
        { trackId: 'g', title: 'G', favorite: true },
        { trackId: 'h', title: 'H', favorite: true },
    ]);
    check('without flags, every favourite is selected',
        BULK.selectLiked(all).length === 5);
    check('a non-favourite is never selected, even in the list',
        BULK.selectLiked(all).every((t) => t.favorite === true));
    check('--last 3 takes the three OLDEST favourites (the tail)',
        BULK.selectLiked(all, { last: 3 }).map((t) => t.trackId).join(',') === 'e,g,h');
    check('--head 2 takes the two NEWEST favourites (the head)',
        BULK.selectLiked(all, { head: 2 }).map((t) => t.trackId).join(',') === 'b,d');
    check('--last 0 + --head 0 is "everything"',
        BULK.selectLiked(all, { last: 0, head: 0 }).length === 5);
    check('--head is checked before --last when both are set',
        BULK.selectLiked(all, { last: 2, head: 2 }).map((t) => t.trackId).join(',') === 'b,d',
        'the CLI refuses both-at-once; here we just measure the function');
    check('--last is clamped to the available favourites',
        BULK.selectLiked(all, { last: 100 }).length === 5);
    check('a list with no favourites returns []',
        BULK.selectLiked([{ trackId: 'x' }, { trackId: 'y' }, { trackId: 'z' }]).length === 0);

    // ---- the page-side code ----------------------------------------------

    const pageFns = {
        pageScanTracks: BULK.pageScanTracks,
        pageInFlight: BULK.pageInFlight,
        pageClickGenerate: BULK.pageClickGenerate,
        pageRequestAudioUrl: BULK.pageRequestAudioUrl,
        pageConfigureForm: BULK.pageConfigureForm,
        pageScrollToBottom: BULK.pageScrollToBottom,
        pageLikedTracks: BULK.pageLikedTracks,
    };
    for (const [name, fn] of Object.entries(pageFns)) {
        let parsed = true;
        try { new Function(`return (${fn.toString()})`); } catch (e) { parsed = false; }
        check(`${name} is a standalone function`, parsed);

        const src = fn.toString();
        check(`${name} reaches for nothing outside itself`,
            !/require\(|module\.exports|BULK\.|__dirname/.test(src));
    }

    const withQuote = BULK.expr(BULK.pageConfigureForm, { prompt: 'a "quoted" prompt', strength: '4.50' });
    check('a prompt with a quote in it cannot break the expression',
        (() => {
            try { new Function(`return ${withQuote}`); return true; } catch (e) { return false; }
        })());
    check('the prompt is carried into the expression',
        withQuote.includes('a \\"quoted\\" prompt'), withQuote.slice(0, 120));

    // ---- the arguments ----------------------------------------------------

    const parsed = TOOL.parseArgs(['download', '--url', 'https://treblo.com/x', '--dry-run']);
    check('the command is the first positional',
        parsed.command === 'download', parsed.command);
    check('a flag with a value is read',
        parsed.opts.url === 'https://treblo.com/x', parsed.opts.url);
    check('a boolean flag is a boolean',
        parsed.opts['dry-run'] === true);

    check('an unknown flag is refused, not ignored',
        Boolean(TOOL.parseArgs(['--wat']).error));
    check('a flag with no value is an error',
        Boolean(TOOL.parseArgs(['--url']).error));
    check('two commands are refused',
        Boolean(TOOL.parseArgs(['scan', 'download']).error));

    // ---- the summary ------------------------------------------------------

    console.log(`\n${passed}/${passed + failed} passed`);
    if (failed) {
        console.log('\nFAILED:');
        for (const f of failures) console.log('  - ' + f);
        process.exit(1);
    }
    console.log('treblo-bulk: all green');
})();
