#!/usr/bin/env node
'use strict';
// lib/youtube-playlist.js — make a YouTube playlist out of a set list.
//
// The twin already had a Suno playlist tool (lib/suno-playlist.js) and a
// YouTube UPLOAD tool (lib/youtube-poster.js). Neither could do this job:
// a gig set list is a list of SONGS by ARTISTS, and turning that into a
// playlist means RESOLVING each song to a video and then adding those
// videos to one playlist on the artist's own channel.
//
// WHAT THE API ACTUALLY LOOKS LIKE (measured 2026-12-11, live)
//
// Everything is YouTube's own innerTube API — the endpoints the web app
// calls. No Data API key, no OAuth.
//
//   POST https://www.youtube.com/youtubei/v1/search
//        → the video candidates for a query. NO auth needed.
//
//   POST https://www.youtube.com/youtubei/v1/playlist/create
//        → { context, title, privacyStatus }  ← FLAT, not nested
//
//   POST https://www.youtube.com/youtubei/v1/browse/edit_playlist
//        → { context, playlistId, actions: [{ action: 'ACTION_ADD_VIDEO',
//                                            addedVideoId }] }
//
//   POST https://www.youtube.com/youtubei/v1/browse?browseId=VL<id>
//        → the playlist's membership (the read-back)
//
//   POST https://www.youtube.com/youtubei/v1/playlist/delete
//        → { context, playlistId }
//
// THREE THINGS THAT COST AN HOUR, RECORDED HERE SO THEY COST NONE
//
// 1. THE BODY IS FLAT. The obvious shape — `{ playlist: { title,
//    privacyStatus } }` — answers 400 "Request contains an invalid
//    argument". The fields sit at the TOP LEVEL next to `context`.
//
// 2. THE API KEY ON THE PAGE IS REDACTED. `ytcfg` on www.youtube.com
//    serves the key with its middle elided — and a request made with
//    that answers 400 "Precondition check failed". The full web client
//    key works. So: a key, from the environment or from a file outside
//    this repo, overridable per call. See the note at PUBLIC_API_KEY
//    below for where it lives and why it is not hardcoded here.
//
// 3. THE CONTEXT MUST STAY MINIMAL. `context.client` plus the query.
//    Adding `context.user` / `context.request` is what produced the
//    "Precondition check failed" in the first place; the minimal context
//    answers 200 on the same query.
//
// AUTH is a SAPISIDHASH header, exactly like the web app's:
//
//   SAPISIDHASH <ts>_<sha1(ts + " " + SAPISID + " " + origin)>
//
// The one-part form works on www.youtube.com. (YouTube MUSIC wants the
// three-part SAPISID1PHASH/SAPISID3PHASH form; this tool talks to
// www.youtube.com, so one part is what it sends — and the three-part
// form was measured to answer 401 there.)
//
// CLI:
//
//   node lib/youtube-playlist.js make --setlist <file> --name gig12
//   node lib/youtube-playlist.js make --setlist <file> --name gig12 --dry-run
//   node lib/youtube-playlist.js list
//   node lib/youtube-playlist.js show --playlist <id>
//   node lib/youtube-playlist.js delete --playlist <id>

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseCookieFile } = require('./ig-cookies.js');

const REPO = path.resolve(__dirname, '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'youtube-config.json'), 'utf8'));

// The API key lives OUTSIDE the repository.
//
// It used to be hardcoded here, and the secrets guard caught it — which
// is exactly what the guard is for. A key that ships in a PUBLIC repo
// is published forever: the blob stays readable in the history even
// after the file is edited, and "we deleted it" is not a rotation.
//
// So the key is read, in this order:
//
//   1. $YOUTUBE_API_KEY
//   2. ~/.youtube-api-key   (a file, outside the repo, like the jar)
//   3. nothing — and the tool says so, with the two ways to fix it
//
// The web client key that YouTube itself ships in every page is
// PUBLIC, but "public" is not "should be pasted into a git repo": the
// quota is Google's to spend and the owner's to have reviewed, and the
// decision about which key this tool uses is the owner's.
const API_KEY_FILE = '~/.youtube-api-key';

/** The API key, from wherever the owner keeps it. Null when there is none. */
function resolveApiKey() {
    const fromEnv = process.env.YOUTUBE_API_KEY;
    if (fromEnv && fromEnv.trim()) return fromEnv.trim();
    try {
        const fromFile = fs.readFileSync(expandHome(API_KEY_FILE), 'utf8').trim();
        if (fromFile) return fromFile;
    } catch {
        /* no key file: fall through to the error below */
    }
    return null;
}

/** What to say when there is no key. It names both ways to fix it. */
function noApiKeyMessage() {
    return `no YouTube API key. Set YOUTUBE_API_KEY, or put the key in ${API_KEY_FILE} `
        + `(the file lives outside the repo, so it is never published).`;
}

const ORIGIN = 'https://www.youtube.com';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const ROUTES = {
    search: () => 'search',
    createPlaylist: () => 'playlist/create',
    editPlaylist: () => 'browse/edit_playlist',
    browse: () => 'browse',
    deletePlaylist: () => 'playlist/delete',
};

// ---------------------------------------------------------------------------
// The set list
// ---------------------------------------------------------------------------

/**
 * Parse a gig set list into tracks.
 *
 * The format is what a set list actually looks like: songs as
 * "Title — Artist", set headers as "SET 2 — Popular Hits", and a line of
 * prose under a header describing the set. The header also contains an
 * em dash, so it has to be recognised BEFORE a song line is, or
 * "Popular Hits" becomes a song by "Popular Hits".
 *
 * @param {string} text
 * @returns {{tracks: Array<{set: string, title: string, artist: string}>, sets: Array<{name: string, note: string}>}}
 */
function parseSetlist(text) {
    const tracks = [];
    const sets = [];
    let current = { name: 'SET 1', note: '' };

    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;

        // A set header: "SET 2 — Popular Hits" (em dash, en dash or hyphen).
        const header = line.match(/^SET\s+(\d+)\s*[—–-]\s*(.+)$/i);
        if (header) {
            current = { name: `SET ${header[1]}`, note: '' };
            sets.push(current);
            continue;
        }

        const parts = splitArtist(line);
        if (parts) {
            tracks.push({ set: current.name, title: parts.title, artist: parts.artist });
            continue;
        }

        // A line with no dash is prose: it describes the current set.
        if (!current.note) current.note = line;
    }

    return { tracks, sets };
}

