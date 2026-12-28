#!/usr/bin/env node
'use strict';
// lib/gumroad-login.js
//
// Mint a Gumroad seller session by walking the X-OAuth login flow.
//
// WHY THIS EXISTS
//
// The twin needs an authenticated Gumroad session to create products. There
// is no API token on this machine and no OAuth application on the account,
// so the session-cookie path is the only one available.
//
// The session cannot be scraped out of a browser cookie store either: only
// Comet holds gumroad.com cookies on this machine, and those belong to a
// DIFFERENT Gumroad account (seller 7729096936913, USD, zero products) than
// the storefront the repo ships against (seller 5952229292192 =
// kaidjuric.gumroad.com, EUR). Picking the wrong jar is worse than having
// none: it writes to the wrong storefront.
//
// So this module reproduces the login flow itself:
//
//   1. GET  gumroad.com/login          -> CSRF token
//   2. POST gumroad.com/users/auth/twitter -> redirects to X's authorize page
//   3. GET  x.com/oauth/authenticate   -> X's CSRF token (uses the X session)
//   4. POST x.com/oauth/authorize      -> HTML carrying the callback URL
//   5. GET  gumroad.com/users/auth/twitter/callback -> the new session cookie
//
// The X session itself comes from the twin's existing X capture module
// (lib/x-cookie-capture.js -> ~/.x-cookies.txt). This module does NOT read
// any browser cookie database: it consumes a jar file that already exists.
//
// The output jar is written OUTSIDE the repo (~/.gumroad-cookies.txt, mode
// 600). .gitignore also carries a `*-cookies.txt` rule as a second line of
// defence.
//
// Usage:
//   node lib/gumroad-login.js                 # write ~/.gumroad-cookies.txt
//   node lib/gumroad-login.js --out <file>    # write somewhere else
//   node lib/gumroad-login.js --x-cookies <file>
//   node lib/gumroad-login.js --check         # is the current jar usable?
//
// Pure Node, no deps.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseNetscape } = require('./x-cookies.js');

const GUMROAD_ORIGIN = 'https://gumroad.com';
const DEFAULT_OUT = path.join(process.env.HOME || '', '.gumroad-cookies.txt');
const DEFAULT_X_COOKIES = path.join(process.env.HOME || '', '.x-cookies.txt');

function log(msg) { process.stdout.write(`[gumroad-login] ${msg}\n`); }
function warn(msg) { process.stderr.write(`[gumroad-login] ${msg}\n`); }

// X's login form, in the shapes it has shipped: the flow URL, the redirect
// query, the form action, and the two button labels.
const LOGIN_WALL_RE = /(\/i\/flow\/login|\/login\?redirect|action="[^"]*\/i\/flow\/login"|>Log in to X<|>Sign in to X<|Log in to continue)/i;

// The Gumroad callback, as it appears in an ALREADY-AUTHORIZED page: a
// meta refresh and a "click here to continue" link. HTML carries the query
// separator as `&amp;`, so the match has to be unescaped before use.
const CALLBACK_RE = /https:\/\/gumroad\.com\/users\/auth\/twitter\/callback[^"'\s<]*/;

/**
 * First capture group of the first pattern that matches.
 */
function firstCapture(html, patterns) {
    for (const re of patterns) {
        const m = html.match(re);
        if (m && m[1]) return m[1];
    }
    return null;
}

function unescapeHtml(s) {
    return String(s)
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

/**
 * The Gumroad callback URL in a page, unescaped, or null.
 */
function findCallback(html) {
    const m = String(html || '').match(CALLBACK_RE);
    return m ? unescapeHtml(m[0]) : null;
}

/**
 * The AUTHORIZE form, and only that form.
 *
 * The page also carries a SIGN-OUT form with its own authenticity_token.
 * Reading a token off the page as a whole therefore picks up the logout
 * form's token, and posting that as the "accept" is a logout — which is
 * exactly what happened: the accept POST came back 302 with no callback.
 *
 * So the form is identified by the one thing only the authorize form has —
 * a hidden `oauth_token` input — and the token is read from inside it.
 *
 * @returns {{action: string|null, token: string|null, oauthToken: string}|null}
 */
function readAuthorizeForm(html) {
    const forms = String(html || '').match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) || [];
    for (const form of forms) {
        const oauthToken = firstCapture(form, [
            /name="oauth_token"[^>]*value="([^"]+)"/,
            /value="([^"]+)"[^>]*name="oauth_token"/,
        ]);
        if (!oauthToken) continue;
        const action = (form.match(/<form\b[^>]*\baction="([^"]*)"/i) || [])[1] || null;
        const token = firstCapture(form, [
            /name="authenticity_token"[^>]*value="([^"]+)"/,
            /value="([^"]+)"[^>]*name="authenticity_token"/,
        ]);
        return { action: action ? unescapeHtml(action) : null, token, oauthToken };
    }
    return null;
}

