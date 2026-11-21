#!/usr/bin/env node
'use strict';
// lib/mj-mutator.js — evolve ONE source job into N creative frames.
//
// WHAT IT IS
//
// A mutator takes a source idea — one Midjourney job — and moves it
// along creative AXES, producing a set of frames that differ from the
// source in ONE dimension each.
//
// THE ALGORITHM, in four steps:
//
//   1. READ THE SOURCE. The source job's own recorded `full_command`
//      is the only trustworthy record of what it is: its prose and its
//      flags, split apart. The flags are never transcribed by hand.
//
//   2. SEGMENT THE PROSE INTO CLAUSES. Each clause is tagged with the
//      creative FAMILIES it belongs to (camera, palette, structure,
//      overlay, …). A clause can carry several tags.
//
//   3. APPLY ONE AXIS. An axis either REWRITES the clauses it owns —
//      removing them and substituting its own — or INJECTS a clause
//      without touching anything. Everything the axis does not own is
//      the source's DNA and survives verbatim.
//
//   4. MOVE THE MUTATION TO THE FRONT. The acceptance matcher reads
//      the first 64 characters of a prompt, so a shared prefix
//      collapses that window and N prompts get attributed to a few task
//      ids (measured 2026-09-24 → 2026-11-05). The mutation clause
//      leads, so every frame opens differently AND still says the same
//      thing.
//
// WHY AXES AND NOT RANDOM EDITS
//
// A random edit produces seven unrelated pictures. An axis produces
// seven pictures that are recognisably THE SAME IDEA — the difference
// between them is legible, which is the whole point of a mutator.
//
// THE CLI
//
//   node lib/mj-mutator.js --source <jobId> [--count 7] [--dry-run]
//   node lib/mj-mutator.js --source <jobId> --pack <file.md> --submit
//
// `--submit` goes through lib/mj-web.js, so the flags are composed by
// the ONE composer and the acceptance gate is the repo's own.
//
// Exit: 0 ok · 2 bad input

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.join(__dirname, 'mj-mutator.json');

// ---------- the registry --------------------------------------------------

function loadRegistry(file = REGISTRY_PATH) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw.axes || !raw.axes.length) throw new Error('the mutator registry carries no axes');
    return raw;
}

// ---------- clause segmentation -------------------------------------------

/**
 * Split a prompt's prose into clauses.
 *
 * A clause is a comma-delimited chunk with its own adjectives. The
 * split is on commas ONLY — a clause that contains a comma inside a
 * phrase ("stairwells, open framework and stepped platforms") is
 * still split, because that is how the source's own prose reads, and
 * because the families are matched on keywords.
 */
function segmentClauses(prose) {
    return String(prose || '')
        .split(',')
        .map(c => c.trim())
        .filter(Boolean);
}

/**
 * Which families does a clause belong to?
 *
 * A clause can belong to several — "a solid orange rectangular label"
 * is overlay AND palette. That overlap is deliberate: an axis that
 * rewrites the overlay must restate whatever the overlay clause
 * carried that the axis is NOT changing, or the mutation silently
 * drops information.
 */
function clauseFamilies(clause, families) {
    const text = String(clause || '').toLowerCase();
    const out = [];
    for (const [name, keywords] of Object.entries(families || {})) {
        if (keywords.some(k => text.includes(String(k).toLowerCase()))) out.push(name);
    }
    return out;
}

/**
 * The clauses an axis OWNS — the ones it may remove.
 *
 * An axis with no explicit `owns` list owns nothing, so it can only
 * be an inject. An axis with an explicit list owns exactly those
 * families, plus any family whose EVERY clause the axis's own clause
 * covers... which is too clever to be worth it. The rule is simple:
 * the explicit list is the contract.
 */
function ownedClauses(clauses, families, axis) {
    if (!axis.owns || !axis.owns.length) return [];
    const wanted = new Set(axis.owns.map(s => String(s).toLowerCase()));
    const out = [];
    clauses.forEach((clause, i) => {
        const fams = clauseFamilies(clause, families);
        if (fams.some(f => wanted.has(f))) out.push(i);
    });
    return out;
}

// ---------- the mutation --------------------------------------------------