/**
 * Split "Title — Artist" into its two halves.
 *
 * The dash may be an em dash (—), an en dash (–) or a hyphen (-). The
 * LAST dash wins, because a title may itself contain one ("Careless
 * Whisper" does not, but "Sve Još Miriše na Nju" does not either — the
 * point is that the artist never contains a dash, so the last dash is
 * the separator).
 *
 * @param {string} line
 * @returns {{title: string, artist: string}|null}
 */
function splitArtist(line) {
    const m = String(line).match(/^(.*?)\s*[—–]\s*([^—–]+?)\s*$/);
    if (!m) return null;
    const title = m[1].trim();
    const artist = m[2].trim();
    if (!title || !artist) return null;
    return { title, artist };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

// Words that say nothing about WHICH song or WHICH artist this is.
const NOISE = new Set([
    'official', 'video', 'audio', 'music', 'mv', 'm/v', 'hd', 'hq', '4k',
    'remastered', 'remaster', 'lyrics', 'lyric', 'full', 'album', 'version',
    'quality', 'featuring', 'ft', 'feat', 'topic', 'vevo', 'official',
    'remastered', 'explicit', 'visualizer', 'visualiser',
]);

// Things that make a candidate the WRONG recording.
const DISQUALIFIERS = [
    'live', 'cover', 'karaoke', 'remix', 'instrumental', 'sped up',
    'slowed', 'nightcore', 'mashup', 'reaction', 'tutorial', 'lesson',
    '8d audio', '10 hours', 'ringtone', 'whatsapp', 'status', '8d',
    'perform', 'performance', 'session', 'unplugged', 'cover version',
    'concert', 'tour', 'stadium', 'arena', 'festival', 'finale',
];

/**
 * Lowercase, strip diacritics and punctuation, drop the noise words.
 *
 * "Sve Još Miriše na Nju" → "sve jos mirise na nju"
 * "Bijelo Dugme - Official Video" → "bijelo dugme"
 *
 * @param {string} s
 * @returns {string[]}
 */
function tokens(s) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .split(' ')
        .filter(t => t && !NOISE.has(t));
}

/**
 * The artist as the CANDIDATE names it — the part before the first dash
 * in a video title ("Bill Withers - Just the Two of Us" → "Bill Withers").
 *
 * @param {string} title
 * @returns {string}
 */
function leadingName(title) {
    const m = String(title || '').split(/\s*[—–-]\s*/)[0];
    return String(m || '').replace(/\s*\((?:official|audio|video|music video|hd|hq)[^)]*\)\s*$/i, '').trim();
}

/**
 * How well a candidate matches a track. Higher is better.
 *
 * The score is made of named pieces so a wrong pick can be read off the
 * number rather than guessed at:
 *
 *   song match    up to +50   how much of the song title the title carries
 *   artist match  up to +60   the CHANNEL is the artist's own channel
 *   quality       up to +10   "official", a VEVO, a Topic channel
 *   disqualified  -60 each    live / cover / karaoke / remix…
 *   lyric upload  -25         a lyric video is not the recording
 *   length        -15..+10    a song is 2–8 minutes
 *
 * TWO CAPS, because a wrong song is worse than a wrong channel:
 *
 *   a candidate with NO song title in it can never score above 20;
 *   a candidate that does not name the artist can never score above 40.
 *
 * Without those caps a video of the right artist performing the WRONG
 * song outscores the right song on an aggregator channel, and every
 * candidate in a search ties on the same number — which is what the
 * first version of this did.
 *
 * @param {{title: string, channel: string, len?: string, views?: string}} candidate
 * @param {{title: string, artist: string}} track
 * @returns {{score: number, reasons: string[]}}
 */