/**
 * Read X's authorize page.
 *
 * The first version of this check was one string — /screen_name/ — and its
 * failure was reported as "the X session is stale". That was a guess: the
 * real page is logged in (body class `logged-in`, the account's name in the
 * header) and contains no such string at all.
 *
 * The second version accepted any page carrying an authenticity_token. The
 * real page carries one — inside the SIGN-OUT form — so the flow posted a
 * logout as the "accept", and X answered 302 with no callback.
 *
 * So the page is classified by what it actually contains:
 *
 *   'redirect'    — the callback URL is already on the page. X skips the
 *                   consent form for an app this account has approved
 *                   before, and hands the callback straight back. There is
 *                   nothing to accept; the flow goes to the callback.
 *   'authorize'   — a consent form carrying oauth_token + a CSRF token.
 *   'login-wall'  — X's login form. The session really is signed out.
 *   'unknown'     — none of the above; the reason says what was seen, and
 *                   `--debug <file>` dumps the page.
 *
 * @param {string} html
 * @returns {{state: 'redirect'|'authorize'|'login-wall'|'unknown',
 *   token: string|null, oauthToken: string|null, callback: string|null,
 *   action: string|null, reason: string|null}}
 */
function readAuthorizePage(html) {
    const text = typeof html === 'string' ? html : '';
    if (!text.trim()) {
        return {
            state: 'unknown', token: null, oauthToken: null, callback: null,
            action: null, reason: 'the response body was empty',
        };
    }

    // Already authorized: the callback is on the page, so there is no
    // consent form to submit and no token to read.
    const callback = findCallback(text);
    if (callback) {
        return { state: 'redirect', token: null, oauthToken: null, callback, action: null, reason: null };
    }

    const form = readAuthorizeForm(text);
    if (form && form.token) {
        return {
            state: 'authorize', token: form.token, oauthToken: form.oauthToken,
            callback: null, action: form.action, reason: null,
        };
    }
    if (form) {
        return {
            state: 'unknown', token: null, oauthToken: form.oauthToken, callback: null,
            action: form.action,
            reason: 'an authorize form is present but it carries no authenticity_token',
        };
    }

    if (LOGIN_WALL_RE.test(text)) {
        return {
            state: 'login-wall', token: null, oauthToken: null, callback: null,
            action: null, reason: 'the page is X\'s login form',
        };
    }

    const loggedIn = /class="[^"]*\blogged-in\b/.test(text) || /screen_name/.test(text);
    return {
        state: 'unknown', token: null, oauthToken: null, callback: null, action: null,
        reason: loggedIn
            ? 'X served a logged-in page with neither a consent form nor the callback — the flow shape changed'
            : 'no authorize form, no callback and no login form — X may have changed the page shape',
    };
}

/**
 * Where the "accept" POST goes, derived from the authorize URL's own origin.
 *
 * Hard-coding https://x.com/oauth/authorize is wrong the moment Gumroad's
 * OmniAuth strategy hands back an authorize URL on another host
 * (api.twitter.com, twitter.com): the POST would go to a different origin
 * than the page that issued the token.
 *
 * @param {string} authorizeUrl
 * @returns {string}
 */
function authorizeEndpoint(authorizeUrl) {
    try {
        return `${new URL(authorizeUrl).origin}/oauth/authorize`;
    } catch {
        return 'https://x.com/oauth/authorize';
    }
}

