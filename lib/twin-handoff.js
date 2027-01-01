#!/usr/bin/env node
'use strict';
// lib/twin-handoff.js — the HANDOFF STATE: what one twin hands to the next.
//
// WHY THIS FILE EXISTS
//
//   The twin had a resumable agent loop (agents/persistent-agent-loop.py)
//   whose brain is one JSON file, and a TASKS.md-shaped handoff contract
//   in docs/SWR-MULTIAGENT-SETUP.md — but nothing that carried WORK from
//   one twin to another. A goal lived in one process's memory; the next
//   twin started from nothing.
//
//   So: the handoff state is a single JSON document that holds everything
//   a twin needs to pick up a piece of work and continue it:
//
//     goal       what is being attempted
//     owner      which twin should do it
//     acceptance how we will know it is done
//     evidence   what must exist afterwards
//     plan       the steps, with their statuses
//     memory     what the previous twin learned
//     journal    what it did, in order
//     lease      who holds it right now, and until when
//
//   It is ONE file, atomic, and versioned, so it can be read by a twin on
//   another machine on the local network with nothing but a fetch.
//
// THE LEASE IS THE POINT
//
//   "A lease or claim coordinates ownership; it does not authorize a side
//   effect." Two twins may not work the same handoff at once. A claim
//   takes a LEASE with an expiry; a twin that dies mid-task does not
//   strand the work, because the lease runs out and the handoff returns
//   to the queue. No lease means no claim means no work.
//
// EVERYTHING IS BOUNDED AND ATOMIC
//
//   Writes go through a temp file + fsync + rename, so a reader never
//   sees half a document. Writes are serialised by a lock file, so two
//   twins on the same machine cannot interleave a read-modify-write.
//
// CLI
//
//   node lib/twin-handoff.js list [--status open] [--owner SWR-Twin]
//   node lib/twin-handoff.js create --goal "..." [--owner ...] [--evidence ...]
//   node lib/twin-handoff.js show <id>
//   node lib/twin-handoff.js claim <id> --holder "twin@host"
//   node lib/twin-handoff.js release <id> --holder "twin@host"
//   node lib/twin-handoff.js complete <id> --holder "twin@host" --evidence "..."
//   node lib/twin-handoff.js block <id> --holder "twin@host" --reason "..."
//   node lib/twin-handoff.js next [--owner ...]
//   node lib/twin-handoff.js sweep
//   node lib/twin-handoff.js export <id>        # the portable bundle
//   node lib/twin-handoff.js adopt <bundle.json> # take a bundle from elsewhere

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const DEFAULT_LEASE_SECONDS = 900;     // 15 minutes
const LOCK_TIMEOUT_MS = 3000;
const STALE_LOCK_MS = 15000;
const MAX_GOAL = 2000;
const MAX_ITEMS = 200;

const STATUS = {
    OPEN: 'open',
    IN_PROGRESS: 'in-progress',
    BLOCKED: 'blocked',
    DONE: 'done',
    FAILED: 'failed',
};

class HandoffError extends Error {
    constructor(message, code) {
        super(message);
        this.name = 'handoff-error';
        this.code = code || 'handoff_error';
    }
}

// ---------------------------------------------------------------------------
// time
// ---------------------------------------------------------------------------

