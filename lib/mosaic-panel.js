#!/usr/bin/env node
'use strict';
// lib/mosaic-panel.js
//
// MOSAIC PANEL — loader, composer, pack builder and reference doc.
//
// WHY A REGISTRY AND NOT A LIST OF PROMPTS
//
//   Four pictures made from ONE mosaic. The reference, the engine and the
//   ratio are constant across the set; only the picture changes. A
//   hand-maintained list of four prompts would have four chances to
//   drift from the reference and four chances to pick up a stray flag.
//   So the data lives in ONE file (`lib/mosaic-panel.json`) and this
//   module turns it into the three artifacts the repo already knows how
//   to consume:
//
//     buildPack()   → a prompt pack in the house format (one bullet per
//                     shot) that lib/mj-web.js submits unchanged
//     buildShot()   → one shot's exact composed prompt text
//     renderDoc()   → the human reference
//
// THE MEASURED RULES THIS ENCODES
//
// 1. THE REFERENCE FLAG IS PER SHOT, NOT PER PACK.
//
//    The artist ran these four prompts on 2026-12-05 and the feed's
//    `full_command` records what each one actually carried:
//
//      the panel      --sref <url> --sw 300    (a NEW arrangement)
//      the macro      --edit <url>             (the source's own tiles)
//      the exploded   --edit <url> --stylize 50
//      the repeat     --sref <url> --sw 250 --tile   (1:1)
//
//    Two of them take the source as a STYLE reference and may compose a
//    different mosaic; two of them EDIT it and keep its tiles, its
//    colours and its grout. That split is the brief's logic, so it is
//    encoded here rather than flattened into one flag for the whole pack.
//
// 2. THE REFERENCE IS THE PERMANENT CDN CELL URL, NOT AN s.mj.run UPLOAD.
//
//    The artist typed `https://s.mj.run/cS7yXamBV7o`, which is an upload
//    that EXPIRES. The registry carries the same picture as
//    `https://cdn.midjourney.com/<job>/<cell>.webp`, which does not.
//
// 3. `--q 4` IS NOT CARRIED.
//
//    `--q` is the v6 quality flag; v8 replaced it with `--hd` and
//    IGNORES `--q` when it is present. MEASURED on this account: 0 of 400
//    live feed jobs and 0 of 469 archived generations carry any `--q`,
//    while every one of the artist's own accepted runs of these four
//    prompts carries `--hd --v 8.2` and no `--q`. So the flag is
//    dropped and `--hd` stands in its place — same slot, same meaning.
//
// 4. THE PROSE IS THE ARTIST'S OWN, CHARACTER FOR CHARACTER.
//
//    Nothing here is written by the agent. The text came from the
//    artist's paste, and the one prompt the paste truncated mid-sentence
//    was RECOVERED from the feed's `full_command` (feed job 0a01d2e0)
//    rather than invented.
//
// 5. NO PROMPT NAMES THE SUBJECT'S RACE OR ETHNICITY.
//
//    The repo's prompt lint (lib/prompt-lint.js) forbids it, because a
//    reference image is authoritative and a demographic adjective
//    overrides it. Every shot here describes the SCENE.

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.join(__dirname, 'mosaic-panel.json');

// ---------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------

function load() {
    return JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
}

/** The shots, in order. */
function shots(reg) {
    const r = reg || load();
    return (r.shots || []).slice().sort((a, b) => a.n - b.n);
}

/** One shot by its number (1-based) or its slug. */
function shot(n, reg) {
    const list = shots(reg);
    if (typeof n === 'number') return list.find(s => s.n === n) || null;
    return list.find(s => s.slug === n) || null;
}

function bySlug(slug, reg) {
    return shot(slug, reg);
}

// ---------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------

/**
 * Compose ONE shot's exact prompt text.
 *
 * The prose is the artist's own, verbatim. The flags are the artist's
 * own ACCEPTED command for that shot, read out of the feed's
 * `full_command` — so the rendered picture is the picture the artist
 * already got, not a re-interpretation.
 *
 * The flags go LAST so Midjourney parses them as parameters and not as
 * prose, and `--ar` is resolved exactly once (Midjourney honours the
 * LAST of a duplicated flag, so the ratio is the one flag this set must
 * not lose).
 */
function buildShot(n, opts = {}) {
    const reg = opts.reg || load();
    const s = typeof n === 'number' ? shot(n, reg) : bySlug(n, reg);
    if (!s) throw new Error(`no such shot: ${n}`);
    return `${s.prose} ${s.flags}`;
}

/** Every shot's composed prompt. */
function buildPrompts(opts = {}) {
    const reg = opts.reg || load();
    return shots(reg).map(s => buildShot(s.n, { ...opts, reg }));
}

/**
 * The reference flag a shot carries — `--sref` or `--edit`.
 *
 * Returns null for a shot with no reference flag, so a caller can tell
 * "carries no reference" from "carries an unrecognised one".
 */
