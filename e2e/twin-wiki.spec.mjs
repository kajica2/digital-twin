// e2e/twin-wiki.spec.mjs — the wiki page, end to end.
//
// WHAT IT MUST PROVE
//
//   1. The page loads with its title and a real article (headings, lede).
//   2. The Contents rail is live: every contents link resolves to an id on
//      the page, and every section heading is in the contents — a wiki with
//      a broken table of contents is a wiki nobody can navigate.
//   3. The infobox carries the quick facts (harness, models, queue …).
//   4. Every internal link on the page resolves on the server (200) — a
//      "See also" that 404s is worse than no "See also".
//   5. The theme buttons switch the skin and the mobile layout does not
//      scroll sideways.
//   6. Nothing logs a console error.

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 6100 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const ARTIFACTS = join(__dirname, 'artifacts');

const failures = [];
const consoleErrors = [];
let server = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture(msg, fn) {
  try {
    await fn();
    console.log(`  ✓ ${msg}`);
  } catch (e) {
    console.log(`  ✗ ${msg}: ${e.message}`);
    failures.push(`${msg}: ${e.message}`);
  }
}

async function startServer() {
  server = spawn(process.execPath, ['lib/serve.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), ADMIN_KEY: 'e2e-admin' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exited = null;
  server.on('exit', (code) => { exited = code; });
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

async function run() {
  console.log('\n=== twin-wiki.spec.mjs ===\n');
  mkdirSync(ARTIFACTS, { recursive: true });

  await startServer();

  const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: existsSync(CHROME) ? CHROME : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--hide-scrollbars'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(`[console] ${msg.text()}`); });
  page.on('pageerror', (e) => consoleErrors.push(`[pageerror] ${e.message}`));

  const res = await page.goto(`${BASE}/pages/twin-wiki.html`, { waitUntil: 'networkidle0' });
  await capture('the wiki page is served with 200', async () => {
    if (!res || res.status() !== 200) throw new Error(`status ${res && res.status()}`);
  });

  await capture('the title names the wiki', async () => {
    const title = await page.title();
    if (!/Digital Twin/i.test(title) || !/wiki/i.test(title)) throw new Error(title);
  });

  // --- the article ------------------------------------------------------
  await capture('the article has a title, a lede, and at least 10 sections', async () => {
    const h1 = await page.$eval('.wiki-article h1', (el) => el.textContent.trim());
    if (!/Digital Twin/i.test(h1)) throw new Error(`h1 is "${h1}"`);
    const lede = await page.$eval('.wiki-lede', (el) => el.textContent.trim());
    if (lede.length < 120) throw new Error('the lede is too short to be a summary');
    const sections = await page.$$eval('.wiki-article h2[id]', (els) => els.length);
    if (sections < 10) throw new Error(`only ${sections} sections with ids`);
  });

  // --- the contents rail ------------------------------------------------
  await capture('every contents link resolves to an id on the page', async () => {
    const links = await page.$$eval('.wiki-toc a', (els) => els.map((a) => a.getAttribute('href')));
    if (links.length < 10) throw new Error(`contents has ${links.length} links`);
    const missing = [];
    for (const href of links) {
      if (!href || !href.startsWith('#')) { missing.push(`${href} (not an anchor)`); continue; }
      const found = await page.evaluate((id) => Boolean(document.getElementById(id)), href.slice(1));
      if (!found) missing.push(href);
    }
    if (missing.length) throw new Error(`links to nowhere: ${missing.join(', ')}`);
  });

  await capture('every section heading is listed in the contents', async () => {
    const sections = await page.$$eval('.wiki-article h2[id]', (els) => els.map((h) => `#${h.id}`));
    const tocs = await page.$$eval('.wiki-toc a', (els) => els.map((a) => a.getAttribute('href')));
    const unlisted = sections.filter((id) => !tocs.includes(id));
    if (unlisted.length) throw new Error(`sections not in the contents: ${unlisted.join(', ')}`);
  });

  // --- the infobox ------------------------------------------------------
  await capture('the infobox lists the quick facts', async () => {
    const box = await page.$eval('.infobox', (el) => ({
      pairs: el.querySelectorAll('dt').length,
      text: el.textContent || '',
    }));
    if (box.pairs < 8) throw new Error(`only ${box.pairs} facts`);
    for (const word of ['Harness', 'Models', 'Queue', 'Licence']) {
      if (!box.text.includes(word)) throw new Error(`infobox is missing "${word}"`);
    }
  });

  await capture('the page names the harness, the models and the swarm', async () => {
    const text = await page.evaluate(() => document.body.innerText);
    for (const needle of [
      'persistent-agent-loop.py', 'exec', 'MiniMax', 'Ollama', 'openai-compatible',
      'lease', 'handoff', 'seal', 'governor', 'GitHub watch',
    ]) {
      if (!text.includes(needle)) throw new Error(`the article never mentions "${needle}"`);
    }
  });

  // --- the internal links ----------------------------------------------
  await capture('every internal link on the page resolves on the server', async () => {
    const hrefs = await page.$$eval('.wiki-article a[href], .wiki-footer a[href]', (els) => els.map((a) => a.getAttribute('href')));
    const internal = [...new Set(hrefs.filter((h) => h && !/^(https?:|mailto:|#)/.test(h)))];
    if (!internal.length) throw new Error('no internal links at all');
    const broken = [];
    for (const href of internal) {
      const url = new URL(href, `${BASE}/pages/twin-wiki.html`).toString();
      const r = await fetch(url);
      if (!r.ok) broken.push(`${href} → ${r.status}`);
    }
    if (broken.length) throw new Error(`broken links: ${broken.join(', ')}`);
  });

  // --- the theme --------------------------------------------------------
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

  // --- the phone layout --------------------------------------------------
  await capture('on a phone the contents rail is stacked and nothing scrolls sideways', async () => {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await sleep(200);
    const layout = await page.evaluate(() => ({
      cols: getComputedStyle(document.querySelector('.wiki-shell')).gridTemplateColumns.split(' ').length,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      float: getComputedStyle(document.querySelector('.infobox')).float,
    }));
    if (layout.cols !== 1) throw new Error(`expected one column, got ${layout.cols}`);
    if (layout.overflow > 1) throw new Error(`horizontal overflow of ${layout.overflow}px`);
    if (layout.float !== 'none') throw new Error(`infobox still floats (${layout.float})`);
  });

  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(ARTIFACTS, 'twin-wiki.png'), fullPage: true });
  console.log('  📸 artifacts/twin-wiki.png');

  await browser.close();
  stopServer();
}

try {
  await run();
} catch (e) {
  console.error(`\n[twin-wiki.spec] ERROR: ${e && e.message ? e.message : e}`);
  failures.push(String(e && e.message ? e.message : e));
} finally {
  try { stopServer(); } catch { /* already stopped */ }
}

await capture('the page logs 0 console errors', async () => {
  if (consoleErrors.length) throw new Error(consoleErrors.slice(0, 3).join(' | '));
});

console.log(`\n[twin-wiki.spec] ${failures.length ? 'FAILED' : 'OK'}${failures.length ? ` — ${failures.length} check(s) failed` : ' — all checks passed'}`);
process.exit(failures.length ? 1 : 0);
