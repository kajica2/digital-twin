#!/usr/bin/env node
'use strict';
// lib/twin-memory.test.js — tests for the swarm's memory, and the switch
// that guards it.
//
// Plain Node, no framework, no network. Temporary directories only: the
// suite never touches the real swarm's memory, and the temporary roots are
// removed when it ends.
//
// What has to hold, and why each one matters:
//
//   1. A note is written and read back byte for byte, because a note that
//      loses a character is a note nobody can trust.
//   2. THE BASE REVISION — no blind overwrite. A write against a revision
//      that has moved on is REFUSED, and the file on disk is untouched.
//      This is the interlock that stops two agents from silently losing
//      each other's thinking.
//   3. A write with the right base revision succeeds and bumps the
//      revision by one.
//   4. THE HISTORY — the replaced revision is kept, always.
//   5. THE SEAL — while sealed nothing is written: not a note, not the
//      manifest.
//   6. PATH SAFETY — a path that tries to leave the store is refused
//      before it is read.
//   7. Two swarms do not see each other's notes.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const M = require('./twin-memory.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}`);
        console.log(`      ${e && e.message}`);
    }
}

// Every check gets its own root, and the roots go away with the suite.
const roots = [];
function tmpRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-memory-'));
    roots.push(dir);
    return dir;
}

function cleanup() {
    for (const dir of roots) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* a temporary directory that outlives the suite is not a failure */
        }
    }
}

// ------------------------------------------------------------------ writing

check('a note is written and read back byte for byte', () => {
    const root = tmpRoot();
    const body = '# What we learned\n\n- the sky is grey\n- the fan is loud\n';
    const written = M.writeNote(root, 'swarm-a', {
        path: 'learned.md', content: body, baseRevision: 0, actor: 'tester',
    });
    assert.equal(written.ok, true, `the write was refused: ${written.reason}`);
    assert.equal(written.revision, 1);
    assert.equal(written.bytes, Buffer.byteLength(body));

    const note = M.readNote(root, 'swarm-a', 'learned.md');
    assert.ok(note, 'the note is there');
    assert.equal(note.path, 'learned.md');
    assert.equal(note.content, body);
    assert.equal(note.bytes, Buffer.byteLength(body));
    assert.equal(note.revision, 1);
});

check('a write against a revision that has moved on is refused, and the file is untouched', () => {
    const root = tmpRoot();
    const first = 'the first thinking\n';
    const second = 'the second thinking, which would lose the first\n';
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: first, baseRevision: 0, actor: 'one' });

    // baseRevision 0 is what the FIRST writer used. The note is at 1 now,
    // so this write is made against a revision that no longer exists.
    const refused = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: second, baseRevision: 0, actor: 'two',
    });
    assert.equal(refused.ok, false, 'the stale write must be refused');
    assert.equal(refused.code, 'conflict');
    assert.equal(refused.current, 1, 'the refusal says what the current revision is');

    const note = M.readNote(root, 'swarm-a', 'note.md');
    assert.equal(note.content, first, 'the file must not have changed');
    assert.equal(note.revision, 1, 'the revision must not have moved');
    assert.equal(M.readManifest(root, 'swarm-a').files['note.md'].revision, 1);
});

check('a write that does not say which revision it read is refused', () => {
    const root = tmpRoot();
    const refused = M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'x\n' });
    assert.equal(refused.ok, false, 'a write without a base revision must be refused');
    assert.equal(refused.code, 'no-base-revision');
    assert.equal(M.readNote(root, 'swarm-a', 'note.md'), null, 'nothing was written');
});

check('a write against a revision that never existed is refused', () => {
    const root = tmpRoot();
    const refused = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: 'x\n', baseRevision: 5,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'conflict');
    assert.equal(refused.current, 0);
    assert.equal(M.readNote(root, 'swarm-a', 'note.md'), null);
});

check('a write with the right base revision succeeds and bumps the revision by one', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'one\n', baseRevision: 0, actor: 'one' });
    const second = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: 'two\n', baseRevision: 1, actor: 'two',
    });
    assert.equal(second.ok, true, `the write was refused: ${second.reason}`);
    assert.equal(second.revision, 2);
    assert.equal(second.previousRevision, 1);

    const note = M.readNote(root, 'swarm-a', 'note.md');
    assert.equal(note.content, 'two\n');
    assert.equal(note.revision, 2);
});

