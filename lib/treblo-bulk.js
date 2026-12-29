#!/usr/bin/env node
'use strict';
// lib/treblo-bulk.js — the bulk-download and burst-generate core.
//
// NO BROWSER AND NO NETWORK. Everything in here is PURE: the file names,
// the selection, the manifest, the burst state machine. The decisions
// that can be made without a browser are made without a browser, so they
// can be tested without one, and so a change in the page-side code cannot
// quietly change a decision.
//
// The other half — the JavaScript that has to run INSIDE the Treblo page
// — is in lib/treblo-page.js, and is re-exported from here so the callers
// have one door.
//
// PORTED FROM
//   github.com/masitings/Treblo-Downloader — "Treblo Bulk Downloader &
//   Auto Generator" (MIT), a Chrome MV3 side panel by masitings. It did
//   the two things this twin could not do: download every track in a
//   project in one pass, and click Generate repeatedly without running into
//   Treblo's own concurrency cap.
//
// WHAT CHANGED IN THE PORT
//   - The Chrome extension became twin commands. The twin already drives
//     treblo.com over CDP (tools/treblo-web.js) with the session cookie
//     jar, so the same work runs from the terminal, is scriptable, and
//     needs no "Load unpacked" and no Developer Mode.
//   - The burst loop is a pure state machine (nextBurstAction) instead of
//     a chain of inline conditions, so its decisions are pinned by a test
//     instead of by a live 200-credit click.
//   - The download manifest records a BASENAME, never an absolute path and
//     never the signed audio URL — sprint 0.100's rule.
//   - The track identity is the track id, not the title. The upstream
//     scan deduplicated by title, so two tracks with the same name were
//     one track, silently.
//   - The tab is DRAINED before it closes. MEASURED 2026-10 (sprint 0.60):
//     the app's generation is a STREAMING flow — closing the tab
//     mid-generation freezes the tracks and the credit is still spent.
//
// WHAT IS NOT PROVEN HERE
//   The page-side code is exercised against a Treblo-LIKE FIXTURE
//   (e2e/treblo-bulk.spec.mjs), not against the live site: the session
//   jar on this machine does not decode any more. The fixture mirrors the
//   structures the page is known to render — the nested Generate button,
//   the status badges, the React fiber that carries the track id — but a
//   fixture is a fixture, and the first live run is the proof.

const DOWNLOAD_ENDPOINT = 'https://p.treblo.com/process/download_audio';

// Treblo's own cap: MEASURED 2026-11, its toast says "Too many concurrent
// generations (6/6)". One Generate click produces two tracks.
const MAX_CONCURRENT_GENERATIONS = 6;
const TRACKS_PER_CLICK = 2;

// MEASURED 2026-10 (sprint 0.60): the API charges 100 credits per
// generation, and the app's editor charged 200 for the two tracks one
// click produces.
const CREDITS_PER_TRACK = 100;

// Clicks in one burst before the long cooldown.
const BURST_SIZE = 3;

const FORMATS = ['mp3', 'wav', 'flac', 'ogg', 'm4a'];
const DEFAULT_FORMAT = 'mp3';

// The artist stamped on every MP3 the downloader saves, and the ID3 version
// it is written as (ID3v2.3 — the version older players read reliably).
const DEFAULT_ARTIST = 'Kai Djuric';
const ID3V2_VERSION = 3;

/**
 * The ffmpeg argv that stamps an MP3 with its ID3v2.3 tag WITHOUT re-encoding.
 *
 * The downloaded file carries no tags at all (only the encoder note), so the
 * title, artist and album-artist frames are written here. `-c copy` keeps the
 * audio bit-for-bit; `-id3v2_version 3` pins the tag version ffmpeg otherwise
 * writes as v2.4.
 */
function id3TagArgs(input, output, { title = '', artist = DEFAULT_ARTIST } = {}) {
    const args = [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', String(input),
        '-map', '0', '-c', 'copy',
        '-id3v2_version', String(ID3V2_VERSION),
        '-metadata', `artist=${artist}`,
        '-metadata', `album_artist=${artist}`,
    ];
    if (title) args.push('-metadata', `title=${title}`);
    args.push(String(output));
    return args;
}

// ---------------------------------------------------------------------------
// pure: the file names
// ---------------------------------------------------------------------------

/**
 * A title, made safe to be a file name.
 *
 * The title comes from the page, so it can hold anything the artist typed
 * — including a slash, which would write the file somewhere else.
 */
function sanitizeFilename(name, maxLen = 120) {
    let s = String(name === null || name === undefined ? '' : name)
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim();
    if (s.length > maxLen) s = s.slice(0, maxLen).trim();
    return s || 'track';
}

/** The name a track's audio file gets. */
function trackFileName(title, format) {
    const ext = String(format || DEFAULT_FORMAT).toLowerCase();
    return `${sanitizeFilename(title)}.${ext}`;
}

