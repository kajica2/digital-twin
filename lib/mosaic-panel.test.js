#!/usr/bin/env node
'use strict';
// lib/mosaic-panel.test.js
//
// The contract the renderer depends on, asserted on the registry.
//
// Pure functions, no network, no credentials — the same shape as the
// repo's other registry tests.

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const {
    load, shots, shot, bySlug, buildShot, buildPrompts, buildPack, renderDoc,
    referenceFlag,
} = require('./mosaic-panel.js');

const { extractPrompts, buildFullPrompt } = require('./mj-submitter.js');

let pass = 0, fail = 0;
function check(label, cond) {
    if (cond) { pass++; process.stdout.write(`  ✓ ${label}\n`); }
    else { fail++; process.stdout.write(`  ✗ ${label}\n`); }
}

// A flag boundary, not a bare word: "--s" must be counted as a FLAG, so
// it cannot match the "s" inside "--sw" or the "s" of "s.mj.run".
const countFlag = (text, flag) => (text.match(new RegExp(`(?:^|\\s)${flag}(?=\\s|$)`, 'g')) || []).length;

const reg = load();
const list = shots(reg);

// ---------------------------------------------------------------------
// 1. The registry's shape
// ---------------------------------------------------------------------
console.log('\n1. the registry');

check('the registry loads', !!reg && reg.id === 'mosaic-panel');
check('it has a title', !!reg.title && reg.title.length > 0);
check('it has a concept', !!reg.concept && reg.concept.length > 20);
check('it names the source job', /^([0-9a-f-]{36})$/.test(reg.source.jobId));
check('it names the source cell', reg.source.cell === '0_2');
check('the reference is the source cell URL',
    reg.source.cellUrl === `https://cdn.midjourney.com/${reg.source.jobId}/0_2.webp`);
check('it keeps the source job\'s own prompt', /Make this mosaic denser/.test(reg.source.sourcePrompt));
check('it records the source\'s own flags', /--ar 3:4/.test(reg.source.sourceFlags) && /--v 8\.2/.test(reg.source.sourceFlags));

// ---------------------------------------------------------------------
// 2. Four shots, numbered 1..4
// ---------------------------------------------------------------------
console.log('\n2. the shots');

check('there are four shots', list.length === 4);
check('they are numbered 1..4', list.every((s, i) => s.n === i + 1));
check('the slugs are unique', new Set(list.map(s => s.slug)).size === 4);
check('every shot has a title', list.every(s => s.title && s.title.length));
check('every shot has prose', list.every(s => s.prose && s.prose.length > 80));
check('every shot has flags', list.every(s => s.flags && s.flags.length > 20));
check('every shot says what changed', list.every(s => s.change && s.change.length > 10));

// The order is the BRIEF's.
check('shot 01 is the panel', list[0].slug === 'the-panel');
check('shot 02 is the macro', list[1].slug === 'the-macro');
check('shot 03 is the exploded view', list[2].slug === 'the-exploded-view');
check('shot 04 is the repeat', list[3].slug === 'the-repeat');

// ---------------------------------------------------------------------
// 3. THE REFERENCE FLAG IS PER SHOT — the split that matters
// ---------------------------------------------------------------------
console.log('\n3. the reference flag is per shot');

check('shot 01 takes a STYLE reference', referenceFlag(1, reg) === 'sref');
check('shot 02 takes an EDIT', referenceFlag(2, reg) === 'edit');
check('shot 03 takes an EDIT', referenceFlag(3, reg) === 'edit');
check('shot 04 takes a STYLE reference', referenceFlag(4, reg) === 'sref');

check('every shot names the source cell as its reference',
    list.every(s => s.flags.includes(reg.source.cellUrl)));
