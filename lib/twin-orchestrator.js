#!/usr/bin/env node
'use strict';
// lib/twin-orchestrator.js — the source of truth, and the handover that
// records it.
//
// WHAT THIS IS
//
//   Agents do not write. They SUBMIT, and the orchestrator decides.
//
//   The memory store (lib/twin-memory.js) knows how to keep hundreds of
//   markdown files safe from each other. It is storage. It is not
//   authority — it does not know what the swarm is doing, it does not
//   know which handoff a note belongs to, and it does not talk to
//   anybody.
//
//   The orchestrator is the authority. It is the one that:
//     - applies a submission through the store's switch
//     - writes the result onto the HANDOVER — the handoff's journal
//     - and refuses, loudly, when the switch says no
//
// WHY THE HANDOVER MATTERS
//
//   The handoff is the record of what happened to a piece of work. If a
//   note was written, the handover says so. If a note was REFUSED, the
//   handover says that too, and says why.
//
//   That is the difference between work that was held back on purpose
//   and work that vanished. A refusal that leaves no trace is a bug
//   that looks like a feature.
//
// EVERY DECISION IS RECORDED
//
//   Applied or refused, the journal gets an entry. The entry carries
//   what was asked for, what was done, and — for a refusal — what the
//   switch said. A reader of the handover can reconstruct the decision
//   without asking the machine that made it.
//
// WHO MAY SUBMIT
//
//   The orchestrator does not decide identity; it decides the STORE.
//   A submission carries the handoff it belongs to, and the handover
//   is what makes the decision legible afterwards.

const path = require('node:path');

const MEMORY = require('./twin-memory.js');
const H = require('./twin-handoff.js');

const ROOT = path.resolve(__dirname, '..');

/** The kind recorded on the journal for a memory decision. */
const JOURNAL_KIND = 'memory';

function storePath(root) {
    return path.join(root || ROOT, 'data', 'twin', 'handoffs.json');
}

/** The queue this orchestrator writes its decisions onto. */
function openStore(root = ROOT) {
    return H.openStore({ path: storePath(root) });
}

/**
 * Append a decision to a handoff's journal.
 *
 * A handoff that does not exist is not an error here — the note may
 * belong to work the orchestrator was told about and the queue does not
 * hold. But it is worth saying so, because "no handover to record on"
 * is the difference between a decision that was tracked and one that
 * was not.
 */
function journalDecision(store, handoffId, entry) {
    if (!handoffId) return { recorded: false, reason: 'the submission named no handoff' };
    let recorded = false;
    store.mutate((state) => {
        const handoff = state.handoffs.find((h) => h.id === handoffId);
        if (!handoff) return;
        handoff.journal.push({
            t: new Date().toISOString(),
            kind: JOURNAL_KIND,
            ...entry,
        });
        recorded = true;
    });
    return recorded
        ? { recorded: true }
        : { recorded: false, reason: `there is no handoff with id ${handoffId}` };
}

/**
 * Submit a note.
 *
 * The one path a write takes. It never writes the file itself — it asks
 * the store's switch, and then records what the switch said, on the
 * handover that asked for it.
 *
 * Returns { ok, code, reason, path, revision, handoff } — `ok` is the
 * STORE's answer, not this function's opinion of it.
 */
function submit(root = ROOT, {
    swarm = 'default',
    path: notePath,
    content,
    baseRevision,
    handoffId = null,
    actor = 'unknown',
    reason = '',
} = {}) {
    const store = openStore(root);

    const result = MEMORY.writeNote(root, swarm, {
        path: notePath,
        content,
        baseRevision,
        actor,
        reason,
    });

    const decision = {
        text: result.ok
            ? `wrote ${result.path} at revision ${result.revision}`
            : `refused ${notePath}: ${result.reason}`,
        path: result.path || (typeof notePath === 'string' ? notePath : null),
        ok: Boolean(result.ok),
        code: result.code || null,
        revision: result.ok ? result.revision : null,
        swarm,
        actor,
    };

    const journalled = journalDecision(store, handoffId, decision);

    return {
        ...result,
        ok: Boolean(result.ok),
        handoff: handoffId,
        journalled: journalled.recorded,
        journalReason: journalled.reason || null,
        decision,
    };
}

