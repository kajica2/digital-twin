// lib/floating-stickies.test.js — unit suite for the floating stickies.
//
// Pure helpers only: the note shape, the list append, the viewport clamp,
// the HTML escaping and the two renderers. No DOM, no browser, no storage.
//
// Run: node lib/floating-stickies.test.js

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const st = require('./floating-stickies.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok  ${name}`);
    } catch (err) {
        failed++;
        console.log(`FAIL  ${name}`);
        console.log(`      ${err.message}`);
    }
}

console.log('floating-stickies');

// ---- caps ---------------------------------------------------------------

check('the caps are the documented ones', () => {
    assert.strictEqual(st.MAX_NOTES, 80);
    assert.strictEqual(st.MAX_TEXT, 240);
});

// ---- formatStamp --------------------------------------------------------

check('formatStamp formats a known local time as HH:MM:SS', () => {
    const ms = new Date(2026, 11, 28, 9, 5, 7).getTime();
    assert.strictEqual(st.formatStamp(ms), '09:05:07');
});

check('formatStamp pads single digits', () => {
    const ms = new Date(2026, 0, 1, 0, 0, 0).getTime();
    assert.strictEqual(st.formatStamp(ms), '00:00:00');
});

check('formatStamp returns empty string for an invalid value', () => {
    assert.strictEqual(st.formatStamp(NaN), '');
    assert.strictEqual(st.formatStamp('not a date'), '');
});

// ---- cleanKind ----------------------------------------------------------

check('cleanKind defaults to interaction', () => {
    assert.strictEqual(st.cleanKind(null), 'interaction');
    assert.strictEqual(st.cleanKind(''), 'interaction');
    assert.strictEqual(st.cleanKind('   '), 'interaction');
});

check('cleanKind lowercases and hyphenates', () => {
    assert.strictEqual(st.cleanKind('Mouse Click'), 'mouse-click');
    assert.strictEqual(st.cleanKind('  KEY/PRESS!! '), 'key-press');
});

check('cleanKind trims stray hyphens', () => {
    assert.strictEqual(st.cleanKind('---note---'), 'note');
});

// ---- makeNote -----------------------------------------------------------

check('makeNote collapses whitespace and trims', () => {
    const n = st.makeNote('  clicked   the\n   button  ', 'click', 1000);
    assert.strictEqual(n.text, 'clicked the button');
    assert.strictEqual(n.kind, 'click');
    assert.strictEqual(n.at, 1000);
    assert.strictEqual(typeof n.time, 'string');
    assert.ok(n.time.length > 0);
});

check('makeNote returns null for empty text', () => {
    assert.strictEqual(st.makeNote('', 'click', 1), null);
    assert.strictEqual(st.makeNote('   ', 'click', 1), null);
    assert.strictEqual(st.makeNote(null, 'click', 1), null);
});

check('makeNote truncates long text to the cap with an ellipsis', () => {
    const n = st.makeNote('x'.repeat(500), 'note', 1);
    assert.strictEqual(n.text.length, st.MAX_TEXT);
    assert.strictEqual(n.text.slice(-1), '\u2026');
});

check('makeNote keeps a text of exactly the cap untouched', () => {
    const exact = 'y'.repeat(st.MAX_TEXT);
    const n = st.makeNote(exact, 'note', 1);
    assert.strictEqual(n.text, exact);
    assert.strictEqual(n.text.slice(-1), 'y');
});

check('makeNote falls back to kind interaction', () => {
    const n = st.makeNote('hi', '', 1);
    assert.strictEqual(n.kind, 'interaction');
});

check('makeNote stamps the time from a non-finite at', () => {
    const before = Date.now();
    const n = st.makeNote('hi', 'note', NaN);
    assert.ok(n.at >= before && n.at <= Date.now());
});

// ---- appendNote ---------------------------------------------------------

const A = { text: 'a', kind: 'note', at: 1, time: '00:00:01' };
const B = { text: 'b', kind: 'note', at: 2, time: '00:00:02' };

check('appendNote puts the new note on top', () => {
    const out = st.appendNote([A], B, 10);
    assert.strictEqual(out.length, 2);
    assert.strictEqual(out[0].text, 'b');
    assert.strictEqual(out[1].text, 'a');
});

check('appendNote never mutates the input array', () => {
    const input = [A];
    const out = st.appendNote(input, B, 10);
    assert.strictEqual(input.length, 1);
    assert.notStrictEqual(out, input);
});

