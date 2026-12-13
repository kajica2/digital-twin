// mj-feed-scan.mjs — read the live feed and print jobs whose command
// matches a regex, newest first.
//
//   node tools/mj-feed-scan.mjs --re 'mosaic|tessera' [--port 9444] [--limit 400]
//
// The feed's `full_command` is the ONLY record of what MJ actually ran
// with, so it is where a truncated paste is recovered from (skill:
// reference-flags-and-the-feed-as-answer-key.md).

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const feed = require('../lib/mj-feed.js');
const { cdpConnect, CDPClient } = require('../lib/mj-submitter.js');

const argv = process.argv.slice(2);
const argVal = (n, d) => { const i = argv.indexOf(n); return i !== -1 && argv[i + 1] ? argv[i + 1] : d; };
const RE = new RegExp(argVal('--re', '.'), 'i');
const PORT = Number(argVal('--port', '9444'));
const LIMIT = Number(argVal('--limit', '400'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const cdp = new CDPClient(await cdpConnect(`http://127.0.0.1:${PORT}`));
await cdp.connect();
try {
    await cdp.js(`location.href = 'https://www.midjourney.com/imagine'`, true);
    for (let i = 0; i < 25; i++) {
        await sleep(1000);
        const ready = await cdp.js(
            `location.origin === 'https://www.midjourney.com' && document.readyState === 'complete' && !!document.body`,
            true).catch(() => false);
        if (ready) break;
    }
    await sleep(2000);
    const userId = await cdp.js(feed.DISCOVER_USER_ID, true);
    const res = await cdp.js(feed.FETCH_FEED(userId, LIMIT), true);
    const items = res.items || [];
    console.error(`feed holds ${items.length} job(s)`);
    const hits = items.filter(j => RE.test(j.full_command || ''));
    console.error(`${hits.length} match /${RE.source}/`);
    for (const j of hits) {
        console.log(JSON.stringify({
            id: j.id,
            type: j.job_type,
            queued: j.enqueue_time,
            command: j.full_command,
        }, null, 2));
        console.log('---');
    }
} finally {
    try { cdp.close(); } catch { /* ignore */ }
}