/**
 * Apply one axis to the source's clauses.
 *
 * rewrite — the clauses the axis owns are REMOVED and the mutation
 *          clause is substituted.
 * inject  — nothing is removed; the mutation clause is JOINED.
 *
 * The mutation clause leads the result. The clause order of the
 * surviving clauses is preserved, so the DNA reads the way the source
 * wrote it.
 *
 * A REWRITE MUST RESTATE WHAT IT REMOVES.
 *
 * A clause can belong to several families — the source's "Isometric
 * letter-shaped buildings in a neat four-by-three grid on light beige
 * background paper" is BOTH subject and ground. So an axis that owns
 * the subject removes that clause ENTIRE, and with it the ground it
 * happened to carry. The axis's own mutation clause must then put the
 * ground back, or the frame silently loses it.
 *
 * That is why the registry's rewrite clauses are authored to stand
 * alone ("One letter-shaped building filling the whole sheet ON LIGHT
 * BEIGE BACKGROUND PAPER") rather than as a replacement fragment. The
 * contract is checked by the test suite, not by hope.
 */
function mutate(clauses, families, axis) {
    const kind = axis.kind === 'rewrite' ? 'rewrite' : 'inject';
    let kept = clauses.slice();
    let removed = [];
    if (kind === 'rewrite') {
        const owned = new Set(ownedClauses(clauses, families, axis));
        removed = clauses.filter((_, i) => owned.has(i));
        kept = clauses.filter((_, i) => !owned.has(i));
    }
    const result = [axis.clause, ...kept];
    return {
        kind,
        text: result.join(', '),
        removed,
        kept,
        mutation: axis.clause,
    };
}

/**
 * Build N frames from a source's prose — one per axis, in registry
 * order, cycling if there are more axes than requested.
 */
function evolve(prose, registry, count = 7) {
    const clauses = segmentClauses(prose);
    const axes = registry.axes;
    const frames = [];
    for (let i = 0; i < count; i++) {
        const axis = axes[i % axes.length];
        const m = mutate(clauses, registry.families, axis);
        frames.push({
            index: i + 1,
            axis: axis.id,
            axisName: axis.name,
            kind: m.kind,
            note: axis.note || null,
            clause: m.mutation,
            removed: m.removed,
            prompt: m.text,
        });
    }
    return frames;
}

// ---------- the flags -----------------------------------------------------

/**
 * The source job's flags, carried onto every frame.
 *
 * This is the same rule the rest of the repo uses: the flags are
 * NEVER transcribed by hand, they come from the source job's own
 * recorded command. So "the same settings" is true by construction.
 *
 * `--ar` is carried as a VALUE (the source owns the shape) but is
 * emitted LAST by the caller — MJ resolves a doubled flag by taking
 * the last one.
 */
const CARRY = new Set(['--ar', '--raw', '--style', '--s', '--stylize', '--v', '--hd',
    '--sref', '--cref', '--oref', '--profile', '--edit', '--niji', '--no', '--q']);

/** Split a command into its prose and its flag segments. */
function splitCommand(text) {
    const s = String(text || '').trim();
    const re = /(^|\s)(--[a-zA-Z][\w-]*)(?=\s|$)/g;
    const marks = [];
    let m;
    while ((m = re.exec(s)) !== null) marks.push({ idx: m.index + m[1].length, flag: m[2] });
    re.lastIndex = 0;
    if (!marks.length) return { prose: s, flags: [] };
    const flags = marks.map((mark, i) => {
        const end = i + 1 < marks.length ? marks[i + 1].idx : s.length;
        const values = s.slice(mark.idx + mark.flag.length, end).trim().split(/\s+/).filter(Boolean);
        return { flag: mark.flag, values };
    });
    return { prose: s.slice(0, marks[0].idx).trim(), flags };
}

/** The carried flags as one string, with `--ar` held back. */
function carryFlags(flags, omit = new Set()) {
    const out = [];
    for (const f of flags) {
        if (!CARRY.has(f.flag)) continue;
        if (omit.has(f.flag)) continue;
        out.push(f.values.length ? `${f.flag} ${f.values.join(' ')}` : f.flag);
    }
    return out.join(' ');
}

/** The source's ratio. */
function sourceRatio(flags, fallback = '4:3') {
    const seg = flags.find((f) => f.flag === '--ar');
    return (seg && seg.values[0]) || fallback;
}

/**
 * Compose one frame's full command.
 *
 * The prose is the mutated one; the flags are the source's; the ratio
 * is emitted LAST so the source's shape wins over anything the prose
 * might say.
 */
