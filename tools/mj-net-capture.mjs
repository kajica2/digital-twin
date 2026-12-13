// mj-net-capture.mjs — watch what the imagine page asks the server for.
//
// WHY: a silent refusal has more than one cause, and the flags are only
// one of them.
//
// MEASURED 2026-12-10: the account's subscription was PAUSED. Every API
// call on the page answered 200, the feed rendered, the session was
// valid — and the prompt textarea was `disabled`, so Midjourney refused
// every prompt, including a plain "a red apple on a white table" with no
// flag of any kind. The tool's refusal message blamed `--sref`,
// `--profile` and `--cref`, and an operator would have burned four
// generations bisecting flags that were never the problem.
//
// So: this watches the page's own network traffic on a reload and
// reports every request with its status, the body of any failing /api/
// response, and what the page says about the composer.
//
//   node tools/mj-net-capture.mjs [--port 9444] [--seconds 25]

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { cdpConnect, CDPClient } = require('../lib/mj-submitter.js');

const argv = process.argv.slice(2);
const argVal = (n, d) => { const i = argv.indexOf(n); return i !== -1 && argv[i + 1] ? argv[i + 1] : d; };
const PORT = Number(argVal('--port', '9444'));
const SECONDS = Number(argVal('--seconds', '25'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const cdp = new CDPClient(await cdpConnect(`http://127.0.0.1:${PORT}`));
await cdp.connect();
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Network.enable');

const seen = [];
cdp.on('Network.responseReceived', (p) => {
    seen.push({
        url: String(p.response.url).replace('https://www.midjourney.com', ''),
        status: p.response.status,
        type: p.response.mimeType,
        id: p.requestId,
    });
});
cdp.on('Network.loadingFailed', (p) => {
    seen.push({ url: '(failed)', status: 'ERR ' + p.errorText, type: '', id: p.requestId });
});

console.log('reloading …');
await cdp.js(`location.href = 'https://www.midjourney.com/imagine'`, true);
await sleep(SECONDS * 1000);

const api = seen.filter(s => s.url.includes('/api/'));
const other = seen.filter(s => !s.url.includes('/api/'));

console.log(`\n=== ${api.length} /api/ call(s) ===`);
for (const s of api) {
    console.log(`  ${String(s.status).padEnd(6)} ${s.type.split(';')[0].padEnd(24)} ${s.url.slice(0, 150)}`);
}
const bad = api.filter(s => typeof s.status === 'number' ? s.status >= 400 : true);
console.log(`\n=== ${bad.length} FAILING api call(s) ===`);
for (const s of bad) {
    console.log(`  ${s.status} ${s.url}`);
    // pull the body
    try {
        const r = await cdp.send('Network.getResponseBody', { requestId: s.id });
        console.log('    body:', String(r.body || '').replace(/\s+/g, ' ').slice(0, 400));
    } catch (e) {
        console.log('    body: (unavailable:', e.message + ')');
    }
}

console.log('\n=== composer + queue state ===');
const st = await cdp.js(`(() => {
    const t = [...document.querySelectorAll('textarea')].find(x => x.getAttribute('aria-label') === 'Prompt') || document.querySelector('textarea');
    const body = (document.body.innerText || '').replace(/\\s+/g, ' ');
    const m = body.match(/\\d+\\s+queued\\s+jobs?/i);
    const m2 = body.match(/[^.]{0,80}(fast hour|fast hours|relax|concurrent|limit|upgrade|subscription|verify|mfa|password|sign[- ]?in|log[- ]?in|temporarily)[^.]{0,120}/gi);
    return {
        disabled: t ? !!t.disabled : 'no textarea',
        queue: m ? m[0] : null,
        notes: m2 ? [...new Set(m2)].slice(0, 10) : [],
    };
})()`, true);
console.log(JSON.stringify(st, null, 1));
try { cdp.close(); } catch { /* ignore */ }
