// lib/dashboard-tasks.test.js — the pure planning half of the dashboard
// task sync. No network, no browser, no account: the mapping and the
// diff are functions, so the suite checks them directly.
//
// Run: node lib/dashboard-tasks.test.js

'use strict';

const assert = require('node:assert');
const T = require('./dashboard-tasks.js');

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[dashboard-tasks.test]');

const TODAY = '2026-12-28';

const sevenTasks = [
    { id: 'sharpe', title: 'Finish the SHARPE festival application', stream: 'artist', priority: 'P0', due: '2026-12-30', status: 'ready' },
    { id: 'lesson', title: 'Test one See → Hear lesson', stream: 'education', priority: 'P1', due: '2026-12-27', status: 'ready' },
    { id: 'firstbreath', title: 'Choose one First Breath promotion', stream: 'products', priority: 'P1', due: '2026-12-27', status: 'ready' },
    { id: 'shelf', title: 'Reconcile the ten new Gumroad releases', stream: 'products', priority: 'P1', due: '2026-12-27', status: 'waiting' },
    { id: 'book', title: 'Test Ultimate Exercise Chapter 05', stream: 'education', priority: 'P2', due: '2026-12-28', status: 'ready' },
    { id: 'beatcanvas', title: 'Resolve one BeatCanvas merge blocker', stream: 'tech', priority: 'P2', due: '', status: 'waiting' },
    { id: 'skill-review', title: 'Review one score draft end-to-end', stream: 'skills', priority: 'P2', due: '', status: 'ready' },
];

// ── mapping ───────────────────────────────────────────────────────────────
check(T.projectForStream('artist') === 'Artist & bookings', 'artist maps to a project name');
check(T.projectForStream('education') === 'Music education', 'education maps to Music education');
check(T.projectForStream('products') === 'Digital products', 'products maps to Digital products');
check(T.projectForStream('tech') === 'Creative technology', 'tech maps to Creative technology');
check(T.projectForStream('skills') === 'Reusable skills', 'skills maps to Reusable skills');
check(T.projectForStream('unknown') === 'General', 'unknown streams fall back to General');

check(T.kindForTask(sevenTasks[0]) === 'Priority', 'P0 becomes Priority');
check(T.kindForTask(sevenTasks[1]) === 'Task', 'P1 ready becomes Task');
check(T.kindForTask(sevenTasks[3]) === 'Blocked', 'waiting becomes Blocked');
check(T.kindForTask(sevenTasks[5]) === 'Blocked', 'P2 waiting is also Blocked');

check(T.cleanTitle('  a\n b\tc  ') === 'a b c', 'titles collapse whitespace');
check(T.normTitle('Test  One') === 'test one', 'dedupe key is case- and space-insensitive');

const fields = T.desiredItemFields(sevenTasks[0], TODAY);
check(fields.t === 'Finish the SHARPE festival application', 'title carried over');
check(fields.p === 'Artist & bookings', 'project is the stream name');
check(fields.k === 'Priority', 'kind is Priority');
check(fields.d === '2026-12-30', 'due date carried over');
check(fields.done === '', 'open task is not done');

const long = T.desiredItemFields({ title: 'x'.repeat(500), stream: 'tech' }, TODAY);
check(long.t.length === 180, 'title is clamped to the 180-char input limit');

const completed = T.desiredItemFields({ title: 'Done thing', stream: 'tech', status: 'done' }, TODAY);
check(completed.done === TODAY, 'a done task gets today as its completion date');

check(T.todayInBelgrade(new Date('2026-12-28T23:30:00Z')) === '2026-12-29',
    'today uses Europe/Belgrade, not UTC (23:30Z is already the 29th there)');
check(T.todayInBelgrade(new Date('2026-12-28T10:00:00Z')) === '2026-12-28', 'midday UTC stays the same day');

// ── planning: the real state on 2026-12-28 ──────────────────────────────
const stray = [{ id: 'stray', rev: 1, t: 'sharp', p: '', k: 'Task', d: '', done: '' }];
const plan1 = T.buildPlan(sevenTasks, stray, TODAY);
check(plan1.creates.length === 7, 'all 7 KAI OS tasks are created in the empty Chief of Staff');
check(plan1.updates.length === 0, 'nothing to update on the first pass');
check(plan1.unchanged === 0, 'nothing unchanged on the first pass');
check(plan1.creates.every(x => x.rev === 0), 'new items start at rev 0');
check(new Set(plan1.creates.map(x => x.id)).size === 7, 'each created item gets its own id');
check(plan1.creates.some(x => x.p === 'Digital products'), 'projects are populated from streams');
check(plan1.creates.some(x => x.k === 'Blocked'), 'waiting tasks land in Blocked');

// ── idempotent: second run with the items in place ────────────────────────
const afterFirst = [...stray, ...plan1.creates.map((x, i) => ({ ...x, rev: 1, id: 'id-' + i }))];
const plan2 = T.buildPlan(sevenTasks, afterFirst, TODAY);
check(plan2.creates.length === 0, 'a second run creates nothing');
check(plan2.updates.length === 0, 'a second run updates nothing');
check(plan2.unchanged === 7, 'a second run reports all 7 unchanged');

// ── dedupe is by normalized title, not by id ──────────────────────────────
const looseMatch = [{ id: 'x', rev: 1, t: '  finish THE sharpe   festival application ', p: '', k: 'Task', d: '', done: '' }];
const planLoose = T.buildPlan([sevenTasks[0]], looseMatch, TODAY);
check(planLoose.creates.length === 0, 'title matching ignores case and whitespace');
check(planLoose.updates.length === 1, 'a loose-matched item is updated, not duplicated');
check(planLoose.updates[0].p === 'Artist & bookings', 'its project is corrected');
check(planLoose.updates[0].k === 'Priority', 'its kind is corrected');
check(planLoose.updates[0].rev === 1, 'the update carries the current rev');

// ── done: synced in, never reopened ───────────────────────────────────────
const doneSource = [{ ...sevenTasks[0], status: 'done' }];
const openTarget = [{ id: 'a', rev: 3, t: sevenTasks[0].title, p: '', k: 'Task', d: '', done: '' }];
const planDone = T.buildPlan(doneSource, openTarget, TODAY);
check(planDone.updates.length === 1 && planDone.updates[0].done === TODAY,
    'a task completed in KAI OS is checked off in the Chief of Staff');

const planDone2 = T.buildPlan(doneSource, planDone.updates, TODAY);
check(planDone2.updates.length === 0 && planDone2.unchanged === 1,
    'the completed item is stable on the next run');

const reopened = [{ id: 'a', rev: 4, t: sevenTasks[0].title, p: 'Artist & bookings', k: 'Priority', d: '2026-12-30', done: '2026-12-27' }];
const planNoReopen = T.buildPlan([sevenTasks[0]], reopened, TODAY);
check(planNoReopen.updates.length === 0, 'a human-checked item is never rewritten or reopened');

// ── an empty source is refused by the sync (guard in code path) ───────────
const planEmpty = T.buildPlan([], afterFirst, TODAY);
check(planEmpty.creates.length === 0 && planEmpty.updates.length === 0,
    'an empty source creates nothing to delete');

console.log(`\n[dashboard-tasks.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