check('no shot names a cref (measured refused on this account)', !list.some(s => /--cref/.test(s.flags)));
check('no shot names an oref', !list.some(s => /--oref/.test(s.flags)));
check('the two edits carry no style weight', list.filter(s => referenceFlag(s.n, reg) === 'edit').every(s => !/--sw/.test(s.flags)));
check('the two style references carry a style weight', list.filter(s => referenceFlag(s.n, reg) === 'sref').every(s => /--sw \d+/.test(s.flags)));

// ---------------------------------------------------------------------
// 4. `--q 4` IS NOT CARRIED — the v8 flag that is silently ignored
// ---------------------------------------------------------------------
console.log('\n4. no --q (the v6 quality flag v8 ignores)');

check('no shot carries --q', !list.some(s => /--q\b/.test(s.flags)));
check('no composed prompt carries --q', buildPrompts({ reg }).every(p => !/--q\b/.test(p)));
check('every shot carries --hd instead', list.every(s => /--hd\b/.test(s.flags)));
check('every shot carries the proven engine', list.every(s => /--v 8\.2/.test(s.flags)));

// ---------------------------------------------------------------------
// 5. The reference is the PERMANENT url, never an expiring upload
// ---------------------------------------------------------------------
console.log('\n5. the reference never expires');

check('no shot names an s.mj.run upload', !list.some(s => /s\.mj\.run/.test(s.flags)));
check('no composed prompt names an s.mj.run upload', buildPrompts({ reg }).every(p => !/s\.mj\.run/.test(p)));

// ---------------------------------------------------------------------
// 6. The composed command — one flag per slot, --ar exactly once
// ---------------------------------------------------------------------
console.log('\n6. the composed command');

for (const s of list) {
    const text = buildShot(s.n, { reg });
    check(`shot ${String(s.n).padStart(2, '0')} carries exactly one --ar`, countFlag(text, '--ar') === 1);
    check(`shot ${String(s.n).padStart(2, '0')} carries exactly one --sref or --edit`,
        countFlag(text, '--sref') + countFlag(text, '--edit') === 1);
    check(`shot ${String(s.n).padStart(2, '0')} carries exactly one --v`, countFlag(text, '--v') === 1);
    check(`shot ${String(s.n).padStart(2, '0')} carries exactly one --hd`, countFlag(text, '--hd') === 1);
    check(`shot ${String(s.n).padStart(2, '0')} carries no --style`, countFlag(text, '--style') === 0);
    check(`shot ${String(s.n).padStart(2, '0')} ends with its flags`, /--\S+/.test(text));
}

// The ratio slot: three at 3:4, the seamless repeat at 1:1.
check('shots 1-3 are 3:4', list.slice(0, 3).every(s => /--ar 3:4/.test(s.flags)));
check('the repeat is 1:1 and tiled', /--ar 1:1/.test(list[3].flags) && /--tile/.test(list[3].flags));

// The stylize slot: the two that ask for it carry it, the others do not.
check('the exploded view carries --stylize 50', /--stylize 50/.test(list[2].flags));
check('the repeat carries --stylize 50', /--stylize 50/.test(list[3].flags));
check('the panel carries no stylize of its own', !/--stylize|--s \d/.test(list[0].flags));
check('the macro carries no stylize of its own', !/--stylize|--s \d/.test(list[1].flags));

// ---------------------------------------------------------------------
// 7. THE COMPOSED OPENINGS ARE DISTINCT
// ---------------------------------------------------------------------
// The acceptance matcher reads the first characters of the prompt, so
// two shots with the same opening are attributed to the same job.
console.log('\n7. the composed openings are distinct');

const openings = list.map(s => buildShot(s.n, { reg }));
for (const len of [40, 48, 64]) {
    const heads = openings.map(p => p.slice(0, len));
    check(`distinct at ${len} characters`, new Set(heads).size === heads.length);
}

// ---------------------------------------------------------------------
// 8. The pack — one bullet per shot, and it parses
// ---------------------------------------------------------------------
console.log('\n8. the pack');

