#!/usr/bin/env node
'use strict';
// lib/treblo-link.js — "paste a Treblo link": which project is it, and which
// of its tracks are the LIKED ones?
//
// THE LINK
//
//   The artist pastes the editor URL:
//     https://treblo.com/editor/<projectId>/<trackId>
//   The project id is the part that names the page. The track id is just the
//   one track that happened to be open — it is carried, not required.
//
//   Everything a human can paste is accepted as long as it names this same
//   shape: with or without the scheme, with or without www., trailing
//   slash, upper-case UUIDs, query string / hash. Anything else is refused
//   with a sentence that says what to paste instead.
//
// PURE: no network and no browser. The page-side half (reading the tracks
// through the signed-in session) is lib/treblo-page.js —
// pageProjectLikedTracks. The orchestration is tools/treblo-bulk.js `liked
// --url <link>`.

const UUID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID_SRC}$`, 'i');
const EDITOR_RE = new RegExp(`^/editor/(${UUID_SRC})(?:/(${UUID_SRC}))?/?$`, 'i');

/** Is this a well-formed UUID (the ids Treblo uses)? */
function isUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Parse a pasted Treblo link.
 *
 * @param {string} input
 * @returns {{ok: true, projectId: string, trackId: string|null, kind: 'editor', url: string}
 *          |{ok: false, reason: string, message: string}}
 */
function parseTrebloLink(input) {
    const raw = String(input === null || input === undefined ? '' : input).trim();
    if (!raw) {
        return { ok: false, reason: 'empty', message: 'Paste a Treblo link first.' };
    }
    if (raw.length > 2000) {
        return { ok: false, reason: 'too_long', message: 'That is not a link — it is too long.' };
    }

    let candidate = raw;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `https://${candidate}`;

    let u;
    try {
        u = new URL(candidate);
    } catch {
        return { ok: false, reason: 'bad_url', message: 'That is not a valid URL.' };
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        return { ok: false, reason: 'bad_url', message: 'That is not an http(s) link.' };
    }

    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'treblo.com') {
        return {
            ok: false,
            reason: 'not_treblo',
            message: `That is not a treblo.com link — the host is ${u.hostname}. Paste a link from treblo.com.`,
        };
    }

    const m = u.pathname.match(EDITOR_RE);
    if (!m) {
        return {
            ok: false,
            reason: 'bad_path',
            message: 'That treblo.com link is not an editor link — expected treblo.com/editor/<project-id>/<track-id>.',
        };
    }

    const projectId = m[1].toLowerCase();
    const trackId = m[2] ? m[2].toLowerCase() : null;
    return {
        ok: true,
        kind: 'editor',
        projectId,
        trackId,
        url: `https://treblo.com/editor/${projectId}${trackId ? `/${trackId}` : ''}`,
    };
}

/**
 * The liked (heart) tracks of ONE project.
 *
 * The library walk returns every liked track the account owns — the page
 * asks for the ones whose `projectId` is this project AND whose `favorite`
 * is true (the heart on the track).
 */
function selectLikedForProject(tracks, projectId) {
    const pid = String(projectId || '').toLowerCase();
    return (tracks || []).filter(
        (t) => t && t.favorite === true && String(t.projectId || '').toLowerCase() === pid
    );
}

module.exports = {
    parseTrebloLink,
    selectLikedForProject,
    isUuid,
};