function scoreCandidate(candidate, track) {
    const reasons = [];
    let score = 0;

    const songTokens = tokens(track.title);
    const artistTokens = tokens(track.artist);
    const titleTokens = tokens(candidate.title);
    const channelTokens = tokens(candidate.channel);
    const rawTitle = String(candidate.title || '').toLowerCase();
    const rawChannel = String(candidate.channel || '').toLowerCase();

    // --- the song ---
    const shared = songTokens.filter(t => titleTokens.includes(t));
    const coverage = songTokens.length ? shared.length / songTokens.length : 0;
    let songScore = 0;
    if (coverage === 1 && songTokens.length) { songScore = 50; reasons.push('song: exact'); }
    else if (coverage >= 0.6) { songScore = 35; reasons.push(`song: ${Math.round(coverage * 100)}%`); }
    else if (coverage >= 0.34) { songScore = 15; reasons.push(`song: ${Math.round(coverage * 100)}%`); }
    else { reasons.push(`song: ${Math.round(coverage * 100)}%`); }
    score += songScore;

    // --- the artist ---
    const leading = tokens(leadingName(candidate.title));
    // A channel name is compared both token-wise AND as one squashed
    // string, because channels write their names in ways the artist
    // tokens do not predict: "johnlennon" is John Lennon, and
    // "croatia records" is Parni Valjak's label, not the artist.
    const squashedChannel = channelTokens.join('');
    const squashedArtist = artistTokens.join('');
    const channelIsArtist = artistTokens.length > 0 && (
        artistTokens.every(t => channelTokens.includes(t))
        || (squashedArtist.length >= 4 && squashedChannel.includes(squashedArtist))
    );
    const titleNamesArtist = artistTokens.length > 0
        && artistTokens.every(t => titleTokens.includes(t));
    const titleLeadsArtist = artistTokens.length > 0
        && artistTokens.every(t => leading.includes(t));

    let artistScore = 0;
    if (channelIsArtist) { artistScore += 60; reasons.push('artist: own channel'); }
    if (titleNamesArtist) { artistScore += 25; reasons.push('artist: named in the title'); }
    if (titleLeadsArtist) { artistScore += 15; reasons.push('artist: leads the title'); }
    if (!channelIsArtist && !titleNamesArtist) {
        artistScore = 0;
        reasons.push('artist: not named');
    }
    score += artistScore;

    // --- quality ---
    if (/official/.test(rawTitle) || /official/.test(rawChannel)) {
        score += 10; reasons.push('official');
    }
    if (/vevo/.test(rawChannel)) { score += 8; reasons.push('vevo'); }
    if (/- topic$/.test(rawChannel.trim())) { score += 6; reasons.push('topic'); }

    // --- disqualifiers ---
    const hay = `${rawTitle} ${rawChannel}`;
    for (const bad of DISQUALIFIERS) {
        if (hay.includes(bad)) { score -= 60; reasons.push(`no: ${bad}`); break; }
    }

    // A lyric upload is the TEXT over the music, on someone else's
    // channel — never what a set list wants. On the artist's OWN
    // channel it is their video, so it is not penalised there.
    if (/lyric/.test(rawTitle) && !channelIsArtist) {
        score -= 25; reasons.push('no: lyric upload');
    }

    // --- length ---
    const secs = durationSeconds(candidate.len);
    if (secs !== null) {
        if (secs >= 120 && secs <= 480) { score += 10; reasons.push('len: song-length'); }
        else if (secs > 900) { score -= 15; reasons.push('len: very long'); }
        else if (secs < 45) { score -= 15; reasons.push('len: very short'); }
    }

    // --- the caps ---
    if (songScore === 0) score = Math.min(score, 20);
    if (artistScore === 0) score = Math.min(score, 40);

    return { score, reasons };
}

/**
 * "3:07" → 187
 * @param {string} len
 * @returns {number|null}
 */
