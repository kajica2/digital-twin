// lib/gumroad-login.test.js — unit suite for the Gumroad X-OAuth login walker.
//
// Pure functions AND the whole flow against an in-memory fetch mock: no
// network, no real cookie jar, no account. The flow is what regressed
// twice (a sign-out form's token posted as the "accept", a 302 callback
// dropped because only the body was read), so the mock walks the same
// branches the real X server does.
//
// Run: node lib/gumroad-login.test.js

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const G = require('./gumroad-login.js');

let passed = 0;
let failed = 0;
// Async checks are queued and run in order — a plain `await` at the top
// level would make Node read this CommonJS file as an ES module.
let queue = Promise.resolve();
function check(name, fn) {
    queue = queue.then(async () => {
        try {
            await fn();
            passed++;
            console.log(`  ok  ${name}`);
        } catch (err) {
            failed++;
            console.log(`FAIL  ${name}`);
            console.log(`      ${err.message}`);
        }
    });
}

console.log('gumroad-login');

// ---- fixtures -----------------------------------------------------------

const GUMROAD = 'https://gumroad.com';
const X_AUTH_URL = 'https://x.com/oauth/authorize?oauth_token=OT-REQ-123&oauth_callback=cb';

function dataPage(props) {
    const encoded = JSON.stringify({ props }).replace(/"/g, '&quot;');
    return `<html><body><div data-page="${encoded}"></div></body></html>`;
}

/** A minimal Response stand-in. */
function res(body, opts) {
    opts = opts || {};
    const setCookie = opts.setCookie || [];
    return {
        status: opts.status == null ? 200 : opts.status,
        headers: {
            get(name) {
                const n = String(name).toLowerCase();
                if (n === 'location') return opts.location || null;
                if (n === 'set-cookie') return setCookie[0] || null;
                return null;
            },
            getSetCookie() { return setCookie; },
        },
        async text() { return body || ''; },
    };
}

/** A temp X jar with an auth_token for x.com. */
function writeXJar(dir) {
    const file = path.join(dir, 'x-cookies.txt');
    fs.writeFileSync(file,
        '# Netscape HTTP Cookie File\n' +
        '.x.com\tTRUE\t/\tTRUE\t9999999999\tauth_token\tXTOKEN\n');
    return file;
}

/** The authorize page with a consent form and a decoy sign-out form. */
const AUTHORIZE_HTML = `
<html><body class="logged-in">
  <form action="/logout" method="post">
    <input type="hidden" name="authenticity_token" value="SIGNOUT-TOKEN">
  </form>
  <form action="/oauth/authorize" method="post">
    <input type="hidden" name="authenticity_token" value="AUTHORIZE-TOKEN">
    <input type="hidden" name="oauth_token" value="OT-REQ-123">
    <p>Authorize this app?</p>
  </form>
</body></html>`;

/** The already-authorized page: the callback is on the page, escaped. */
const REDIRECT_HTML = `
<html><head>
<meta http-equiv="refresh" content="0;url=https://gumroad.com/users/auth/twitter/callback?oauth_token=OT-REQ-123&amp;oauth_verifier=VER-1">
</head><body>
<form action="/logout" method="post"><input type="hidden" name="authenticity_token" value="SIGNOUT-TOKEN"></form>
<a href="https://gumroad.com/users/auth/twitter/callback?oauth_token=OT-REQ-123&amp;oauth_verifier=VER-1">Continue</a>
</body></html>`;

const CALLBACK_URL = 'https://gumroad.com/users/auth/twitter/callback?oauth_token=OT-REQ-123&oauth_verifier=VER-1';

/**
 * Build a fake fetch that walks the happy path.
 * @param {{xPage?: string, approve?: object, dropSession?: boolean}} cfg
 */
function mockFetch(cfg) {
    cfg = cfg || {};
    const calls = [];
    async function fetchImpl(url, init) {
        init = init || {};
        const method = (init.method || 'GET').toUpperCase();
        calls.push({ url: String(url), method, init });

        if (String(url) === `${GUMROAD}/login`) {
            return res(dataPage({ authenticity_token: 'GUMROAD-CSRF' }), {
                setCookie: ['gumroad_session=sess-1; Path=/'],
            });
        }
        if (String(url) === `${GUMROAD}/users/auth/twitter` && method === 'POST') {
            return res('', { status: 302, location: X_AUTH_URL, setCookie: [] });
        }
        if (String(url) === X_AUTH_URL) {
            return res(cfg.xPage || AUTHORIZE_HTML);
        }
        if (String(url) === 'https://x.com/oauth/authorize' && method === 'POST') {
            return cfg.approve || res(`<a href="${CALLBACK_URL}">click here</a>`);
        }
        if (String(url) === CALLBACK_URL) {
            return res('', {
                status: 302,
                location: `${GUMROAD}/products`,
                setCookie: cfg.dropSession ? [] : ['_gumroad_app_session=FAKE-SESSION; Path=/; HttpOnly'],
            });
        }
        if (String(url) === `${GUMROAD}/products`) {
            return res(dataPage({
                current_seller: { id: 'seller-1', subdomain: 'kaidjuric' },
                user: { email: 'kai@example.com' },
            }));
        }
        throw new Error(`unexpected fetch: ${method} ${url}`);
    }
    return { fetchImpl, calls };
}

function tmpDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'gumroad-login-test-'));
}

