#!/usr/bin/env node
// lib/twin-orchestrator.test.js — the source of truth, and the handover
// that records it.
//
// WHAT THIS FILE EXISTS FOR
//
//   The orchestrator is the only thing that writes to the swarm's
//   memory, and the thing that records every decision on the HANDOVER —
//   the handoff's journal.
//
//   The recording is the part worth testing. A submission that is
//   applied and not recorded leaves the handover saying nothing about
//   work that happened. A submission that is REFUSED and not recorded
//   leaves the handover saying nothing about work that was held back —
//   and that is how work goes missing without anybody noticing.
//
// The tests use a scratch directory for the store and for the memory,
// so the real swarm is never touched.

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-orch-'));
process.env.TWIN_WORKER_DIR = path.join(SCRATCH, 'workers');
fs.mkdirSync(path.join(SCRATCH, 'workers'), { recursive: true });

const H = require('./twin-handoff.js');
const MEMORY = require('./twin-memory.js');
const ORCH = require('./twin-orchestrator.js');

let passed = 0;
const failures = [];

function check(name, fn) {
    try {
        fn();
        passed += 1;
        process.stdout.write(`  ✓ ${name}\n`);
    } catch (err) {
        failures.push({ name, err });
        process.stdout.write(`  ✗ ${name}\n      ${err && err.message}\n`);
    }
}

/** A scratch root, with a store and an empty queue in it. */
let rootSeq = 0;
function scratchRoot() {
    rootSeq += 1;
    const root = path.join(SCRATCH, `root-${rootSeq}`);
    fs.mkdirSync(path.join(root, 'data', 'twin'), { recursive: true });
    return root;
}