/**
 * The file name for EACH track in a batch, unique across the batch and
 * the manifest.
 *
 * The title is not an identity: several liked tracks can share one (five
 * "ffsgd (Reference 1)" in one project), and the plain `trackFileName`
 * gave them all the same path — the last download silently overwrote the
 * ones before it. The manifest is keyed by track id, so it claimed N
 * files while the directory held one.
 *
 * The rule: the FIRST track with a title keeps the plain name; any later
 * track whose plain name is already taken gets ` [<id[:8]>]` on the stem.
 * A track the manifest already names keeps its recorded name, so a resume
 * never renames a file it has already written.
 */
function assignFileNames(tracks, format, existingFiles = {}) {
    const names = {};
    const taken = new Set();
    for (const [id, file] of Object.entries(existingFiles || {})) {
        if (id && file) { names[id] = String(file); taken.add(String(file).toLowerCase()); }
    }
    const ext = String(format || DEFAULT_FORMAT).toLowerCase();
    for (const t of tracks || []) {
        if (!t || !t.trackId || names[t.trackId]) continue;
        const base = trackFileName(t.title, format);
        let name = base;
        if (taken.has(name.toLowerCase())) {
            const stem = base.slice(0, -(ext.length + 1));
            const id8 = String(t.trackId).replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
            name = `${stem} [${id8}].${ext}`;
            let n = 2;
            while (taken.has(name.toLowerCase())) {
                name = `${stem} [${id8} ${n}].${ext}`;
                n++;
            }
        }
        names[t.trackId] = name;
        taken.add(name.toLowerCase());
    }
    return names;
}

// ---------------------------------------------------------------------------
// pure: the selection
// ---------------------------------------------------------------------------

const FILTERS = ['all', 'missing', 'done'];

/**
 * Which tracks a run should touch.
 *
 * `filter` is the same three states the upstream side panel offered:
 * every track, the ones not downloaded yet, the ones already downloaded.
 * `search` matches the title (or the id), case-insensitively.
 */
function selectTracks(tracks, opts = {}) {
    const { search = '', filter = 'all', limit = 0, downloadedIds = [] } = opts;
    if (!FILTERS.includes(filter)) throw new Error(`unknown filter: ${filter}`);
    const done = new Set(downloadedIds || []);
    const q = String(search || '').trim().toLowerCase();
    const out = [];
    for (const t of tracks || []) {
        if (!t || !t.trackId) continue;
        const isDone = done.has(t.trackId);
        if (filter === 'missing' && isDone) continue;
        if (filter === 'done' && !isDone) continue;
        if (q) {
            const hay = `${t.title || ''} ${t.trackId}`.toLowerCase();
            if (!hay.includes(q)) continue;
        }
        out.push(t);
    }
    return limit > 0 ? out.slice(0, limit) : out;
}

/**
 * Merge several scans into one list of tracks.
 *
 * A page that renders its list lazily hands out different slices on
 * different scrolls, so the same track can be seen twice. The id is the
 * identity — a track keeps the first row it was seen in.
 */
function mergeScans(scans) {
    const byId = new Map();
    for (const batch of scans || []) {
        for (const t of batch || []) {
            if (!t || !t.trackId) continue;
            if (!byId.has(t.trackId)) byId.set(t.trackId, t);
        }
    }
    return [...byId.values()];
}

/**
 * The liked tracks, and which of them a run should take.
 *
 * "Liked" is the heart on a track — the `favorite` flag. MEASURED
 * 2026-12-13: the app's own "/liked-songs" page is a DIFFERENT thing (it
 * lists liked POSTS) and it answers empty for this account, while the
 * library's favourites are there.
 *
 * The library is ordered NEWEST FIRST, so "the last 70" is the tail —
 * the oldest 70 favourites — and "the 70 you liked last" is the head.
 * The two are different sets, so the choice is explicit.
 */
function selectLiked(tracks, opts = {}) {
    const { last = 0, head = 0 } = opts;
    const liked = (tracks || []).filter((t) => t && t.favorite === true);
    if (head > 0) return liked.slice(0, head);
    if (last > 0) return liked.slice(Math.max(0, liked.length - last));
    return liked;
}

// ---------------------------------------------------------------------------
// pure: the download manifest
// ---------------------------------------------------------------------------

/**
 * Fold one downloaded track into the manifest.
 *
 * The manifest is keyed by the track id, and a re-download REPLACES that
 * track's row. An index that grows a line per run is an index nobody can
 * read (sprint 0.100's rule).
 */
function mergeDownloadManifest(manifest, record, now = new Date().toISOString()) {
    const base = manifest && typeof manifest === 'object' ? manifest : {};
    const tracks = { ...(base.tracks || {}) };
    if (record && record.trackId) tracks[record.trackId] = { ...record };
    return { ...base, tracks, updatedAt: now };
}

/** The ids the manifest says are already on disk. */
function downloadedIds(manifest) {
    return Object.keys((manifest && manifest.tracks) || {});
}

/** An empty manifest, in the shape the file on disk has. */
function emptyManifest(now = new Date().toISOString()) {
    return { endpoint: DOWNLOAD_ENDPOINT, updatedAt: now, tracks: {} };
}

// ---------------------------------------------------------------------------
// pure: the burst state machine
// ---------------------------------------------------------------------------