// ---- readAuthorizePage: pure classification ------------------------------

check('an empty body is unknown, not a login wall', () => {
    const p = G.readAuthorizePage('');
    assert.strictEqual(p.state, 'unknown');
    assert.match(p.reason, /empty/);
});

check('a consent form classifies as authorize and reads its own token', () => {
    const p = G.readAuthorizePage(AUTHORIZE_HTML);
    assert.strictEqual(p.state, 'authorize');
    assert.strictEqual(p.token, 'AUTHORIZE-TOKEN', 'must not read the sign-out form token');
    assert.strictEqual(p.oauthToken, 'OT-REQ-123');
});

check('a page carrying the callback classifies as redirect', () => {
    const p = G.readAuthorizePage(REDIRECT_HTML);
    assert.strictEqual(p.state, 'redirect');
    assert.strictEqual(p.callback, CALLBACK_URL, 'the &amp; must be unescaped');
    assert.strictEqual(p.token, null);
});

check("X's login form classifies as login-wall", () => {
    const p = G.readAuthorizePage('<html><body><form action="/i/flow/login"><input name="x"></form></body></html>');
    assert.strictEqual(p.state, 'login-wall');
});

check('a logged-in page with neither form nor callback is unknown and says so', () => {
    const p = G.readAuthorizePage('<html><body class="logged-in"><header>someone</header></body></html>');
    assert.strictEqual(p.state, 'unknown');
    assert.match(p.reason, /logged-in page/);
});

check('a consent form without an authenticity_token is unknown, and names the token', () => {
    const html = '<form action="/oauth/authorize"><input type="hidden" name="oauth_token" value="OT"></form>';
    const p = G.readAuthorizePage(html);
    assert.strictEqual(p.state, 'unknown');
    assert.match(p.reason, /authenticity_token/);
});

// ---- authorizeEndpoint ---------------------------------------------------

check('authorizeEndpoint keeps the authorize URL origin', () => {
    assert.strictEqual(
        G.authorizeEndpoint('https://api.twitter.com/oauth/authorize?oauth_token=x'),
        'https://api.twitter.com/oauth/authorize');
    assert.strictEqual(
        G.authorizeEndpoint('https://x.com/oauth/authenticate?oauth_token=x'),
        'https://x.com/oauth/authorize');
});

check('authorizeEndpoint falls back to x.com on a bad URL', () => {
    assert.strictEqual(G.authorizeEndpoint('not a url'), 'https://x.com/oauth/authorize');
    assert.strictEqual(G.authorizeEndpoint(''), 'https://x.com/oauth/authorize');
});

// ---- the whole flow against the mock ------------------------------------

check('the authorize path walks all six requests and returns the seller', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl, calls } = mockFetch();

    const result = await G.login({ xCookieFile: xJar, fetchImpl });

    assert.strictEqual(calls.length, 6, calls.map(c => `${c.method} ${c.url}`).join('\n'));
    assert.strictEqual(result.sellerId, 'seller-1');
    assert.strictEqual(result.subdomain, 'kaidjuric');
    assert.strictEqual(result.email, 'kai@example.com');
    assert.strictEqual(result.jar.cookies.get('_gumroad_app_session'), 'FAKE-SESSION');
});

check('the accept POST carries the AUTHORIZE token, not the sign-out token', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl, calls } = mockFetch();

    await G.login({ xCookieFile: xJar, fetchImpl });

    const accept = calls.find(c => c.url === 'https://x.com/oauth/authorize' && c.method === 'POST');
    assert.ok(accept, 'a POST to /oauth/authorize was expected');
    const body = new URLSearchParams(accept.init.body);
    assert.strictEqual(body.get('authenticity_token'), 'AUTHORIZE-TOKEN');
    assert.strictEqual(body.get('oauth_token'), 'OT-REQ-123');
});

check('the request phase POST carries the /login session cookie', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl, calls } = mockFetch();

    await G.login({ xCookieFile: xJar, fetchImpl });

    const start = calls.find(c => c.url === `${GUMROAD}/users/auth/twitter`);
    assert.match(start.init.headers.Cookie, /gumroad_session=sess-1/);
});

check('an already-authorized page skips the accept POST entirely', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    // An approve response that must NEVER be requested: if it is, the
    // flow has posted a logout as the accept again.
    let posted = false;
    const { fetchImpl: base } = mockFetch({ xPage: REDIRECT_HTML });
    const fetchImpl = async (url, init) => {
        if (String(url) === 'https://x.com/oauth/authorize' && ((init || {}).method || '').toUpperCase() === 'POST') {
            posted = true;
            throw new Error('must not POST the accept when the callback was on the page');
        }
        return base(url, init);
    };

    const result = await G.login({ xCookieFile: xJar, fetchImpl });
    assert.strictEqual(posted, false);
    assert.strictEqual(result.sellerId, 'seller-1');
});