check('appendNote caps at the given max, keeping the newest', () => {
    // The list is newest-first, so prepending the new note and slicing to
    // the cap drops the OLDEST tail — the existing order is preserved.
    const out = st.appendNote([A, B], { text: 'c', kind: 'note', at: 3, time: '00:00:03' }, 2);
    assert.strictEqual(out.length, 2);
    assert.strictEqual(out[0].text, 'c');
    assert.strictEqual(out[1].text, 'a');
});

check('appendNote with a null note only copies and caps', () => {
    const out = st.appendNote([A, B], null, 1);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].text, 'a');
});

check('appendNote tolerates a non-array and a bad max', () => {
    assert.strictEqual(st.appendNote(null, null, 5).length, 0);
    const out = st.appendNote([A], B, -1);
    assert.strictEqual(out.length, 2);
});

// ---- clampRect ----------------------------------------------------------

check('clampRect keeps a rect inside the viewport', () => {
    const r = st.clampRect({ x: 9999, y: 9999, w: 320, h: 420 }, 1000, 800);
    assert.strictEqual(r.w, 320);
    assert.strictEqual(r.h, 420);
    assert.strictEqual(r.x, 1000 - 320);
    assert.strictEqual(r.y, 800 - 420);
});

check('clampRect pulls negative coordinates back to zero', () => {
    const r = st.clampRect({ x: -50, y: -10, w: 320, h: 420 }, 1000, 800);
    assert.strictEqual(r.x, 0);
    assert.strictEqual(r.y, 0);
});

check('clampRect enforces the minimum size', () => {
    const r = st.clampRect({ x: 10, y: 10, w: 10, h: 10 }, 1000, 800);
    assert.strictEqual(r.w, 240);
    assert.strictEqual(r.h, 200);
});

check('clampRect never exceeds the viewport size', () => {
    const r = st.clampRect({ x: 0, y: 0, w: 5000, h: 5000 }, 300, 400);
    assert.strictEqual(r.w, 300);
    assert.strictEqual(r.h, 400);
});

check('clampRect defaults width and height when missing', () => {
    const r = st.clampRect({}, 1920, 1080);
    assert.strictEqual(r.w, 320);
    assert.strictEqual(r.h, 420);
    assert.strictEqual(r.x, 0);
    assert.strictEqual(r.y, 0);
});

// ---- escapeHtml ---------------------------------------------------------

check('escapeHtml escapes the five classic characters', () => {
    assert.strictEqual(st.escapeHtml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

check('escapeHtml handles null and undefined', () => {
    assert.strictEqual(st.escapeHtml(null), '');
    assert.strictEqual(st.escapeHtml(undefined), '');
});

// ---- renderNote / renderNotes -------------------------------------------

check('renderNote renders kind, time and escaped text', () => {
    const html = st.renderNote({ text: '<script>alert(1)</script>', kind: 'click', at: 1, time: '00:00:01' });
    assert.ok(html.includes('data-kind="click"'));
    assert.ok(html.includes('00:00:01'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(!html.includes('<script>alert'));
});

check('renderNote returns empty string for a null note', () => {
    assert.strictEqual(st.renderNote(null), '');
});

check('renderNote falls back to the interaction kind', () => {
    const html = st.renderNote({ text: 'x', at: 1 });
    assert.ok(html.includes('data-kind="interaction"'));
});

check('renderNotes renders newest first in input order', () => {
    const html = st.renderNotes([
        { text: 'first', kind: 'note', at: 2, time: '00:00:02' },
        { text: 'second', kind: 'note', at: 1, time: '00:00:01' },
    ]);
    assert.ok(html.indexOf('first') < html.indexOf('second'));
    assert.strictEqual((html.match(/class="note"/g) || []).length, 2);
});

check('renderNotes shows the empty state for an empty list', () => {
    const html = st.renderNotes([]);
    assert.ok(html.includes('class="empty"'));
    assert.ok(html.includes('No interactions yet'));
});

check('renderNotes tolerates a non-array', () => {
    assert.ok(st.renderNotes(null).includes('class="empty"'));
});

// ---- the element exists in the file -------------------------------------

check('the source defines the floating-stickies element', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'floating-stickies.js'), 'utf8');
    assert.ok(src.includes("customElements.define('floating-stickies'"));
    assert.ok(src.includes("new CustomEvent('stickies:add'"));
    assert.ok(src.includes('dt-floating-stickies-log'));
});

console.log('');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
