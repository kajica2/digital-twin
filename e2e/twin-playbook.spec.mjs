// e2e/twin-playbook.spec.mjs — the playbook, end to end.
//
// WHAT IT MUST PROVE
//
//   1. The goal index renders — every goal has a card.
//   2. The search actually filters. A search box that does not filter
//      is worse than no search box, because it looks like it works.
//   3. The flowcharts render as SVG with real nodes and arrows — the
//      page builds them from a spec, so a broken renderer would leave
//      the page full of empty boxes.
//   4. The commands are the REAL commands. A guide that says `npm run
//      boot` when the script is called something else is a trap.
//   5. Nothing on the page logs an error.

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { join, dirname } from 'path';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 5800 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const ARTIFACTS = join(__dirname, 'artifacts');

const errors = [];
let server = null;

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

async function startServer() {
  server = spawn(process.execPath, ['lib/serve.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), ADMIN_KEY: 'e2e-admin' },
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

async function run() {
  console.log('\n=== twin-playbook.spec.mjs ===\n');
  mkdirSync(ARTIFACTS, { recursive: true });

  await startServer();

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

  await page.goto(`${BASE}/pages/twin-playbook.html`, { waitUntil: 'networkidle0' });

  // --- the index -------------------------------------------------------
  await capture('the goal index renders a card for every goal', async () => {
    await page.waitForSelector('.goal-card', { timeout: 10000 });
    const cards = await page.$$('.goal-card');
    if (cards.length < 6) throw new Error(`expected at least 6 goals, got ${cards.length}`);
    const sections = await page.$$('.goal');
    if (sections.length !== cards.length) throw new Error('a goal has no section');
  });

  await capture('every goal has a heading and a lede', async () => {
    const goals = await page.$$eval('.goal', (els) => els.map((el) => ({
      h: el.querySelector('h2') ? el.querySelector('h2').textContent.trim() : '',
      lede: el.querySelector('.goal-lede') ? el.querySelector('.goal-lede').textContent.trim() : '',
      steps: el.querySelectorAll('ol.steps > li').length,
      cmd: el.querySelector('pre.cmd') ? el.querySelector('pre.cmd').textContent.trim() : '',
    })));
    for (const g of goals) {
      if (!g.h) throw new Error('a goal has no heading');
      if (!g.lede) throw new Error(`"${g.h}" has no lede`);
      if (!g.steps) throw new Error(`"${g.h}" has no steps`);
      if (!g.cmd) throw new Error(`"${g.h}" has no commands`);
    }
  });

  // --- the flowcharts ---------------------------------------------------
  await capture('the flowcharts render as SVG with nodes and arrows', async () => {
    await page.waitForSelector('.flow-wrap svg', { timeout: 10000 });
    const flows = await page.$$eval('.flow-wrap', (els) => els.map((el) => ({
      svg: Boolean(el.querySelector('svg')),
      nodes: el.querySelectorAll('.flow-node').length,
      edges: el.querySelectorAll('.flow-edge').length,
    })));
    if (!flows.length) throw new Error('no flowcharts at all');
    for (const f of flows) {
      if (!f.svg) throw new Error('a flowchart is not an SVG');
      if (!f.nodes) throw new Error('a flowchart has no nodes');
      if (!f.edges) throw new Error('a flowchart has no arrows');
    }
  });

  await capture('a flowchart node carries readable text', async () => {
    const labels = await page.$$eval('.flow-node text', (els) => els.map((e) => e.textContent.trim()));
    const empty = labels.filter((l) => !l);
    if (empty.length) throw new Error(`${empty.length} node(s) have no label`);
    const tooLong = labels.filter((l) => l.length > 44);
    if (tooLong.length) throw new Error(`a node label is too long to fit: ${tooLong[0]}`);
  });

  // --- the search -------------------------------------------------------
  await capture('the search filters the goals', async () => {
    await page.type('#find', 'stuck');
    await sleep(250);
    const visible = await page.$$eval('.goal-card', (els) => els.filter((el) => !el.classList.contains('hidden')).length);
    if (visible === 0) throw new Error('the search matched nothing');
    if (visible >= 8) throw new Error('the search matched everything — it is not filtering');
    const sectionsHidden = await page.$$eval('.goal', (els) => els.filter((el) => el.classList.contains('hidden')).length);
    if (!sectionsHidden) throw new Error('the sections did not filter with the cards');
  });

  await capture('a search that matches nothing says so', async () => {
    await page.$eval('#find', (el) => { el.value = ''; });
    await page.type('#find', 'zzzznotathing');
    await sleep(250);
    const shown = await page.$eval('#no-match', (el) => !el.classList.contains('hidden'));
    if (!shown) throw new Error('nothing was said about the empty result');
  });

  await capture('clearing the search brings every goal back', async () => {
    await page.$eval('#find', (el) => { el.value = ''; });
    await page.type('#find', ' ');
    await page.$eval('#find', (el) => { el.value = ''; });
    await page.$eval('#find', (el) => el.dispatchEvent(new Event('input')));
    await sleep(200);
    const visible = await page.$$eval('.goal-card', (els) => els.filter((el) => !el.classList.contains('hidden')).length);
    if (visible < 6) throw new Error(`only ${visible} goals came back`);
  });

  // --- the commands are real -------------------------------------------
  await capture('the commands in the guide are commands that exist', async () => {
    // A guide that names a script this project does not have is a trap.
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const commands = await page.$$eval('pre.cmd', (els) => els.map((e) => e.textContent));
    const joined = commands.join('\n');
    const claimed = [...joined.matchAll(/\bnpm run ([a-z0-9:_-]+)/g)].map((m) => m[1]);
    if (!claimed.length) throw new Error('the guide names no npm scripts at all');
    for (const name of new Set(claimed)) {
      if (!(name in pkg.scripts)) throw new Error(`the guide says "npm run ${name}" — there is no such script`);
    }
  });

  await capture('the guide names the swarm key and the handoff CLI', async () => {
    const text = await page.evaluate(() => document.body.innerText);
    if (!text.includes('twin:swarm-key')) throw new Error('the guide never mentions the swarm key');
    if (!text.includes('twin:handoff')) throw new Error('the guide never mentions the handoff CLI');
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

  await page.screenshot({ path: join(ARTIFACTS, 'twin-playbook.png'), fullPage: true });
  console.log('  📸 artifacts/twin-playbook.png');

  await browser.close();
  stopServer();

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
    stopServer();
    process.exit(1);
  })
  .finally(() => stopServer());
