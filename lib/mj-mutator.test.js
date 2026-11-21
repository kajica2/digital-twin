#!/usr/bin/env node
'use strict';
// lib/mj-mutator.test.js — the mutator's algorithm.
//
// No browser, no network, no Midjourney account. The module is
// importable for exactly this reason.
//
// The algorithm IS the product, so it is pinned here: what an axis
// removes, what it keeps, what it must restate, and the one rule that
// makes the whole thing work — every frame's first 64 characters
// differ, so the acceptance matcher can tell them apart.

const fs = require('node:fs');
const path = require('node:path');

const {
    loadRegistry, segmentClauses, clauseFamilies, ownedClauses,
    mutate, evolve, splitCommand, carryFlags, sourceRatio, composeFrame, buildPack,
} = require('./mj-mutator.js');

let passed = 0, failed = 0;
const failures = [];
function assert(label, actual, expected) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else {
        failed++; failures.push({ label, actual: a, expected: e });
        process.stderr.write(`  ✗ ${label}\n    expected: ${e}\n    got:      ${a}\n`);
    }
}
function assertTrue(label, cond, detail) {
    if (cond) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else {
        failed++; failures.push({ label, actual: String(detail || 'false'), expected: 'true' });
        process.stderr.write(`  ✗ ${label}${detail ? ' — ' + detail : ''}\n`);
    }
}

process.stderr.write('\n[mj-mutator.test]\n\n');

const REG = loadRegistry();

// The source job's own prose — taken from the real job this was built
// for (fc11cf6f, the isometric letter-buildings sheet).
const SOURCE_PROSE = 'Isometric letter-shaped buildings in a neat four-by-three grid on light beige background paper, '
    + 'the twelve glyphs A B C D E F G H I J K L each built as a multi-level structure, '
    + 'stairwells cut into the flanks, open framework of exposed beams, stepped platforms and rows of small windows, '
    + 'high contrast bright orange and deep indigo with white structural detail lines and hard black shadows, '
    + 'technical drafting annotation over the sheet, crosshair circles at the corners, '
    + 'fine grid lines running the whole page, a solid orange rectangular label at the lower right';

// ---------------------------------------------------------------------------
process.stderr.write('1. clause segmentation\n');

const CLAUSES = segmentClauses(SOURCE_PROSE);
assert('the source splits into 10 clauses', CLAUSES.length, 10);
assertTrue('no clause is empty', CLAUSES.every(c => c.length > 0));
assert('the first clause is the subject',
    CLAUSES[0], 'Isometric letter-shaped buildings in a neat four-by-three grid on light beige background paper');
assert('the last clause is the label',
    CLAUSES[9], 'a solid orange rectangular label at the lower right');

// ---------------------------------------------------------------------------
process.stderr.write('\n2. family tagging\n');

assert('the subject clause is tagged subject AND ground',
    clauseFamilies(CLAUSES[0], REG.families).sort(), ['ground', 'subject']);
assert('the label clause is tagged overlay AND palette',
    clauseFamilies(CLAUSES[9], REG.families).sort(), ['overlay', 'palette']);
assert('the structure clause is tagged structure',
    clauseFamilies(CLAUSES[3], REG.families), ['structure']);
assert('the annotation clause is tagged overlay',
    clauseFamilies(CLAUSES[6], REG.families), ['overlay']);

// ---------------------------------------------------------------------------
process.stderr.write('\n3. what an axis owns\n');

const subjectAxis = REG.axes.find(a => a.id === 'scale');
const overlayAxis = REG.axes.find(a => a.id === 'overlay');
const cameraAxis = REG.axes.find(a => a.id === 'camera');

assert('the scale axis owns the subject clause',
    ownedClauses(CLAUSES, REG.families, subjectAxis), [0, 1]);
assert('the overlay axis owns four clauses',
    ownedClauses(CLAUSES, REG.families, overlayAxis), [6, 7, 8, 9]);
assert('an inject axis owns nothing',
    ownedClauses(CLAUSES, REG.families, cameraAxis), []);

// ---------------------------------------------------------------------------
process.stderr.write('\n4. rewrite removes, inject joins\n');

const rewritten = mutate(CLAUSES, REG.families, subjectAxis);
assert('a rewrite removes the clauses it owns',
    rewritten.removed, [CLAUSES[0], CLAUSES[1]]);
assertTrue('a rewrite keeps the DNA',
    rewritten.kept.includes('stairwells cut into the flanks'));
assert('a rewrite leads with the mutation clause',
    rewritten.text.split(', ')[0],
    'One letter-shaped building filling the whole sheet on light beige background paper');

const injected = mutate(CLAUSES, REG.families, cameraAxis);
assert('an inject removes nothing', injected.removed, []);
assert('an inject keeps every clause',
    injected.kept.length, CLAUSES.length);
assert('an inject leads with the mutation',
    injected.text.split(', ')[0], cameraAxis.clause);

// ---------------------------------------------------------------------------
process.stderr.write('\n5. A REWRITE MUST RESTATE WHAT IT REMOVES\n');

// The source's subject clause ALSO carried the ground ("light beige
// background paper"). Removing it removes the ground too — so the
// axis's own clause has to put the ground back, or the frame silently
// loses the sheet it sits on.
//
// This is the check that keeps a registry honest.
for (const axis of REG.axes.filter(a => a.kind === 'rewrite')) {
    const owned = new Set(ownedClauses(CLAUSES, REG.families, axis));
    const removedClauses = CLAUSES.filter((_, i) => owned.has(i));
    // Every family the removed clauses carried — other than the ones
    // this axis is deliberately changing — must still be present in
    // the result.
    const result = mutate(CLAUSES, REG.families, axis);
    const familiesBefore = new Set(removedClauses.flatMap(c => clauseFamilies(c, REG.families)));
    const familiesAfter = new Set([...result.kept, result.mutation]
        .flatMap(c => clauseFamilies(c, REG.families)));
    const lost = [...familiesBefore].filter(f => !familiesAfter.has(f));
    assertTrue(`the ${axis.id} axis does not silently lose a family`,
        lost.length === 0, `lost: ${lost.join(', ')}`);
}