/**
 * Build a `Cookie:` header value from a Netscape jar, filtered by host.
 */
function cookieHeader(cookieFile, hostMatch) {
    const entries = parseNetscape(fs.readFileSync(cookieFile, 'utf8'));
    const byName = new Map();
    for (const e of entries) {
        if (!hostMatch(e.domain || '')) continue;
        byName.set(e.name, e.value);
    }
    return [...byName.entries()].map(([n, v]) => `${n}=${v}`).join('; ');
}

/**
 * A tiny cookie jar: keeps the cookies the flow hands us, keyed by name.
 */
class Jar {
    constructor() { this.cookies = new Map(); }
    addFrom(setCookieHeaders) {
        for (const raw of [].concat(setCookieHeaders || [])) {
            if (!raw) continue;
            const [pair] = raw.split(';');
            const idx = pair.indexOf('=');
            if (idx < 0) continue;
            this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        }
    }
    header() {
        return [...this.cookies.entries()].map(([n, v]) => `${n}=${v}`).join('; ');
    }
    /** Netscape rows for the given domain. */
    toNetscape(domain, expires) {
        const lines = [
            '# Netscape HTTP Cookie File',
            '# Written by lib/gumroad-login.js',
            '',
        ];
        for (const [name, value] of this.cookies.entries()) {
            lines.push([domain, 'TRUE', '/', 'TRUE', String(expires), name, value].join('\t'));
        }
        return lines.join('\n') + '\n';
    }
}

/**
 * Extract the Inertia props (CSRF token and friends) from a page.
 */
function propsFromHtml(html) {
    const m = html.match(/data-page="([^"]+)"/);
    if (!m) return null;
    const decoded = m[1]
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
    try { return JSON.parse(decoded).props; } catch { return null; }
}

/**
 * The whole flow. Returns {jar, sellerId, subdomain}.
 */
