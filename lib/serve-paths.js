#!/usr/bin/env node
'use strict';
// lib/serve-paths.js — WHICH paths the static server may answer.
//
// WHY THIS EXISTS
//
//   The static server (lib/serve.js) is reachable from the local network
//   by design — the phone opens the dashboard over the Wi-Fi — and v1 of
//   it answered ANY path inside the repository root. A sweep on
//   2027-01-01 showed what that meant from the LAN: /.git/HEAD, the
//   credits database, the twin's handoff store, the launchd log, the
//   baseline, .claude/settings.json — and, the moment it is created,
//   data/twin/swarm-key, the shared secret that unlocks the swarm API.
//
//   So the static surface is now an ALLOWLIST of what the site needs,
//   not the whole repo minus a blocklist. This module is that list, as a
//   pure function — no socket, no fs — so it can be tested directly.
//
// THE RULES, IN ORDER
//
//   1. No path segment may start with a dot. That refuses .git, .claude,
//      .secrets-baseline.json, .env, .agent, .github — and also ".."
//      (which the old traversal check already blocked, but not the
//      dotfiles a direct GET could reach).
//   2. The site's own roots are served: pages/, assets/, vendor/, docs/,
//      twin-os/ (the root redirect mirror).
//   3. lib/ is served only one level deep (client modules: skin.js,
//      theme.js, mj-flags.js, mj-config.json …) and inside lib/render/
//      — not lib/story/media (the author's clips), not .venvs.
//   4. data/ is served ONLY for the exact catalog files the pages fetch.
//      The credits database, handoffs, the swarm key, prompts.json and
//      every other runtime file live under data/ and are NOT on the list.
//   5. Everything else (config/, logs/, scripts/, tools/, agents/, bin/,
//      prompts-inbox/, mj-input/ …) is not served at all.
//   6. Root-level *.html (the redirect stubs), *.md and the favicons are
//      served; nothing else at the root.
//
// The server checks BOTH the requested pathname and the resolved target's
// path relative to the doc root — the second is the belt to the first's
// braces.

/** Top-level directories the site has always served. */
const SITE_ROOTS = new Set(['pages', 'assets', 'vendor', 'docs', 'twin-os']);

/** The exact data/ files the pages (and the Twin OS shell) fetch. */
const DATA_ALLOW = new Set([
    'data/songs/catalog.json',
    'data/songs/catalog-jazz-solos.json',
    'data/flux/loops-catalog.json',
    'data/gallery/catalog.json',
    'data/jobs/catalog.json',
    'data/mj/index.json',
    'data/twin/state.json',
    'data/twin/media-manifest.json',
    'data/twin/toolset.json',
]);

/** Subdirectories of lib/ whose files the pages load at runtime. */
const LIB_SUBDIRS = new Set(['render']);

/** File types allowed at the repository root. */
const ROOT_FILE = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|md)|favicon\.(?:ico|svg))$/i;

/** Client module types allowed directly under lib/. */
const LIB_FILE = /\.(?:js|mjs|json)$/i;

function isServablePath(pathname) {
    if (typeof pathname !== 'string') return false;
    // Strip a query/fragment if a caller hands us a full path.
    const clean = pathname.split('?')[0].split('#')[0];
    if (clean.includes('\0') || clean.includes('\\')) return false;

    const segments = clean.split('/').filter(Boolean);
    if (segments.length === 0) return true;            // the root (index.html / listing)

    // Rule 1 — a dot is refused anywhere: dotfiles, dot-directories, "..".
    if (segments.some((s) => s.startsWith('.'))) return false;

    const first = segments[0];
    if (SITE_ROOTS.has(first)) return true;

    if (first === 'lib') {
        if (segments.length === 2) return LIB_FILE.test(segments[1]);
        if (segments.length >= 3 && LIB_SUBDIRS.has(segments[1])) return true;
        return false;
    }

    if (first === 'data') return DATA_ALLOW.has(segments.join('/'));

    if (segments.length === 1) return ROOT_FILE.test(first);

    return false;
}

/** Escape text for HTML — the directory listing puts the path in a heading. */
function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

module.exports = { isServablePath, escapeHtml, SITE_ROOTS, DATA_ALLOW, LIB_SUBDIRS };
