import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const BASE = process.env.E2E_URL || `http://127.0.0.1:${process.env.PORT || '5180'}`;
const guide = `${BASE}/pages/operator-guide.html`;
const browser = await puppeteer.launch({
  headless:'new',
  ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH}:{}),
  args:['--no-sandbox','--disable-gpu']
});
try {
  const page = await browser.newPage();
  await page.setViewport({width:1280,height:900,deviceScaleFactor:1});
  const errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  await page.goto(`${BASE}/pages/landing.html`, {waitUntil:'domcontentloaded'});
  const entry = await page.$('a[href="operator-guide.html"]');
  assert.ok(entry,'Landing entry point missing');
  await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}), entry.click()]);
  assert.equal(page.url(),guide);
  assert.match(await page.title(),/Operator guide/);
  assert.equal(await page.$$eval('#map article',a=>a.length),4);
  assert.equal(await page.$$eval('#goals article',a=>a.length),6);
  assert.equal(await page.$$eval('#routine li',a=>a.length),6);
  const anchors = await page.$$eval('a[href]',a=>a.map(x=>x.getAttribute('href')));
  for (const href of anchors.filter(h=>h.startsWith('#'))) {
    assert.ok(await page.$(href),`Missing anchor: ${href}`);
  }
  for (const href of [...new Set(anchors.filter(h=>!h.startsWith('#')&&!h.startsWith('http')))]) {
    const r=await fetch(new URL(href,guide));
    assert.ok(r.ok,`Dead guide link ${href}: ${r.status}`);
  }
  await page.click('[data-theme-set="dark"]');
  assert.equal(await page.$eval('html',e=>e.dataset.theme),'dark');
  await page.click('[data-theme-set="light"]');
  assert.equal(await page.$eval('html',e=>e.dataset.theme),'light');
  for (const width of [390,320,1280]) {
    await page.setViewport({width,height:900,deviceScaleFactor:1});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Horizontal overflow at ${width}px`);
  }
  await page.goto(`${BASE}/pages/twin-playbook.html`,{waitUntil:'domcontentloaded'});
  assert.ok(await page.$('a[href="operator-guide.html"]'),'Playbook entry missing');
  assert.deepEqual(errors,[]);
  console.log('PASS operator guide desktop/mobile, themes, entry points and links');
} finally { await browser.close(); }