/**
 * Is a long pause due after the click that was just sent?
 *
 * Two things earn the pause: three clicks in one burst, and a click that
 * was made while four tracks were still generating — that one filled the
 * six slots, so the next batch has to wait for the tracks to finish.
 *
 * `lastPreClickInFlight` is the count that was polled BEFORE the click.
 * The upstream side panel read the same number, from the same place.
 */
function burstCooldownDue(state, opts = {}) {
    const {
        maxInFlight = MAX_CONCURRENT_GENERATIONS,
        tracksPerClick = TRACKS_PER_CLICK,
        burstSize = BURST_SIZE,
    } = opts;
    const s = state || {};
    const sent = Number(s.sent) || 0;
    const clicksInBurst = Number(s.clicksInBurst) || 0;
    const lastPreClickInFlight = Number(s.lastPreClickInFlight) || 0;
    if (sent <= 0) return false;
    return clicksInBurst >= burstSize
        || lastPreClickInFlight + tracksPerClick >= maxInFlight;
}

/**
 * The next thing the burst loop should do.
 *
 * The upstream side panel made these decisions inline, in a 170-line
 * while loop, with the reasoning spread across three branches. They are
 * all here now, in one place, where a test can reach them.
 *
 *   done        every click has been sent
 *   stop        the operator asked to stop
 *   cooldown    the batch is full — wait out the long pause
 *   wait-slot   Treblo has no free slot right now — poll
 *   click       send one Generate
 *
 * `cooldownDue` is set by burstCooldownDue right after a click, and
 * cleared when the pause has been taken. It is a flag rather than a
 * condition on the counters, because the pause is owed ONCE — a
 * condition that stayed true would ask for the pause forever.
 */
function nextBurstAction(state, opts = {}) {
    const {
        maxInFlight = MAX_CONCURRENT_GENERATIONS,
        tracksPerClick = TRACKS_PER_CLICK,
    } = opts;
    const s = state || {};
    const sent = Number(s.sent) || 0;
    const total = Number(s.total) || 0;
    const inFlight = Number(s.inFlight) || 0;

    if (s.stopped) return { action: 'stop' };
    if (sent >= total) return { action: 'done' };
    if (s.cooldownDue) return { action: 'cooldown' };
    if (inFlight + tracksPerClick > maxInFlight) return { action: 'wait-slot' };
    return { action: 'click' };
}

/** What a burst of N clicks costs, in credits. */
function projectedCost(clicks, opts = {}) {
    const { tracksPerClick = TRACKS_PER_CLICK, creditsPerTrack = CREDITS_PER_TRACK } = opts;
    return (Number(clicks) || 0) * tracksPerClick * creditsPerTrack;
}

/**
 * The budget guard. A burst spends real credits — 200 a click — so the
 * projected cost is checked BEFORE the first click, not after.
 */
function burstBudgetCheck(clicks, budgetCredits, opts = {}) {
    const cost = projectedCost(clicks, opts);
    if (budgetCredits === null || budgetCredits === undefined) return { ok: true, cost };
    if (cost > budgetCredits) {
        return {
            ok: false,
            cost,
            budget: budgetCredits,
            reason: `a burst of ${clicks} click(s) projects ${cost} credits, over the budget of ${budgetCredits}`,
        };
    }
    return { ok: true, cost };
}

/** The pause between bursts: four to five minutes, drawn at random. */
function cooldownDelayMs(random = Math.random, opts = {}) {
    const { minMs = 4 * 60 * 1000, maxMs = 5 * 60 * 1000 } = opts;
    const span = Math.max(0, maxMs - minMs + 1);
    return Math.floor(random() * span) + minMs;
}

// The page-side code lives in its own module — it is a different kind
// of thing, and it is the half that has to stay standalone. It is
// re-exported here so the callers have one door.
const PAGE = require('./treblo-page.js');

module.exports = {
    DOWNLOAD_ENDPOINT,
    MAX_CONCURRENT_GENERATIONS,
    TRACKS_PER_CLICK,
    CREDITS_PER_TRACK,
    BURST_SIZE,
    FORMATS,
    DEFAULT_FORMAT,
    FILTERS,

    sanitizeFilename,
    trackFileName,
    assignFileNames,
    DEFAULT_ARTIST,
    ID3V2_VERSION,
    id3TagArgs,
    selectTracks,
    selectLiked,
    mergeScans,
    mergeDownloadManifest,
    downloadedIds,
    emptyManifest,
    nextBurstAction,
    burstCooldownDue,
    projectedCost,
    burstBudgetCheck,
    cooldownDelayMs,
    expr: PAGE.expr,

    pageScanTracks: PAGE.pageScanTracks,
    pageInFlight: PAGE.pageInFlight,
    pageClickGenerate: PAGE.pageClickGenerate,
    pageRequestAudioUrl: PAGE.pageRequestAudioUrl,
    pageConfigureForm: PAGE.pageConfigureForm,
    pageScrollToBottom: PAGE.pageScrollToBottom,
    pageLikedTracks: PAGE.pageLikedTracks,
    pageProjectLikedTracks: PAGE.pageProjectLikedTracks,
};