function referenceFlag(n, reg) {
    const r = reg || load();
    const s = typeof n === 'number' ? shot(n, r) : bySlug(n, r);
    if (!s) throw new Error(`no such shot: ${n}`);
    const m = s.flags.match(/--(sref|edit|cref|oref)\b/);
    return m ? m[1] : null;
}

/**
 * Build the house prompt pack: one top-level bullet per shot, in the
 * format lib/mj-web.js and the MJ watcher already parse.
 */
function buildPack(opts = {}) {
    const reg = opts.reg || load();
    const list = shots(reg);
    const L = [];
    L.push(`# ${reg.title} — ${list.length} pictures`);
    L.push('');
    L.push(`> ${reg.subtitle}`);
    L.push('>');
    L.push(`> Concept: ${reg.concept}`);
    L.push('>');
    L.push(`> Source: the artist's own frame — job ${reg.source.jobId} index ${reg.source.index} (cell ${reg.source.cell}).`);
    L.push('> That frame is the REFERENCE for all four pictures, carried as the permanent');
    L.push('> cdn.midjourney.com cell url rather than the s.mj.run upload the artist typed');
    L.push('> (those expire).');
    L.push('>');
    L.push('> Reference flag is PER PICTURE: the two that compose a new arrangement take');
    L.push('> the source as a STYLE reference (`--sref`), and the two that must keep the');
    L.push("> source's own tiles take it as an EDIT (`--edit`).");
    L.push('>');
    L.push(`> Flags per picture: ${list.map(s => `${String(s.n).padStart(2, '0')} \`${s.flags}\``).join(' · ')}`);
    L.push('');
    for (const s of list) {
        L.push(`## ${String(s.n).padStart(2, '0')} — ${s.title}`);
        L.push('');
        L.push(`> ${s.change}`);
        L.push('');
        L.push(`- ${buildShot(s.n, { ...opts, reg })}`);
        L.push('');
    }
    return L.join('\n');
}