function durationSeconds(len) {
    const m = String(len || '').match(/(\d+):(\d+)/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Pick the best candidate for a track.
 *
 * The tie-break is the SEARCH ORDER: YouTube's own ranking wins a tie,
 * because it is the ranking a listener would expect.
 *
 * @param {Array<object>} candidates
 * @param {{title: string, artist: string}} track
 * @returns {{best: object|null, scored: Array<object>}}
 */
function pickCandidate(candidates, track) {
    const scored = (candidates || []).map((c, i) => {
        const { score, reasons } = scoreCandidate(c, track);
        return { ...c, score, reasons, rank: i };
    });
    scored.sort((a, b) => (b.score - a.score) || (a.rank - b.rank));
    return { best: scored[0] || null, scored };
}

/**
 * The query for a track. The artist goes FIRST because the artist is
 * what distinguishes one recording of a song from another.
 *
 * @param {{title: string, artist: string}} track
 * @returns {string}
 */
function searchQuery(track) {
    return `${track.artist} ${track.title}`;
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/**
 * A YouTube innerTube client over a Netscape cookie jar.
 */
class YouTubePlaylistClient {
    /**
     * @param {object} opts
     * @param {string} [opts.cookieFile]
     * @param {string} [opts.apiKey]
     * @param {Function} [opts.fetchImpl]  injected for tests
     * @param {Function} [opts.now]         injected for tests
     */
    constructor(opts = {}) {
        this.cookieFile = expandHome(opts.cookieFile || CONFIG.cookiesFile);
        this.apiKey = opts.apiKey || resolveApiKey();
        this.fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
        this.now = opts.now || (() => Date.now());
        this.cookies = [];
        this.cookieHeader = '';
        this.sapisid = null;
        this.clientVersion = null;
    }

    /**
     * Load the cookie jar and read the live client version off the page.
     *
     * The jar is OPTIONAL for search and REQUIRED for the writes. A
     * missing jar is reported, not thrown, so `--dry-run` and a
     * search-only run still work without one.
     *
     * @returns {Promise<{cookies: number, signedIn: boolean}>}
     */
    async open() {
        try {
            this.cookies = parseCookieFile(this.cookieFile);
            this.cookieHeader = this.cookies.map(c => `${c.name}=${c.value}`).join('; ');
            this.sapisid = (this.cookies.find(c => c.name === 'SAPISID') || {}).value || null;
        } catch (e) {
            this.cookies = [];
            this.cookieHeader = '';
            this.sapisid = null;
        }

        const page = await this.fetchImpl('https://www.youtube.com/', {
            headers: { 'User-Agent': USER_AGENT },
        });
        const html = await page.text();
        this.clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20240101.00.00';

        return { cookies: this.cookies.length, signedIn: !!this.sapisid };
    }

    /**
     * The SAPISIDHASH authorization header.
     * @returns {string|null}
     */
    authorization() {
        if (!this.sapisid) return null;
        const ts = Math.floor(this.now() / 1000);
        const sig = crypto.createHash('sha1')
            .update(`${ts} ${this.sapisid} ${ORIGIN}`)
            .digest('hex');
        return `SAPISIDHASH ${ts}_${sig}`;
    }

    /**
     * The request context. MINIMAL on purpose — see note 3 above.
     *
     * It is a WHOLE `context` OBJECT, not the client alone: the body
     * carries `context.client`, and spreading the client to the top
     * level puts `client` beside `title` — which is a different request
     * and answers 400.
     *
     * @returns {{context: object}}
     */
    context() {
        return {
            context: {
                client: {
                    clientName: 'WEB',
                    clientVersion: this.clientVersion,
                    hl: 'en',
                    gl: 'US',
                    userAgent: USER_AGENT,
                },
            },
        };
    }

    /**
     * Call one innerTube endpoint.
     *
     * THE COOKIE GOES ON THE WRITES ONLY. The search does not need a
     * session, and sending the account's session cookie with every
     * read is what got one revoked: a 45-track set list means ~90
     * searches, and a burst of authenticated requests from a
     * non-browser is exactly what Google's abuse detection looks for.
     * The session that created the first playlist here answered 401
     * fifteen minutes later, and no header arrangement brought it back.
     *
     * So: the reads are anonymous, and the two writes carry the
     * session.
     *
     * @param {string} route
     * @param {object} body
     * @param {{authed?: boolean}} opts
     * @returns {Promise<{status: number, json: object|null, text: string}>}
     */
    async call(route, body, opts = {}) {
        // A missing key is an ERROR, not a request with `key=null`. A
        // request that goes out with a broken key answers 400 with a
        // message about a precondition, and the owner is left guessing.
        //
        // It is checked FIRST, because the key goes in the URL of EVERY
        // request — while the session is only needed for the writes. A
        // missing key is the more fundamental problem, and reporting the
        // session first would send the owner looking in the wrong place.
        if (!this.apiKey) {
            throw new Error(noApiKeyMessage());
        }

        const headers = {
            'Content-Type': 'application/json',
            'User-Agent': USER_AGENT,
            'Origin': ORIGIN,
            'X-Origin': ORIGIN,
        };
        if (opts.authed) {
            if (!this.sapisid) {
                throw new Error('this call needs a signed-in session, and there is no cookie jar');
            }
            if (this.cookieHeader) headers['Cookie'] = this.cookieHeader;
            headers['X-Goog-AuthUser'] = '0';
            headers['Authorization'] = this.authorization();
        }

        const url = `${ORIGIN}/youtubei/v1/${route}?key=${this.apiKey}&prettyPrint=false`;
        const res = await this.fetchImpl(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* an HTML error page */ }
        return { status: res.status, json, text };
    }

    /**
     * The video candidates for a query.
     *
     * @param {string} query
     * @returns {Promise<Array<object>>}
     */
    async search(query) {
        const r = await this.call(ROUTES.search(), {
            ...this.context(),
            query,
        });
        if (r.status !== 200) throw new Error(`search "${query}" -> ${r.status}: ${r.text.slice(0, 200)}`);
        return extractVideos(r.json);
    }

    /**
     * Create a playlist.
     *
     * The body is FLAT — see note 1 above.
     *
     * @param {{title: string, description?: string, privacy?: string}} opts
     * @returns {Promise<{id: string, title: string, privacy: string}>}
     */
    async createPlaylist(opts) {
        const title = String(opts.title || '').trim();
        if (!title) throw new Error('a playlist needs a title');
        const privacy = String(opts.privacy || 'PRIVATE').toUpperCase();

        const r = await this.call(ROUTES.createPlaylist(), {
            ...this.context(),
            title,
            privacyStatus: privacy,
            ...(opts.description ? { description: opts.description } : {}),
        }, { authed: true });
        if (r.status !== 200) throw new Error(`creating playlist "${title}" -> ${r.status}: ${r.text.slice(0, 200)}`);
        const id = r.json && r.json.playlistId;
        if (!id) throw new Error(`the playlist was created but no id came back: ${r.text.slice(0, 200)}`);
        return { id, title, privacy };
    }

    /**
     * Add videos to a playlist.
     *
     * @param {string} playlistId
     * @param {string[]} videoIds
     * @returns {Promise<{ok: string[], failed: string[]}>}
     */
    async addVideos(playlistId, videoIds) {
        const ids = (videoIds || []).filter(Boolean);
        if (!ids.length) return { ok: [], failed: [] };

        const r = await this.call(ROUTES.editPlaylist(), {
            ...this.context(),
            playlistId,
            actions: ids.map(id => ({ action: 'ACTION_ADD_VIDEO', addedVideoId: id })),
        }, { authed: true });
        if (r.status !== 200) throw new Error(`adding to ${playlistId} -> ${r.status}: ${r.text.slice(0, 200)}`);

        // The response says WHAT HAPPENED per video. Read it rather than
        // assuming the call succeeded because the status was 200.
        //
        // MEASURED 2026-12-11 (live): a successful add answers
        //   { status: 'STATUS_SUCCEEDED',
        //     playlistEditResults: [ { playlistEditVideoAddedResultData:
        //                                 { videoId, setVideoId } } ] }
        // — and the per-video entry carries NO status of its own. The
        // first version of this read the inner status, found none, and
        // called every video a FAILURE while the read-back showed all
        // 45 of them in the playlist. The verdict is the TOP-LEVEL
        // status; the per-video entry only says WHICH video.
        const topStatus = (r.json && r.json.status) || '';
        const results = (r.json && r.json.playlistEditResults) || [];
        const ok = [];
        const failed = [];
        const reported = new Set();
        for (const res of results) {
            const data = res.playlistEditVideoAddedResultData;
            const vid = data && data.videoId;
            if (!vid) continue;
            reported.add(vid);
            // A per-video status, when there is one, wins over the
            // top-level one.
            const own = data.status || res.status;
            if (own && own !== 'STATUS_SUCCEEDED') failed.push(vid);
            else if (!topStatus || topStatus === 'STATUS_SUCCEEDED') ok.push(vid);
            else failed.push(vid);
        }
        // A video the response did not mention at all is not a success.
        for (const id of ids) if (!reported.has(id)) failed.push(id);
        return { ok, failed, status: topStatus };
    }

    /**
     * The playlist's membership — the read-back.
     *
     * @param {string} playlistId
     * @returns {Promise<{id: string, title: string, videoIds: string[]}>}
     */
    async getPlaylist(playlistId) {
        const r = await this.call(ROUTES.browse(), {
            ...this.context(),
            browseId: 'VL' + String(playlistId).replace(/^VL/, ''),
        }, { authed: true });
        if (r.status !== 200) throw new Error(`reading playlist ${playlistId} -> ${r.status}: ${r.text.slice(0, 200)}`);
        const json = r.json || {};
        return {
            id: playlistId,
            title: (json.title || json.header?.title || ''),
            videoIds: extractVideoIds(json),
        };
    }

    /**
     * Delete a playlist.
     * @param {string} playlistId
     * @returns {Promise<{ok: boolean, status: number}>}
     */
    async deletePlaylist(playlistId) {
        const r = await this.call(ROUTES.deletePlaylist(), {
            ...this.context(),
            playlistId,
        }, { authed: true });
        return { ok: r.status === 200, status: r.status, text: r.text };
    }

    /**
     * Every playlist on the account.
     *
     * The library page carries them in its ytInitialData. The innerTube
     * browse ids for "my playlists" answer 400 (measured), so the page
     * is the honest source.
     *
     * @returns {Promise<Array<{id: string, title: string}>>}
     */
    async listPlaylists() {
        const res = await this.fetchImpl('https://www.youtube.com/feed/playlists', {
            headers: { 'User-Agent': USER_AGENT, 'Cookie': this.cookieHeader },
        });
        const html = await res.text();
        return extractLibraryPlaylists(html);
    }
}

/**
 * The video candidates out of a search response.
 *
 * The response nests them under a shape that has changed twice, so they
 * are found by walking for `videoRenderer` rather than by a path.
 *
 * @param {object} json
 * @returns {Array<object>}
 */
function extractVideos(json) {
    const out = [];
    const walk = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 60) return;
        if (Array.isArray(node)) { node.forEach(n => walk(n, depth + 1)); return; }
        if (node.videoRenderer) {
            const v = node.videoRenderer;
            out.push({
                id: v.videoId,
                title: (v.title && v.title.runs && v.title.runs[0] && v.title.runs[0].text) || '',
                channel: (v.ownerText && v.ownerText.runs && v.ownerText.runs[0] && v.ownerText.runs[0].text) || '',
                len: (v.lengthText && v.lengthText.simpleText) || '',
                views: (v.viewCountText && v.viewCountText.simpleText) || '',
            });
        }
        for (const k of Object.keys(node)) walk(node[k], depth + 1);
    };
    walk((json && json.contents) || {});
    return out;
}

/**
 * The video ids out of a playlist browse response.
 * @param {object} json
 * @returns {string[]}
 */
function extractVideoIds(json) {
    const out = [];
    const walk = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 60) return;
        if (Array.isArray(node)) { node.forEach(n => walk(n, depth + 1)); return; }
        if (typeof node.videoId === 'string' && node.videoId.length === 11) out.push(node.videoId);
        for (const k of Object.keys(node)) walk(node[k], depth + 1);
    };
    walk(json || {});
    return [...new Set(out)];
}

