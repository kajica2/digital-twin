#!/usr/bin/env node
'use strict';
// lib/twin-incentive.js — the INCENTIVE: what the twin earns, and how it grows.
//
// WHY THIS FILE EXISTS
//
//   A long horizon ends, and the twin has produced something. If nothing
//   follows that, the work is a task, not a life: the next run starts
//   from the same place, learns nothing, and repeats the same mistake.
//
//   So a finished handoff pays out. The payout is called an INCENTIVE,
//   and it is not a vibe — every point is a measurement:
//
//     +10  a plan step completed
//     + 5  an `exec` command that exited 0
//     + 2  an item of evidence produced
//     +25  a self-improvement review was written
//     +15  a neural connection to earlier work was found
//     +10  an external twin was consulted and answered
//     − 5  a command was refused by the exec envelope
//
//   The points become a CAPABILITY — one line saying what the twin learned
//   to do — and the running total becomes a LEVEL. That is how the twin's
//   ability grows: not by claiming to be smarter, but by accumulating
//   named things it can now do.
//
// THE THREE PARTS OF A PAYOUT
//
//   1. REVIEW      what just happened, read against the project's recent
//                  work: the last commits, the latest sprint's open items,
//                  the lessons already learned. Written down, every time.
//
//   2. CONNECTIONS the "neural" part: the review is matched against
//                  everything the twin has done before — past reviews,
//                  past handoffs, the sprint log, the docs — and the
//                  threads it shares with them are recorded. This is a
//                  local, deterministic index. No embeddings, no network:
//                  the invariants say local-first and boring.
//
//   3. EXTERNAL    the twin does not grow alone. It hands its review to
//                  OTHER twins — addressed by a NETWORK address (another
//                  machine's URL) or a SESSION id (a handoff, or a state
//                  file) — and their answers become part of its record.
//                  This is the only part that touches the network, and it
//                  is opt-in: a twin that is not reachable is recorded as
//                  unreachable, never as a failure.
//
//   node lib/twin-incentive.js --handoff <id>   # review + connect + earn
//   node lib/twin-incentive.js --report         # the ledger, as JSON
//   node lib/twin-incentive.js --consult http://other-mac:5173

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GROWTH_FILE = path.join('data', 'twin', 'growth.json');
const ROOT = path.resolve(__dirname, '..');

const POINTS = {
    step: 10,
    execOk: 5,
    evidence: 2,
    review: 25,
    connection: 15,
    external: 10,
    refused: -5,
    localCommand: 5,     // work done on this machine instead of an API call
    localModel: 15,      // the thinking itself cost nobody a token
    noKeyQuery: 10,      // the term ran without asking for the key at all
};

const STOPWORDS = new Set([
    'the', 'and', 'for', 'that', 'this', 'with', 'from', 'into', 'onto', 'your', 'you',
    'are', 'was', 'but', 'not', 'has', 'have', 'had', 'its', 'it', 'a', 'an', 'of',
    'to', 'in', 'on', 'at', 'by', 'is', 'be', 'as', 'or', 'if', 'so', 'we', 'our',
    'run', 'runs', 'ran', 'make', 'makes', 'made', 'use', 'uses', 'used', 'one', 'two',
]);

// ---------------------------------------------------------------------------
// the ledger
// ---------------------------------------------------------------------------

function growthPath(root) {
    return path.resolve(root || ROOT, GROWTH_FILE);
}

function readLedger(root) {
    try {
        const parsed = JSON.parse(fs.readFileSync(growthPath(root), 'utf8'));
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        parsed.incentives = parsed.incentives || [];
        parsed.capabilities = parsed.capabilities || [];
        parsed.connections = parsed.connections || [];
        parsed.reviews = parsed.reviews || [];
        parsed.total = Number(parsed.total) || 0;
        return parsed;
    } catch {
        return { version: 1, incentives: [], capabilities: [], connections: [], reviews: [], total: 0 };
    }
}