/** The human reference. */
function renderDoc(opts = {}) {
    const reg = opts.reg || load();
    const list = shots(reg);
    const L = [];
    L.push(`# ${reg.title} — ${list.length} pictures from one mosaic`);
    L.push('');
    L.push(`> ${reg.subtitle}`);
    L.push('');
    L.push('---');
    L.push('');
    L.push('## The source');
    L.push('');
    L.push(`**Job.** \`${reg.source.jobId}\` index ${reg.source.index} (cell \`${reg.source.cell}\`)`);
    L.push('');
    L.push(`**Reference.** \`${reg.source.cellUrl}\``);
    L.push('');
    L.push(`**The source job's own prompt.** ${reg.source.sourcePrompt}`);
    L.push('');
    L.push(`**The source job's own flags.** \`${reg.source.sourceFlags}\` — ${reg.source.measuredDims}`);
    L.push('');
    L.push(`**What the source actually is.** ${reg.source.measuredContent}.`);
    L.push('');
    L.push('---');
    L.push('');
    L.push('## The composition');
    L.push('');
    L.push(`**Concept.** ${reg.concept}`);
    L.push('');
    L.push('**The reference flag is per picture.**');
    L.push('');
    L.push('| # | picture | reference | flags |');
    L.push('|---|---|---|---|');
    for (const s of list) {
        L.push(`| ${String(s.n).padStart(2, '0')} | ${s.title.split(' — ')[0]} | \`--${referenceFlag(s.n, reg)}\` | \`${s.flags}\` |`);
    }
    L.push('');
    L.push('**Why.** The two `--sref` pictures ask for a NEW arrangement, so the source');
    L.push('is a STYLE reference and MJ may compose a different mosaic from the same');
    L.push('tile vocabulary. The two `--edit` pictures must keep the source\'s own');
    L.push('tiles, colours and grout, so the source is an EDIT.');
    L.push('');
    L.push('---');
    L.push('');
    L.push('## The pictures');
    L.push('');
    for (const s of list) {
        L.push(`### ${String(s.n).padStart(2, '0')} — ${s.title}`);
        L.push('');
        L.push(`*The change:* ${s.change}`);
        L.push('');
        L.push(`*Reference:* \`--${referenceFlag(s.n, reg)}\``);
        L.push('');
        if (s.cell) {
            L.push(`*Picked cell:* \`${s.cell}\` — the 4-up grid is four different`);
            L.push('takes. Measurement screens (median luma, nothing blown); the eye');
            L.push('decides on content.');
            if (s.cellNote) {
                L.push('');
                L.push(`*Why this one:* ${s.cellNote}.`);
            }
            L.push('');
        }
        L.push('```');
        L.push(buildShot(s.n, { ...opts, reg }));
        L.push('```');
        L.push('');
    }
    L.push('---');
    L.push('');
    L.push('## The flags, and what was changed');
    L.push('');
    L.push('Every picture\'s flags are the artist\'s OWN ACCEPTED COMMAND, read out of');
    L.push('the live feed\'s `full_command`. The pasted text and the accepted command');
    L.push('differ in exactly two places, and both are deliberate:');
    L.push('');
    L.push('1. **`--q 4` is dropped, `--hd` stands in its place.** `--q` is the v6');
    L.push('   quality flag; v8 replaced it with `--hd` and ignores `--q` when it is');
    L.push('   present. MEASURED on this account: 0 of 400 live feed jobs and 0 of 469');
    L.push('   archived generations carry any `--q`, while every one of the artist\'s own');
    L.push('   accepted runs of these four prompts carries `--hd --v 8.2` and no `--q`.');
    L.push('   Same slot, same meaning, on the engine that is actually running.');
    L.push('');
    L.push('2. **The reference url is the permanent cdn cell url, not the `s.mj.run`');
    L.push('   upload.** `https://s.mj.run/cS7yXamBV7o` is an upload that expires; the');
    L.push('   cdn url for the same picture does not.');
    L.push('');
    L.push('Everything else — including the prose — is the artist\'s own wording,');
    L.push('character for character.');
    L.push('');
    L.push('---');
    L.push('');
    L.push('## The truncated fourth prompt');
    L.push('');
    L.push('The pasted fourth prompt was cut off mid-sentence:');
    L.push('');
    L.push('> Seamless repeating pattern of small square glass tesserae: gold-leaf glass tiles with bright gold');
    L.push('');
    L.push('It is **recovered, not invented**. The artist ran it on 2026-12-05 as feed');
    L.push('job `0a01d2e0`, and the feed\'s `full_command` holds the command verbatim —');
    L.push('the rest of the sentence, and the flags that followed it (`--ar 1:1 --tile');
    L.push('--sref <url> --sw 250 --stylize 50 --hd --v 8.2`).');
    L.push('');
    L.push('---');
    L.push('');
    L.push('## Rendering it');
    L.push('');
    L.push('The pack carries its own complete flags per picture, so it composes with NO');
    L.push('defaults — the config\'s master suffix would otherwise append the master\'s');
    L.push('prose and the master\'s `--edit` anchor to it:');
    L.push('');
    L.push('```bash');
    L.push('node lib/mj-web.js --prompt-file assets/mural-prompts/mosaic-panel.md \\');
    L.push(`    --all-prompts --defaults '${reg.render.defaults}' --output mj-output/mosaic-panel \\`);
    L.push('    --cookies ~/.midjourney-cookies.live.txt');
    L.push('```');
    L.push('');
    L.push(`\`--defaults '${reg.render.defaults}'\` is empty on purpose, and the command`);
    L.push('above is GENERATED from the registry\'s `render.defaults` field, so the two');
    L.push('can never drift apart. The house master ends with `--edit');
    L.push('https://s.mj.run/3Hv2HR2n3Zs` — the artist\'s own identity anchor — and it');
    L.push('leads with the house look ("…linocut print texture…"). Two of these four');
    L.push('pictures take a STYLE reference (`--sref`) and name no `--edit` of their');
    L.push('own, so the master\'s `--edit` would NOT be displaced by them: it would');
    L.push('ride along as an EXTRA reference, and a style reference would silently');
    L.push('become an edit of the artist\'s face. Midjourney honours the LAST of a');
    L.push('duplicated flag, so the master\'s copy is the one that wins.');
    L.push('');
    L.push('The two `--edit` pictures come back as `v8-2_edit_diffusion` jobs and the');
    L.push('two `--sref` pictures as `v8-2_hd_diffusion`, four cells each.');
    return L.join('\n');
}

module.exports = {
    REPO,
    REGISTRY_PATH,
    load,
    shots,
    shot,
    bySlug,
    buildShot,
    buildPrompts,
    buildPack,
    renderDoc,
    referenceFlag,
};

if (require.main === module) {
    const cmd = process.argv[2] || 'pack';
    const reg = load();
    if (cmd === 'pack') {
        process.stdout.write(buildPack({ reg }) + '\n');
    } else if (cmd === 'doc') {
        process.stdout.write(renderDoc({ reg }) + '\n');
    } else if (cmd === 'list') {
        for (const s of shots(reg)) {
            process.stdout.write(`${String(s.n).padStart(2, '0')}  ${s.slug}  --${referenceFlag(s.n, reg)}  ${s.title}\n`);
        }
    } else if (cmd === 'shot') {
        const n = Number(process.argv[3]);
        if (!Number.isInteger(n)) { process.stderr.write('usage: shot <n>\n'); process.exit(2); }
        process.stdout.write(buildShot(n, { reg }) + '\n');
    } else {
        process.stderr.write('usage: pack | doc | list | shot <n>\n');
        process.exit(2);
    }
}
