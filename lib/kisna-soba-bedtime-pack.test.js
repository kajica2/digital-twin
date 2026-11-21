// lib/kisna-soba-bedtime-pack.test.js — the bedtime-song pack, checked.
//
// The pack is a PROMISE: two generations, two songs, and the words on the
// picture are the words in the song. Three things have to hold, and each
// one has broken before:
//
//   1. The pack parses into exactly two prompts through Treblo's OWN
//      parser (`readPrompts` in lib/treblo.js) — not a lookalike regex.
//      The parser skips frontmatter, blockquotes and code fences; a pack
//      that puts the lyric in a blockquote would silently ship an empty
//      song.
//   2. The lyrics in the pack are the lyrics in the story packs. The
//      frames and the song must say the same words, or the episode's
//      text and its music have drifted apart.
//   3. The pack is a VOCAL pack: the CLI defaults to instrumental and
//      DROPS the lyrics when instrumental is set, so the pack must say
//      so in a way a human running the command cannot miss.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const treblo = require('./treblo.js');

const ROOT = path.join(__dirname, '..');
const PACK = path.join(ROOT, 'assets', 'song-prompts', 'kisna-soba-bedtime-2.md');
const NEMA_PACK = path.join(ROOT, 'assets', 'mural-prompts', 'nema-me-u-meni-12.md');
const NE_PACK = path.join(ROOT, 'assets', 'mural-prompts', 'ne-moze-biti-to-12.md');

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[kisna-soba-bedtime-pack.test]');

// ── 1. the pack parses into exactly two prompts, through the real parser ──
check(fs.existsSync(PACK), `the pack exists at ${path.relative(ROOT, PACK)}`);

const raw = fs.readFileSync(PACK, 'utf8');
const prompts = treblo.readPrompts(raw);
check(prompts.length === 2,
    `the pack yields exactly 2 prompts through Treblo's own parser (got ${prompts.length})`);

check(prompts.length > 0 && prompts[0].length > 400,
    `prompt 1 carries a full arrangement brief (${prompts[0] ? prompts[0].length : 0} chars)`);
check(prompts.length > 1 && prompts[1].length > 400,
    `prompt 2 carries a full arrangement brief (${prompts[1] ? prompts[1].length : 0} chars)`);

// The parser must not have swallowed the frontmatter or a blockquote.
check(!prompts.some(p => p.includes('lyrics-source:')),
    'the frontmatter is not part of any prompt');
check(!prompts.some(p => p.includes('CAMERA:')),
    'no story-camera note leaked into a prompt');

// ── 2. the lyrics match the story packs ────────────────────────────────

/** The lyric lines a story pack carries, in order. */
function storyLyrics(file) {
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.startsWith('>')) continue;
        const m = /—\s*"([^"]+)"/.exec(line);
        if (m) out.push(m[1]);
    }
    return out;
}

/** A lyric line's words, with punctuation and case dropped. */
function words(s) {
    return s
        .replace(/[.,!?…'"]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .map(w => w.toLowerCase());
}

const nemaLyrics = storyLyrics(NEMA_PACK);
const neLyrics = storyLyrics(NE_PACK);
check(nemaLyrics.length === 12, `the "Nema me u meni" story pack carries 12 lyric lines (got ${nemaLyrics.length})`);
check(neLyrics.length === 12, `the "Ne može biti to" story pack carries 12 lyric lines (got ${neLyrics.length})`);

// Every lyric line must appear, word for word, inside one of the two
// prompts. The comparison ignores punctuation and case but not a single
// word — a dropped word is a dropped line.
function missingFrom(lyricLines, prompt) {
    const haystack = words(prompt);
    const missing = [];
    for (const line of lyricLines) {
        const w = words(line);
        if (!w.length) continue;
        let at = -1;
        for (let i = 0; i + w.length <= haystack.length; i++) {
            let ok = true;
            for (let j = 0; j < w.length; j++) {
                if (haystack[i + j] !== w[j]) { ok = false; break; }
            }
            if (ok) { at = i; break; }
        }
        if (at === -1) missing.push(line);
    }
    return missing;
}

const nemaMissing = missingFrom(nemaLyrics, prompts[0] || '');
const neMissing = missingFrom(neLyrics, prompts[1] || '');

check(nemaMissing.length === 0,
    `every "Nema me u meni" lyric line is in prompt 1${nemaMissing.length ? ' — missing: ' + JSON.stringify(nemaMissing) : ''}`);
check(neMissing.length === 0,
    `every "Ne može biti to" lyric line is in prompt 2${neMissing.length ? ' — missing: ' + JSON.stringify(neMissing) : ''}`);

// The chorus hook must be in both, because it is the title.
check(prompts[0].includes('Nema me u meni'), 'prompt 1 carries the "Nema me u meni" hook');
check(prompts[1].includes('Ne može biti to'), 'prompt 2 carries the "Ne može biti to" hook');

// The Serbian characters must survive as characters — a transliteration
// would still sing, but it would not be the same words.
check(/[čćžšđ]/i.test(prompts[0]), 'prompt 1 keeps the Serbian diacritics');
check(/[čćžšđ]/i.test(prompts[1]), 'prompt 2 keeps the Serbian diacritics');

// ── 3. the pack is a vocal pack, and says so ───────────────────────────
check(/instrumental:\s*false/.test(raw), 'the frontmatter says instrumental: false');
check(/vocal:\s*true/.test(raw), 'the frontmatter says vocal: true');
check(/--vocal/.test(raw),
    'the pack names the --vocal flag (the CLI defaults to instrumental and drops the lyrics)');
check(/credits/i.test(raw),
    'the pack states the credit cost — a generation is not free and the balance is finite');

// The two negative tails are there, because a bedtime song for a child
// must not come back with a stadium crowd on it.
check(/no crowd|no applause|arena crowd|no applause/i.test(prompts[0]),
    'prompt 1 excludes a crowd and an audience');
check(/no crowd|no applause|arena crowd/i.test(prompts[1]),
    'prompt 2 excludes a crowd and an audience');

// And the pack must not name the subject's race or ethnicity — the same
// rule the Midjourney packs obey (AGENTS.md §11, lib/prompt-lint.js).
const lint = require('./prompt-lint-core.js');
for (const [i, p] of prompts.entries()) {
    const res = lint.checkPrompt ? lint.checkPrompt(p, `prompt-${i + 1}`) : null;
    if (res && res.violations && res.violations.length) {
        check(false, `prompt ${i + 1} passes the race/ethnicity lint (${res.violations.length} violation(s))`);
    } else if (res) {
        check(true, `prompt ${i + 1} passes the race/ethnicity lint`);
    }
}

console.log(`\n[kisna-soba-bedtime-pack.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