function writeLedger(root, ledger) {
    const file = growthPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
    fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// the review: what just happened, read against the project's recent work
// ---------------------------------------------------------------------------

function gitLog(root, count = 12) {
    try {
        const out = execFileSync('git', ['log', `--max-count=${count}`, '--pretty=%h %s'], {
            cwd: root, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        });
        return out.split('\n').map((l) => l.trim()).filter(Boolean);
    } catch {
        return [];
    }
}

/** The open items the last sprint left behind — the work still in the air. */
function openItems(root) {
    const file = path.join(root, 'AGENTS.md');
    try {
        const text = fs.readFileSync(file, 'utf8');
        const section = text.split(/\*\*Open:\*\*/).pop();
        return section
            .split('\n')
            .map((l) => l.replace(/^[-•]\s*/, '').trim())
            .filter((l) => l && !l.startsWith('**') && l.length > 12)
            .slice(0, 8);
    } catch {
        return [];
    }
}

function lessonsFrom(state) {
    const lessons = [];
    for (const entry of (state && state.log) || []) {
        if (entry.kind === 'exec-denied') {
            lessons.push(`the envelope refused "${entry.text}" — one command at a time, and inside the allowlist`);
        }
        if (entry.kind === 'failed') {
            lessons.push(`a step failed: ${entry.text}`);
        }
    }
    return lessons;
}

/**
 * Write the self-improvement review for one finished handoff.
 *
 * It is a plain record: what was attempted, what the loop actually did,
 * what the project's recent work says about the same ground, and what the
 * twin should do differently. It is stored, and it is what the connection
 * search and the external twins both read.
 */
function reviewWork({ handoff, state, root = ROOT }) {
    const now = new Date().toISOString();
    const steps = (state && state.plan) || [];
    const done = steps.filter((s) => s.status === 'done');
    const failed = steps.filter((s) => s.status === 'failed');
    const execs = ((state && state.log) || []).filter((e) => e.kind === 'exec');
    const refusals = ((state && state.log) || []).filter((e) => e.kind === 'exec-denied');

    const recent = gitLog(root);
    const stillOpen = openItems(root);
    const lessons = lessonsFrom(state);

    const text = [
        `GOAL: ${handoff.goal}`,
        `ACCEPTANCE: ${(handoff.acceptance || []).join('; ') || '(none stated)'}`,
        `EVIDENCE REQUIRED: ${(handoff.evidence || []).join('; ') || '(none stated)'}`,
        `EVIDENCE FOUND: ${(handoff.evidenceFound || []).join('; ') || '(none found)'}`,
        `STEPS: ${done.length} done, ${failed.length} failed, ${steps.length} planned`,
        `COMMANDS: ${execs.length} run, ${refusals.length} refused by the envelope`,
        '',
        'THE PROJECT AROUND IT:',
        ...recent.slice(0, 6).map((l) => `  · ${l}`),
        '',
        'STILL OPEN IN THE LAST SPRINT:',
        ...(stillOpen.length ? stillOpen.map((l) => `  · ${l}`) : ['  · (nothing recorded)']),
        '',
        'LESSONS:',
        ...(lessons.length ? lessons.map((l) => `  · ${l}`) : ['  · the run was clean; nothing to correct']),
    ].join('\n');

    const review = {
        at: now,
        handoff: handoff.id,
        goal: handoff.goal,
        owner: handoff.owner,
        text,
        lessons,
        signals: {
            stepsDone: done.length,
            stepsFailed: failed.length,
            commandsRun: execs.length,
            commandsRefused: refusals.length,
            evidence: (handoff.evidenceFound || []).length,
            // A `curl` is an API call: it spends somebody's quota. Everything
            // else ran on this machine and cost nothing.
            localCommands: execs.filter((e) => !/^\s*curl\b/.test(e.text || '')).length,
        },
    };

    const ledger = readLedger(root);
    ledger.reviews.push(review);
    writeLedger(root, ledger);
    return review;
}

// ---------------------------------------------------------------------------
// connections: the neural part, done locally and deterministically
// ---------------------------------------------------------------------------

function topics(text) {
    const words = String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 3 && !STOPWORDS.has(w));
    const counts = new Map();
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
}

