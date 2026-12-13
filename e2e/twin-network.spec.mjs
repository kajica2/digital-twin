// e2e/twin-network.spec.mjs — the network page, end to end.
//
// WHAT IT MUST PROVE
//
//   1. The page loads and renders the network.
//   2. Publishing a presence puts this twin on the list, with its own
//      identity, its address and its place.
//   3. The cloud identity is HONEST. This machine has no Firebase
//      project, so the page must say so rather than pretending there is
//      a signed-in user — a panel that shows "SIGNED IN" when nobody
//      signed in is worse than no panel.
//   4. Nothing on the page logs an error.
//
// IT MUST NOT LEAVE A MESS
//
//   The server runs against the REAL repo root, so the local registry
//   file is the real one. This spec backs it up and puts it back.

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 5500 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = `e2e-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
const ARTIFACTS = join(__dirname, 'artifacts');
const REGISTRY_FILE = join(ROOT, 'data', 'twin', 'network', 'registry.json');

const errors = [];
let server = null;
let registryBackup = null;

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

function api(path, { method = 'GET', body = null, key = KEY } = {}) {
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

function restore() {
  try {
    if (registryBackup !== null) writeFileSync(REGISTRY_FILE, registryBackup);
  } catch (e) {
    console.log(`  ! could not restore the registry: ${e.message}`);
  }
}

async function run() {
  console.log('\n=== twin-network.spec.mjs ===\n');
  mkdirSync(ARTIFACTS, { recursive: true });

  registryBackup = existsSync(REGISTRY_FILE) ? readFileSync(REGISTRY_FILE, 'utf8') : null;

  await startServer();

  // --- the API gate ----------------------------------------------------
  await capture('the network API refuses a caller with no key', async () => {
    const res = await api('/api/network', { key: null });
    if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
    if (!res.data || !res.data.error) throw new Error('the refusal has no reason');
  });

  await capture('the network API answers a caller with the key', async () => {
    const res = await api('/api/network');
    if (!res.ok) throw new Error(`expected 200, got ${res.status}`);
    if (!Array.isArray(res.data.presences)) throw new Error('no presences in the answer');
  });

  // --- the cloud identity ---------------------------------------------
  await capture('the Firebase config endpoint reports what is configured', async () => {
    const res = await api('/api/network/config');
    if (!res.ok) throw new Error(`expected 200, got ${res.status}`);
    if (typeof res.data.configured !== 'boolean') throw new Error('no configured flag');
    // A machine with no project must not be handed an invented one.
    if (!res.data.configured && res.data.config) {
      throw new Error('a config was invented for a machine that has none');
    }
  });

  // --- publish ---------------------------------------------------------
  await capture('publishing puts this twin on the network', async () => {
    const res = await api('/api/network/publish', { method: 'POST', body: { by: 'e2e' } });
    if (!res.ok) throw new Error(`expected 200, got ${res.status}`);
    if (!res.data.presence) throw new Error('no presence in the answer');
    if (!res.data.presence.host) throw new Error('the presence has no host');
    if (!Array.isArray(res.data.presence.addresses)) throw new Error('the presence has no addresses');
  });

  await capture('the presence carries the machine\'s identity', async () => {
    const res = await api('/api/network');
    const mine = res.data.presences.find((p) => p.self);
    if (!mine) throw new Error('this twin is not in its own network');
    if (!mine.id) throw new Error('the presence has no id');
    if (!mine.seenAt) throw new Error('the presence has no timestamp');
  });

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

  await capture('the page loads and lists the twins', async () => {
    await page.goto(`${BASE}/pages/twin-network.html?key=${encodeURIComponent(KEY)}`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('.twin', { timeout: 15000 });
  });

  await capture('this machine is marked as this machine', async () => {
    await page.waitForSelector('.twin.is-self', { timeout: 10000 });
    const text = await page.$eval('.twin.is-self', (el) => el.textContent);
    if (!text.includes('THIS MACHINE')) throw new Error('this twin is not marked');
  });

  await capture('the twin\'s identity and address are shown', async () => {
    const text = await page.$eval('.twin.is-self', (el) => el.textContent);
    if (!text.includes('identity')) throw new Error('no identity row');
    if (!text.includes('address')) throw new Error('no address row');
    if (!text.includes('location')) throw new Error('no location row');
  });

  await capture('the registry in use is named', async () => {
    const text = await page.$eval('#registry-text', (el) => el.textContent.trim());
    if (!text || !/LOCAL|CLOUD/.test(text)) throw new Error(`unexpected registry text: ${text}`);
  });

  await capture('the cloud identity is honest about not being signed in', async () => {
    // No Firebase project on this machine, so there is nobody signed in.
    // The page must say that, not show a signed-in state.
    const text = await page.$eval('#auth-detail', (el) => el.textContent);
    if (/signed in as/i.test(text)) throw new Error('the page claims somebody is signed in');
    const state = await page.$eval('#auth-text', (el) => el.textContent.trim());
    if (!state) throw new Error('the identity state is empty');
  });

  await capture('the publish button works', async () => {
    await page.click('#publish');
    await page.waitForFunction(
      () => {
        const el = document.getElementById('publish');
        return el && !el.disabled && el.textContent.indexOf('Publish') === 0;
      },
      { timeout: 15000 },
    );
    const twins = await page.$$('.twin');
    if (!twins.length) throw new Error('the network is empty after publishing');
  });

  await page.screenshot({ path: join(ARTIFACTS, 'twin-network.png'), fullPage: true });
  console.log('  📸 artifacts/twin-network.png');

  await browser.close();

  restore();
  stopServer();

  if (registryBackup !== null) {
    const now = existsSync(REGISTRY_FILE) ? readFileSync(REGISTRY_FILE, 'utf8') : null;
    if (now !== registryBackup) {
      errors.push('the registry was not restored to how it was found');
      console.log('  ✗ the registry was not restored to how it was found');
    } else {
      console.log('  ✓ the registry was left exactly as it was found');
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
