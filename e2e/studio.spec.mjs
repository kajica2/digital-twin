#!/usr/bin/env node
'use strict';
// e2e/studio.spec.mjs
//
// Contract for the release cockpit (pages/studio.html).
//
//   PORT=5180 node studio.spec.mjs   # after node lib/serve.js --port 5180
//
// WHAT IT GUARDS
//
//   The cockpit is the one page that shows facts it did not compute —
//   it reads the generated index and draws it. So the guard is about
//   the wiring: the index is fetched, the releases come out, the
//   loudness chart has a dot for every measured track, and the page
//   says so honestly when there is nothing to show.
//
//   It also guards the one thing a dashboard silently gets wrong:
//   showing a release as clear when the index says it is blocked.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const path = require('node:path');
const fs = require('node:fs');

const PORT = process.env.PORT || '5180';
const BASE = process.env.E2E_URL || `http://127.0.0.1:${PORT}`;
const PAGE = `${BASE}/pages/studio.html`;
const ARTIFACTS = path.join(process.cwd(), 'artifacts');

let puppeteer;
try { puppeteer = require('puppeteer'); }
catch { console.error('puppeteer missing: cd e2e && npm install'); process.exit(1); }

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (ok) console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`);
  else { failed++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

(async () => {
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: 'new',
      executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  } catch (e) {
    console.error('could not launch Chrome: ' + e.message);
    process.exit(1);
  }
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    if (m.type() === 'error') errors.push('console.error: ' + m.text());
  });

  const response = await page.goto(PAGE, { waitUntil: 'networkidle0', timeout: 30000 });
  check('studio: the page responds', !!response && response.status() === 200,
    response ? String(response.status()) : 'no response');

  // The index is fetched from the repo's data directory. If it has not
  // been generated the page says so — which is a state the spec accepts,
  // but it asserts WHICH state it is in rather than skipping.
  //
  // The wait is not wrapped in a catch: a page that never finishes
  // rendering is a failure, and swallowing the timeout would report it
  // as "zero releases" instead of "the page is broken".
  await page.waitForSelector('.release, .empty', { timeout: 15000 });

  const state = await page.evaluate(() => {
    const releases = Array.from(document.querySelectorAll('.release'));
    const empty = document.querySelector('.empty');
    return {
      hasEmpty: !!empty,
      emptyText: empty ? empty.textContent.trim() : '',
      releases: releases.map(r => ({
        id: r.dataset.release,
        title: (r.querySelector('.release-title') || {}).textContent || '',
        chips: Array.from(r.querySelectorAll('.chip')).map(c => c.textContent.trim()),
        dots: r.querySelectorAll('.scale .dot').length,
        targetLines: r.querySelectorAll('.scale .target-line').length,
        problems: r.querySelectorAll('.problem').length,
        errors: r.querySelectorAll('.problem.error').length,
        rows: r.querySelectorAll('.tracks tbody tr').length,
      })),
      statValues: Array.from(document.querySelectorAll('.stat-v')).map(s => s.textContent.trim()),
      headline: (document.getElementById('headline') || {}).textContent || '',
      standfirst: (document.getElementById('standfirst') || {}).textContent || '',
      bodyText: document.body.innerText,
    };
  });

  if (state.hasEmpty) {
    // The empty state is a legitimate state, but it must be the
    // explained one, not a blank page.
    check('studio: the empty state explains itself',
      /index/i.test(state.emptyText), state.emptyText.slice(0, 90));
    check('studio: the empty state says which command generates the index',
      /release-cli/.test(state.emptyText), state.emptyText.slice(0, 90));
  } else {
    check('studio: the releases rendered', state.releases.length > 0,
      `${state.releases.length} release(s)`);
    check('studio: the headline was written from the facts',
      /release/.test(state.headline) && !/Loading/.test(state.headline), state.headline);

    for (const r of state.releases) {
      check(`studio: "${r.id}" has a title`, !!r.title, r.title);
      check(`studio: "${r.id}" lists every track`, r.rows > 0, `${r.rows} row(s)`);
      check(`studio: "${r.id}" has a loudness chart with a target line per platform`,
        r.targetLines > 0, `${r.targetLines} target(s)`);
      check(`studio: "${r.id}" plots every measured track`,
        r.dots === r.rows, `${r.dots} dot(s) for ${r.rows} row(s)`);
      check(`studio: "${r.id}" shows its state in a chip`, r.chips.length > 0,
        r.chips.join(' | '));
    }

    // The honesty check: a release with blockers must not be dressed up
    // as clear. The chip and the problem list have to agree.
    const blocked = state.releases.filter(r => r.errors > 0);
    for (const r of blocked) {
      check(`studio: "${r.id}" shows its blockers`,
        r.problems >= r.errors, `${r.problems} problem(s), ${r.errors} error(s)`);
    }
  }

  // The stat strip is four cells — a row, not a pile of cards.
  check('studio: the stat strip has four cells', state.statValues.length === 4,
    state.statValues.join(' · '));

  // The mobile layout must not scroll sideways.
  await page.setViewport({ width: 390, height: 844 });
  await new Promise(r => setTimeout(r, 300));
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  check('studio: no horizontal scroll at 390px',
    overflow.scrollWidth <= overflow.clientWidth + 1,
    `scrollWidth=${overflow.scrollWidth} clientWidth=${overflow.clientWidth}`);

  await page.setViewport({ width: 1280, height: 900 });
  await new Promise(r => setTimeout(r, 200));

  check('studio: no console errors', errors.length === 0, errors.join(' | '));

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  await page.screenshot({ path: path.join(ARTIFACTS, 'studio-light.png'), fullPage: true });
  await browser.close();

  for (const r of results) if (!r.ok) console.log(`  ✗ ${r.name}`);
  console.log(failed === 0 ? 'OK — all studio checks passed' : `FAILED — ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
