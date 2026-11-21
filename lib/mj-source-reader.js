#!/usr/bin/env node
'use strict';
// lib/mj-source-reader.js — read a job's recorded command out of the LIVE feed.
//
// WHY A SEPARATE FILE
//
// Three tools need the same thing: the source job's `full_command`.
// The feed is the ONLY trustworthy record of what a job actually ran
// with — the page's own display can differ (it shows the og:image, not
// the command), and Midjourney re-serialises the command when it
// queues the job.
//
// So the reader is ONE implementation with the browser plumbing in it,
// and the mutator (which is a pure algorithm) asks it for the source.
//
// It reuses the cookie jar, the token refresh and the CDP client the
// rest of the MJ tools already use — a second copy of the session
// handling is a second place for the session to break.
//
//   node lib/mj-source-reader.js <jobId> [--port 9444]
//
// Exit: 0 the job was found · 2 not found · 3 the feed could not be read

const fs = require('node:fs');
const path = require('node:path');

const { CDPClient, cdpConnect, checkChromeOnPort, launchChrome } = require('./mj-submitter.js');
const { DISCOVER_USER_ID, FETCH_FEED } = require('./mj-feed.js');
const { parseCookieFile, toBrowserCookies, describe: describeCookies, defaultCookiePath } = require('./mj-cookies.js');
const {
    needsRefresh: tokenNeedsRefresh, refreshSession, sessionRejected, tokenExpired, idToken: idTokenOf,
} = require('./mj-token-refresh.js');

const REPO = path.resolve(__dirname, '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(REPO, 'lib', 'mj-config.json'), 'utf8'));
const WEB = CONFIG.web || {};

const IMAGINE_URL = WEB.imagineUrl || 'https://www.midjourney.com/imagine';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function expandHome(p) {
    if (!p) return p;
    if (p === '~') return process.env.HOME || p;
    if (p.startsWith('~/')) return path.join(process.env.HOME || '', p.slice(2));
    return p;
}

/**
 * Read one job's `full_command` from the live feed.
 *
 * Returns the command string, or null when the job is not in the feed.
 * The job id may be a PREFIX — the feed's ids are uuids and the short
 * form is what people paste.
 */
async function readSourceCommand(jobId, opts = {}) {
    const port = opts.port || parseInt(process.env.MJ_SOURCE_PORT || '9444', 10);
    const userDataDir = opts.userDataDir || expandHome(WEB.userDataDir || '/tmp/mj-web-profile');
    const browserBin = opts.browser || expandHome(CONFIG.paths?.webBrowserBin || CONFIG.paths?.chromeBin);
    const cookiesFile = expandHome(opts.cookies || WEB.cookiesFile || defaultCookiePath());
    const log = opts.log || (() => {});

    let proc = null;
    let info = await checkChromeOnPort(port);
    if (!info) {
        for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
            try { fs.rmSync(path.join(userDataDir, f), { force: true }); } catch { /* not there */ }
        }
        log(`launching Chrome on :${port}`);
        proc = await launchChrome(port, userDataDir, browserBin);
        info = await checkChromeOnPort(port);
        if (!info) throw new Error('Chrome launched but CDP is not reachable');
    } else {
        log(`attaching to the Chrome on :${port}`);
    }

    const ws = await cdpConnect(`http://127.0.0.1:${port}`);
    const cdp = new CDPClient(ws);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    try {
        // The session is the cookie jar, not the profile. Inject it
        // before navigating — a wiped profile is a logged-out account
        // and the run dies at "the prompt textarea never appeared" with
        // no reason given.
        if (!fs.existsSync(cookiesFile)) {
            throw new Error(`cookie file not found: ${cookiesFile}`);
        }
        let entries = parseCookieFile(cookiesFile);
        const info2 = describeCookies(entries);
        if (!info2.hasAuthI || !info2.hasAuthR) {
            throw new Error(`jar carries no Midjourney auth tokens (${info2.count} cookies)`);
        }
        await cdp.send('Network.setCookies', {
            cookies: toBrowserCookies(entries, new URL(IMAGINE_URL).origin),
        });

        await cdp.navigate(IMAGINE_URL);
        await sleep(5000);

        // The token can be inside its expiry window and still be
        // refused by the server (measured 2026-11-01: valid until 06:04,
        // cleared at 05:44). The refresh token in the same jar is
        // long-lived, so the session renews without a re-export.
        const rejected = sessionRejected(await cdp.js('location.href'));
        if (rejected || tokenNeedsRefresh(entries)) {
            log('refreshing the Midjourney session');
            const refreshed = await refreshSession(entries, cdp, { log, force: rejected });
            if (refreshed.refreshed) {
                entries = refreshed.entries;
                await cdp.send('Network.setCookies', {
                    cookies: toBrowserCookies(entries, new URL(IMAGINE_URL).origin),
                });
                await cdp.navigate(IMAGINE_URL);
                await sleep(5000);
            }
        }

        const userId = await cdp.js(DISCOVER_USER_ID, true);
        if (!userId) throw new Error('could not discover the account user_id');

        // The feed is a PAGE, not the whole history. A job that was
        // made a while ago can sit past the first page — the page
        // size is raised here, and the job's own UUID is also asked
        // for directly by the API, which is the authoritative lookup.
        const res = await cdp.js(FETCH_FEED(userId, 4000), true);
        const items = (res && Array.isArray(res.items)) ? res.items : [];
        const hit = items.find((j) => j && String(j.id || '').startsWith(jobId));
        if (hit) return hit.full_command;

        // Not on the first page. The Imagine API answers a single job
        // by its uuid — that is the authoritative lookup, and it does
        // not care how recent the job is.
        const direct = await cdp.js(`(async () => {
            const r = await fetch('/api/imagine/${jobId}', {
                headers: { 'X-CSRF-Protection': '1' },
                credentials: 'include',
            });
            if (!r.ok) return { status: r.status, error: 'the direct lookup failed' };
            const j = await r.json();
            const d = j && (j.data || j);
            return { status: r.status, command: (d && (d.full_command || d.command)) || null };
        })()`, true).catch(() => null);
        if (direct && direct.command) return direct.command;

        return null;
    } finally {
        try { cdp.close(); } catch { /* the browser stays up on purpose */ }
    }
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const jobId = argv.find(a => !a.startsWith('--'));
    const portIdx = argv.indexOf('--port');
    const port = portIdx !== -1 && argv[portIdx + 1] ? Number(argv[portIdx + 1]) : 9444;
    if (!jobId) {
        process.stderr.write('usage: node lib/mj-source-reader.js <jobId> [--port 9444]\n');
        process.exit(2);
    }
    readSourceCommand(jobId, { port, log: (m) => process.stderr.write(`[mj-source-reader] ${m}\n`) })
        .then((cmd) => {
            if (!cmd) { process.stderr.write('not found in the feed\n'); process.exit(2); }
            process.stdout.write(cmd + '\n');
            process.exit(0);
        })
        .catch((e) => { process.stderr.write(`[mj-source-reader] ${e.message}\n`); process.exit(3); });
}

module.exports = { readSourceCommand };
