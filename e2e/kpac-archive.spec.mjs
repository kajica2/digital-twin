import puppeteer from 'puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// kpac archive — the page contract spec.
//
// URL convention (single path in every mode):
//   deployed → ${BASE}/pages/kpac-archive.html  (site root = repo root)
//   local    → ${BASE}/pages/kpac-archive.html  (node lib/serve.js --port 5180)
//
//   E2E_URL=https://kajica2.github.io/digital-twin node kpac-archive.spec.mjs
//   PORT=5180 node kpac-archive.spec.mjs
const DEPLOYED_URL = process.env.E2E_URL || null;
const PORT = process.env.PORT || '5180';
const BASE = DEPLOYED_URL || `http://127.0.0.1:${PORT}`;
const PAGE_URL = `${BASE}/pages/kpac-archive.html`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts');
fs.mkdirSync(ARTIFACTS, { recursive: true });

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
}

// The eight snapshots that have a screenshot, and the eight screenshot files
// on disk. The test keeps the two lists in step with the page in both
// directions — a missing shot or an orphaned file is a failure.
const SHOT_TS = [
  '20000226094002', '20010331180302', '20020605062306', '20030926093821',
  '20040927025223', '20080827225746', '20131105070702', '20170925104720',
];
const shotsDir = path.join(__dirname, '..', 'assets', 'kpac-archive', 'shots');

