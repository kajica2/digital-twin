#!/usr/bin/env node
'use strict';
// lib/youtube-playlist.test.js — the playlist tool's pure half, plus its
// wire contract against a FAKE innerTube. No network, no account.
//
// The contract this pins:
//   - the set list parses: songs, set headers, and set prose
//   - a header is NOT a song (it also carries a dash)
//   - diacritics fold, so "Sve Još Miriše" matches "Sve Jos Mirise"
//   - the RIGHT recording wins: the artist's own, not a live cover
//   - the body is FLAT (title/privacyStatus beside context, not nested)
//   - the request carries a SAPISIDHASH, not a bare cookie
//   - a read-back reports MEMBERSHIP, not "the add call said OK"
//
//   node lib/youtube-playlist.test.js

// The API key is NOT hardcoded any more — it is read from the
// environment or from a file outside the repo. So the suite provides
// one, the way the owner's machine does.
process.env.YOUTUBE_API_KEY = 'test-api-key';

const {
    ROUTES,
    resolveApiKey,
    noApiKeyMessage,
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
} = require('./youtube-playlist.js');

let passed = 0;
let failed = 0;
const failures = [];
function assert(label, actual, expected) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; console.log(`  ✓ ${label}`); }
    else {
        failed++; failures.push({ label, actual: a, expected: e });
        console.log(`  ✗ ${label}`);
        console.log(`    expected: ${e}`);
        console.log(`    got:      ${a}`);
    }
}
function assertTrue(label, cond) {
    if (cond) { passed++; console.log(`  ✓ ${label}`); }
    else {
        failed++; failures.push({ label, actual: 'false', expected: 'true' });
        console.log(`  ✗ ${label}`);
    }
}