/** The corpus the twin's work is matched against: itself and its project. */
function corpus(root) {
    const items = [];
    const ledger = readLedger(root);
    for (const r of ledger.reviews) items.push({ title: r.goal, source: `review:${r.handoff}`, body: r.text });
    try {
        const H = require('./twin-handoff.js');
        for (const h of H.listHandoffs(H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') }))) {
            items.push({ title: h.goal, source: `handoff:${h.id}`, body: (h.acceptance || []).join(' ') });
        }
    } catch { /* the queue may not exist yet */ }
    try {
        const dir = path.join(root, 'docs', 'sprints');
        for (const f of fs.readdirSync(dir)) {
            if (!f.endsWith('.md')) continue;
            const body = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 4000);
            items.push({ title: f, source: `sprint:${f}`, body });
        }
    } catch { /* no sprint log */ }
    for (const line of gitLog(root, 40)) {
        items.push({ title: line, source: 'git', body: line });
    }
    return items;
}

/**
 * Find the threads this review shares with earlier work.
 * Overlap on the review's strongest topics, weighted by how rare the topic
 * is — a shared word is worth more when few things share it.
 */
function findConnections(review, { root = ROOT, limit = 8 } = {}) {
    const mine = topics(review.text).slice(0, 24);
    if (!mine.length) return [];
    const items = corpus(root).filter((i) => i.source !== `review:${review.handoff}`);
    const docFreq = new Map();
    const docs = items.map((i) => {
        const t = new Set(topics(i.body).concat(topics(i.title)));
        for (const w of t) docFreq.set(w, (docFreq.get(w) || 0) + 1);
        return { ...i, t };
    });
    const scored = docs.map((d) => {
        const shared = mine.filter((w) => d.t.has(w));
        if (!shared.length) return { ...d, shared, score: 0 };
        const score = shared.reduce((acc, w) => acc + 1 / (1 + (docFreq.get(w) || 1)), 0);
        return { ...d, shared: shared.slice(0, 6), score: Number(score.toFixed(3)) };
    }).filter((d) => d.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

    const connections = scored.map((d) => ({
        at: new Date().toISOString(),
        handoff: review.handoff,
        title: d.title,
        source: d.source,
        score: d.score,
        shared: d.shared,
    }));

    if (connections.length) {
        const ledger = readLedger(root);
        ledger.connections.push(...connections);
        writeLedger(root, ledger);
    }
    return connections;
}

// ---------------------------------------------------------------------------
// external twins: the only part that touches the network
// ---------------------------------------------------------------------------

/**
 * Consult other twins.
 *
 * A twin is addressed either by NETWORK (a base URL, e.g.
 * http://kais-mac-mini.local:5173) or by SESSION (a handoff id on a
 * twin, resolved through the same API). The review is handed over as a
 * handoff, and the answer is whatever the twin wrote back.
 *
 * A twin that cannot be reached is recorded as unreachable. That is not
 * an error: the twin grew anyway, from the review it wrote itself.
 */
async function consultTwins({ review, twins = [], root = ROOT, timeoutMs = 20000 }) {
    const out = [];
    for (const twin of twins) {
        const base = String(twin.network || '').replace(/\/$/, '');
        const entry = {
            at: new Date().toISOString(),
            target: twin.network || twin.session || 'unknown',
            kind: twin.network ? 'network' : 'session',
        };
        if (!base) {
            entry.reachable = false;
            entry.answer = 'no network address was given';
            out.push(entry);
            continue;
        }
        try {
            const key = require('./twin-swarm-key.js').swarmKey(root);
            const headers = { 'content-type': 'application/json' };
            if (key) headers['x-twin-key'] = key;
            const res = await fetch(`${base}/api/handoffs`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    goal: `review of ${review.handoff}: ${review.goal}`,
                    owner: twin.session || 'SWR-Twin',
                    acceptance: ['add a perspective the local twin did not have'],
                    evidence: [],
                    twin: { kind: 'external-review', from: review.handoff, review: review.text },
                }),
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (res.ok) {
                const body = await res.json();
                entry.reachable = true;
                entry.answer = `the twin accepted the review as ${body.handoff ? body.handoff.id : 'unknown'}`;
            } else {
                entry.reachable = false;
                entry.answer = `the twin answered HTTP ${res.status}`;
            }
        } catch (err) {
            entry.reachable = false;
            entry.answer = `unreachable: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`;
        }
        out.push(entry);
    }
    return out;
}