const browser = await puppeteer.launch({
  headless: 'new',
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  page.on('requestfailed', r => errors.push('reqfail: ' + r.url() + ' ' + (r.failure()?.errorText || '')));
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  try {
    await page.goto(PAGE_URL, { waitUntil: 'networkidle0', timeout: 30000 });
  } catch (err) {
    console.log('⚠ server unreachable: ' + err.message);
    console.log('start a static server first: node lib/serve.js --port 5180');
    for (const r of results) console.log(r);
    console.log(`FAILED — ${failed} check(s) failed (0 assertions could run)`);
    process.exit(1);
  }

  // ------------------------------------------------------------------
  // 1. Identity + copy — the span is the data's span (1999–2021)
  // ------------------------------------------------------------------
  const title = await page.title();
  check('title names kpac.org and the Wayback archive',
    /kpac\.org/i.test(title) && /wayback archive/i.test(title), title);
  check('title states the real span 1999–2021', /1999[–-]2021/.test(title), title);
  const h1 = await page.evaluate(() => (document.querySelector('h1')?.innerText || '').replace(/\s+/g, ' ').trim());
  check('h1 reads "kpac.org, 1999 to 2021"', /kpac\.org,\s*1999 to 2021/i.test(h1), h1);
  const bodyText = await page.evaluate(() => document.body.innerText);
  check('the old 1999–2026 span is gone from the copy',
    !/1999 to 2026/.test(bodyText) && !/27y/.test(bodyText));
  const stats = await page.evaluate(() => Array.from(document.querySelectorAll('.hero-stats .stat'))
    .map(s => s.innerText.replace(/\s+/g, ' ').trim()));
  check('hero stats are 44 / 3 / 22y / 43 KB',
    stats.length === 4 && /^44 snapshots$/i.test(stats[0]) && /^3 eras$/i.test(stats[1])
      && /^22y span$/i.test(stats[2]) && /^43 KB text captured$/i.test(stats[3]),
    stats.join(' | '));
  // The range is a property of the era cards, not of arbitrary archived text,
  // byte/character counts, or other copy in the page.
  const eras = await page.evaluate(() => Array.from(document.querySelectorAll('#eras .era')).map(card => ({
    range: card.querySelector('.era-range')?.textContent.trim(),
    count: card.querySelector('.era-count')?.textContent.trim(),
  })));
  check('the three era cards state the exact ranges and counts',
    JSON.stringify(eras) === JSON.stringify([
      {range:'1999 to 2008',count:'38 snapshots'},
      {range:'2009 to 2016',count:'3 snapshots'},
      {range:'2017 to 2021',count:'3 snapshots'},
    ]), JSON.stringify(eras));

  // ------------------------------------------------------------------
  // 2. Nav links land on real sections
  // ------------------------------------------------------------------
  for (const id of ['eras', 'screenshots', 'relics', 'snapshots']) {
    const ok = await page.evaluate((i) => !!document.getElementById(i)
      && !!document.querySelector(`.nav a[href="#${i}"]`), id);
    check(`nav links to #${id} and the section exists`, ok, id);
  }

  // ------------------------------------------------------------------
  // 3. The charts — two inline SVGs generated from the same 44 snapshots
  // ------------------------------------------------------------------
  const chart = await page.evaluate(() => {
    const tl = document.querySelector('svg.timeline-svg');
    const bars = Array.from(document.querySelectorAll('svg.timeline-svg .tl-bar'));
    const counts = Array.from(document.querySelectorAll('svg.timeline-svg .tl-count'))
      .map(e => Number(e.textContent));
    const years = Array.from(document.querySelectorAll('svg.timeline-svg .tl-year'))
      .map(e => e.textContent.trim());
    return {
      timeline: !!tl,
      role: tl ? tl.getAttribute('role') : null,
      labelled: tl ? (tl.getAttribute('aria-labelledby') || '') : '',
      titles: document.querySelectorAll('svg.timeline-svg title').length,
      bars: bars.length,
      countsSum: counts.reduce((a, b) => a + b, 0),
      years,
      barArtists: document.querySelectorAll('.tl-bar-artists').length,
      barPlaceholder: document.querySelectorAll('.tl-bar-placeholder').length,
      barParked: document.querySelectorAll('.tl-bar-parked').length,
      share: !!document.querySelector('svg.share-svg'),
      shareRects: document.querySelectorAll('svg.share-svg rect.share-artists, svg.share-svg rect.share-placeholder, svg.share-svg rect.share-parked').length,
      legend: Array.from(document.querySelectorAll('.legend li')).map(li => li.innerText.trim()),
    };
  });
  check('timeline is an inline <svg> with role=img and a <title>',
    chart.timeline && chart.role === 'img' && chart.titles >= 1 && /timeline-title/.test(chart.labelled),
    `role=${chart.role}`);
  check('timeline draws 16 bars (the years that hold snapshots)', chart.bars === 16, String(chart.bars));
  check('timeline bar labels sum to 44', chart.countsSum === 44, String(chart.countsSum));
  check('timeline spans all 23 years 1999 → 2021',
    chart.years.length === 23 && chart.years[0] === '1999' && chart.years[22] === '2021',
    `${chart.years.length} labels: ${chart.years[0]}…${chart.years[chart.years.length - 1]}`);
  check('era bars split 10 / 3 / 3', chart.barArtists === 10 && chart.barPlaceholder === 3 && chart.barParked === 3,
    `${chart.barArtists}/${chart.barPlaceholder}/${chart.barParked}`);
  check('era-share SVG has the three segment rects', chart.share && chart.shareRects === 3, `${chart.shareRects} rects`);
  check('legend names all three eras',
    chart.legend.length === 3 && chart.legend.some(t => /Artists' collective/.test(t))
      && chart.legend.some(t => /Placeholder/.test(t)) && chart.legend.some(t => /Parked domain/.test(t)),
    chart.legend.join(' | '));

  // ------------------------------------------------------------------
  // 4. Snapshot grid — 44 cards, filters, search, modal
  // ------------------------------------------------------------------
  const grid = await page.evaluate(() => ({
    cards: document.querySelectorAll('#grid .snap').length,
    count: (document.getElementById('count')?.textContent || '').trim(),
    thumbs: document.querySelectorAll('#grid .snap-thumb img').length,
  }));
  check('44 snapshot cards render', grid.cards === 44, String(grid.cards));
  check('the count line says 44 snapshots', /^44 snapshots$/.test(grid.count), grid.count);
  check('exactly 8 cards carry a screenshot thumbnail', grid.thumbs === 8, String(grid.thumbs));

  async function gridState() {
    return page.evaluate(() => ({
      cards: document.querySelectorAll('#grid .snap').length,
      count: (document.getElementById('count')?.textContent || '').trim(),
      empty: document.querySelector('#grid .empty')?.textContent || null,
    }));
  }

  await page.click('[data-filter="minimal-placeholder"]');
  let st = await gridState();
  check('Placeholder filter → 3 snapshots', st.cards === 3 && /^3 snapshots$/.test(st.count), st.count);
  await page.click('[data-filter="parked-domain"]');
  st = await gridState();
  check('Parked-domain filter → 3 snapshots', st.cards === 3 && /^3 snapshots$/.test(st.count), st.count);
  await page.click('[data-filter="artists-collective"]');
  st = await gridState();
  check("Artists' collective filter → 38 snapshots", st.cards === 38 && /^38 snapshots$/.test(st.count), st.count);
  await page.click('[data-filter="all"]');
  st = await gridState();
  check('All filter → 44 snapshots', st.cards === 44, st.count);

  await page.type('#search', 'CaArts');
  st = await gridState();
  check('search "CaArts" narrows the grid without emptying it', st.cards > 0 && st.cards < 44, `${st.cards} cards`);
  await page.evaluate(() => {
    const s = document.getElementById('search');
    s.value = 'zzzz-no-snapshot';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  st = await gridState();
  check('a search with no match shows the empty state',
    st.cards === 0 && /No snapshots match/.test(st.empty || ''), st.empty || 'no empty element');
  await page.evaluate(() => {
    const s = document.getElementById('search');
    s.value = '';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  st = await gridState();
  check('clearing the search restores 44 cards', st.cards === 44, String(st.cards));

  // Modal — snapshot WITH a screenshot
  await page.evaluate(() => document.querySelector('#grid .snap[data-ts="20010331180302"]').click());
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'true', { timeout: 3000 });
  let modal = await page.evaluate(() => {
    const shot = document.getElementById('modal-shot');
    return {
      title: (document.getElementById('modal-title')?.textContent || '').trim(),
      body: (document.getElementById('modal-body')?.textContent || '').slice(0, 120),
      shotHidden: shot.hidden,
      shotSrc: shot.getAttribute('src') || '',
      shotOk: !shot.hidden && shot.complete && shot.naturalWidth > 0,
      foot: (document.getElementById('modal-foot')?.textContent || ''),
    };
  });
  check('clicking a snapshot opens the modal with its title and text',
    /KPAC\.ORG Welcome Home/i.test(modal.title) && /KPAC\.ORG/.test(modal.body), modal.title);
  check('a snapshot with a shot shows the screenshot in the modal',
    !modal.shotHidden && modal.shotOk && /shots\/20010331180302\.jpg$/.test(modal.shotSrc),
    `${modal.shotSrc} ok=${modal.shotOk}`);
  check('the modal footer carries the actual capture timestamp and archive link',
    /Capture timestamp 20010331180302/.test(modal.foot) && /view on archive/.test(modal.foot));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'false', { timeout: 3000 });
  check('Escape closes the modal', true);

  // Modal — snapshot WITHOUT a screenshot
  await page.evaluate(() => document.querySelector('#grid .snap[data-ts="19991128053202"]').click());
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'true', { timeout: 3000 });
  modal = await page.evaluate(() => ({
    title: (document.getElementById('modal-title')?.textContent || '').trim(),
    shotHidden: document.getElementById('modal-shot').hidden,
  }));
  check('a snapshot without a shot hides the modal image',
    modal.shotHidden && /Welcome to KPAC\.org/i.test(modal.title), modal.title);
  await page.evaluate(() => document.getElementById('modal-close').click());
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'false', { timeout: 3000 });

  // ------------------------------------------------------------------
  // 5. The screenshots — 8 gallery cards, the files on disk, and sizes
  // ------------------------------------------------------------------
  const shots = await page.evaluate(() => Array.from(document.querySelectorAll('#screenshots .shot'))
    .map(b => ({ ts: b.dataset.shot, src: b.querySelector('img')?.getAttribute('src') || '' })));
  check('the gallery has 8 screenshot cards', shots.length === 8, String(shots.length));
  check('every gallery card names a shot from SHOT_TS and a shots/ file',
    shots.every(s => SHOT_TS.includes(s.ts) && s.src.endsWith(`shots/${s.ts}.jpg`)));

  const onDisk = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter(f => f.endsWith('.jpg')).sort() : [];
  check('the shots/ directory holds exactly the 8 files the page names',
    onDisk.length === 8 && onDisk.every(f => SHOT_TS.includes(f.replace(/\.jpg$/, ''))),
    `${onDisk.length} files`);

  // Force lazy images eager, then wait for every image that has a src to settle.
  const imgState = await page.evaluate(async () => {
    const imgs = Array.from(document.images).filter(i => i.getAttribute('src'));
    imgs.forEach(i => { i.loading = 'eager'; });
    await Promise.all(imgs.map(i => {
      if (i.complete && i.naturalWidth > 0) return Promise.resolve();
      return new Promise(resolve => {
        i.addEventListener('load', resolve, { once: true });
        i.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 8000);
      });
    }));
    return imgs.map(i => ({
      src: i.getAttribute('src'),
      group: i.closest('.hero-strip') ? 'hero'
        : i.closest('#screenshots .shot') ? 'gallery'
        : i.closest('#grid .snap-thumb') ? 'thumbnail'
        : i.closest('.relic') ? 'relic' : 'other',
      ok: i.complete && i.naturalWidth > 0 && i.naturalHeight > 0,
      w: i.naturalWidth,
      h: i.naturalHeight,
      declaredW: Number(i.getAttribute('width')),
      declaredH: Number(i.getAttribute('height')),
    }));
  });
  const broken = imgState.filter(i => !i.ok);
  // Eight files are deliberately reused as 3 hero images, 8 gallery
  // images and 8 grid thumbnails; 19 separate relics make 38 elements.
  const groupCount = name => imgState.filter(i => i.group === name).length;
  check('all 38 source-bearing images loaded in the expected groups',
    imgState.length === 38 && broken.length === 0
      && groupCount('hero') === 3 && groupCount('gallery') === 8
      && groupCount('thumbnail') === 8 && groupCount('relic') === 19
      && groupCount('other') === 0,
    broken.length ? broken.map(i => i.src).join(', ') :
      `${imgState.length} images; hero/gallery/thumb/relic/other = ${['hero','gallery','thumbnail','relic','other'].map(groupCount).join('/')}`);
  const shotImgs = imgState.filter(i => /\/shots\//.test(i.src));
  const timestamps = imgs => imgs.map(i => i.src.match(/\/shots\/(\d{14})\.jpg$/)?.[1] || '').sort();
  const sameSet = (a,b) => JSON.stringify(a.slice().sort()) === JSON.stringify(b.slice().sort());
  check('gallery and thumbnail each contain exactly the eight captured screenshots, hero contains the selected three',
    shotImgs.length === 19
      && sameSet(timestamps(shotImgs.filter(i => i.group === 'gallery')), SHOT_TS)
      && sameSet(timestamps(shotImgs.filter(i => i.group === 'thumbnail')), SHOT_TS)
      && sameSet(timestamps(shotImgs.filter(i => i.group === 'hero')), ['20010331180302','20131105070702','20170925104720'])
      && sameSet([...new Set(timestamps(shotImgs))], SHOT_TS),
    `${shotImgs.length} occurrences; ${[...new Set(timestamps(shotImgs))].length} distinct screenshots`);
  check('all 19 screenshot occurrences decoded at 1024 px wide (8 distinct real shots)',
    shotImgs.length === 19 && shotImgs.every(i => i.ok && i.w === 1024 && i.h >= 690),
    shotImgs.map(i => `${i.w}x${i.h}`).join(' '));
  const declaredShots = shotImgs.filter(i => i.group === 'hero' || i.group === 'gallery');
  check('hero and gallery screenshot dimensions match declared sizes',
    declaredShots.length === 11 && declaredShots.every(i => i.w === i.declaredW && i.h === i.declaredH),
    declaredShots.filter(i => i.w !== i.declaredW || i.h !== i.declaredH).map(i => i.src).join(', '));
  const relicImgs = imgState.filter(i => /\/relics\//.test(i.src));
  check('all 19 distinct relic images loaded', relicImgs.length === 19
    && new Set(relicImgs.map(i => i.src)).size === 19 && relicImgs.every(i => i.ok),
    `${relicImgs.length} relics`);
  const relicRendered = await page.evaluate(() => Array.from(document.querySelectorAll('.relic img'))
    .map(i => ({ src: i.getAttribute('src'), nw: i.naturalWidth, aw: Number(i.getAttribute('width')) })));
  check('every relic\'s declared width matches its real pixel width',
    relicRendered.every(r => r.nw === r.aw),
    relicRendered.filter(r => r.nw !== r.aw).map(r => r.src).join(', '));

  // ------------------------------------------------------------------
  // 6. Lightbox — the gallery card opens the shot in the modal
  // ------------------------------------------------------------------
  await page.evaluate(() => document.querySelector('#screenshots .shot[data-shot="20170925104720"]').click());
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'true', { timeout: 3000 });
  const lightbox = await page.evaluate(() => {
    const shot = document.getElementById('modal-shot');
    return {
      title: (document.getElementById('modal-title')?.textContent || '').trim(),
      meta: (document.getElementById('modal-meta')?.textContent || '').trim(),
      shotShown: !shot.hidden,
      shotSrc: shot.getAttribute('src') || '',
      shotOk: shot.complete && shot.naturalWidth === 1024,
      body: (document.getElementById('modal-body')?.textContent || ''),
    };
  });
  check('clicking a gallery card opens the screenshot in the modal',
    lightbox.shotShown && lightbox.shotOk && /shots\/20170925104720\.jpg$/.test(lightbox.shotSrc),
    `${lightbox.shotSrc} ok=${lightbox.shotOk}`);
  check('the lightbox names the snapshot, its era and date',
    /2017-09-25/.test(lightbox.meta) && /Parked domain/.test(lightbox.meta) && lightbox.title.length > 0,
    lightbox.meta);
  check('the lightbox says the capture is a cropped Wayback replay',
    /Wayback Machine replay/.test(lightbox.body) && /toolbar is cropped/i.test(lightbox.body));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'false', { timeout: 3000 });

  // Hero strip opens the same modal
  await page.evaluate(() => document.querySelector('.hero-strip [data-shot="20131105070702"]').click());
  await page.waitForFunction(() => document.getElementById('modal').getAttribute('data-open') === 'true', { timeout: 3000 });
  const heroModal = await page.evaluate(() => ({
    open: document.getElementById('modal').getAttribute('data-open'),
    src: document.getElementById('modal-shot').getAttribute('src') || '',
    shown: !document.getElementById('modal-shot').hidden,
  }));
  check('the hero strip opens its screenshot in the modal',
    heroModal.open === 'true' && heroModal.shown && /shots\/20131105070702\.jpg$/.test(heroModal.src), heroModal.src);
  await page.keyboard.press('Escape');

  // ------------------------------------------------------------------
  // 7. Light + dark screenshots, hygiene
  // ------------------------------------------------------------------
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(ARTIFACTS, 'kpac-archive-light.png'), fullPage: false });

  await page.evaluate(() => document.querySelector('theme-toggle button[data-theme-value="dark"]').click());
  await new Promise(r => setTimeout(r, 200));
  const darkTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check('theme toggle → dark', darkTheme === 'dark', darkTheme || 'none');
  await page.screenshot({ path: path.join(ARTIFACTS, 'kpac-archive-dark.png'), fullPage: false });

  await page.evaluate(() => localStorage.setItem('kpa-theme', 'dark'));
  await page.reload({ waitUntil: 'networkidle0' });
  const themeAfterReload = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check('theme persists on reload (kpa-theme)', themeAfterReload === 'dark', themeAfterReload || 'none');
  await page.evaluate(() => localStorage.removeItem('kpa-theme'));

  check('0 console errors / page errors / failed requests', errors.length === 0, errors.slice(0, 4).join(' | '));

  await page.close();
} finally {
  await browser.close();
}

for (const r of results) console.log(r);
console.log(failed === 0 ? 'OK — all kpac-archive checks passed' : `FAILED — ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