function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isoPlus(seconds) {
    return new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isExpired(lease, at) {
    if (!lease || !lease.expiresAt) return true;
    return Date.parse(lease.expiresAt) <= Date.parse(at || nowIso());
}

// ---------------------------------------------------------------------------
// the store: one JSON document, atomically written, lock-guarded
// ---------------------------------------------------------------------------

function openStore(opts = {}) {
    const file = path.resolve(opts.path || path.join('data', 'twin', 'handoffs.json'));
    const lockFile = `${file}.lock`;

    function read() {
        if (!fs.existsSync(file)) return { version: VERSION, handoffs: [] };
        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (err) {
            throw new HandoffError(`the handoff file is unreadable: ${err.message}`, 'corrupt');
        }
        if (!parsed || !Array.isArray(parsed.handoffs)) {
            throw new HandoffError('the handoff file has no handoffs array', 'corrupt');
        }
        return { version: parsed.version || VERSION, handoffs: parsed.handoffs };
    }

    function write(state) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}`;
        const fd = fs.openSync(tmp, 'w');
        try {
            fs.writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
    }

    /** Serialise a read-modify-write across processes on this machine. */
    function withLock(fn) {
        const deadline = Date.now() + LOCK_TIMEOUT_MS;
        let fd = null;
        for (;;) {
            try {
                fd = fs.openSync(lockFile, 'wx');
                break;
            } catch (err) {
                if (err.code !== 'EEXIST') throw err;
                // A lock left behind by a killed process must not wedge the
                // queue forever: if it is old enough, it is stale.
                try {
                    const age = Date.now() - fs.statSync(lockFile).mtimeMs;
                    if (age > STALE_LOCK_MS) {
                        fs.unlinkSync(lockFile);
                        continue;
                    }
                } catch {
                    continue;              // it vanished; try again
                }
                if (Date.now() > deadline) {
                    throw new HandoffError('the handoff store is locked by another twin', 'locked');
                }
                // Busy-wait briefly. The critical section is a small file.
                const until = Date.now() + 25;
                while (Date.now() < until) { /* spin */ }
            }
        }
        try {
            return fn();
        } finally {
            try { fs.closeSync(fd); } catch { /* already closed */ }
            try { fs.unlinkSync(lockFile); } catch { /* already gone */ }
        }
    }

    /** Read, mutate, write — all under one lock. */
    function mutate(fn) {
        return withLock(() => {
            const state = read();
            const result = fn(state);
            write(state);
            return result;
        });
    }

    return { file, read, write, withLock, mutate };
}

// ---------------------------------------------------------------------------
// records
// ---------------------------------------------------------------------------

function normaliseList(value, limit) {
    if (value == null) return [];
    const list = Array.isArray(value) ? value : String(value).split(/;;|\n/);
    const out = list
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, limit);
    return out;
}

function makeId(state) {
    const max = state.handoffs.reduce((acc, h) => {
        const n = Number(String(h.id || '').replace(/^h-/, ''));
        return Number.isFinite(n) && n > acc ? n : acc;
    }, 0);
    return `h-${String(max + 1).padStart(4, '0')}-${crypto.randomBytes(3).toString('hex')}`;
}

function createHandoff(store, input = {}) {
    const goal = String(input.goal || '').trim();
    if (!goal) throw new HandoffError('a handoff needs a goal', 'invalid');
    return store.mutate((state) => {
        const now = nowIso();
        const record = {
            id: makeId(state),
            goal: goal.slice(0, MAX_GOAL),
            owner: String(input.owner || 'unassigned').trim(),
            acceptance: normaliseList(input.acceptance, 50),
            evidence: normaliseList(input.evidence, 50),
            status: STATUS.OPEN,
            lease: null,
            twin: input.twin || null,
            plan: Array.isArray(input.plan) ? input.plan.slice(0, MAX_ITEMS) : [],
            memory: input.memory && typeof input.memory === 'object' ? { ...input.memory } : {},
            journal: Array.isArray(input.journal) ? input.journal.slice(0, MAX_ITEMS) : [],
            evidenceFound: [],
            createdAt: now,
            updatedAt: now,
            completedAt: null,
        };
        state.handoffs.push(record);
        return record;
    });
}

function listHandoffs(store, filter = {}) {
    const state = store.read();
    return state.handoffs.filter((h) => {
        if (filter.status && h.status !== filter.status) return false;
        if (filter.owner && h.owner !== filter.owner) return false;
        return true;
    });
}

function getHandoff(store, id) {
    const state = store.read();
    return state.handoffs.find((h) => h.id === id) || null;
}

function claimHandoff(store, id, { holder, leaseSeconds, managed = false } = {}) {
    const who = String(holder || 'unknown').trim();
    const seconds = Number.isFinite(Number(leaseSeconds)) ? Number(leaseSeconds) : DEFAULT_LEASE_SECONDS;
    return store.mutate((state) => {
        const h = state.handoffs.find((x) => x.id === id);
        if (!h) throw new HandoffError(`no handoff with id ${id}`, 'not_found');
        const now = nowIso();
        if (h.status === STATUS.DONE) throw new HandoffError(`${id} is already done`, 'done');
        if (h.lease && h.lease.managed) {
            throw new HandoffError(`${id} is leased or awaiting recovery by ${h.lease.holder}`, 'leased');
        }
        if (h.lease && !isExpired(h.lease, now) && h.lease.holder !== who) {
            throw new HandoffError(`${id} is leased by ${h.lease.holder} until ${h.lease.expiresAt}`, 'leased');
        }
        if (h.status === STATUS.BLOCKED) throw new HandoffError(`${id} is blocked`, 'blocked');
        h.lease = { holder: who, acquiredAt: now, expiresAt: isoPlus(seconds),
            ...(managed ? { managed: true, token: crypto.randomUUID() } : {}) };
        h.status = STATUS.IN_PROGRESS;
        h.updatedAt = now;
        h.journal.push({ t: now, kind: 'claim', text: `claimed by ${who} for ${seconds}s` });
        return h;
    });
}

function assertLease(h, who, token) {
    if (h.lease?.managed) {
        if (h.status !== STATUS.IN_PROGRESS || !token || token !== h.lease.token || who !== h.lease.holder || isExpired(h.lease))
            throw new HandoffError('managed lease lost or expired', 'lost_lease');
    } else if (token) {
        throw new HandoffError('managed lease no longer exists', 'lost_lease');
    } else if (h.lease && who && h.lease.holder !== who) {
        throw new HandoffError(`${h.id} is leased by ${h.lease.holder}, not ${who}`, 'leased');
    }
}

function renewHandoff(store, id, { holder, token, leaseSeconds = DEFAULT_LEASE_SECONDS } = {}) {
    return store.mutate((state) => {
        const h = state.handoffs.find(x => x.id === id);
        if (!h || h.status !== STATUS.IN_PROGRESS || !h.lease?.managed)
            throw new HandoffError('managed lease no longer exists', 'lost_lease');
        assertLease(h, holder, token);
        h.lease.expiresAt = isoPlus(leaseSeconds);
        h.updatedAt = nowIso();
        return h;
    });
}

// A failed renew is not evidence that the child or an external operation stopped.
function quarantineHandoff(store, id, { holder, token, reason } = {}) {
    return store.mutate((state) => {
        const h = state.handoffs.find(x => x.id === id);
        if (!h || !token || h.lease?.token !== token || h.lease.holder !== holder)
            return null; // never mutate a replacement owner's work
        h.status = STATUS.BLOCKED;
        h.lease = null;
        h.blockedReason = String(reason || 'unknown outcome; review before retry').slice(0, MAX_GOAL);
        h.updatedAt = nowIso();
        h.journal.push({ t: nowIso(), kind: 'quarantine', text: h.blockedReason });
        return h;
    });
}

function releaseHandoff(store, id, { holder, token, reason } = {}) {
    const who = String(holder || '').trim();
    return store.mutate((state) => {
        const h = state.handoffs.find((x) => x.id === id);
        if (!h) throw new HandoffError(`no handoff with id ${id}`, 'not_found');
        assertLease(h, who, token);
        h.lease = null;
        h.status = STATUS.OPEN;
        h.updatedAt = nowIso();
        h.journal.push({ t: nowIso(), kind: 'release', text: `released by ${who}${reason ? `: ${reason}` : ''}` });
        return h;
    });
}

function completeHandoff(store, id, { holder, token, evidence, summary } = {}) {
    const who = String(holder || '').trim();
    return store.mutate((state) => {
        const h = state.handoffs.find((x) => x.id === id);
        if (!h) throw new HandoffError(`no handoff with id ${id}`, 'not_found');
        assertLease(h, who, token);
        const now = nowIso();
        h.status = STATUS.DONE;
        h.lease = null;
        h.evidenceFound = normaliseList(evidence, 50);
        h.summary = String(summary || '').slice(0, MAX_GOAL);
        h.completedAt = now;
        h.updatedAt = now;
        h.journal.push({ t: now, kind: 'complete', text: `completed by ${who}` });
        return h;
    });
}

function blockHandoff(store, id, { holder, token, reason } = {}) {
    const who = String(holder || '').trim();
    return store.mutate((state) => {
        const h = state.handoffs.find((x) => x.id === id);
        if (!h) throw new HandoffError(`no handoff with id ${id}`, 'not_found');
        assertLease(h, who, token);
        const now = nowIso();
        h.status = STATUS.BLOCKED;
        h.lease = null;
        h.blockedReason = String(reason || '').slice(0, MAX_GOAL);
        h.updatedAt = now;
        h.journal.push({ t: now, kind: 'blocked', text: `blocked by ${who}: ${h.blockedReason}` });
        return h;
    });
}

/** Legacy leases return to the queue; managed executions require reconciliation. */
function sweepExpired(store) {
    return store.mutate((state) => {
        const now = nowIso();
        let freed = 0;
        for (const h of state.handoffs) {
            if (h.status === STATUS.IN_PROGRESS && isExpired(h.lease, now)) {
                const who = h.lease ? h.lease.holder : 'unknown';
                const managed = Boolean(h.lease?.managed);
                h.lease = null;
                h.status = managed ? STATUS.BLOCKED : STATUS.OPEN;
                if (managed) h.blockedReason = 'worker lease expired; outcome unknown, review before retry';
                h.updatedAt = now;
                h.journal.push({ t: now, kind: 'lease-expired', text: `lease of ${who} expired; ${managed ? 'quarantined pending review' : 'back in the queue'}` });
                freed++;
            }
        }
        return freed;
    });
}

/** The next piece of work: open, and nobody holds the lease. */
function nextHandoff(store, { owner } = {}) {
    const now = nowIso();
    const open = listHandoffs(store, { status: STATUS.OPEN })
        .filter((h) => !h.lease || isExpired(h.lease, now));
    if (owner) {
        const mine = open.filter((h) => h.owner === owner);
        if (mine.length) return mine[0];
    }
    return open[0] || null;
}

// ---------------------------------------------------------------------------
// the portable bundle: the handoff state as another twin receives it
// ---------------------------------------------------------------------------

function exportBundle(store, id) {
    const h = getHandoff(store, id);
    if (!h) throw new HandoffError(`no handoff with id ${id}`, 'not_found');
    return {
        kind: 'twin-handoff',
        version: VERSION,
        exportedAt: nowIso(),
        handoff: h,
    };
}

function adoptBundle(store, bundle, { owner } = {}) {
    if (!bundle || bundle.kind !== 'twin-handoff' || !bundle.handoff) {
        throw new HandoffError('that is not a handoff bundle', 'invalid');
    }
    const h = bundle.handoff;
    return createHandoff(store, {
        goal: h.goal,
        owner: owner || h.owner,
        acceptance: h.acceptance,
        evidence: h.evidence,
        plan: h.plan,
        memory: h.memory,
        journal: h.journal,
        twin: h.twin,
    });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgv(argv) {
    const out = { _: [], flags: {} };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) out.flags[key] = true;
            else { out.flags[key] = next; i++; }
        } else {
            out._.push(a);
        }
    }
    return out;
}

function cli(argv) {
    const { _: positional, flags } = parseArgv(argv);
    const command = positional.shift() || 'list';
    const store = openStore({ path: flags.file });
    const holder = flags.holder || `${os.hostname()}`;

    const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

    try {
        switch (command) {
            case 'list': {
                const rows = listHandoffs(store, {
                    status: typeof flags.status === 'string' ? flags.status : undefined,
                    owner: typeof flags.owner === 'string' ? flags.owner : undefined,
                });
                print(rows.map((h) => ({
                    id: h.id, goal: h.goal.slice(0, 90), owner: h.owner, status: h.status,
                    lease: h.lease ? h.lease.holder : null, updatedAt: h.updatedAt,
                })));
                return 0;
            }
            case 'create': {
                print(createHandoff(store, {
                    goal: flags.goal,
                    owner: flags.owner,
                    acceptance: flags.acceptance,
                    evidence: flags.evidence,
                    plan: flags.plan ? String(flags.plan).split(';;') : [],
                    twin: flags.twin ? JSON.parse(String(flags.twin)) : null,
                }));
                return 0;
            }
            case 'show': print(getHandoff(store, positional[0])); return 0;
            case 'claim':
                print(claimHandoff(store, positional[0], { holder, leaseSeconds: Number(flags.lease) }));
                return 0;
            case 'release':
                print(releaseHandoff(store, positional[0], { holder, reason: flags.reason }));
                return 0;
            case 'complete':
                print(completeHandoff(store, positional[0], {
                    holder, evidence: flags.evidence, summary: flags.summary,
                }));
                return 0;
            case 'block':
                print(blockHandoff(store, positional[0], { holder, reason: flags.reason }));
                return 0;
            case 'next': {
                const h = nextHandoff(store, { owner: typeof flags.owner === 'string' ? flags.owner : undefined });
                print(h || { none: true });
                return h ? 0 : 1;
            }
            case 'sweep': print({ freed: sweepExpired(store) }); return 0;
            case 'export':
                print(exportBundle(store, positional[0]));
                return 0;
            case 'adopt': {
                const bundle = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
                print(adoptBundle(store, bundle, { owner: flags.owner }));
                return 0;
            }
            case 'help':
            case '--help':
            case '-h':
                process.stdout.write([
                    'twin-handoff — the queue the swarm works from',
                    '',
                    '  list                      every handoff (--status open --owner NAME)',
                    '  create --goal "..."       add work (--owner --acceptance --evidence --plan "a;;b")',
                    '  show <id>                 one handoff, in full',
                    '  claim <id>                take it, with a lease (--holder --lease SECONDS)',
                    '  release <id>              give it back (--holder --reason)',
                    '  complete <id>             finish it (--holder --evidence --summary)',
                    '  block <id>                say why it cannot be done (--holder --reason)',
                    '  next                      the next open handoff (--owner)',
                    '  sweep                     free the leases that expired',
                    '  export <file>             write a portable bundle',
                    '  adopt <file>              take in a bundle from another twin',
                    '',
                    '  --file <path>             the queue file (default data/twin/handoffs.json)',
                    '',
                ].join('\n'));
                return 0;
            default:
                process.stderr.write(`unknown command: ${command}\n`);
                process.stderr.write('try: node lib/twin-handoff.js help\n');
                return 2;
        }
    } catch (err) {
        process.stderr.write(`${err.message}\n`);
        return 1;
    }
}

module.exports = {
    STATUS, VERSION, DEFAULT_LEASE_SECONDS, HandoffError,
    openStore, createHandoff, listHandoffs, getHandoff,
    claimHandoff, renewHandoff, quarantineHandoff, releaseHandoff, completeHandoff, blockHandoff,
    sweepExpired, nextHandoff, exportBundle, adoptBundle,
    isExpired, nowIso, cli,
};

if (require.main === module) {
    process.exit(cli(process.argv.slice(2)));
}