/** Read a note through the orchestrator. */
function read(root = ROOT, { swarm = 'default', path: notePath } = {}) {
    return MEMORY.readNote(root, swarm, notePath);
}

/** Every note the swarm holds. */
function list(root = ROOT, { swarm = 'default' } = {}) {
    return MEMORY.listNotes(root, swarm);
}

/**
 * The handover's memory: what has been decided about it.
 *
 * This is the record the handover carries — the memory entries on the
 * handoff itself, plus the decisions the orchestrator wrote onto its
 * journal.
 */
function decisionsFor(root = ROOT, handoffId) {
    const store = openStore(root);
    const state = store.read();
    const handoff = state.handoffs.find((h) => h.id === handoffId);
    if (!handoff) return null;
    return {
        id: handoff.id,
        goal: handoff.goal,
        status: handoff.status,
        journal: (handoff.journal || []).filter((e) => e.kind === JOURNAL_KIND),
        memory: handoff.memory || {},
    };
}

/**
 * Submit a batch, in order.
 *
 * A batch stops at the first refusal: the point of a batch is that the
 * later submissions build on the earlier ones, and continuing past a
 * refusal would apply a change whose foundation was refused.
 */
function submitBatch(root = ROOT, submissions = [], options = {}) {
    const applied = [];
    for (const submission of submissions) {
        const result = submit(root, { ...options, ...submission });
        applied.push(result);
        if (!result.ok) {
            return {
                ok: false,
                applied,
                stoppedAt: submission.path || null,
                reason: result.reason,
            };
        }
    }
    return { ok: true, applied, stoppedAt: null, reason: null };
}

module.exports = {
    ROOT, JOURNAL_KIND,
    openStore, journalDecision,
    submit, submitBatch, read, list, decisionsFor,
};

// ---------------------------------------------------------------------------
// the CLI
// ---------------------------------------------------------------------------

function main() {
    const args = process.argv.slice(2);
    const flag = (name, fallback = null) => {
        const i = args.indexOf(`--${name}`);
        if (i < 0 || i + 1 >= args.length) return fallback;
        return args[i + 1];
    };
    const root = flag('root', ROOT);
    const swarm = flag('swarm', 'default');
    const command = args.find((a) => !a.startsWith('--')) || 'list';

    if (command === 'submit') {
        const result = submit(root, {
            swarm,
            path: flag('path'),
            content: flag('content', ''),
            baseRevision: Number(flag('base', '0')),
            handoffId: flag('handoff'),
            actor: flag('actor', 'cli'),
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return result.ok ? 0 : 1;
    }
    if (command === 'read') {
        const note = read(root, { swarm, path: flag('path') });
        if (!note) {
            process.stderr.write(`no note at ${flag('path')}\n`);
            return 1;
        }
        process.stdout.write(note.content);
        return 0;
    }
    if (command === 'list') {
        process.stdout.write(`${JSON.stringify({ swarm, notes: list(root, { swarm }) }, null, 2)}\n`);
        return 0;
    }
    if (command === 'decisions') {
        const decisions = decisionsFor(root, flag('handoff'));
        if (!decisions) {
            process.stderr.write(`no handoff with id ${flag('handoff')}\n`);
            return 1;
        }
        process.stdout.write(`${JSON.stringify(decisions, null, 2)}\n`);
        return 0;
    }
    process.stderr.write('usage: twin-orchestrator.js <submit|read|list|decisions> [--swarm NAME] [--path P] [--content C] [--base N] [--handoff ID]\n');
    return 1;
}

if (require.main === module) process.exit(main());
