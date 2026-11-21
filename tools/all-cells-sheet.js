#!/usr/bin/env node
'use strict';
// tools/all-cells-sheet.js — ONE sheet with EVERY cell of every frame.
//
// WHY
//
// tools/pick-cells.js screens the four cells of a frame and picks the
// one closest to the median — but it REFUSES a cell above the luma
// threshold, so a pack of light paper (a beige drafting sheet) makes
// every cell "blown" and every frame comes back with no screen pick.
//
// That threshold is calibrated for dark photographs. On a light sheet it
// is meaningless, and the only honest answer is the eye's.
//
// So this renders EVERY cell of EVERY frame as one numbered sheet:
// the frame's row, the cell's column. Then the pick is made by
// looking, which is the repo's own rule ("a cell is chosen by
// looking" — AGENTS.md).
//
//   node tools/all-cells-sheet.js <pack-dir> [--out <png>]
//
// Exit: 0 sheet written · 2 bad input · 3 render failure

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ARGV = process.argv.slice(2);
const argVal = (name, fallback) => {
    const i = ARGV.indexOf(name);
    return (i !== -1 && ARGV[i + 1] && !ARGV[i + 1].startsWith('--')) ? ARGV[i + 1] : fallback;
};
const PACK_DIR = ARGV.find(a => !a.startsWith('--'));
const OUT = argVal('--out', null);
const CELLS = ['0_0', '0_1', '0_2', '0_3'];

function log(m) { process.stdout.write(`[all-cells-sheet] ${m}\n`); }
function warn(m) { process.stderr.write(`[all-cells-sheet] ${m}\n`); }

if (!PACK_DIR) { warn('usage: all-cells-sheet.js <pack-dir> [--out <png>]'); process.exit(2); }
const abs = path.resolve(PACK_DIR);
if (!fs.existsSync(abs)) { warn(`no such directory: ${abs}`); process.exit(2); }

const promptDirs = fs.readdirSync(abs)
    .filter(d => /^prompt-\d+$/.test(d))
    .sort();
if (!promptDirs.length) { warn(`no prompt-NN directories in ${abs}`); process.exit(2); }

// The frame's own title, from the pack it came from. The pack dir name
// is the slug; the .md beside it in assets/mural-prompts/ carries the
// titles. Look for it by slug.
const slug = path.basename(abs);
const PACK_MD = path.resolve(abs, '../../assets/mural-prompts', `${slug.replace(/_/g, '-')}.md`);
let titles = [];
if (fs.existsSync(PACK_MD)) {
    const md = fs.readFileSync(PACK_MD, 'utf8');
    // The frame titles live in the frontmatter's `frames:` list, or —
    // for a hand-written pack — in the bullets themselves. Take the
    // first clause of each bullet as a caption.
    const body = md.replace(/^---[\s\S]*?---/, '');
    titles = body.split('\n')
        .filter(l => /^- /.test(l))
        .map(l => l.replace(/^- /, '').split(',')[0].slice(0, 44));
}

const rows = promptDirs.map(d => {
    const dir = path.join(abs, d);
    const cells = CELLS
        .map(c => {
            const f = path.join(dir, `${c}.webp`);
            if (!fs.existsSync(f)) return '';
            const b64 = fs.readFileSync(f).toString('base64');
            const n = promptDirs.indexOf(d) + 1;
            return `<figure><img src="data:image/webp;base64,${b64}">`
                + `<figcaption><b>${n}${c.slice(2)}</b> ${titles[n - 1] || ''}</figcaption></figure>`;
        })
        .join('');
    return `<section><h3>${promptDirs.indexOf(d) + 1} · ${promptDirs.indexOf(d) + 1 === titles.length ? titles[promptDirs.indexOf(d)] : promptDirs.indexOf(d) + 1}</h3>`
        + `<div class="row">${cells}</div></section>`;
}).join('\n');

const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;background:#141414;color:#eee;font:13px/1.4 -apple-system,sans-serif;padding:12px}
  h3{margin:14px 0 6px;font-weight:600;color:#f0c08a;letter-spacing:.04em;text-transform:uppercase;font-size:12px}
  .row{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
  figure{margin:0}
  img{width:100%;display:block;border:1px solid #333;background:#000}
  figcaption{padding:4px 0;color:#bbb;font-size:11px}
  b{color:#f0c08a}
</style>${rows}`;

const htmlPath = path.join(abs, '_all-cells.html');
fs.writeFileSync(htmlPath, html);
const sheet = OUT || path.join(abs, 'all-cells-sheet.png');
try {
    execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ['--headless', '--disable-gpu', '--hide-scrollbars',
         `--screenshot=${sheet}`, '--window-size=1600,2400',
         'file://' + htmlPath],
        { stdio: 'ignore' });
    log(`sheet -> ${sheet}`);
} catch (e) {
    warn(`sheet render failed: ${e.message}`);
    process.exit(3);
}
log(`${promptDirs.length} frame(s) x ${CELLS.length} cells`);