// ------------------------------------------------------------------ history

check('the replaced revision is kept in the history', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'the first thinking\n', baseRevision: 0 });
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'the second thinking\n', baseRevision: 1 });
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'the third thinking\n', baseRevision: 2 });

    const kept = M.history(root, 'swarm-a', 'note.md');
    assert.equal(kept.length, 2, 'every replaced revision is kept');
    assert.deepEqual(kept.map((k) => k.revision), [1, 2]);
    assert.equal(kept[0].content, 'the first thinking\n');
    assert.equal(kept[1].content, 'the second thinking\n');
});

check('a note that was never replaced has no history', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'only one thinking\n', baseRevision: 0 });
    assert.deepEqual(M.history(root, 'swarm-a', 'note.md'), []);
});

// --------------------------------------------------------------------- seal

check('the seal blocks every write, and the manifest is not touched', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'before the seal\n', baseRevision: 0 });
    const seal = M.seal(root, 'swarm-a', { by: 'operator', reason: 'something is going wrong' });
    assert.equal(seal.by, 'operator');
    assert.equal(M.readManifest(root, 'swarm-a').sealed, true);

    const before = fs.readFileSync(M.manifestPath(root, 'swarm-a'), 'utf8');
    const blocked = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: 'during the seal\n', baseRevision: 1, actor: 'agent',
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'sealed');

    const after = fs.readFileSync(M.manifestPath(root, 'swarm-a'), 'utf8');
    assert.equal(after, before, 'the manifest must not change while sealed');
    assert.equal(M.readNote(root, 'swarm-a', 'note.md').content, 'before the seal\n');
});

check('while sealed a new note is not created either', () => {
    const root = tmpRoot();
    M.seal(root, 'swarm-a', { by: 'operator', reason: 'panic' });
    const blocked = M.writeNote(root, 'swarm-a', { path: 'fresh.md', content: 'x\n', baseRevision: 0 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'sealed');
    assert.equal(M.readNote(root, 'swarm-a', 'fresh.md'), null);
    assert.equal(fs.existsSync(path.join(M.notesDir(root, 'swarm-a'), 'fresh.md')), false);
});

check('unsealing lets writes through again', () => {
    const root = tmpRoot();
    M.seal(root, 'swarm-a', { by: 'operator', reason: 'panic' });
    assert.equal(M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'x\n', baseRevision: 0 }).code, 'sealed');

    M.unseal(root, 'swarm-a', { by: 'operator', reason: 'all good' });
    assert.equal(M.readManifest(root, 'swarm-a').sealed, false);

    const allowed = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: 'after the seal\n', baseRevision: 0,
    });
    assert.equal(allowed.ok, true, `the write was refused: ${allowed.reason}`);
    assert.equal(M.readNote(root, 'swarm-a', 'note.md').content, 'after the seal\n');
});

// ---------------------------------------------------------------- path safety

check('a path that tries to leave the store is refused', () => {
    const root = tmpRoot();
    const bad = ['../evil.md', '/etc/passwd.md', 'notes/../evil.md', 'notes/deep/../../evil.md'];
    for (const rel of bad) {
        assert.throws(() => M.resolveNotePath(root, 'swarm-a', rel), `the path was accepted: ${rel}`);
        const result = M.writeNote(root, 'swarm-a', { path: rel, content: 'x\n', baseRevision: 0 });
        assert.equal(result.ok, false, `the write was accepted: ${rel}`);
        assert.equal(result.code, 'bad-path', `wrong code for ${rel}`);
    }
    assert.equal(fs.existsSync(path.join(root, 'evil.md')), false, 'nothing was written outside');
});

check('a note that is not markdown is refused', () => {
    const root = tmpRoot();
    assert.throws(() => M.resolveNotePath(root, 'swarm-a', 'secret.txt'), /markdown/);
    const result = M.writeNote(root, 'swarm-a', { path: 'secret.txt', content: 'x\n', baseRevision: 0 });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'bad-path');
    assert.equal(fs.existsSync(path.join(M.notesDir(root, 'swarm-a'), 'secret.txt')), false);
});