async function login(options) {
    const opts = options || {};
    const xCookieFile = opts.xCookieFile || DEFAULT_X_COOKIES;
    if (!fs.existsSync(xCookieFile)) {
        throw new Error(
            `X session jar not found: ${xCookieFile}\n` +
            'Run: node lib/x-cookie-capture.js  (reads your own Chrome profile)'
        );
    }
    const xCookie = cookieHeader(xCookieFile, (d) => /(^|\.)x\.com$/.test(d) || /(^|\.)twitter\.com$/.test(d));
    if (!/auth_token=/.test(xCookie)) {
        throw new Error(`X jar ${xCookieFile} has no auth_token — run lib/x-cookie-capture.js again`);
    }

    const jar = new Jar();
    const fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));

    // 1. CSRF token for the Gumroad side.
    const loginPage = await fetchImpl(`${GUMROAD_ORIGIN}/login`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    jar.addFrom(loginPage.headers.getSetCookie ? loginPage.headers.getSetCookie() : [loginPage.headers.get('set-cookie')]);
    const loginHtml = await loginPage.text();
    const loginProps = propsFromHtml(loginHtml);
    if (!loginProps || !loginProps.authenticity_token) {
        throw new Error('could not read a CSRF token from gumroad.com/login');
    }
    const gumroadToken = loginProps.authenticity_token;

    // 2. Start the OmniAuth request phase. GET is 404 ("Authentication
    //    passthru.") — the request phase is POST-only.
    const requestBody = new URLSearchParams({ authenticity_token: gumroadToken });
    const start = await fetchImpl(`${GUMROAD_ORIGIN}/users/auth/twitter`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0',
            // The request phase is bound to the session the /login page
            // opened. Without the cookie Gumroad answers 302 -> /users/sign_in
            // instead of handing over X's authorize URL.
            Cookie: jar.header(),
            Referer: `${GUMROAD_ORIGIN}/login`,
        },
        body: requestBody.toString(),
        redirect: 'manual',
    });
    const authorizeUrl = start.headers.get('location');
    // The request phase must hand back a URL on an X host. The PATH is
    // deliberately not checked: it has moved before (/oauth/authenticate),
    // and an OAuth2 handshake lands on /i/oauth2/authorize — which an
    // /oauth/ test rejects, turning a working redirect into a false
    // failure. What the page actually IS gets decided at step 3, by
    // reading it.
    const onXHost = /^https:\/\/([a-z0-9-]+\.)*(x|twitter)\.com(\/|$)/i.test(authorizeUrl || '');
    if (!authorizeUrl || !onXHost) {
        const bounced = /gumroad\.com/i.test(authorizeUrl || '');
        throw new Error(
            `X request phase did not redirect to an X host (status ${start.status}, location ${authorizeUrl})` +
            (bounced ? '\n  Gumroad answered with its own URL — the /login session was not carried into the request phase.' : '')
        );
    }
    // OAuth2 (PKCE) is a different protocol from the OAuth1 handshake this
    // module implements: there is no authenticity_token, and the "accept"
    // is not a form POST to /oauth/authorize. Guessing at it would post
    // credentials to the wrong endpoint, so it is named instead.
    if (/oauth2/i.test(authorizeUrl)) {
        throw new Error(
            `Gumroad handed back an X OAuth2 authorize URL (${authorizeUrl}).\n` +
            '  This module implements the OAuth1 handshake and cannot complete an OAuth2 one.\n' +
            '  The session has to be minted another way — see the note in docs/GUMROAD.md.'
        );
    }
    jar.addFrom(start.headers.getSetCookie ? start.headers.getSetCookie() : [start.headers.get('set-cookie')]);

    // 3. X's authorize page (needs the X session).
    const xPage = await fetchImpl(authorizeUrl, {
        headers: {
            Cookie: xCookie,
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
        },
    });
    const xHtml = await xPage.text();
    if (opts.debugFile) {
        try {
            fs.writeFileSync(opts.debugFile, xHtml);
            log(`authorize page dumped to ${opts.debugFile} (${xHtml.length} bytes)`);
        } catch (e) {
            warn(`could not write the debug dump: ${e.message}`);
        }
    }

    const page = readAuthorizePage(xHtml);
    if (page.state === 'login-wall') {
        throw new Error(
            'X served its login form for the authorize URL — the X session really is signed out.\n' +
            `  jar: ${xCookieFile}\n` +
            '  run: node lib/x-cookie-capture.js'
        );
    }
    if (page.state !== 'authorize' && page.state !== 'redirect') {
        throw new Error(
            `X's authorize page could not be read (status ${xPage.status}, ${xHtml.length} bytes): ${page.reason}.\n` +
            '  This is NOT proof the session is stale — the page shape is unrecognised.\n' +
            `  re-run with --debug <file> to dump the page, e.g. --debug ${path.join(os.tmpdir(), 'x-authorize.html')}`
        );
    }

    // 4. Accept the authorization — UNLESS it is already accepted.
    //
    //    For an app this account has approved before, X skips the consent
    //    form and puts the callback on the page itself (a meta refresh plus
    //    a "click here to continue" link). There is nothing to submit, and
    //    posting anyway is what produced the 302 with no callback: the only
    //    token on that page belongs to the SIGN-OUT form.
    let callback = page.state === 'redirect' ? page.callback : null;
    if (callback) {
        log('X had already authorized this app — the authorize page carried the callback');
    } else {
        const oauthToken = page.oauthToken ||
            (authorizeUrl.match(/[?&]oauth_token=([^&]+)/) || [])[1] || '';
        // The form's own action wins: it is where X says the accept goes.
        const acceptUrl = page.action
            ? new URL(page.action, authorizeUrl).href
            : authorizeEndpoint(authorizeUrl);
        const approve = await fetchImpl(acceptUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
                Cookie: xCookie,
                Referer: authorizeUrl,
                Origin: new URL(authorizeUrl).origin,
            },
            body: new URLSearchParams({
                authenticity_token: page.token,
                oauth_token: oauthToken,
                oauth_trust_accepted: 'true',
            }).toString(),
            redirect: 'manual',
        });
        const approveHtml = await approve.text();
        // The callback can arrive in the body (200) OR in a Location header
        // (302/303) — accepting the second is what the old code missed.
        const location = approve.headers && typeof approve.headers.get === 'function'
            ? approve.headers.get('location')
            : null;
        callback = findCallback(approveHtml) ||
            (location && /gumroad\.com\/users\/auth\/twitter\/callback/.test(location) ? location : null);
        if (!callback) {
            throw new Error(
                `X authorization did not produce a Gumroad callback (status ${approve.status}).\n` +
                (location ? `  Location: ${location}\n` : '') +
                '  The accept POST went to ' + acceptUrl + ' — check the form action in the debug dump.'
            );
        }
    }

    // 5. Complete the callback with the Gumroad jar -> the session cookie.
    const callbackRes = await fetchImpl(callback, {
        headers: { Cookie: jar.header(), 'User-Agent': 'Mozilla/5.0' },
        redirect: 'manual',
    });
    jar.addFrom(callbackRes.headers.getSetCookie ? callbackRes.headers.getSetCookie() : [callbackRes.headers.get('set-cookie')]);
    if (!jar.cookies.has('_gumroad_app_session')) {
        throw new Error('callback did not set a _gumroad_app_session cookie');
    }

    // 6. Confirm which storefront we landed on.
    const products = await fetchImpl(`${GUMROAD_ORIGIN}/products`, {
        headers: { Cookie: jar.header(), 'User-Agent': 'Mozilla/5.0' },
        redirect: 'manual',
    });
    if (products.status !== 200) {
        throw new Error(`the new session cannot open /products (status ${products.status})`);
    }
    const props = propsFromHtml(await products.text());
    const seller = (props && props.current_seller) || {};
    return {
        jar,
        sellerId: seller.id || null,
        subdomain: seller.subdomain || null,
        email: (props && props.user && props.user.email) || null,
    };
}

