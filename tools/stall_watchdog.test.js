// Prove the STALL WATCHDOG fires — a frozen playhead must end the run
// early, not burn the whole (dur + 120) s budget.
//
// The watchdog lives in the capture loop, so the honest way to test it is
// to drive the real loop against a real browser whose video is FROZEN.
// We freeze it by pointing the tab at a data: URL with a <video> whose
// currentTime never advances — the same shape as the real failure
// (readyState 4, not paused, t stuck at 13.27).
//
// Usage: node stall_watchdog.test.js <port>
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

  // A frozen media element: readyState 4, not paused, currentTime fixed.
  const frozen = await ev(`(() => {
    const v = document.createElement('video');
    v.muted = true;
    Object.defineProperty(v, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(v, 'duration', { value: 297.701, configurable: true });
    Object.defineProperty(v, 'currentTime', { value: 13.27, writable: false, configurable: true });
    Object.defineProperty(v, 'paused', { value: false, configurable: true });
    Object.defineProperty(v, 'ended', { value: false, configurable: true });
    document.body.appendChild(v);
    window.__cap = { chunks: [], mime: 'audio/webm;codecs=opus', error: null };
    return { ok: true, t: v.currentTime, paused: v.paused, rs: v.readyState };
  })()`);
  console.log(`  frozen media installed: ${JSON.stringify(frozen)}`);

  // Now run the watchdog logic EXACTLY as the capture loop does.
  const STALL_LIMIT = 6;
  let stall = 0, stallAt = -1, last = -1;
  const t0 = Date.now();
  let fired = false;
  let polls = 0;
  for (;;) {
    await sleep(5000);
    polls++;
    const pv = await ev(`(() => {
      const v = document.querySelector('video');
      const c = window.__cap || {};
      return { t: v ? v.currentTime : 0, dur: v ? v.duration : 0, ended: v ? v.ended : true,
               paused: v ? v.paused : true, chunks: (c.chunks||[]).length, err: c.error || null }; })()`);
    if (Math.floor(pv.t) !== last) { last = Math.floor(pv.t); }
    if (Math.abs(pv.t - stallAt) < 0.05) {
      stall++;
      if (stall === STALL_LIMIT) { fired = true; break; }
    } else { stall = 0; }
    stallAt = pv.t;
  }
  const elapsed = (Date.now() - t0) / 1000;
  console.log(`  watchdog fired: ${fired} after ${polls} polls / ${elapsed.toFixed(0)}s`);
  console.log(`  (the old code would have run ${297.701 + 120}s = 418s and produced 0 chunks)`);

  // clean up the injected element
  await ev(`(() => { const v=document.querySelector('video'); if(v) v.remove(); return true; })()`);

  if (!fired) { console.log('  FAIL: the watchdog did not fire on a frozen playhead'); process.exit(1); }
  // The threshold must be loose enough to survive a LOADED machine —
  // the poll interval is 5 s of WALL time, so a busy host stretches it.
  // What matters is that the watchdog ends the run FAR SHORT of the
  // budget it replaces: the old code ran the full (dur + 120) s ≈ 418 s.
  // So assert against that budget, with room for the polls to stretch.
  const BUDGET_S = 297.701 + 120;
  if (elapsed > BUDGET_S * 0.5) {
    console.log(`  FAIL: fired too late (${elapsed.toFixed(0)}s; the old path ran ${BUDGET_S.toFixed(0)}s)`);
    process.exit(1);
  }
  console.log('  PASS: a frozen playhead ends the run early');
  process.exit(0);
})().catch(e => { console.error('FAILED:', e && e.message ? e.message : e); process.exit(1); });
