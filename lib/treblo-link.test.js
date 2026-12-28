#!/usr/bin/env node
'use strict';
// lib/treblo-link.test.js — "paste a Treblo link": which project, and which
// tracks are the liked ones.
//
// Two halves, neither needing a browser:
//   1. parseTrebloLink — the link the artist pastes. Forms that must work
//      (the editor URL with and without scheme/www/trailing slash, upper
//      case ids, query strings) and forms that must be refused with a
//      sentence that says what to paste instead.
//   2. pageProjectLikedTracks — the page-side walk, exercised in Node with
//      fetch stubbed: it walks ?liked=true with the cursor, keeps only
//      favorite === true AND the projectId of the link, and stops on the
//      last page.

const assert = require('node:assert');
const LINK = require('./treblo-link.js');
const BULK = require('./treblo-bulk.js');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
    if (cond) { passed++; console.log(`  ✓ ${name}`); }
    else { failed++; failures.push(`${name}${detail ? ': ' + detail : ''}`); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
function checkEq(name, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    check(name, a === e, a === e ? '' : `expected ${e}, got ${a}`);
}

const P = '74a040a5-6b32-4c2e-945c-812a27907429';
const T = '0b0fd4c5-f77a-401a-8955-9dc5e44ae8fd';
const THE_LINK = `https://treblo.com/editor/${P}/${T}`;

// ---------------------------------------------------------------------------
// 1. the link
// ---------------------------------------------------------------------------

{
    const r = LINK.parseTrebloLink(THE_LINK);
    check('the editor link the artist pastes is accepted', r.ok === true, r.message);
    checkEq('it carries the project id', r.projectId, P);
    checkEq('it carries the track id', r.trackId, T);
    checkEq('it normalises to the canonical editor url', r.url, THE_LINK);
    checkEq('its kind is editor', r.kind, 'editor');
}

{
    const cases = [
        ['no scheme', `treblo.com/editor/${P}/${T}`],
        ['http scheme', `http://treblo.com/editor/${P}/${T}`],
        ['www host', `https://www.treblo.com/editor/${P}/${T}`],
        ['trailing slash', `https://treblo.com/editor/${P}/${T}/`],
        ['query and hash', `https://treblo.com/editor/${P}/${T}?tab=lyrics#top`],
        ['upper-case ids', `https://treblo.com/editor/${P.toUpperCase()}/${T.toUpperCase()}`],
        ['whitespace around it', `  ${THE_LINK}  `],
    ];
    for (const [label, input] of cases) {
        const r = LINK.parseTrebloLink(input);
        check(`accepted: ${label}`, r.ok === true && r.projectId === P && r.trackId === T, r.message || JSON.stringify(r));
    }
    const noTrack = LINK.parseTrebloLink(`https://treblo.com/editor/${P}`);
    check('the editor link without a track id is accepted (trackId null)',
        noTrack.ok === true && noTrack.projectId === P && noTrack.trackId === null);
}

{
    const r = LINK.parseTrebloLink('');
    check('empty input is refused with a sentence', r.ok === false && r.reason === 'empty' && /paste/i.test(r.message));
}

{
    const bad = [
        ['another host', `https://example.com/editor/${P}/${T}`, 'not_treblo'],
        ['a lookalike host', `https://treblo.com.evil.example/editor/${P}/${T}`, 'not_treblo'],
        ['the library page', 'https://treblo.com/library', 'bad_path'],
        ['a non-uuid project id', 'https://treblo.com/editor/not-a-uuid', 'bad_path'],
        ['an extra path segment', `https://treblo.com/editor/${P}/${T}/extra`, 'bad_path'],
        ['a javascript: url', 'javascript:alert(1)', 'bad_url'],
    ];
    for (const [label, input, reason] of bad) {
        const out = LINK.parseTrebloLink(input);
        check(`refused: ${label} (${reason})`, out.ok === false && out.reason === reason, JSON.stringify(out));
        check(`  …with a sentence, not a code`, out.ok === false && typeof out.message === 'string' && out.message.length > 10);
    }
}

// ---------------------------------------------------------------------------
// 2. the liked-for-project selection (pure)
// ---------------------------------------------------------------------------

{
    const tracks = [
        { trackId: 'a', favorite: true, projectId: P },
        { trackId: 'b', favorite: true, projectId: 'other-project' },
        { trackId: 'c', favorite: false, projectId: P },
        { trackId: 'd', favorite: true, projectId: P.toUpperCase() },
        null,
    ];
    const picked = LINK.selectLikedForProject(tracks, P).map((t) => t.trackId);
    checkEq('selectLikedForProject keeps only heart-on tracks of THIS project', picked, ['a', 'd']);
}

// ---------------------------------------------------------------------------
// 3. the page-side walk (Node, fetch stubbed — no browser, no network)
// ---------------------------------------------------------------------------

async function runPageWalk() {
    const realFetch = global.fetch;
    const calls = [];
    const PAGES = {
        '': {
            data: { trackIds: ['t1', 't2', 't3'], nextCursor: 'cursor-2' },
            entities: {
                tracks: {
                    t1: { favorite: true, projectId: P, title: 'Liked One', duration: 120 },
                    t2: { favorite: true, projectId: 'another-project', title: 'Elsewhere', duration: 100 },
                    t3: { favorite: false, projectId: P, title: 'Not Liked', duration: 90 },
                },
            },
        },
        'cursor-2': {
            data: { trackIds: ['t4', 't5'], nextCursor: null },
            entities: {
                tracks: {
                    t4: { favorite: true, projectId: P, title: 'Liked Two', duration: 140 },
                    t5: { favorite: true, projectId: P, title: 'Liked Three', duration: 160 },
                },
            },
        },
    };
    global.fetch = async (url) => {
        calls.push(String(url));
        const u = new URL(String(url));
        const cursor = u.searchParams.get('cursor') || '';
        const page = PAGES[cursor];
        if (!page) return { ok: false, status: 404, async json() { return {}; } };
        return { ok: true, status: 200, async json() { return page; } };
    };
    try {
        const res = await BULK.pageProjectLikedTracks({ projectId: P, pageSize: 50 });
        check('the walk succeeds over two pages', res.ok === true && res.liked.length === 3, JSON.stringify(res));
        checkEq('it keeps the heart-on tracks of this project only',
            res.liked.map((t) => t.trackId), ['t1', 't4', 't5']);
        checkEq('it counts every id it saw', res.seen, 5);
        check('it asked with liked=true and a pageSize', calls.length === 2
            && calls[0].includes('/api/v1/tracks') && calls[0].includes('liked=true') && calls[0].includes('pageSize=50')
            && calls[1].includes('cursor=cursor-2'), calls.join(' '));
        checkEq('the liked track carries its title', res.liked[0].title, 'Liked One');

        const noProject = await BULK.pageProjectLikedTracks({});
        check('a missing projectId is refused without fetching', noProject.ok === false && noProject.reason === 'no_project_id');

        global.fetch = async () => ({ ok: false, status: 403, async json() { return {}; } });
        const denied = await BULK.pageProjectLikedTracks({ projectId: P });
        check('an HTTP failure is reported as a reason, not a throw',
            denied.ok === false && denied.reason === 'http_403', JSON.stringify(denied));
    } finally {
        global.fetch = realFetch;
    }
}

runPageWalk().then(() => {
    console.log(`\n[treblo-link.test] passed: ${passed}, failed: ${failed}`);
    if (failed) failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(failed ? 1 : 0);
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