function main() {
    console.log('\n[twin-orchestrator.test]');

    // ------------------------------------------------------------------
    // 1. a submission is applied
    // ------------------------------------------------------------------
    check('a submission writes the note', () => {
        const root = scratchRoot();
        const result = ORCH.submit(root, {
            swarm: 'studio',
            path: 'threads/idea.md',
            content: '# An idea\n',
            baseRevision: 0,
            actor: 'tester',
        });
        assert.ok(result.ok, `refused: ${result.reason}`);
        const note = MEMORY.readNote(root, 'studio', 'threads/idea.md');
        assert.ok(note, 'the note was not written');
        assert.strictEqual(note.content, '# An idea\n');
        assert.strictEqual(note.revision, 1);
    });

    check('a submission returns the revision it wrote', () => {
        const root = scratchRoot();
        const result = ORCH.submit(root, {
            swarm: 'studio',
            path: 'a.md',
            content: 'one',
            baseRevision: 0,
        });
        assert.strictEqual(result.revision, 1);
        assert.strictEqual(result.previousRevision, 0);
    });

    // ------------------------------------------------------------------
    // 2. the handover records the decision
    // ------------------------------------------------------------------
    check('an applied submission is written onto the handover', () => {
        const root = scratchRoot();
        const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });
        const handoff = H.createHandoff(store, { goal: 'remember the idea' });

        const result = ORCH.submit(root, {
            swarm: 'studio',
            path: 'threads/idea.md',
            content: '# An idea\n',
            baseRevision: 0,
            handoffId: handoff.id,
            actor: 'tester',
        });
        assert.ok(result.ok, `refused: ${result.reason}`);
        assert.ok(result.journalled, 'the decision was not journalled');

        const decisions = ORCH.decisionsFor(root, handoff.id);
        assert.ok(decisions, 'the handover has no decisions');
        assert.strictEqual(decisions.journal.length, 1, 'the journal has the wrong number of entries');
        const entry = decisions.journal[0];
        assert.strictEqual(entry.kind, 'memory');
        assert.strictEqual(entry.ok, true);
        assert.strictEqual(entry.path, 'threads/idea.md');
        assert.strictEqual(entry.revision, 1);
        assert.match(entry.text, /wrote threads\/idea\.md/);
    });

    // ------------------------------------------------------------------
    // 3. a REFUSAL is recorded too — this is the important one
    // ------------------------------------------------------------------
    check('a refused submission is written onto the handover as a refusal', () => {
        const root = scratchRoot();
        const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });
        const handoff = H.createHandoff(store, { goal: 'remember the idea' });

        // Write once, so there is a revision to be stale against.
        ORCH.submit(root, {
            swarm: 'studio', path: 'threads/idea.md', content: 'one', baseRevision: 0,
        });

        const result = ORCH.submit(root, {
            swarm: 'studio',
            path: 'threads/idea.md',
            content: 'two',
            baseRevision: 0,               // stale: the note is at revision 1
            handoffId: handoff.id,
            actor: 'tester',
        });
        assert.ok(!result.ok, 'a stale write was accepted');
        assert.strictEqual(result.code, 'conflict');
        assert.ok(result.journalled, 'the refusal was not journalled');

        const decisions = ORCH.decisionsFor(root, handoff.id);
        assert.strictEqual(decisions.journal.length, 1);
        const entry = decisions.journal[0];
        assert.strictEqual(entry.ok, false, 'the journal says the write was applied');
        assert.strictEqual(entry.code, 'conflict');
        assert.match(entry.text, /refused/);
        assert.match(entry.text, /revision/);
    });

    check('a refused submission does NOT change the note', () => {
        const root = scratchRoot();
        ORCH.submit(root, { swarm: 'studio', path: 'a.md', content: 'one', baseRevision: 0 });
        const result = ORCH.submit(root, {
            swarm: 'studio', path: 'a.md', content: 'two', baseRevision: 0,
        });
        assert.ok(!result.ok);
        const note = MEMORY.readNote(root, 'studio', 'a.md');
        assert.strictEqual(note.content, 'one', 'the refused write changed the note');
        assert.strictEqual(note.revision, 1);
    });

    check('a refusal names the current revision, so the writer can retry', () => {
        const root = scratchRoot();
        ORCH.submit(root, { swarm: 'studio', path: 'a.md', content: 'one', baseRevision: 0 });
        const result = ORCH.submit(root, {
            swarm: 'studio', path: 'a.md', content: 'two', baseRevision: 0,
        });
        assert.strictEqual(result.current, 1, 'the refusal does not say what the revision is now');
    });

    // ------------------------------------------------------------------
    // 4. a sealed store refuses, and says so on the handover
    // ------------------------------------------------------------------
    check('a sealed store refuses the submission and the handover says why', () => {
        const root = scratchRoot();
        const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });
        const handoff = H.createHandoff(store, { goal: 'remember the idea' });
        MEMORY.seal(root, 'studio', { by: 'tester', reason: 'something is going wrong' });

        const result = ORCH.submit(root, {
            swarm: 'studio',
            path: 'a.md',
            content: 'one',
            baseRevision: 0,
            handoffId: handoff.id,
        });
        assert.ok(!result.ok, 'a sealed store accepted a write');
        assert.strictEqual(result.code, 'sealed');

        const decisions = ORCH.decisionsFor(root, handoff.id);
        const entry = decisions.journal[0];
        assert.ok(entry, 'the refusal was not journalled');
        assert.strictEqual(entry.code, 'sealed');
        assert.match(entry.text, /sealed/);
    });

    // ------------------------------------------------------------------
    // 5. a handover that does not exist
    // ------------------------------------------------------------------
    check('a submission naming no handover still applies, and says so', () => {
        const root = scratchRoot();
        const result = ORCH.submit(root, {
            swarm: 'studio', path: 'a.md', content: 'one', baseRevision: 0,
        });
        assert.ok(result.ok, `refused: ${result.reason}`);
        assert.ok(!result.journalled, 'it claims to have journalled somewhere');
        assert.match(result.journalReason, /no handoff/i);
    });

    check('a submission naming a handover that does not exist applies, and says so', () => {
        const root = scratchRoot();
        const result = ORCH.submit(root, {
            swarm: 'studio', path: 'a.md', content: 'one', baseRevision: 0,
            handoffId: 'h-9999-nope',
        });
        assert.ok(result.ok, `refused: ${result.reason}`);
        assert.ok(!result.journalled);
        assert.match(result.journalReason, /no handoff with id/);
    });

    // ------------------------------------------------------------------
    // 6. swarms are separate
    // ------------------------------------------------------------------
    check('two swarms do not see each other', () => {
        const root = scratchRoot();
        ORCH.submit(root, { swarm: 'studio', path: 'a.md', content: 'studio', baseRevision: 0 });
        const other = ORCH.read(root, { swarm: 'office', path: 'a.md' });
        assert.strictEqual(other, null, 'the note leaked into another swarm');
    });

    // ------------------------------------------------------------------
    // 7. a batch stops at the first refusal
    // ------------------------------------------------------------------
    check('a batch stops at the first refusal', () => {
        const root = scratchRoot();
        // Put the second note at revision 1 so the second submission is stale.
        ORCH.submit(root, { swarm: 'studio', path: 'b.md', content: 'b', baseRevision: 0 });

        const result = ORCH.submitBatch(root, [
            { path: 'a.md', content: 'a', baseRevision: 0 },
            { path: 'b.md', content: 'b again', baseRevision: 0 },   // stale
            { path: 'c.md', content: 'c', baseRevision: 0 },          // must never run
        ], { swarm: 'studio' });

        assert.ok(!result.ok, 'the batch reported success');
        assert.strictEqual(result.stoppedAt, 'b.md');
        assert.strictEqual(result.applied.length, 2, 'the batch did not stop where it should');
        assert.strictEqual(MEMORY.readNote(root, 'studio', 'c.md'), null,
            'the batch kept going past a refusal');
    });

    check('a batch that is all clear applies every one', () => {
        const root = scratchRoot();
        const result = ORCH.submitBatch(root, [
            { path: 'a.md', content: 'a', baseRevision: 0 },
            { path: 'b.md', content: 'b', baseRevision: 0 },
        ], { swarm: 'studio' });
        assert.ok(result.ok, `the batch failed: ${result.reason}`);
        assert.strictEqual(result.applied.length, 2);
        assert.ok(MEMORY.readNote(root, 'studio', 'b.md'));
    });

    check('a batch records every decision on the handover', () => {
        const root = scratchRoot();
        const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });
        const handoff = H.createHandoff(store, { goal: 'remember both' });
        ORCH.submitBatch(root, [
            { path: 'a.md', content: 'a', baseRevision: 0 },
            { path: 'b.md', content: 'b', baseRevision: 0 },
        ], { swarm: 'studio', handoffId: handoff.id });

        const decisions = ORCH.decisionsFor(root, handoff.id);
        assert.strictEqual(decisions.journal.length, 2);
        assert.ok(decisions.journal.every((e) => e.ok));
    });

    // ------------------------------------------------------------------
    // 8. the orchestrator reads through the store
    // ------------------------------------------------------------------
    check('the orchestrator lists what the store holds', () => {
        const root = scratchRoot();
        ORCH.submit(root, { swarm: 'studio', path: 'a.md', content: 'a', baseRevision: 0 });
        ORCH.submit(root, { swarm: 'studio', path: 'b.md', content: 'b', baseRevision: 0 });
        const notes = ORCH.list(root, { swarm: 'studio' });
        assert.strictEqual(notes.length, 2);
        assert.deepStrictEqual(notes.map((n) => n.path), ['a.md', 'b.md']);
    });

    // ------------------------------------------------------------------
    console.log(`\n[twin-orchestrator.test] passed: ${passed}, failed: ${failures.length}`);
    try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* scratch */ }
    process.exit(failures.length ? 1 : 0);
}

main();