check('a note may live in a subdirectory of the swarm', () => {
    const root = tmpRoot();
    const written = M.writeNote(root, 'swarm-a', {
        path: 'decisions/one.md', content: 'a decision\n', baseRevision: 0,
    });
    assert.equal(written.ok, true, `the write was refused: ${written.reason}`);
    assert.equal(M.readNote(root, 'swarm-a', 'decisions/one.md').content, 'a decision\n');
});

// -------------------------------------------------------------------- reading

check('a note that is not there reads as null, not as empty', () => {
    const root = tmpRoot();
    assert.equal(M.readNote(root, 'swarm-a', 'nothing.md'), null);
});

check('the swarm lists and counts the notes it holds', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'b.md', content: 'bb\n', baseRevision: 0 });
    M.writeNote(root, 'swarm-a', { path: 'a.md', content: 'aaaa\n', baseRevision: 0 });

    const notes = M.listNotes(root, 'swarm-a');
    assert.equal(notes.length, 2);
    assert.deepEqual(notes.map((n) => n.path), ['a.md', 'b.md']);

    const stats = M.memoryStats(root, 'swarm-a');
    assert.equal(stats.swarm, 'swarm-a');
    assert.equal(stats.notes, 2);
    assert.equal(stats.bytes, Buffer.byteLength('bb\n') + Buffer.byteLength('aaaa\n'));
    assert.equal(stats.sealed, false);
});

// ------------------------------------------------------------------- manifest

check('the manifest records the revision, the digest and the size of a note', () => {
    const root = tmpRoot();
    const body = 'the body\n';
    const written = M.writeNote(root, 'swarm-a', {
        path: 'note.md', content: body, baseRevision: 0, actor: 'tester', reason: 'first',
    });
    const entry = M.readManifest(root, 'swarm-a').files['note.md'];
    assert.ok(entry, 'the manifest knows the note');
    assert.equal(entry.revision, 1);
    assert.equal(entry.sha256, M.digest(body));
    assert.equal(entry.sha256, written.sha256);
    assert.equal(entry.bytes, Buffer.byteLength(body));
    assert.equal(entry.updatedBy, 'tester');

    const onDisk = JSON.parse(fs.readFileSync(M.manifestPath(root, 'swarm-a'), 'utf8'));
    assert.equal(onDisk.swarm, 'swarm-a');
    assert.equal(onDisk.files['note.md'].revision, 1);
});

check('the manifest is written whole: no half file is left behind', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'x\n', baseRevision: 0 });
    const leftovers = fs.readdirSync(M.memoryRoot(root, 'swarm-a')).filter((f) => f.includes('.tmp'));
    assert.deepEqual(leftovers, [], 'a temporary manifest is left behind');
    const noteLeftovers = fs.readdirSync(M.notesDir(root, 'swarm-a')).filter((f) => f.includes('.tmp'));
    assert.deepEqual(noteLeftovers, [], 'a temporary note is left behind');
});

// ------------------------------------------------------------------- isolation

check('two swarms do not see each other notes', () => {
    const root = tmpRoot();
    M.writeNote(root, 'swarm-a', { path: 'note.md', content: 'a note\n', baseRevision: 0 });
    assert.equal(M.readNote(root, 'swarm-b', 'note.md'), null);
    assert.deepEqual(M.listNotes(root, 'swarm-b'), []);
    assert.equal(M.memoryStats(root, 'swarm-b').notes, 0);

    M.writeNote(root, 'swarm-b', { path: 'note.md', content: 'b note\n', baseRevision: 0 });
    assert.equal(M.readNote(root, 'swarm-a', 'note.md').content, 'a note\n');
    assert.equal(M.readNote(root, 'swarm-b', 'note.md').content, 'b note\n');
});

check('a store lives under the root it was given, so the real swarm is never touched', () => {
    const root = tmpRoot();
    const dir = M.memoryRoot(root, 'swarm-a');
    assert.ok(dir.startsWith(root), `the store left the root: ${dir}`);
    assert.ok(M.manifestPath(root, 'swarm-a').startsWith(root));
    assert.ok(M.notesDir(root, 'swarm-a').startsWith(root));
});

// ---------------------------------------------------------------------- done

cleanup();
console.log(`\n[twin-memory.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
