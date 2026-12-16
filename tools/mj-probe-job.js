#!/usr/bin/env node
'use strict';
// Probe a Midjourney job through the AUTHENTICATED browser session.
//
// WHY
//
//   Two facts about a source job decide whether it can be used as an
//   `--edit` / `--sref` anchor:
//
//     1. IS IT VISIBLE?  MJ's own servers fetch the reference URL they
//        are given. A job the account cannot see may still be fetched
//        (the CDN path is public for unlisted jobs), or may not.
//
//     2. DOES THE CDN PATH ANSWER?  MEASURED earlier: curl gets 403
//        from cdn.midjourney.com — Cloudflare, not auth — while the
//        browser's own fetch returns 200. So the CDN is reachable by a
//        browser, and the URL is what MJ needs.
//
//   The browser on the debug port has NO cookies until mj-web injects
//   them, so a probe must inject the jar itself — exactly the way
//   lib/mj-web.js does (Network.setCookies, with `__Host-` cookies
//   expressed via `url` rather than `domain`).
//
// Usage:
//   node tools/mj-probe-job.js <port> <jobId>
'use strict';

const http = require('node:http');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const { CDPClient, cdpConnect } = require(path.join(REPO, 'lib/mj-submitter.js'));
const { parseCookieFile, toBrowserCookies } = require(path.join(REPO, 'lib/mj-cookies.js'));

const PORT = Number(process.argv[2] || 9444);
const JOB = process.argv[3];
const JAR = process.argv[4] || (process.env.HOME + '/.midjourney-cookies.txt');
if (!JOB) {
  console.error('usage: mj-probe-job.js <port> <jobId> [jar]');
  process.exit(2);
}

function listTargets() {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/json/list', timeout: 6000 }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

(async () => {
  const raw = parseCookieFile(JAR);
  const cookies = toBrowserCookies(raw, 'https://www.midjourney.com');
  console.log(`jar: ${cookies.length} cookies for the browser`);

  const targets = await listTargets();
  const page = targets.find(t => t.type === 'page' && /midjourney\.com/.test(t.url || ''));
  if (!page) { console.error('no midjourney.com tab on :' + PORT); process.exit(3); }

  const cdp = new CDPClient(await cdpConnect(`http://127.0.0.1:${PORT}`));
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCookies', { cookies });

  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate',
      { expression: expr, returnByValue: true, awaitPromise: true }, { timeoutMs: 60000 });
    return r && r.result && r.result.value;
  };

  const session = await ev(`(async()=>{
    try { const r = await fetch('/api/users/me',{credentials:'include'});
      const t = await r.text();
      let who = null; try { who = JSON.parse(t); } catch {}
      return { status: r.status, user: who && (who.username || who.email || who.name || null) };
    } catch(e){ return { err:String(e) }; } })()`);
  console.log('SESSION:', JSON.stringify(session));

  // The job record — visibility, prompt, flags.
  const job = await ev(`(async()=>{
    const urls = ['/api/jobs/${JOB}', '/api/v1/jobs/${JOB}', '/api/jobs/${JOB}?full=1'];
    const tried = [];
    for (const u of urls) {
      try { const r = await fetch(u,{credentials:'include'}); const t = await r.text();
        tried.push({u, status:r.status, head:t.slice(0,120)});
        if (r.ok) return { found:true, url:u, body:t.slice(0,3000), tried };
      } catch(e){ tried.push({u, err:String(e)}); }
    }
    return { found:false, tried };
  })()`);
  console.log('JOB:', JSON.stringify(job).slice(0, 3500));

  // The CDN paths — with the session's cookies, and without.
  const cdn = await ev(`(async()=>{
    const urls = ['https://cdn.midjourney.com/${JOB}/0_3.webp',
                  'https://cdn.midjourney.com/${JOB}/0_3_640_N.webp?method=shortest'];
    const out = [];
    for (const u of urls) {
      for (const creds of ['omit','include']) {
        try { const r = await fetch(u,{credentials:creds});
          const b = await r.blob();
          out.push({u, creds, status:r.status, size:b.size});
        } catch(e){ out.push({u, creds, err:String(e)}); }
      }
    }
    return out;
  })()`);
  console.log('CDN:', JSON.stringify(cdn, null, 1));

  process.exit(0);
})().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(3); });
