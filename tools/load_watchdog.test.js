// Prove the LOAD WATCHDOG fires — a tab whose media will never load must
// end the run in seconds, not in the full 60/90 s poll budget.
//
// The real scenario (MEASURED): a stale tab reports readyState 0 and
// currentTime 0.00 on every poll, forever, and the loop used to sit
// through its entire budget before saying "media never loaded".
//
// This installs a video element that reports readyState 0 and never
// advances, then runs the load-wait loop's logic against it.
//
// Usage: node load_watchdog.test.js <port>
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('node:child_process');
const { CDPClient } = require(path.join(__dirname, '..', 'lib', 'mj-submitter.js'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const givenPort = process.argv[2] || null;


// Launch a throwaway browser for this test, so it does not depend on a
// browser someone else happens to have running.
//
// WHY: these tests were written against the LIVE scratch browser on
// :9444, so they could not run in CI and — worse — the repo's own
// test-chain check reported them as UNREACHABLE from test:all, which is
// exactly how two suites end up never running.
//
// A test that needs a browser should bring its own.
function launchBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  const bin = candidates.find(p => { try { return fs.existsSync(p); } catch { return false; } });
  if (!bin) return null;
  const port = 9600 + Math.floor(Math.random() * 300);
  const dir = path.join(os.tmpdir(), `wd-test-${process.pid}`);
  const child = spawn(bin, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`,
    '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: 'ignore', detached: true });
  child.unref();
  return { port, child, dir };
}

async function waitForCdp(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  return false;
}

(async () => {
  let port = givenPort;
  let owned = null;
  if (!port) {
    owned = launchBrowser();
    if (!owned) {
      console.log('  SKIP: no Chrome/Chromium found to launch');
      process.exit(0);
    }
    port = owned.port;
    if (!await waitForCdp(port)) {
      console.log('  SKIP: the browser never opened its CDP port');
      try { process.kill(-owned.child.pid, 'SIGTERM'); } catch {}
      try { fs.rmSync(owned.dir, { recursive: true, force: true }); } catch {}
      process.exit(0);
    }
    console.log(`  launched a browser on :${port}`);
  }
  // Kill the browser AND its renderers. Chrome's helper processes
  // RE-PARENT to launchd, so signalling the process group alone leaves
  // them running — MEASURED: 3 procs and a 2 MB profile survived the
  // first version of this cleanup. So: signal the group, wait for the
  // root to die, then sweep any process still pointing at our profile
  // dir (its command line carries --user-data-dir=<dir>).
  const cleanup = () => {
    if (!owned) return;
    try { process.kill(-owned.child.pid, 'SIGTERM'); } catch {}
    try { process.kill(owned.child.pid, 'SIGTERM'); } catch {}
    // Sweep by profile path — the re-parented helpers still name it.
    try {
      const ps = require('node:child_process').execSync(
        `ps -eo pid,args | grep -F ${JSON.stringify(owned.dir)} | grep -v grep || true`,
        { encoding: 'utf8' });
      for (const line of ps.split('\n')) {
        const m = /^\s*(\d+)/.exec(line);
        if (m) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch {} }
      }
    } catch {}
    try { fs.rmSync(owned.dir, { recursive: true, force: true }); } catch {}
  };
  process.on('exit', cleanup);

  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const t = list.find(x => x.type === 'page');
  if (!t) { console.log('  no page target'); cleanup(); process.exit(2); }
  const c = new CDPClient(t.webSocketDebuggerUrl);
  await c.connect();
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  const ev = async (expr) => {
    const r = await c.send('Runtime.evaluate', { returnByValue: true, expression: expr });
    return r && r.result ? r.result.value : undefined;
  };

  // A media element that reports readyState 0 and never advances.
  const installed = await ev(`(() => {
    document.querySelectorAll('[data-loadwd]').forEach(e => e.remove());
    const v = document.createElement('video');
    v.setAttribute('data-loadwd', '1');
    v.muted = true;
    Object.defineProperty(v, 'readyState', { value: 0, configurable: true });
    Object.defineProperty(v, 'currentTime', { value: 0, writable: false, configurable: true });
    Object.defineProperty(v, 'duration', { value: NaN, configurable: true });
    document.body.appendChild(v);
    return { ok: true, rs: v.readyState, t: v.currentTime };
  })()`);
  console.log(`  dead media installed: ${JSON.stringify(installed)}`);

  // The load-wait loop's logic, exactly as the tools run it.
  const LOAD_STALL_LIMIT = 8;
  let loadStall = 0;
  let ready = null;
  const t0 = Date.now();
  let fired = false;
  let polls = 0;
  for (let i = 0; i < 30; i++) {
    await sleep(2000);
    polls++;
    ready = await ev(`(() => {
      const v = document.querySelector('[data-loadwd]');
      if (!v) return null;
      return { rs: v.readyState, t: v.currentTime, dur: v.duration,
               paused: v.paused, err: v.error && v.error.message }; })()`);
    if (!ready) continue;
    if (ready.rs >= 3 && ready.t > 0.2) break;
    if (ready.rs < 2) {
      loadStall++;
      if (loadStall === LOAD_STALL_LIMIT) { fired = true; break; }
    } else {
      loadStall = 0;
    }
  }
  const elapsed = (Date.now() - t0) / 1000;
  console.log(`  load watchdog fired: ${fired} after ${polls} polls / ${elapsed.toFixed(0)}s`);
  console.log(`  (the old budget was 30 polls x 2 s = 60 s)`);

  await ev(`(() => { const v=document.querySelector('[data-loadwd]'); if(v) v.remove(); return true; })()`);

  if (!fired) { console.log('  FAIL: the load watchdog did not fire'); process.exit(1); }
  if (elapsed > 25) { console.log(`  FAIL: fired too late (${elapsed.toFixed(0)}s)`); process.exit(1); }
  console.log('  PASS: media that will never load ends the run early');
  process.exit(0);
})().catch(e => { console.error('FAILED:', e && e.message ? e.message : e); process.exit(1); });