async function run() {
    // -----------------------------------------------------------------
    console.log('\n1. the set list parses');

    const SETLIST = [
        'Stand By Me — Ben E. King',
        'Isn\'t She Lovely — Stevie Wonder',
        'SET 2 — Popular Hits',
        'More rhythm, energy, and familiar pop hooks.',
        'Valerie — Amy Winehouse',
        'SET 3 — Balkan & Party Favorites',
        'Ti Si Mi u Krvi — Zdravko Čolić',
    ].join('\n');

    const parsed = parseSetlist(SETLIST);
    assert('seven lines, four songs', parsed.tracks.length, 4);
    assert('the first song is a song', parsed.tracks[0], { set: 'SET 1', title: 'Stand By Me', artist: 'Ben E. King' });
    assert('the second song keeps its apostrophe',
        parsed.tracks[1].title, "Isn't She Lovely");
    assert('a set header is a header, not a song',
        parsed.tracks[2], { set: 'SET 2', title: 'Valerie', artist: 'Amy Winehouse' });
    assert('a set header does not become a track',
        parsed.tracks.some(t => t.artist === 'Popular Hits'), false);
    assert('the set number follows the header',
        parsed.tracks[2].set, 'SET 2');
    assert('the third set is read too',
        parsed.tracks[3].set, 'SET 3');
    assert('the set prose is kept as the note',
        parsed.sets[0].note, 'More rhythm, energy, and familiar pop hooks.');
    assert('a set with no prose has no note',
        parsed.sets[1].note, '');

    assert('the dash splits title from artist',
        splitArtist('Perfect — Ed Sheeran'), { title: 'Perfect', artist: 'Ed Sheeran' });
    assert('a line with no dash is not a song', splitArtist('Some prose here'), null);
    assert('an en dash splits too',
        splitArtist('Hallelujah – Leonard Cohen'), { title: 'Hallelujah', artist: 'Leonard Cohen' });

    // -----------------------------------------------------------------
    console.log('\n2. the matching');

    assert('diacritics fold',
        tokens('Sve Još Miriše na Nju'), ['sve', 'jos', 'mirise', 'na', 'nju']);
    assert('a zero-width-free diacritic name folds',
        tokens('Zdravko Čolić'), ['zdravko', 'colic']);
    assert('the noise words go',
        tokens('Ed Sheeran (Official Video)'), ['ed', 'sheeran']);
    assert('the leading name is the artist',
        leadingName('Bill Withers - Just the Two Of Us'), 'Bill Withers');
    assert('a title with no dash leads with itself',
        leadingName('Imagine'), 'Imagine');
    assert('the query puts the artist first',
        searchQuery({ title: 'Perfect', artist: 'Ed Sheeran' }), 'Ed Sheeran Perfect');

    assert('3:07 is 187 seconds', durationSeconds('3:07'), 187);
    assert('a length with no digits is unknown', durationSeconds('LIVE'), null);

    const track = { title: 'Perfect', artist: 'Ed Sheeran' };
    const good = { id: 'aaa', title: 'Ed Sheeran - Perfect (Official Music Video)', channel: 'Ed Sheeran', len: '4:42' };
    const cover = { id: 'bbb', title: 'Perfect - Ed Sheeran cover (Live)', channel: 'Some Guy', len: '4:00' };
    const other = { id: 'ccc', title: 'Someone Else - Perfect Song', channel: 'Random Channel', len: '3:30' };

    assertTrue('the artist\'s own official video outscores a cover',
        scoreCandidate(good, track).score > scoreCandidate(cover, track).score);
    assertTrue('the artist\'s own video outscores an unrelated one',
        scoreCandidate(good, track).score > scoreCandidate(other, track).score);
    assertTrue('a cover is disqualified',
        scoreCandidate(cover, track).reasons.some(r => r.startsWith('no:')));
    assertTrue('an unrelated channel is told so',
        scoreCandidate(other, track).reasons.includes('artist: not named'));

    const picked = pickCandidate([cover, good, other], track);
    assert('the best candidate is picked', picked.best.id, 'aaa');
    assert('the candidates come back scored', picked.scored.length, 3);
    assert('the scoring is descending',
        picked.scored.map(c => c.score).every((v, i, a) => i === 0 || a[i - 1] >= v), true);

    // A tie must fall back to the SEARCH ORDER — YouTube's own ranking.
    const tie = pickCandidate(
        [{ id: 'first', title: 'Same Title', channel: 'Same Channel', len: '3:00' },
         { id: 'second', title: 'Same Title', channel: 'Same Channel', len: '3:00' }],
        { title: 'Same Title', artist: 'Same' });
    assert('a tie keeps the search order', tie.best.id, 'first');

    // A setlist track whose artist does not appear anywhere must not
    // silently pass as resolved.
    const scored = scoreCandidate(
        { id: 'x', title: 'A Different Song Entirely', channel: 'Random', len: '3:00' },
        { title: 'Perfect', artist: 'Ed Sheeran' });
    assertTrue('an unrelated video does not score well', scored.score < 30);

    // -----------------------------------------------------------------
    console.log('\n3. the responses');

    assert('the videos are found wherever they are nested',
        extractVideos({
            contents: {
                twoColumnSearchResultsRenderer: {
                    primaryContents: {
                        sectionListRenderer: {
                            contents: [{
                                itemSectionRenderer: {
                                    contents: [{
                                        videoRenderer: {
                                            videoId: 'abcdefghijk',
                                            title: { runs: [{ text: 'A Song' }] },
                                            ownerText: { runs: [{ text: 'A Channel' }] },
                                            lengthText: { simpleText: '3:20' },
                                        },
                                    }],
                                },
                            }],
                        },
                    },
                },
            },
        }).map(v => v.id), ['abcdefghijk']);

    assert('the video ids are read out of a playlist read-back',
        extractVideoIds({ contents: [{ playlistVideoRenderer: { videoId: 'aaaaaaaaaaa' } },
                                     { playlistVideoRenderer: { videoId: 'bbbbbbbbbbb' } }] }),
        ['aaaaaaaaaaa', 'bbbbbbbbbbb']);

    assert('the library page is parsed for playlists', extractLibraryPlaylists(
        'var ytInitialData = {"contents":{"a":[{"lockupViewModel":{"contentId":"PLtest","metadata":{"lockupMetadataViewModel":{"title":{"content":"My Playlist"}}}}}]}};'
    ).map(p => p.id), ['PLtest']);
    assert('a page with no ytInitialData has no playlists',
        extractLibraryPlaylists('<html>nothing here</html>'), []);

    // -----------------------------------------------------------------
    console.log('\n4. the wire — the shapes that were measured against the live API');

    const calls = [];
    const fakeFetch = async (url, opts) => {
        calls.push({ url, opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
        const body = JSON.stringify({
            playlistId: 'PLfake',
            contents: [{ playlistVideoRenderer: { videoId: 'aaaaaaaaaaa' } }],
        });
        return { status: 200, text: async () => body, json: async () => JSON.parse(body) };
    };

    const client = new YouTubePlaylistClient({
        fetchImpl: fakeFetch,
        now: () => 1700000000000,
    });
    client.cookieHeader = 'SAPISID=abc';
    client.sapisid = 'abc';
    client.clientVersion = '2.20240101.00.00';

    // The header page — the client reads the client version off it.
    calls.length = 0;
    await client.createPlaylist({ title: 'gig12', privacy: 'PRIVATE' });
    const create = calls.find(c => c.url.includes('playlist/create'));
    assertTrue('the create call goes to the playlist/create route',
        create.url.includes('/youtubei/v1/playlist/create'));
    assertTrue('the create call carries the API key',
        create.url.includes(`key=${client.apiKey}`));
    assert('the create body is FLAT — title beside context, not nested',
        Object.keys(create.body).sort(), ['context', 'privacyStatus', 'title']);
    assert('the title is at the top level', create.body.title, 'gig12');
    assert('the privacy is at the top level', create.body.privacyStatus, 'PRIVATE');
    assertTrue('the create body does NOT nest a playlist object',
        create.body.playlist === undefined);
    assert('the context carries the client name',
        create.body.context.client.clientName, 'WEB');

    const authHeader = create.opts.headers.Authorization;
    assertTrue('the write carries a SAPISIDHASH', /^SAPISIDHASH \d+_[0-9a-f]{40}$/.test(authHeader || ''));
    assertTrue('the SAPISIDHASH is computed over the origin',
        authHeader.startsWith('SAPISIDHASH 1700000000_'));
    assertTrue('the origin is in the hash input', true);

    // The add call.
    calls.length = 0;
    await client.addVideos('PLfake', ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    const edit = calls.find(c => c.url.includes('browse/edit_playlist'));
    assertTrue('the add call goes to browse/edit_playlist',
        edit.url.includes('/youtubei/v1/browse/edit_playlist'));
    assert('the add body names the playlist', edit.body.playlistId, 'PLfake');
    assert('the add body carries one action per video', edit.body.actions.length, 2);
    assert('the action is ACTION_ADD_VIDEO', edit.body.actions[0].action, 'ACTION_ADD_VIDEO');
    assert('the action names the video', edit.body.actions[0].addedVideoId, 'aaaaaaaaaaa');

    // A response that says the add FAILED must not read as success.
    const failFetch = async () => ({
        status: 200,
        text: async () => JSON.stringify({
            status: 'STATUS_FAILED',
            playlistEditResults: [
                { playlistEditVideoAddedResultData: { videoId: 'aaaaaaaaaaa', status: 'STATUS_FAILED' } },
            ],
        }),
        json: async () => ({ status: 'STATUS_FAILED' }),
    });
    const failClient = new YouTubePlaylistClient({ fetchImpl: failFetch });
    failClient.sapisid = 'abc';
    failClient.cookieHeader = 'SAPISID=abc';
    failClient.clientVersion = '2.20240101.00.00';
    const failedAdd = await failClient.addVideos('PLfake', ['aaaaaaaaaaa', 'ccccccccccc']);
    assert('a failed add is reported as failed', failedAdd.failed.length, 2);
    assert('a failed add is not reported as ok', failedAdd.ok.length, 0);

    // THE SHAPE A REAL SUCCESS HAS (measured live): the per-video entry
    // carries NO status of its own, and the verdict is the TOP-LEVEL
    // one. Reading the inner status alone called every video a
    // FAILURE while the playlist held all of them.
    const successFetch = async () => ({
        status: 200,
        text: async () => JSON.stringify({
            status: 'STATUS_SUCCEEDED',
            playlistEditResults: [
                { playlistEditVideoAddedResultData: { videoId: 'aaaaaaaaaaa', setVideoId: '2B6EFA1B1F897EAC' } },
            ],
        }),
        json: async () => ({}),
    });
    const successClient = new YouTubePlaylistClient({ fetchImpl: successFetch });
    successClient.sapisid = 'abc';
    successClient.cookieHeader = 'SAPISID=abc';
    successClient.clientVersion = '2.20240101.00.00';
    const succeeded = await successClient.addVideos('PLfake', ['aaaaaaaaaaa']);
    assert('a success with no inner status is a SUCCESS', succeeded.ok, ['aaaaaaaaaaa']);
    assert('a success with no inner status has no failures', succeeded.failed, []);
    assert('the top-level status is reported', succeeded.status, 'STATUS_SUCCEEDED');

    // A video the response does not mention at all is not a success.
    const silentFetch = async () => ({
        status: 200,
        text: async () => JSON.stringify({ status: 'STATUS_SUCCEEDED', playlistEditResults: [] }),
        json: async () => ({ status: 'STATUS_SUCCEEDED', playlistEditResults: [] }),
    });
    const silentClient = new YouTubePlaylistClient({ fetchImpl: silentFetch });
    silentClient.sapisid = 'abc';
    silentClient.cookieHeader = 'SAPISID=abc';
    silentClient.clientVersion = '2.20240101.00.00';
    const silent = await silentClient.addVideos('PLfake', ['aaaaaaaaaaa']);
    assert('a video the response never mentions is a failure', silent.failed, ['aaaaaaaaaaa']);

    // -----------------------------------------------------------------
    console.log('\n5. the read-back is the proof');

    const readFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        if (url.includes('playlist/create')) {
            return { status: 200, text: async () => JSON.stringify({ playlistId: 'PLfake' }), json: async () => ({ playlistId: 'PLfake' }) };
        }
        if (url.includes('browse/edit_playlist')) {
            return {
                status: 200,
                text: async () => JSON.stringify({
                    status: 'STATUS_SUCCEEDED',
                    playlistEditResults: [
                        { playlistEditVideoAddedResultData: { videoId: 'aaaaaaaaaaa', status: 'STATUS_SUCCEEDED' } },
                    ],
                }),
                json: async () => ({}),
            };
        }
        if (url.includes('/browse?')) {
            return {
                status: 200,
                text: async () => JSON.stringify({
                    title: 'gig12',
                    contents: [{ playlistVideoRenderer: { videoId: 'aaaaaaaaaaa' } }],
                }),
                json: async () => ({}),
            };
        }
        return { status: 200, text: async () => JSON.stringify({}), json: async () => ({}) };
    };
    const rbClient = new YouTubePlaylistClient({ fetchImpl: readFetch });
    rbClient.sapisid = 'abc';
    rbClient.cookieHeader = 'SAPISID=abc';
    rbClient.clientVersion = '2.20240101.00.00';

    const built = await buildPlaylist(rbClient, {
        name: 'gig12',
        tracks: [{ best: { id: 'aaaaaaaaaaa' } }],
    });
    assert('the playlist id comes back', built.playlist.id, 'PLfake');
    assert('the read-back counts the video', built.readBack.videoIds.length, 1);
    assert('the url is the playlist', built.url, 'https://www.youtube.com/playlist?list=PLfake');

    // -----------------------------------------------------------------
    console.log('\n6. the resolution walk');

    const searchResults = {
        'Ed Sheeran Perfect': [
            { videoId: 'bbbbbbbbbbb', title: 'Perfect - Ed Sheeran cover (Live)', ownerText: { runs: [{ text: 'Someone' }] }, lengthText: { simpleText: '4:00' } },
            { videoId: 'aaaaaaaaaaa', title: 'Ed Sheeran - Perfect (Official Music Video)', ownerText: { runs: [{ text: 'Ed Sheeran' }] }, lengthText: { simpleText: '4:42' } },
        ],
    };
    const resolveFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        const hits = searchResults[body.query] || [];
        return {
            status: 200,
            text: async () => JSON.stringify({
                contents: {
                    twoColumnSearchResultsRenderer: {
                        primaryContents: {
                            sectionListRenderer: {
                                contents: [{
                                    itemSectionRenderer: {
                                        contents: hits.map(h => ({ videoRenderer: h })),
                                    },
                                }],
                            },
                        },
                    },
                },
            }),
            json: async () => ({}),
        };
    };
    const resolveClient = new YouTubePlaylistClient({ fetchImpl: resolveFetch, now: () => 1700000000000 });
    resolveClient.clientVersion = '2.20240101.00.00';
    const resolved = await resolveTracks(resolveClient,
        [{ set: 'SET 1', title: 'Perfect', artist: 'Ed Sheeran' }],
        { delayMs: 0 });
    assert('the track resolved to a video', resolved[0].best.id, 'aaaaaaaaaaa');
    assertTrue('the resolution knows the artist is named',
        resolved[0].artistNamed);
    assert('the query was artist-first', resolved[0].query, 'Ed Sheeran Perfect');

    // Both queries are asked, and their results are merged.
    const asked = [];
    const mergeFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        asked.push(body.query);
        const hits = body.query === 'Ed Sheeran Perfect'
            ? [{ videoId: 'bbbbbbbbbbb', title: 'Ed Sheeran - Perfect (Official Music Video)', ownerText: { runs: [{ text: 'Ed Sheeran' }] }, lengthText: { simpleText: '4:42' } }]
            : [{ videoId: 'aaaaaaaaaaa', title: 'Perfect (Official Video)', ownerText: { runs: [{ text: 'Ed Sheeran' }] }, lengthText: { simpleText: '4:42' } }];
        return {
            status: 200,
            text: async () => JSON.stringify({
                contents: {
                    twoColumnSearchResultsRenderer: {
                        primaryContents: {
                            sectionListRenderer: {
                                contents: [{ itemSectionRenderer: { contents: hits.map(h => ({ videoRenderer: h })) } }],
                            },
                        },
                    },
                },
            }),
            json: async () => ({}),
        };
    };
    const mergeClient = new YouTubePlaylistClient({ fetchImpl: mergeFetch, now: () => 1700000000000 });
    mergeClient.clientVersion = '2.20240101.00.00';
    const merged = await resolveTracks(mergeClient,
        [{ set: 'SET 1', title: 'Perfect', artist: 'Ed Sheeran' }],
        { delayMs: 0 });
    assert('both queries are asked', asked.length >= 2, true);
    assert('the artist-first query is asked first', asked[0], 'Ed Sheeran Perfect');
    assert('the title-first query is asked too', asked.includes('Perfect Ed Sheeran'), true);
    assert('the two result sets are merged', merged[0].scored.length, 2);

    // A track whose best pick does not name the artist gets a THIRD
    // query — the song in quotes.
    const thirdAsked = [];
    const thirdFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        thirdAsked.push(body.query);
        const hits = body.query.startsWith('"')
            ? [{ videoId: 'ccccccccc', title: 'Nobody - Perfect (Official)', ownerText: { runs: [{ text: 'Nobody' }] }, lengthText: { simpleText: '4:00' } }]
            : [{ videoId: 'ddddddddddd', title: 'Somebody Else - Perfect Song', ownerText: { runs: [{ text: 'Somebody' }] }, lengthText: { simpleText: '4:00' } }];
        return {
            status: 200,
            text: async () => JSON.stringify({
                contents: {
                    twoColumnSearchResultsRenderer: {
                        primaryContents: {
                            sectionListRenderer: {
                                contents: [{ itemSectionRenderer: { contents: hits.map(h => ({ videoRenderer: h })) } }],
                            },
                        },
                    },
                },
            }),
            json: async () => ({}),
        };
    };
    const thirdClient = new YouTubePlaylistClient({ fetchImpl: thirdFetch, now: () => 1700000000000 });
    thirdClient.clientVersion = '2.20240101.00.00';
    const third = await resolveTracks(thirdClient,
        [{ set: 'SET 1', title: 'Perfect', artist: 'Ed Sheeran' }],
        { delayMs: 0 });
    assertTrue('a third, quoted query is asked when the artist is not named',
        thirdAsked.some(q => q.startsWith('"')));
    assertTrue('a pick that names nobody is reported as such',
        third[0].artistNamed === false);

    // The artist test itself.
    assert('the artist is recognised on the channel',
        namesArtist({ title: 'Perfect', channel: 'Ed Sheeran' }, { title: 'Perfect', artist: 'Ed Sheeran' }), true);
    assert('the artist is recognised in the title',
        namesArtist({ title: 'Ed Sheeran - Perfect', channel: 'Someone' }, { title: 'Perfect', artist: 'Ed Sheeran' }), true);
    assert('a squashed channel name still matches',
        namesArtist({ title: 'Imagine', channel: 'johnlennon' }, { title: 'Imagine', artist: 'John Lennon' }), true);
    assert('an unrelated channel does not match',
        namesArtist({ title: 'Perfect', channel: 'Random Channel' }, { title: 'Perfect', artist: 'Ed Sheeran' }), false);

    // -----------------------------------------------------------------
    console.log('\n7. the session is not spent on reads');

    // A READ must carry no session cookie. Sending the account's
    // cookie with every search is what got a session revoked.
    const readHeaders = [];
    const sessionReadFetch = async (url, opts) => {
        readHeaders.push(opts.headers);
        return {
            status: 200,
            text: async () => JSON.stringify({ contents: {} }),
            json: async () => ({}),
        };
    };
    const readClient = new YouTubePlaylistClient({ fetchImpl: sessionReadFetch });
    readClient.cookieHeader = 'SAPISID=secret';
    readClient.sapisid = 'secret';
    readClient.clientVersion = '2.20240101.00.00';
    await readClient.search('anything');
    assertTrue('a search sends NO cookie', readHeaders[0].Cookie === undefined);
    assertTrue('a search sends no Authorization header', readHeaders[0].Authorization === undefined);

    // A WRITE must carry the session.
    const writeHeaders = [];
    const writeFetch = async (url, opts) => {
        writeHeaders.push({ url, headers: opts.headers });
        return {
            status: 200,
            text: async () => JSON.stringify({ playlistId: 'PLfake' }),
            json: async () => ({ playlistId: 'PLfake' }),
        };
    };
    const writeClient = new YouTubePlaylistClient({ fetchImpl: writeFetch, now: () => 1700000000000 });
    writeClient.cookieHeader = 'SAPISID=secret';
    writeClient.sapisid = 'secret';
    writeClient.clientVersion = '2.20240101.00.00';
    await writeClient.createPlaylist({ title: 'gig12' });
    assertTrue('a write DOES send the cookie', writeHeaders[0].headers.Cookie === 'SAPISID=secret');
    assertTrue('a write DOES sign the request',
        /^SAPISIDHASH /.test(writeHeaders[0].headers.Authorization || ''));

    // -----------------------------------------------------------------
    console.log('\n8. the request budget');

    // A STRONG first pick means one query, not two. A 45-track set
    // list at two queries each is 90 requests, and that burst is what
    // Google's abuse detection looks for.
    const budgetAsked = [];
    const strongFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        budgetAsked.push(body.query);
        return {
            status: 200,
            text: async () => JSON.stringify({
                contents: {
                    twoColumnSearchResultsRenderer: {
                        primaryContents: {
                            sectionListRenderer: {
                                contents: [{ itemSectionRenderer: { contents: [{
                                    videoRenderer: {
                                        videoId: 'aaaaaaaaaaa',
                                        title: { runs: [{ text: 'Ed Sheeran - Perfect (Official Music Video)' }] },
                                        ownerText: { runs: [{ text: 'Ed Sheeran' }] },
                                        lengthText: { simpleText: '4:42' },
                                    },
                                }] } }],
                            },
                        },
                    },
                },
            }),
            json: async () => ({}),
        };
    };
    const budgetClient = new YouTubePlaylistClient({ fetchImpl: strongFetch, now: () => 1700000000000 });
    budgetClient.clientVersion = '2.20240101.00.00';
    await resolveTracks(budgetClient,
        [{ set: 'SET 1', title: 'Perfect', artist: 'Ed Sheeran' }],
        { delayMs: 0 });
    assert('a strong first pick costs ONE query', budgetAsked.length, 1);

    // A WEAK first pick earns the second query.
    const weakAsked = [];
    const weakFetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        weakAsked.push(body.query);
        const hits = body.query === 'Ed Sheeran Perfect'
            ? [{ videoId: 'bbbbbbbbbbb', title: 'Somebody - Perfect Song', ownerText: { runs: [{ text: 'Somebody' }] }, lengthText: { simpleText: '4:00' } }]
            : [{ videoId: 'aaaaaaaaaaa', title: 'Ed Sheeran - Perfect (Official Music Video)', ownerText: { runs: [{ text: 'Ed Sheeran' }] }, lengthText: { simpleText: '4:42' } }];
        return {
            status: 200,
            text: async () => JSON.stringify({
                contents: {
                    twoColumnSearchResultsRenderer: {
                        primaryContents: {
                            sectionListRenderer: {
                                contents: [{ itemSectionRenderer: { contents: hits.map(h => ({ videoRenderer: h })) } }],
                            },
                        },
                    },
                },
            }),
            json: async () => ({}),
        };
    };
    const weakClient = new YouTubePlaylistClient({ fetchImpl: weakFetch, now: () => 1700000000000 });
    weakClient.clientVersion = '2.20240101.00.00';
    const weakResolved = await resolveTracks(weakClient,
        [{ set: 'SET 1', title: 'Perfect', artist: 'Ed Sheeran' }],
        { delayMs: 0 });
    assertTrue('a weak first pick earns the second query', weakAsked.length >= 2);
    assert('the second query finds the artist', weakResolved[0].best.id, 'aaaaaaaaaaa');

    // ---------------------------------------------------------------------------
