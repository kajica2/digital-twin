#!/usr/bin/env node
'use strict';
// tools/mj-job-probe.js — ask the LIVE feed about ONE job id.
//
// WHY
//
// The web submitter accepts a job and can still fail to write its
// metadata (the feed lags a relaxed queue, the acceptance window
// expires, the CDN has not served the cells yet). When that happens the
// job id is in the log but there is no meta.json — and the first
// instinct is to re-submit, which COSTS A GENERATION.
//
// This reads the feed directly and answers three questions about a
// job id:
//   1. is the job in the feed at all?
//   2. what command did it actually run with?  (the only record of
//      what Midjourney did — the page's own display can lie)
//   3. are its cells being SERVED by the CDN?
//
// (3) is the authority. The feed publishes a card only when a job is
// QUEUED, so a feed miss is NOT proof of failure — the CDN is what
// proves a job rendered.
//
//   node tools/mj-job-probe.js <job-id> [--port 9444]
//
// Exit: 0 the job is served · 2 the job is not in the feed · 3 the
// job is queued but its cells are not served

const fs = require('node:fs');
const path = require('node:path');
const REPO = path.resolve(__dirname, '..');

const { cdpConnect, CDPClient } = require(path.join(REPO, 'lib', 'mj-submitter.js'));
const feed = require(path.join(REPO, 'lib', 'mj-feed.js'));

const argv = process.argv.slice(2);
const JOB = argv.find(a => !a.startsWith('--'));
const argVal = (name, fallback) => {
    const i = argv.indexOf(name);
    return (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : fallback;
};
const PORT = Number(argVal('--port', '9444'));

function log(m) { process.stdout.write(m + '\n'); }
function warn(m) { process.stderr.write(m + '\n'); }

if (!JOB) {
    warn('usage: node tools/mj-job-probe.js <job-id> [--port 9444]');
    process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    let base, cdp;
    try {
        base = await cdpConnect(`http://127.0.0.1:${PORT}`);
        cdp = new CDPClient(base);
        await cdp.connect();
    } catch (e) {
        warn(`could not attach to the browser on :${PORT} — ${e.message}`);
        process.exit(2);
    }
    try {
        // The feed's own expressions read `localStorage`, which a
        // `about:blank` document refuses (SecurityError). So the tab has
        // to be ON the midjourney origin before the feed will answer.
        await cdp.js(`location.href = 'https://www.midjourney.com/imagine'`, true);
        for (let i = 0; i < 25; i++) {
            await sleep(1000);
            const ready = await cdp.js(
                `location.origin === 'https://www.midjourney.com' && document.readyState === 'complete' && !!document.body`,
                true,
            ).catch(() => false);
            if (ready) break;
        }
        await sleep(2000);

        const userId = await cdp.js(feed.DISCOVER_USER_ID, true);
        const res = await cdp.js(feed.FETCH_FEED(userId, 1000), true);
        const items = res.items || [];
        const job = items.find(j => j && j.id === JOB);
        if (!job) {
            log(JSON.stringify({ job: JOB, inFeed: false, feedItems: items.length }));
            warn('the job is NOT in the feed — it may still be queued, or refused');
            process.exit(2);
        }
        log(`job        : ${job.id}`);
        log(`type       : ${job.job_type}`);
        log(`queued     : ${job.enqueue_time}`);
        log(`command    : ${job.full_command}`);

        // The CDN is the authority on whether a job RENDERED. Probing
        // from inside the headed browser is the only way in — the CDN
        // answers curl with 403.
        const urls = feed.gridUrls(JOB, job.batch_size || 4);
        let served = [];
        try {
            const probe = await cdp.js(feed.PROBE_URLS(urls), true);
            served = (Array.isArray(probe) ? probe : []).filter(p => p.status === 200);
        } catch (e) {
            warn(`the CDN probe threw (not "not servable"): ${e.message}`);
        }
        log(`cells      : ${served.length} of ${urls.length} served`);
        for (const s of served) log(`             ${s.url}`);

        log(JSON.stringify({
            job: JOB,
            inFeed: true,
            jobType: job.job_type,
            enqueueTime: job.enqueue_time,
            fullCommand: job.full_command,
            cellsServed: served.length,
            cellsTotal: urls.length,
            urls: served.map(s => s.url),
        }, null, 2));

        process.exit(served.length > 0 ? 0 : 3);
    } finally {
        try { cdp.close(); } catch {}
    }
})().catch(e => { warn(`fatal: ${e.message}`); process.exit(2); });