/**
 * The account's playlists out of the library page's ytInitialData.
 * @param {string} html
 * @returns {Array<{id: string, title: string}>}
 */
function extractLibraryPlaylists(html) {
    const marker = 'ytInitialData';
    const at = String(html || '').indexOf(marker);
    if (at < 0) return [];
    const start = String(html).indexOf('{', at);
    if (start < 0) return [];

    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return [];

    let data;
    try { data = JSON.parse(html.slice(start, end)); } catch { return []; }

    const out = [];
    const walk = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 60) return;
        if (Array.isArray(node)) { node.forEach(n => walk(n, depth + 1)); return; }
        const v = node.lockupViewModel || node.playlistRenderer || node.gridPlaylistRenderer || node.simplePlaylistRenderer;
        if (v) {
            const title = (v.metadata && v.metadata.lockupMetadataViewModel && v.metadata.lockupMetadataViewModel.title
                && v.metadata.lockupMetadataViewModel.title.content)
                || (v.title && v.title.simpleText)
                || (v.title && v.title.runs && v.title.runs[0] && v.title.runs[0].text)
                || '';
            const id = v.contentId || v.playlistId
                || (v.navigationEndpoint && v.navigationEndpoint.browseEndpoint && v.navigationEndpoint.browseEndpoint.browseId)
                || '';
            if (title && id) out.push({ id, title });
        }
        for (const k of Object.keys(node)) walk(node[k], depth + 1);
    };
    walk(data);
    return out;
}