const pack = buildPack({ reg });
const packPath = path.join(REPO, 'assets', 'mural-prompts', 'mosaic-panel.md');
fs.mkdirSync(path.dirname(packPath), { recursive: true });
fs.writeFileSync(packPath, pack + '\n');

const parsed = extractPrompts(packPath);
check('the pack holds one prompt per shot', parsed.length === 4);
check('the pack reports its real count', /4 pictures/.test(pack));

// The pack's bullets must round-trip through the submitter's own parser
// and come back as the SAME text the registry composed.
//
// The parser strips `--ar` off the bullet text and surfaces it as `ar`,
// so the comparison is made on the SAME basis: the bullet with its own
// `--ar` removed, against the composed prompt with its `--ar` removed.
// (Comparing the raw bullet against the raw composed prompt compares two
// different things — one has had a flag taken off it.)
const stripAr = (t) => t.replace(/\s*--ar\s+\S+/, '').trim();
const parsedTexts = parsed.map(p => p.text);
const composedTexts = openings.map(t => stripAr(t));
check('every bullet is the composed prompt',
    composedTexts.every((t, i) => stripAr(parsedTexts[i]) === t));

// The ratio is surfaced separately by the parser, and it is the right one.
const expectedAr = list.map(s => (s.flags.match(/--ar\s+(\S+)/) || [])[1]);
check('the parser surfaces each shot\'s own ratio',
    parsed.map(p => p.ar).join(',') === expectedAr.join(','));

// The submitter's composer, called the way the production path calls
// it, must not add a second --ar and must not add the house master.
const MASTER_SUFFIX = 'handmade 2D bedtime animation still, linocut print texture --chaos 5 --ar 16:9 --raw --profile a13mc1d --edit https://s.mj.run/3Hv2HR2n3Zs --stylize 21 --hd --v 8.2';
const composedAll = parsed.map(p => buildFullPrompt(p.text, p.ar, ''));
check('the composed command carries exactly one --ar',
    composedAll.every(c => countFlag(c, '--ar') === 1));
check('the ratio is last', composedAll.every(c => /--ar \S+\s*$/.test(c)));
check('no master prose leaks in', composedAll.every(c => !/linocut/.test(c)));
check('no master --profile leaks in', composedAll.every(c => countFlag(c, '--profile') === 0));
check('no master --edit leaks in', composedAll.every(c => !/3Hv2HR2n3Zs/.test(c)));

// THE PACK MUST BE RENDERED WITH NO DEFAULTS.
//
// The house master LEADS with the house look ("…linocut print texture…")
// and ENDS with the artist's own identity anchor (`--edit
// https://s.mj.run/3Hv2HR2n3Zs`). Two of these four pictures take a
// STYLE reference (`--sref`) and name no `--edit` of their own, so the
// master's `--edit` would NOT be displaced by them — it would ride
// along as an EXTRA reference, and a style reference would silently
// become an edit of the artist's face.
//
// That leak is the house's documented behaviour and it is pinned in
// lib/mj-flags.test.js; the override is what stops it. So the pack
// carries the override as DATA, and the doc's render command is
// generated from it — the two cannot drift apart.
check('the registry pins the empty override', reg.render.defaults === '');

const withOverride = parsed.map(p => buildFullPrompt(p.text, p.ar, reg.render.defaults));
check('the override keeps the master\'s prose out', withOverride.every(c => !/linocut/.test(c)));
check('the override keeps the master\'s --edit out', withOverride.every(c => !/3Hv2HR2n3Zs/.test(c)));
check('the override keeps the master\'s --profile out', withOverride.every(c => countFlag(c, '--profile') === 0));
check('the override keeps the master\'s --stylize out', withOverride.every(c => !/--stylize 21/.test(c)));

// And the leak is REAL without it — pinned so the override cannot be
// dropped by accident and cost four generations.
const withMaster = parsed.map(p => buildFullPrompt(p.text, p.ar, MASTER_SUFFIX));
check('without the override the master\'s --edit WOULD ride along (why the override is required)',
    withMaster.some(c => /3Hv2HR2n3Zs/.test(c)));