/**
 * Write the jar to disk, outside the repo, mode 600.
 */
function writeJar(jar, outFile) {
    const expires = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;
    fs.writeFileSync(outFile, jar.toNetscape('.gumroad.com', expires), { mode: 0o600 });
    try { fs.chmodSync(outFile, 0o600); } catch { /* best effort */ }
    return outFile;
}

module.exports = {
    login,
    writeJar,
    Jar,
    cookieHeader,
    propsFromHtml,
    readAuthorizePage,
    authorizeEndpoint,
    DEFAULT_OUT,
    DEFAULT_X_COOKIES,
};

// ------------------------------------------------------------------- CLI

const ARGV = process.argv.slice(2);
function argVal(name, fallback) {
    const i = ARGV.indexOf(name);
    return (i !== -1 && ARGV[i + 1] && !ARGV[i + 1].startsWith('--')) ? ARGV[i + 1] : fallback;
}

async function main() {
    if (ARGV.includes('--check')) {
        const out = argVal('--out', DEFAULT_OUT);
        if (!fs.existsSync(out)) {
            warn(`no jar at ${out} — run: node lib/gumroad-login.js`);
            return 2;
        }
        const { GumroadClient } = require('./gumroad.js');
        const info = await new GumroadClient({ cookieFile: out }).check();
        if (!info.ok) {
            warn(`jar unusable: ${info.reason} (HTTP ${info.status})`);
            return 2;
        }
        log(`seller ${info.sellerName} (${info.sellerId}) on ${info.storefrontUrl}`);
        log(`email ${info.email || '(none)'}${info.hasUnconfirmedEmail ? ' (+ unconfirmed)' : ''}`);
        log(`publishing ${info.canPublish ? 'allowed' : `blocked (${info.publishBlockedReason})`}`);
        return 0;
    }

    const out = argVal('--out', DEFAULT_OUT);
    const xCookieFile = argVal('--x-cookies', DEFAULT_X_COOKIES);
    const debugFile = argVal('--debug', null);
    log('walking the X-OAuth flow…');
    const result = await login({ xCookieFile, debugFile });
    writeJar(result.jar, out);
    log(`session minted for seller ${result.sellerId} (${result.subdomain})`);
    log(`jar written to ${out} (mode 600)`);
    return 0;
}

if (require.main === module) {
    main().then((code) => process.exit(code)).catch((e) => {
        warn(e && e.message ? e.message : String(e));
        process.exit(1);
    });
}