// The concrete case: the scale axis must still say "light beige
// background paper" somewhere.
const scaled = mutate(CLAUSES, REG.families, subjectAxis);
assertTrue('the scale frame still names the ground',
    scaled.text.includes('light beige background paper'));
// And the ground axis must not leave the old ground behind.
const onBlueprint = mutate(CLAUSES, REG.families, REG.axes.find(a => a.id === 'ground'));
assertTrue('the ground frame dropped the old ground',
    !onBlueprint.text.includes('light beige background paper'));
assertTrue('the ground frame carries the new ground',
    onBlueprint.text.includes('blueprint paper'));

// ---------------------------------------------------------------------------
process.stderr.write('\n6. the seven frames\n');

const FRAMES = evolve(SOURCE_PROSE, REG, 7);
assert('seven frames', FRAMES.length, 7);
assert('one axis per frame',
    FRAMES.map(f => f.axis),
    ['camera', 'scale', 'light', 'state', 'overlay', 'material', 'ground']);
assert('the axes are distinct',
    new Set(FRAMES.map(f => f.axis)).size, 7);

// THE RULE THAT MAKES IT WORK: the acceptance matcher reads the first
// 64 characters. A shared prefix collapses that window, and N prompts
// get attributed to a few task ids (measured 2026-09-24 → 2026-11-05).
const openings = FRAMES.map(f => f.prompt.slice(0, 64));
assert('every frame opens differently',
    new Set(openings).size, 7);

// And every frame still says the same thing: the source's DNA is in all
// of them. A mutator that produced seven unrelated pictures would be a
// generator, not a mutator.
for (const f of FRAMES) {
    assertTrue(`frame ${f.index} (${f.axis}) keeps the source's DNA`,
        f.prompt.includes('letter') || f.prompt.includes('building'));
}

// ---------------------------------------------------------------------------
process.stderr.write('\n7. the flags come from the source\n');

const SOURCE_CMD = SOURCE_PROSE + ' --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd --v 8.2';
const { prose, flags } = splitCommand(SOURCE_CMD);
assert('the prose is split from the flags', prose, SOURCE_PROSE);
assert('the ratio is the source\'s', sourceRatio(flags), '4:3');
assert('the carried flags are the source\'s',
    carryFlags(flags, new Set(['--ar'])), '--raw --profile ub2pnlv --stylize 750 --hd --v 8.2');

const composed = composeFrame(FRAMES[0], flags, sourceRatio(flags));
assertTrue('the composed command carries the source\'s flags',
    composed.includes('--profile ub2pnlv') && composed.includes('--stylize 750'));
assertTrue('the composed command has exactly one --ar',
    (composed.match(/--ar/g) || []).length === 1);
assertTrue('the composed command ends with --ar',
    composed.trim().endsWith('--ar 4:3'));

// ---------------------------------------------------------------------------
process.stderr.write('\n8. the pack\n');

const PACK = buildPack(FRAMES, flags, '4:3', 'Mutated from fc11cf6f');
assertTrue('the pack has one bullet per frame',
    PACK.split('\n').filter(l => l.startsWith('- ')).length === 7);
assertTrue('every bullet carries the ratio',
    PACK.split('\n').filter(l => l.startsWith('- ')).every(l => l.includes('--ar 4:3')));
assertTrue('the pack has frontmatter', PACK.startsWith('---\n'));

// The pack must be readable by the repo's OWN parser — the submitter
// is what will read it, so the pack's format is not negotiable.
const { extractPrompts } = require('./mj-submitter.js');
const TMP = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mj-mutator-'));
const PACK_PATH = path.join(TMP, 'pack.md');
fs.writeFileSync(PACK_PATH, PACK);
const parsed = extractPrompts(PACK_PATH);
assert('the submitter reads 7 prompts', parsed.length, 7);
assertTrue('every parsed prompt carries the ratio',
    parsed.every(p => p.ar === '4:3'));
assertTrue('no parsed prompt carries a flag inside its prose',
    parsed.every(p => !/--(ar|raw|profile|stylize|hd|v)\b/.test(p.text)));
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

// ---------------------------------------------------------------------------
process.stderr.write('\n9. the registry is well-formed\n');

assertTrue('every axis has an id', REG.axes.every(a => a.id));
assertTrue('every axis has a name', REG.axes.every(a => a.name));
assertTrue('every axis has a clause', REG.axes.every(a => a.clause && a.clause.length > 20));
assertTrue('every axis has a valid kind',
    REG.axes.every(a => ['rewrite', 'inject'].includes(a.kind)));
assertTrue('every rewrite axis declares what it owns',
    REG.axes.filter(a => a.kind === 'rewrite').every(a => Array.isArray(a.owns) && a.owns.length));
assertTrue('every owned family exists',
    REG.axes.flatMap(a => a.owns || []).every(f => Object.keys(REG.families).includes(f)));
assertTrue('the axis ids are unique',
    new Set(REG.axes.map(a => a.id)).size === REG.axes.length);

// ---------------------------------------------------------------------------
process.stderr.write(`\n[mj-mutator.test] passed: ${passed}, failed: ${failed}\n`);
if (failed > 0) {
    for (const f of failures) {
        process.stderr.write(`  FAILED: ${f.label}\n    expected: ${f.expected}\n    got:      ${f.actual}\n`);
    }
    process.exit(1);
}
process.exit(0);