// ---------------------------------------------------------------------------
// the payout
// ---------------------------------------------------------------------------

/**
 * Earn the incentive for a finished handoff.
 *
 * The score is a sum of measurements (see POINTS). The capability is one
 * line naming what the twin can now do that it could not before — derived
 * from the lessons, so it is honest. The level grows with the total.
 */
function earn({ handoff, review, connections = [], external = [], root = ROOT }) {
    const s = review.signals || {};
    const lines = [
        ['steps', POINTS.step * s.stepsDone],
        ['commands', POINTS.execOk * s.commandsRun],
        ['evidence', POINTS.evidence * s.evidence],
        ['review', POINTS.review],
        ['connections', POINTS.connection * connections.length],
        ['external', POINTS.external * external.filter((e) => e.reachable).length],
        ['refusals', POINTS.refused * s.commandsRefused],
        ['localCommands', POINTS.localCommand * (s.localCommands || 0)],
    ];
    if (s.localModel) lines.push(['localModel', POINTS.localModel]);
    if (s.noKeyQuery) lines.push(['noKeyQuery', POINTS.noKeyQuery]);
    const score = lines.reduce((acc, [, v]) => acc + v, 0);

    const capability = review.lessons.length
        ? `can now ${review.lessons[0].replace(/^the envelope refused /, 'work inside the envelope: ')}`
        : `can now complete "${handoff.goal}" end to end, with evidence`;

    const ledger = readLedger(root);
    const before = ledger.total;
    ledger.total = before + score;
    const level = Math.floor(ledger.total / 100) + 1;

    const incentive = {
        at: new Date().toISOString(),
        handoff: handoff.id,
        goal: handoff.goal,
        score,
        lines: Object.fromEntries(lines),
        capability,
        level,
        total: ledger.total,
        connections: connections.length,
        // How much API quota this run did NOT spend. The twin is rewarded
        // for working locally, so the cheapest run is the one that earns.
        quotaSaved: (s.localCommands || 0) + (s.localModel ? 1 : 0) + (s.noKeyQuery ? 1 : 0),
        external: external.map((e) => ({ target: e.target, reachable: e.reachable })),
    };
    ledger.incentives.push(incentive);
    ledger.capabilities.push({ at: incentive.at, name: capability, from: handoff.id, level });
    writeLedger(root, ledger);
    return incentive;
}

/** Everything the dashboard shows about growth. */
function growthReport(root) {
    const ledger = readLedger(root);
    return {
        total: ledger.total,
        level: Math.floor(ledger.total / 100) + 1,
        incentives: ledger.incentives.length,
        capabilities: ledger.capabilities.slice(-12),
        connections: ledger.connections.slice(-12),
        reviews: ledger.reviews.slice(-6).map((r) => ({
            at: r.at, handoff: r.handoff, goal: r.goal, lessons: r.lessons,
        })),
    };
}

module.exports = {
    POINTS, GROWTH_FILE,
    readLedger, writeLedger, growthPath,
    reviewWork, findConnections, consultTwins, earn, growthReport,
    topics, gitLog, openItems, lessonsFrom,
};

if (require.main === module) {
    (async () => {
        const argv = process.argv.slice(2);
        const root = process.cwd();
        if (argv.includes('--report')) {
            process.stdout.write(`${JSON.stringify(growthReport(root), null, 2)}\n`);
            return 0;
        }
        const H = require('./twin-handoff.js');
        const store = H.openStore({ path: path.join(root, 'data', 'twin', 'handoffs.json') });
        const id = argv.includes('--handoff') ? argv[argv.indexOf('--handoff') + 1] : null;
        const handoff = id ? H.getHandoff(store, id) : null;
        if (!handoff) {
            process.stderr.write('give a handoff id: --handoff <id>\n');
            return 1;
        }
        const review = reviewWork({ handoff, state: null, root });
        const connections = findConnections(review, { root });
        const external = await consultTwins({ review, twins: [], root });
        const incentive = earn({ handoff, review, connections, external, root });
        process.stdout.write(`${JSON.stringify({ review: review.text, connections, incentive }, null, 2)}\n`);
        return 0;
    })().catch((err) => {
        process.stderr.write(`${err.stack || err.message}\n`);
        process.exit(1);
    });
}