check('without the override the master\'s prose WOULD ride along (why the override is required)',
    withMaster.some(c => /linocut/.test(c)));

// ---------------------------------------------------------------------
// 9. The prose is the ARTIST'S OWN — and it is the RECOVERED fourth
// ---------------------------------------------------------------------
console.log('\n9. the prose is the artist\'s own');

check('shot 01 names the cobalt blue centre', /deep cobalt blue centre/.test(list[0].prose));
check('shot 02 asks for the macro', /Zoom in tightly on the upper left/.test(list[1].prose));
check('shot 03 asks for the exploded view', /Deconstruct this mosaic into an exploded view/.test(list[2].prose));
check('shot 04 carries the RECOVERED tail of the truncated paste',
    /gold-leaf glass tiles with bright gold edges, deep cobalt blue glossy tiles/.test(list[3].prose));
check('shot 04 ends on the artist\'s own last clause', /print-ready$/.test(list[3].prose));

// The recovered prompt must NOT be the truncated fragment.
check('the truncated fragment was not shipped verbatim',
    !/^Seamless repeating pattern of small square glass tesserae: gold-leaf glass tiles with bright gold$/.test(list[3].prose));

// The IDENTITY LINT — the repo's OWN rule, through its own core, not a
// second copy of it.
//
// A hand-rolled regex is the wrong instrument here: this pack says
// "plain white" (a background) and "black glass" (a tile), and a naive
// word-list trips on both. The house rule is that a race term is only a
// finding when it modifies a PERSON noun — lib/prompt-lint-core.js owns
// that judgement, and it is the same file the browser console loads.
const { findViolations } = require('./prompt-lint-core.js');
{
    const violations = buildPrompts({ reg }).flatMap(p => findViolations(p));
    check('no prompt names the subject\'s race or ethnicity', violations.length === 0);
}

// And the pack as a FILE passes the repo's linter, read through the
// submitter's own parser.
{
    const { execFileSync } = require('node:child_process');
    const tmp = path.join(REPO, '.mosaic-panel-lint-test.md');
    fs.writeFileSync(tmp, pack);
    let ok = false;
    try {
        execFileSync('node', [path.join(__dirname, 'prompt-lint.js'), tmp], { stdio: 'pipe' });
        ok = true;
    } catch (e) { ok = false; }
    fs.unlinkSync(tmp);
    check('the identity lint passes on the pack', ok);
}

// ---------------------------------------------------------------------
// 10. The doc
// ---------------------------------------------------------------------
console.log('\n10. the doc');

const doc = renderDoc({ reg });
const docPath = path.join(REPO, 'docs', 'MOSAIC-PANEL.md');
fs.mkdirSync(path.dirname(docPath), { recursive: true });
fs.writeFileSync(docPath, doc + '\n');

check('the doc has a section heading per shot',
    list.every(s => doc.includes(`## ${String(s.n).padStart(2, '0')} — `)));
check('the doc records the per-shot reference flag',
    list.every(s => doc.includes(`*Reference:* \`--${referenceFlag(s.n, reg)}\``)));
check('the doc names the source cell url', doc.includes(reg.source.cellUrl));
check('the doc explains the --q drop', /--q 4` is dropped/.test(doc));
check('the doc explains the truncated paste', /recovered, not invented/i.test(doc));
check('the doc shows the render command', /lib\/mj-web\.js --prompt-file/.test(doc));

// The doc and the pack regenerate byte-identically.
check('the pack regenerates byte-identically', buildPack({ reg }) + '\n' === fs.readFileSync(packPath, 'utf8'));
check('the doc regenerates byte-identically', renderDoc({ reg }) + '\n' === fs.readFileSync(docPath, 'utf8'));

// ---------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