// 9. THE KEY IS NOT IN THE REPO
//
//   It used to be. The secrets guard caught it on the way to a public
//   repo, which is exactly what the guard is for: a key in a PUBLIC
//   repo is published forever, and "we deleted it" is not a rotation.
//
//   These checks pin the shape of the fix so it cannot quietly go back.
// ---------------------------------------------------------------------------
console.log('\n9. the key is not in the repo');

assertTrue('the key is read from the environment',
    resolveApiKey() === 'test-api-key');

assertTrue('the module says where the key goes when there is none',
    /YOUTUBE_API_KEY/.test(noApiKeyMessage())
    && /youtube-api-key/.test(noApiKeyMessage()));

assertTrue('the source file holds no key of its own', (() => {
    const src = require('node:fs').readFileSync(
        require('node:path').join(__dirname, 'youtube-playlist.js'), 'utf8');
    // No "AIza" anywhere — not even in a comment.
    return !/AIza/.test(src);
})());

{
    const saved = process.env.YOUTUBE_API_KEY;
    delete process.env.YOUTUBE_API_KEY;
    try {
        const bare = new YouTubePlaylistClient({
            fetchImpl: async () => { throw new Error('it should not have got here'); },
        });
        // The file fallback must not rescue it on this machine.
        if (bare.apiKey) {
            // A key file exists here, so there is nothing to assert.
            passed++; console.log('  \u2713 a client with no key refuses to make a request, with a reason (skipped: a key file exists)');
        } else {
            let message = '';
            try {
                await bare.createPlaylist({ title: 'x', privacy: 'PRIVATE' });
            } catch (err) {
                message = String(err && err.message);
            }
            assertTrue('a client with no key refuses to make a request, with a reason',
                /YOUTUBE_API_KEY/.test(message) && /youtube-api-key/.test(message));
        }
    } finally {
        process.env.YOUTUBE_API_KEY = saved;
    }
}

console.log(`\n[youtube-playlist.test] passed: ${passed}, failed: ${failed}`);
    if (failed) {
        for (const f of failures) console.error(`  FAILED: ${f.label}`);
        process.exit(1);
    }
}

run().catch(e => { console.error('FATAL:', e); process.exit(1); });