function composeFrame(frame, flags, ar) {
    const carried = carryFlags(flags, new Set(['--ar']));
    const parts = [frame.prompt];
    if (carried) parts.push(carried);
    parts.push(`--ar ${ar}`);
    return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

// ---------- pack writing --------------------------------------------------

/**
 * Write the frames as a prompt pack the repo's own submitter reads:
 * one top-level bullet per prompt, `--ar` on every bullet.
 */
function buildPack(frames, flags, ar, title = 'Mutated frames') {
    const lines = [
        '---',
        `title: ${title}`,
        'format: prompt-pack',
        `ar: "${ar}"`,
        'route: plain',
        '---',
        '',
        '> Mutated from one source job. Each frame moves the source along',
        '> ONE creative axis; the clauses the axis does not own survive verbatim.',
        '',
    ];
    for (const f of frames) {
        lines.push(`- ${f.prompt} --ar ${ar}`);
    }
    lines.push('');
    return lines.join('\n');
}

// ---------- CLI -----------------------------------------------------------

function usage() {
    return `MJ mutator — evolve one source job into N creative frames

  node lib/mj-mutator.js --source <jobId> [--count 7] [--dry-run]
  node lib/mj-mutator.js --source <jobId> --pack <file.md> [--submit]

options
  --source <jobId>   the source job (a prefix is enough)
  --count <n>        how many frames (default 7)
  --pack <file.md>   write the frames here as a prompt pack
  --submit           submit the pack through lib/mj-web.js
  --dry-run          print the frames and the composed commands, submit nothing
  --help             this text
`;
}

async function main() {
    const argv = process.argv.slice(2);
    const argVal = (name, fallback) => {
        const i = argv.indexOf(name);
        return (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : fallback;
    };
    if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(usage()); process.exit(0); }

    const SOURCE = argVal('--source', null);
    if (!SOURCE) { process.stderr.write(usage()); process.exit(2); }
    const COUNT = parseInt(argVal('--count', '7'), 10);
    const PACK = argVal('--pack', null);
    const SUBMIT = argv.includes('--submit');
    const DRY = argv.includes('--dry-run');

    // The source job's recorded command comes from the LIVE feed. This
    // module does not drive a browser itself — it reads the command
    // that lib/mj-web.js and lib/mj-revise.js already fetched, or that
    // a caller passes in. The pure functions above are the algorithm.
    const registry = loadRegistry();

    // Read the source from the feed via the same route the other tools
    // use. Reuse mj-revise's browser plumbing rather than writing a
    // second copy.
    const { readSourceCommand } = require('./mj-source-reader.js');
    const source = await readSourceCommand(SOURCE);
    if (!source) {
        process.stderr.write(`source job ${SOURCE} not found in the feed\n`);
        process.exit(2);
    }

    const { prose, flags } = splitCommand(source);
    const ar = sourceRatio(flags);
    const frames = evolve(prose, registry, COUNT);

    process.stdout.write(`source  : ${source}\n`);
    process.stdout.write(`prose   : ${prose.slice(0, 120)}…\n`);
    process.stdout.write(`flags   : ${carryFlags(flags, new Set(['--ar']))} --ar ${ar}\n\n`);

    for (const f of frames) {
        process.stdout.write(`${String(f.index).padStart(2, '0')}  [${f.axis}/${f.kind}] ${f.axisName}\n`);
        if (f.removed.length) {
            process.stdout.write(`    removed : ${f.removed.join(' | ')}\n`);
        }
        process.stdout.write(`    ${f.prompt}\n\n`);
    }

    if (PACK) {
        const packText = buildPack(frames, flags, ar, `Mutated from ${SOURCE.slice(0, 8)}`);
        fs.mkdirSync(path.dirname(path.resolve(PACK)), { recursive: true });
        fs.writeFileSync(path.resolve(PACK), packText);
        process.stdout.write(`pack -> ${path.relative(REPO, path.resolve(PACK))}\n`);
    }

    if (SUBMIT) {
        if (!PACK) { process.stderr.write('--submit needs --pack\n'); process.exit(2); }
        const { spawnSync } = require('node:child_process');
        const res = spawnSync(process.execPath, [
            path.join(REPO, 'lib', 'mj-web.js'),
            '--prompt-file', path.resolve(PACK),
            '--all-prompts',
            '--defaults', '',
            '--output', path.join(REPO, 'mj-output'),
        ], { cwd: REPO, stdio: 'inherit' });
        process.exit(res.status === null ? 1 : res.status);
    }

    process.exit(0);
}

if (require.main === module) {
    main().catch((e) => { process.stderr.write(`[mj-mutator] ${e.message}\n`); process.exit(1); });
}

module.exports = {
    loadRegistry, segmentClauses, clauseFamilies, ownedClauses,
    mutate, evolve, splitCommand, carryFlags, sourceRatio, composeFrame, buildPack,
};