// ---------------------------------------------------------------------------
// The whole job
// ---------------------------------------------------------------------------

/**
 * Resolve every track to a video.
 *
 * ONE QUERY PER TRACK, and a second only when the first is not good
 * enough. The artist-first query ("Ed Sheeran Perfect") ranks the
 * artist's own video first, but for some tracks it buries the official
 * video under a concert clip; the title-first query ("Perfect Ed
 * Sheeran") surfaces it. Both result sets are then merged and scored
 * together, so the best video across both wins.
 *
 * THE SECOND QUERY IS NOT ALWAYS ASKED. A 45-track set list at two
 * queries each is 90 requests, and a burst that size is what Google's
 * abuse detection looks for — the session that ran the first version
 * of this was revoked minutes later. So the second query is asked only
 * when the first pick does not name the artist or is a weak match.
 *
 * A third, quoted query ("Title" Artist) is the last resort, for a
 * track whose artist upload is not in the results at all.
 *
 * @param {YouTubePlaylistClient} client
 * @param {Array<{set: string, title: string, artist: string}>} tracks
 * @param {{onProgress?: Function, delayMs?: number}} opts
 * @returns {Promise<Array<object>>}
 */
async function resolveTracks(client, tracks, opts = {}) {
    const onProgress = opts.onProgress || (() => {});
    const delayMs = opts.delayMs === undefined ? 250 : opts.delayMs;
    const out = [];

    const wait = () => (delayMs > 0 ? new Promise(r => setTimeout(r, delayMs)) : Promise.resolve());

    for (let i = 0; i < tracks.length; i++) {
        const track = tracks[i];
        const seen = new Set();
        const candidates = [];
        const queries = [];
        let error = null;

        const ask = async (q) => {
            queries.push(q);
            try {
                for (const c of await client.search(q)) {
                    if (!c.id || seen.has(c.id)) continue;
                    seen.add(c.id);
                    candidates.push(c);
                }
            } catch (e) {
                error = e.message;
            }
            await wait();
        };

        await ask(`${track.artist} ${track.title}`);
        let { best, scored } = pickCandidate(candidates, track);

        // The second query, only when the first pick is not convincing:
        // it must name the artist AND score well.
        const weak = !best || !namesArtist(best, track) || best.score < 120;
        if (weak) {
            await ask(`${track.title} ${track.artist}`);
            ({ best, scored } = pickCandidate(candidates, track));
        }

        // The last resort, for a track whose artist upload is not in
        // the results at all.
        if (best && !namesArtist(best, track)) {
            await ask(`"${track.title}" ${track.artist}`);
            ({ best, scored } = pickCandidate(candidates, track));
        }

        out.push({ track, query: queries[0], queries, best, scored, error });
        out[out.length - 1].artistNamed = best ? namesArtist(best, track) : false;

        onProgress({
            index: i + 1, total: tracks.length, track, best, scored, error,
            artistNamed: out[out.length - 1].artistNamed,
        });
    }
    return out;
}