check('a callback in a 302 Location is accepted, not dropped', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl } = mockFetch({
        approve: res('', { status: 302, location: CALLBACK_URL }),
    });

    const result = await G.login({ xCookieFile: xJar, fetchImpl });
    assert.strictEqual(result.sellerId, 'seller-1');
});

check('a login wall is reported as a signed-out X session', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl } = mockFetch({
        xPage: '<html><body><form action="/i/flow/login">Log in to X</form></body></html>',
    });

    await assert.rejects(
        () => G.login({ xCookieFile: xJar, fetchImpl }),
        /X served its login form/);
});

check('an unreadable authorize page names the debug flag, not a stale-session claim', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl } = mockFetch({
        xPage: '<html><body>something new</body></html>',
    });

    await assert.rejects(
        () => G.login({ xCookieFile: xJar, fetchImpl }),
        (e) => /could not be read/.test(e.message) && /--debug/.test(e.message) && /NOT proof/.test(e.message));
});

check('a missing X jar is an error that names the capture tool', async () => {
    const dir = tmpDir();
    await assert.rejects(
        () => G.login({ xCookieFile: path.join(dir, 'nope.txt'), fetchImpl: () => { throw new Error('no fetch'); } }),
        /X session jar not found[\s\S]*x-cookie-capture/);
});

check('an X jar without auth_token is refused', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'empty-x.txt');
    fs.writeFileSync(file, '# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t9999999999\tct0\tonly-csrf\n');
    await assert.rejects(
        () => G.login({ xCookieFile: file, fetchImpl: () => { throw new Error('no fetch'); } }),
        /has no auth_token/);
});

check('an X OAuth2 authorize URL is refused by name', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl: base } = mockFetch();
    const fetchImpl = async (url, init) => {
        if (String(url) === `${GUMROAD}/users/auth/twitter`) {
            return res('', { status: 302, location: 'https://x.com/i/oauth2/authorize?response_type=code' });
        }
        return base(url, init);
    };

    await assert.rejects(() => G.login({ xCookieFile: xJar, fetchImpl }), /OAuth2/);
});

check('a redirect back to gumroad.com is reported as a lost session', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl: base } = mockFetch();
    const fetchImpl = async (url, init) => {
        if (String(url) === `${GUMROAD}/users/auth/twitter`) {
            return res('', { status: 302, location: `${GUMROAD}/users/sign_in` });
        }
        return base(url, init);
    };

    await assert.rejects(
        () => G.login({ xCookieFile: xJar, fetchImpl }),
        (e) => /did not redirect to an X host/.test(e.message) && /not carried into the request phase/.test(e.message));
});

check('an accept POST that yields no callback is an error, not a success', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl } = mockFetch({
        approve: res('<html>ok</html>', { status: 302, location: null }),
    });

    await assert.rejects(
        () => G.login({ xCookieFile: xJar, fetchImpl }),
        /did not produce a Gumroad callback/);
});

check('a callback that sets no session cookie is an error', async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const { fetchImpl } = mockFetch({ dropSession: true });

    await assert.rejects(
        () => G.login({ xCookieFile: xJar, fetchImpl }),
        /did not set a _gumroad_app_session cookie/);
});

check("the form's own action wins over the origin-derived endpoint", async () => {
    const dir = tmpDir();
    const xJar = writeXJar(dir);
    const html = '<form action="/oauth/authorize?from=form" method="post">'
        + '<input type="hidden" name="authenticity_token" value="TOK-FORM">'
        + '<input type="hidden" name="oauth_token" value="OT-REQ-123"></form>';
    const { fetchImpl: base, calls } = mockFetch({ xPage: html });
    const fetchImpl = async (url, init) => {
        const method = ((init || {}).method || 'GET').toUpperCase();
        if (String(url) === 'https://x.com/oauth/authorize?from=form' && method === 'POST') {
            calls.push({ url: String(url), method, init });
            return res(`<a href="${CALLBACK_URL}">continue</a>`);
        }
        return base(url, init);
    };

    await G.login({ xCookieFile: xJar, fetchImpl });
    assert.ok(calls.some(c => c.url === 'https://x.com/oauth/authorize?from=form' && c.method === 'POST'),
        'the POST should go to the form action');
    assert.ok(!calls.some(c => c.url === 'https://x.com/oauth/authorize' && c.method === 'POST'),
        'the origin-derived endpoint must not be used when the form names its own action');
});

// ---- writeJar ------------------------------------------------------------

check('writeJar lands a Netscape jar with mode 600', () => {
    const dir = tmpDir();
    const jar = new G.Jar();
    jar.addFrom(['_gumroad_app_session=FAKE-SESSION; Path=/']);
    const out = path.join(dir, 'gumroad-cookies.txt');
    G.writeJar(jar, out);
    const text = fs.readFileSync(out, 'utf8');
    assert.match(text, /_gumroad_app_session\tFAKE-SESSION/);
    assert.ok(text.includes('Netscape HTTP Cookie File'));
    const mode = fs.statSync(out).mode & 0o777;
    assert.strictEqual(mode, 0o600);
});

queue.then(() => {
    console.log('');
    console.log(`${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
});
