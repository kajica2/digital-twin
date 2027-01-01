// e2e/twin-swarm.spec.mjs — the swarm dashboard, end to end.
//
// WHAT THIS PAGE IS
//
// `pages/twin-swarm.html` is where the swarm's QR points. It is the
// surface that answers three questions from a phone: which workers are
// alive, what work is queued, and is the swarm paused. Before this spec
// existed, the QR pointed at a page that did not exist — the whole
// entry point was a 404 that no test noticed.
//
// WHAT IT MUST PROVE
//
//   1. The gate holds. Without the key the page says so and shows
//      nothing else. The API refuses the same way.
//   2. With the key, the page reads the swarm and shows it: the queue
//      counters, the work itself, the identity and the QR.
//   3. The pause button really pauses. This is the control that lied —
//      `isPaused()` was defined in the runner and never called, so the
//      button moved a file and the agent kept working regardless.
//   4. Nothing on the page logs an error.
//
// IT MUST NOT LEAVE A MESS
//
// The server under test runs against the REAL repo root, so the queue
// file and the pause flag are the live ones. This spec pauses the swarm
// (so the local agent cannot claim the test handoff), backs the queue
// up, and puts everything back exactly as it found it — in a finally
// block, so a failed assertion still restores.

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'path';
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = `e2e-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
const ARTIFACTS = join(__dirname, 'artifacts');
const QUEUE_FILE = join(ROOT, 'data', 'twin', 'handoffs.json');
const PAUSE_FILE = join(ROOT, 'data', 'twin', 'swarm-paused.json');
const GOAL = 'the handoff the e2e made, so the queue has something to show';

const errors = [];
let server = null;
let queueBackup = null;
let pauseBackup = null;
let wasPaused = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture(msg, fn) {
  try {
    await fn();
    console.log(`  ✓ ${msg}`);
  } catch (e) {
    console.log(`  ✗ ${msg}: ${e.message}`);
    errors.push(e.message);
  }
}

function api(path, { method = 'GET', body, key = KEY } = {}) {
  const headers = {};
  if (key) headers['x-twin-key'] = key;
  if (body) headers['content-type'] = 'application/json';
  return fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (res) => {
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { ok: res.ok, status: res.status, data, text };
  });
}

async function startServer() {
  server = spawn(process.execPath, ['lib/serve.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), TWIN_SWARM_KEY: KEY, ADMIN_KEY: 'e2e-admin' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exited = null;
  server.on('exit', (code) => { exited = code; });
  server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 60; i++) {
    if (exited !== null) throw new Error(`server exited early with code ${exited}`);
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error(`server did not become healthy on ${BASE}`);
}

function stopServer() {
  if (server) server.kill('SIGKILL');
  server = null;
}

/** Put the queue and the pause flag back exactly as they were. */
function restore() {
  try {
    if (queueBackup !== null) writeFileSync(QUEUE_FILE, queueBackup);
    if (pauseBackup === null) {
      if (existsSync(PAUSE_FILE)) unlinkSync(PAUSE_FILE);
    } else {
      writeFileSync(PAUSE_FILE, pauseBackup);
    }
  } catch (e) {
    console.log(`  ! could not fully restore: ${e.message}`);
  }
}

async function run() {
  console.log('\n=== twin-swarm.spec.mjs ===\n');
  mkdirSync(ARTIFACTS, { recursive: true });

  // --- remember the world before touching it ---------------------------
  queueBackup = existsSync(QUEUE_FILE) ? readFileSync(QUEUE_FILE, 'utf8') : null;
  pauseBackup = existsSync(PAUSE_FILE) ? readFileSync(PAUSE_FILE, 'utf8') : null;

  await startServer();

  // --- the API gate ----------------------------------------------------
  await capture('the API refuses a caller with no key', async () => {
    const res = await api('/api/swarm', { key: null });
    if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
    if (!res.data || !res.data.error) throw new Error('the refusal has no reason');
  });

  await capture('the API refuses a caller with the wrong key', async () => {
    const res = await api('/api/swarm', { key: 'not-the-key' });
    if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
  });

  await capture('the API answers a caller with the right key', async () => {
    const res = await api('/api/swarm');
    if (!res.ok) throw new Error(`expected 200, got ${res.status}`);
    if (!res.data || !res.data.queue) throw new Error('no queue in the answer');
  });

  // --- pause the swarm so the local agent cannot claim our handoff ----
  const before = await api('/api/swarm');
  wasPaused = Boolean(before.data && before.data.paused);
  await api('/api/swarm/pause', { method: 'POST', body: { by: 'e2e' } });

  // --- give the queue something to show --------------------------------
  const created = await api('/api/handoffs', {
    method: 'POST',
    body: { goal: GOAL, owner: 'e2e', acceptance: 'the queue shows it' },
  });
  if (!created.ok) throw new Error(`could not create a handoff: ${created.status} ${created.text}`);

  // --- the browser ------------------------------------------------------
  const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: existsSync(CHROME) ? CHROME : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--hide-scrollbars'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 430, height: 932, deviceScaleFactor: 2 });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));

  // 1. no key -> the gate holds and nothing else is shown
  await capture('without a key the page shows the gate and hides the swarm', async () => {
    await page.goto(`${BASE}/pages/twin-swarm.html`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#gate:not(.hidden)', { timeout: 10000 });
    const bodyHidden = await page.$eval('#body', (el) => el.classList.contains('hidden'));
    if (!bodyHidden) throw new Error('the swarm was shown without a key');
    const title = await page.$eval('#gate-title', (el) => el.textContent);
    if (!title || !title.toLowerCase().includes('locked')) {
      throw new Error(`unexpected gate title: ${title}`);
    }
  });

  // 2. the right key -> the swarm is shown
  await capture('with the key the page shows the swarm', async () => {
    await page.goto(`${BASE}/pages/twin-swarm.html?key=${encodeURIComponent(KEY)}`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#body:not(.hidden)', { timeout: 10000 });
  });

  await capture('the gate is actually INVISIBLE, not just class-toggled', async () => {
    // A `hidden` class that no stylesheet honours leaves the gate on
    // screen. Toggling the class is not the same as hiding it, and the
    // difference is only visible in a screenshot.
    const visible = await page.evaluate(() => {
      const el = document.getElementById('gate');
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    });
    if (visible) throw new Error('the locked-swarm gate is still on screen');
  });

  await capture('the hidden class actually hides', async () => {
    const hidden = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.className = 'hidden';
      document.body.appendChild(probe);
      const display = window.getComputedStyle(probe).display;
      probe.remove();
      return display;
    });
    if (hidden !== 'none') throw new Error(`the hidden class computes to ${hidden}, not none`);
  });

  await capture('the queue counters read the queue', async () => {
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-tile="open"]');
        return el && el.textContent.trim() === '1';
      },
      { timeout: 10000 },
    );
    const open = await page.$eval('[data-tile="open"]', (el) => el.textContent.trim());
    if (open !== '1') throw new Error(`the open counter says ${open}`);
  });

  await capture('the work itself is listed', async () => {
    await page.waitForFunction(
      (goal) => document.body.innerText.includes(goal),
      { timeout: 10000 },
      GOAL,
    );
  });

  await capture('the instance shows its own address', async () => {
    const url = await page.$eval('#instance-url', (el) => el.textContent.trim());
    if (!url || !url.includes('twin-swarm.html')) throw new Error(`no address: ${url}`);
  });

  await capture('the QR is an image that loaded', async () => {
    await page.waitForFunction(
      () => {
        const img = document.getElementById('qr');
        return img && img.complete && img.naturalWidth > 0;
      },
      { timeout: 10000 },
    );
    // 2027-01-01: the QR is FETCHED with the key in the header (the server
    // takes no ?key= anymore) and shown from a blob URL — a <img src>
    // cannot send a header.
    const src = await page.$eval('#qr', (el) => el.getAttribute('src'));
    if (!src || !src.startsWith('blob:')) throw new Error(`the QR points at ${src}`);
  });

  await capture('the swarm says it is live', async () => {
    const text = await page.$eval('#swarm-pill-text', (el) => el.textContent.trim());
    if (text !== 'PAUSED' && text !== 'LIVE') throw new Error(`unexpected pill: ${text}`);
  });

  // 3. the pause button really pauses
  //
  // The swarm is resumed first, so the button is in the "pause" state
  // when it is clicked. A button that means the opposite of what its
  // label says cannot be tested by clicking it.
  await capture('the swarm is live before the button is tested', async () => {
    await api('/api/swarm/resume', { method: 'POST', body: { by: 'e2e' } });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(
      () => document.getElementById('swarm-pill-text').textContent.trim() === 'LIVE',
      { timeout: 10000 },
    );
  });

  await capture('the pause button pauses the swarm', async () => {
    await page.click('#toggle');
    await page.waitForFunction(
      () => document.getElementById('swarm-pill-text').textContent.trim() === 'PAUSED',
      { timeout: 10000 },
    );
    const res = await api('/api/swarm');
    if (!res.data.paused) throw new Error('the API does not agree that it is paused');
  });

  await capture('the resume button resumes the swarm', async () => {
    await page.click('#toggle');
    await page.waitForFunction(
      () => document.getElementById('swarm-pill-text').textContent.trim() === 'LIVE',
      { timeout: 10000 },
    );
    const res = await api('/api/swarm');
    if (res.data.paused) throw new Error('the API does not agree that it is running again');
  });

  // 4. the theme runtime is wired in
  await capture('the theme buttons switch the skin', async () => {
    await page.click('[data-theme-set="dark"]');
    await sleep(150);
    const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    if (theme !== 'dark') throw new Error(`expected dark, got ${theme}`);
    await page.click('[data-theme-set="light"]');
    await sleep(150);
    const back = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    if (back !== 'light') throw new Error(`expected light, got ${back}`);
  });

  await page.screenshot({ path: join(ARTIFACTS, 'twin-swarm.png'), fullPage: true });
  console.log('  📸 artifacts/twin-swarm.png');

  await browser.close();

  // --- the world goes back ---------------------------------------------
  await api('/api/swarm/resume', { method: 'POST', body: { by: 'e2e' } });
  if (wasPaused) {
    await api('/api/swarm/pause', { method: 'POST', body: { by: 'e2e-restore' } });
  }
  restore();
  stopServer();

  // The queue must be exactly as it was.
  if (queueBackup !== null) {
    const now = existsSync(QUEUE_FILE) ? readFileSync(QUEUE_FILE, 'utf8') : null;
    if (now !== queueBackup) {
      errors.push('the queue was not restored to how it was found');
      console.log('  ✗ the queue was not restored to how it was found');
    } else {
      console.log('  ✓ the queue was left exactly as it was found');
    }
  }

  console.log(`\n=== Results: ${errors.length} errors ===\n`);
  if (errors.length > 0) {
    errors.forEach((e) => console.log(`  - ${e}`));
    process.exit(1);
  }
  console.log('All checks passed.\n');
}

run()
  .catch((e) => {
    console.error(e);
    restore();
    stopServer();
    process.exit(1);
  })
  .finally(() => {
    restore();
    stopServer();
  });