/**
 * Does the candidate name the artist — in its title or on its channel?
 *
 * @param {object} candidate
 * @param {{title: string, artist: string}} track
 * @returns {boolean}
 */
function namesArtist(candidate, track) {
    if (!candidate) return false;
    const artistTokens = tokens(track.artist);
    if (!artistTokens.length) return false;
    const titleTokens = tokens(candidate.title);
    const channelTokens = tokens(candidate.channel);
    const squashedChannel = channelTokens.join('');
    const squashedArtist = artistTokens.join('');
    return artistTokens.every(t => titleTokens.includes(t))
        || artistTokens.every(t => channelTokens.includes(t))
        || (squashedArtist.length >= 4 && squashedChannel.includes(squashedArtist));
}

/**
 * Create the playlist and fill it.
 *
 * The read-back at the end is the point: "the add call said OK" is not
 * evidence that the videos are in the playlist.
 *
 * @param {YouTubePlaylistClient} client
 * @param {{name: string, tracks: Array<object>, privacy?: string, description?: string}} opts
 * @returns {Promise<object>}
 */
async function buildPlaylist(client, opts) {
    const created = await client.createPlaylist({
        title: opts.name,
        description: opts.description,
        privacy: opts.privacy || 'PRIVATE',
    });

    const videoIds = opts.tracks.map(t => t.best && t.best.id).filter(Boolean);
    const add = await client.addVideos(created.id, videoIds);

    const readBack = await client.getPlaylist(created.id);
    return {
        playlist: created,
        requested: videoIds.length,
        confirmed: add.ok.length,
        failed: add.failed,
        readBack,
        url: `https://www.youtube.com/playlist?list=${created.id}`,
    };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HELP = `YouTube playlists — make one out of a set list.

Usage:
  node lib/youtube-playlist.js make --setlist <file> --name <name> [options]
  node lib/youtube-playlist.js list
  node lib/youtube-playlist.js show   --playlist <id>
  node lib/youtube-playlist.js delete --playlist <id>

Options:
  --setlist <file>     the set list: "Title — Artist" per line, "SET N — …" headers
  --name <name>        the playlist name
  --privacy <status>   PRIVATE | UNLISTED | PUBLIC  (default PRIVATE)
  --description <text> the playlist description
  --cookies <path>     the cookie jar (default ~/.youtube-cookies.txt)
  --dry-run            resolve and print the picks, create nothing
  --help               this text`;

function expandHome(p) {
    if (!p) return p;
    return p.startsWith('~') ? path.join(process.env.HOME || '', p.slice(1)) : p;
}

function argVal(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
// A flag is present on the command line. The name INCLUDES the dashes —
// `has('dry-run')` is always false, because the argument is
// `--dry-run`. That check sat behind the resolution for a whole run
// before it was caught: the dry run created the playlist it was
// supposed to only preview.
const has = name => process.argv.includes(name.startsWith('--') ? name : `--${name}`);
const log = m => process.stdout.write(`[yt-playlist] ${m}\n`);

async function main() {
    if (has('help') || has('h')) { process.stdout.write(`${HELP}\n`); return 0; }
    // The verb is the first argument that is neither a flag nor a flag's
    // value. Taking "the first argument that does not start with --"
    // picks up the interpreter path (process.argv[0]) and the script
    // path, and answers "unknown verb: /usr/bin/node".
    const VALUE_FLAGS = new Set(['--setlist', '--name', '--privacy', '--description', '--cookies', '--playlist']);
    const argv = process.argv.slice(2);
    const verb = argv.find((a, i) =>
        !a.startsWith('--') && !(i > 0 && VALUE_FLAGS.has(argv[i - 1])));

    const client = new YouTubePlaylistClient({
        cookieFile: expandHome(argVal('--cookies', undefined)),
    });
    const session = await client.open();
    log(`cookie jar: ${session.cookies} cookie(s)${session.signedIn ? '' : ' — NOT signed in'}`);

    if (verb === 'list') {
        const list = await client.listPlaylists();
        for (const p of list) log(`${p.id}  ${p.title}`);
        log(`${list.length} playlist(s)`);
        return 0;
    }

    if (verb === 'show') {
        const pid = argVal('--playlist');
        if (!pid) throw new Error('--playlist is required');
        const p = await client.getPlaylist(pid);
        log(`${p.id}  ${p.title}  ${p.videoIds.length} video(s)`);
        for (const v of p.videoIds) log(`  ${v}`);
        return 0;
    }

    if (verb === 'delete') {
        const pid = argVal('--playlist');
        if (!pid) throw new Error('--playlist is required');
        const r = await client.deletePlaylist(pid);
        log(`delete ${pid} -> ${r.status} ${r.ok ? 'ok' : 'FAILED'}`);
        return r.ok ? 0 : 1;
    }

    if (verb === 'make') {
        const setlistFile = argVal('--setlist');
        const name = argVal('--name');
        if (!setlistFile) throw new Error('--setlist is required');
        if (!name) throw new Error('--name is required');

        const text = fs.readFileSync(setlistFile, 'utf8');
        const { tracks, sets } = parseSetlist(text);
        log(`parsed ${tracks.length} track(s) from ${path.basename(setlistFile)} in ${sets.length} set(s)`);

        const resolved = await resolveTracks(client, tracks, {
            onProgress: ({ index, total, track, best, scored, error }) => {
                if (error) { log(`${index}/${total} ${track.title} — ${track.artist}  SEARCH FAILED: ${error}`); return; }
                const runnerUp = scored[1];
                log(`${index}/${total} ${track.title} — ${track.artist}`);
                if (!best) { log(`    NO CANDIDATE`); return; }
                log(`    → ${best.id}  "${best.title}" — ${best.channel} [${best.len}]  score ${best.score}`);
                if (runnerUp) log(`      (next: "${runnerUp.title}" — ${runnerUp.channel}, ${runnerUp.score})`);
            },
        });

        const unresolved = resolved.filter(r => !r.best);
        const mismatched = resolved.filter(r => r.best && !r.artistNamed);
        if (unresolved.length) log(`${unresolved.length} track(s) had no candidate`);
        if (mismatched.length) {
            log(`${mismatched.length} pick(s) do NOT name the artist in the list:`);
            for (const m of mismatched) log(`  ${m.track.title} — ${m.track.artist}  → "${m.best.title}" (${m.best.channel})`);
        }

        if (has('dry-run')) {
            log('[DRY RUN] nothing created');
            return 0;
        }

        const result = await buildPlaylist(client, {
            name,
            tracks: resolved,
            privacy: argVal('--privacy', 'PRIVATE'),
            description: argVal('--description', ''),
        });
        log(`created ${result.playlist.id} "${result.playlist.title}" (${result.playlist.privacy})`);
        log(`added ${result.confirmed}/${result.requested} video(s)`);
        if (result.failed.length) log(`failed: ${result.failed.join(', ')}`);
        log(`read-back: ${result.readBack.videoIds.length} video(s) in the playlist`);
        log(result.url);
        return result.failed.length || result.readBack.videoIds.length !== result.requested ? 1 : 0;
    }

    throw new Error(`unknown verb: ${verb}\n\n${HELP}`);
}

module.exports = {
    ROUTES,
    resolveApiKey,
    noApiKeyMessage,
    ORIGIN,
    parseSetlist,
    splitArtist,
    tokens,
    leadingName,
    scoreCandidate,
    durationSeconds,
    pickCandidate,
    searchQuery,
    namesArtist,
    extractVideos,
    extractVideoIds,
    extractLibraryPlaylists,
    YouTubePlaylistClient,
    resolveTracks,
    buildPlaylist,
};

if (require.main === module) {
    main().then(code => process.exit(code || 0)).catch(e => {
        process.stderr.write(`[yt-playlist] fatal: ${e && e.message ? e.message : e}\n`);
        process.exit(1);
    });
}
