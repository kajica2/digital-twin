// lib/kisna-soba-lyrics.test.js — the Serbian lyrics, checked.
//
// Seven new Kišna soba lyrics, one per unsung episode. Four things have to
// hold, and each has broken before:
//
//   1. The section format is what HeartMuLa reads (`read_lyrics` keeps the
//      headers). A lyric with no `[Verse]`/`[Chorus]` headers is a wall of
//      text to the model, and the model will not know where the chorus is.
//   2. The cast's NAMES are in the lyrics. Muka, Lea, Niko and Zeka are the
//      story; a lyric that never names them is a song about nothing.
//   3. No two lyrics share a chorus. Six near-identical songs is one song
//      six times, and the repetition is invisible until the tracks are
//      played side by side.
//   4. The chorus opens on the episode's TITLE — the hook has to be the
//      first thing the listener hears.
//
// The spell-check itself is a separate tool (tools/check-sr-lyrics.py):
// it needs hunspell and the Serbian dictionary, which are not guaranteed
// to be installed, so this test does not depend on them.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LYRIC_DIR = path.join(__dirname, 'heartmula', 'assets', 'lyrics');

// The new lyrics — one per episode that has no song yet.
const NEW_LYRICS = [
    'cvor.txt',
    'zeka.txt',
    'crtez-na-staklu.txt',
    'prica-bez-kraja.txt',
    'senka-na-zidu.txt',
    'prvi-sneg.txt',
    'laku-noc.txt',
];

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[kisna-soba-lyrics.test]');

/** The [Section] headers, in order. */
function sections(text) {
    return text.split(/\r?\n/).map(l => l.trim())
        .filter(l => /^\[[^\]]+\]$/.test(l))
        .map(l => l.toLowerCase());
}

/** The lines inside a section, lower-cased. */
function linesIn(text, name) {
    const out = [];
    let on = false;
    for (const raw of text.split(/\r?\n/)) {
        const l = raw.trim();
        if (/^\[[^\]]+\]$/.test(l)) { on = l.toLowerCase() === name; continue; }
        if (on && l) out.push(l.toLowerCase());
    }
    return out;
}

const texts = {};
for (const f of NEW_LYRICS) {
    const p = path.join(LYRIC_DIR, f);
    check(fs.existsSync(p), `${f} exists`);
    if (fs.existsSync(p)) texts[f] = fs.readFileSync(p, 'utf8');
}

// ── 1. the format ───────────────────────────────────────────────────────
for (const [f, text] of Object.entries(texts)) {
    const secs = sections(text);
    check(secs.includes('[verse]') && secs.includes('[chorus]'),
        `${f} has a [Verse] and a [Chorus] header`);
    // The chorus must come back at least twice — the song has to return to
    // its hook, or it is a verse with an ending.
    const chorusCount = secs.filter(s => s === '[chorus]').length;
    check(chorusCount >= 2, `${f} returns to the chorus (${chorusCount} choruses)`);
    check(/\[outro\]/i.test(text),
        `${f} closes on a section (the model needs to know where the song ends)`);
}

// ── 2. the cast is in the lyrics ────────────────────────────────────────
for (const [f, text] of Object.entries(texts)) {
    const low = text.toLowerCase();
    const named = ['muka', 'niko', 'lea', 'zeka'].filter(n => low.includes(n));
    // Not every episode features every character (Zeka is the rabbit and
    // only appears in Ep. 2; Lea is asleep for most of Ep. 18). The rule is
    // that the song names at least one of them.
    check(named.length >= 1, `${f} names at least one of the cast (${named.join(', ') || 'none'})`);
}

// ── 3. no two lyrics share a chorus ─────────────────────────────────────
const choruses = {};
for (const [f, text] of Object.entries(texts)) {
    choruses[f] = new Set(linesIn(text, '[chorus]'));
}
const names = Object.keys(choruses);
for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
        const a = choruses[names[i]], b = choruses[names[j]];
        const shared = [...a].filter(x => b.has(x));
        check(shared.length === 0,
            `${names[i]} and ${names[j]} share no chorus line${shared.length ? ' — shared: ' + JSON.stringify(shared) : ''}`);
    }
}

// ── 4. the chorus opens on the title ────────────────────────────────────
// The hook is the first thing the listener hears, and it must be the
// episode's own name — otherwise the song is about something else.
const TITLES = {
    'cvor.txt': 'ćebe',
    'zeka.txt': 'traži',
    'crtez-na-staklu.txt': 'vidimo se sutra',
    'prica-bez-kraja.txt': 'priča bez kraja',
    'senka-na-zidu.txt': 'ima neko',
    'prvi-sneg.txt': 'prvi sneg',
    'laku-noc.txt': 'samo kiša',
};
for (const [f, text] of Object.entries(texts)) {
    const chorus = linesIn(text, '[chorus]');
    const title = TITLES[f];
    check(!!chorus.length && chorus[0].includes(title),
        `${f} opens its chorus on "${title}" (got "${chorus[0] || '(none)'}")`);
}

// The pre-existing songs must still be intact — this test reads them too.
for (const f of ['ne-moze-biti-to.txt', 'flames-dont-warm-me.txt']) {
    const p = path.join(LYRIC_DIR, f);
    check(fs.existsSync(p), `${f} (the pre-existing lyric) still exists`);
}

console.log(`\n[kisna-soba-lyrics.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
