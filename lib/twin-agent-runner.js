#!/usr/bin/env node
'use strict';
// lib/twin-agent-runner.js — the LIVING AGENT.
//
// One worker in the twin's swarm. It does four things, forever:
//
//   1. look for work: the next OPEN handoff in the shared queue
//   2. claim it: take the lease, so no other twin works the same task
//   3. work it: run the persistent agent loop on that handoff's goal,
//      with the model driver as the loop's `--cmd`
//   4. record it: complete the handoff with what was produced, or block
//      it with why
//
// THE PERSISTENCE IS THE POINT
//
//   The loop's brain is ONE file per handoff
//   (`.agent/state-<handoff-id>.json`). So when the model pool runs dry
//   and the agent goes to sleep, or the Mac reboots, or the worker is
//   killed mid-step — the next run picks up the SAME state file and
//   resumes mid-step, with the plan and memory intact. Nothing is
//   re-derived and nothing is lost.
//
//   A handoff that is claimed but not finished stays claimed until its
//   lease expires, and then returns to the queue by itself. A dead
//   worker cannot strand the work.
//
// THE POOL RULE
//
//   When the model's quota is spent, the worker does NOT switch to another
//   vendor and does NOT spin. It sleeps, keeps its lease warm by
//   re-claiming, and tries again later. The owner's quota is the owner's
//   decision.
//
//   node lib/twin-agent-runner.js            # live: work the queue
//   node lib/twin-agent-runner.js --once     # one pass, then exit
//   node lib/twin-agent-runner.js --goal "..."   # create a handoff, then work it
//   node lib/twin-agent-runner.js --poll 30  # seconds between looks (default 20)

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const H = require('./twin-handoff.js');
const I = require('./twin-incentive.js');
const GH = require('./twin-github.js');
const P = require('./twin-provider.js');
const RESOURCES = require('./twin-resources.js');

const ROOT = path.resolve(__dirname, '..');
const LOOP = path.join(ROOT, 'agents', 'persistent-agent-loop.py');
const DRIVER = path.join(ROOT, 'lib', 'twin-agent-model.js');
// Where the heartbeat goes. Overridable so a test can point it at a
// scratch directory instead of writing into the repo — the same kind of
// seam as TWIN_PYTHON below.
const WORKER_DIR = process.env.TWIN_WORKER_DIR || path.join(ROOT, 'data', 'twin', 'workers');
// The pause flag, written by the dashboard. Overridable for the same
// reason as the worker directory: a test must not pause the real swarm.
const PAUSED_FILE = process.env.TWIN_PAUSED_FILE
    || path.join(ROOT, 'data', 'twin', 'swarm-paused.json');

/** Where the pause flag lives. */
function pausedFile() {
    return PAUSED_FILE;
}
const PYTHON = process.env.TWIN_PYTHON || '/usr/bin/python3';
const TWINS_FILE = path.join(ROOT, 'config', 'twin-twins.json');
const GITHUB_FETCH_MS = 30 * 60 * 1000;   // look for new scripts twice an hour

const DEFAULT_POLL = 20;
const DORMANT_SLEEP = 300;        // seconds between tries when the pool is spent
const POOL_EXHAUSTED = 'POOL_EXHAUSTED';

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    if (i < 0 || i + 1 >= process.argv.length) return fallback;
    return process.argv[i + 1];
}

const ONCE = process.argv.includes('--once');
const POLL = Number(arg('poll', DEFAULT_POLL)) || DEFAULT_POLL;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function workerId() {
    return `${os.hostname()}:${process.pid}`;
}

/** The heartbeat the dashboard reads to show this worker. */
function heartbeat(status, extra = {}) {
    const id = workerId();
    fs.mkdirSync(WORKER_DIR, { recursive: true });
    const file = path.join(WORKER_DIR, `${id.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`);
    const payload = {
        id,
        label: `${os.hostname()}`,
        pid: process.pid,
        status,
        since: new Date().toISOString(),
        ...extra,
    };
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
}

/** The Twin OS panel's counters, refreshed from the machine. */
function refreshTwinState() {
    try {
        spawnSync(PYTHON, [path.join(ROOT, 'tools', 'twin-state.py')], {
            cwd: ROOT, timeout: 30000, stdio: 'ignore',
        });
    } catch {
        /* the panel keeps the last numbers; that is what "unknown" looks like */
    }
}

/** The pause flag the dashboard sets. A paused swarm takes no new work. */
function isPaused() {
    try {
        const flag = JSON.parse(fs.readFileSync(pausedFile(), 'utf8'));
        return Boolean(flag.paused);
    } catch {
        return false;
    }
}

/**
 * Run the persistent loop on one handoff.
 *
 * The loop is the state machine; the driver is the model. The loop's own
 * state file is named after the handoff, so the resume path is exact.
 */
function workHandoff(handoff) {
    const statePath = path.join(ROOT, '.agent', `state-${handoff.id}.json`);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });

    const plan = Array.isArray(handoff.plan) && handoff.plan.length
        ? handoff.plan.map((s) => (typeof s === 'string' ? s : s.text)).filter(Boolean).join(';;')
        : '';

    const args = [
        LOOP, 'run',
        '--goal', handoff.goal,
        '--state', statePath,
        '--cmd', `node ${DRIVER}`,
        '--max-failures', '1',
        '--max-iterations', '40',
    ];
    if (plan) args.push('--plan', plan);

    const result = spawnSync(PYTHON, args, {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30 * 60 * 1000,
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdout = result.stdout || '';
    const stderr = result.stderr || '';
    return {
        code: result.status,
        stdout,
        stderr,
        exhausted: stderr.includes(POOL_EXHAUSTED) || stdout.includes(POOL_EXHAUSTED),
        statePath,
    };
}

/** What the loop learned — the plan, the memory, the journal. */
function readLoopState(statePath) {
    try {
        return JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
        return null;
    }
}

function evidenceFrom(state, handoff) {
    const out = [];
    if (state) {
        for (const key of Object.keys(state.memory || {})) {
            out.push(`memory:${key}`);
        }
        if (state.status) out.push(`loop status:${state.status}`);
        if (state.iteration != null) out.push(`iterations:${state.iteration}`);
    }
    for (const e of handoff.evidence || []) out.push(e);
    return out;
}

/**
 * The payout for a finished long horizon.
 *
 * The twin reviews its own work against the project's recent work, finds
 * the threads it shares with everything it has done before, asks the other
 * twins what they would have done differently, and then earns an incentive
 * whose points are all measurements. The ability it grows is the named
 * capability the ledger records.
 */
async function payout(handoff, state) {
    const review = I.reviewWork({ handoff, state, root: ROOT });

    // What did this term cost? A local model costs nobody a token, and a
    // term that ran on what the twin already knew did not query the key
    // at all — the key is checked once a day, not once a turn.
    const chosen = P.chooseModel(ROOT);
    review.signals.localModel = chosen ? P.isLocal(chosen.entry) : false;
    const cache = chosen ? P.cachedState(ROOT, chosen.entry.id) : null;
    review.signals.noKeyQuery = !cache || !cache.checkedAt
        || (Date.now() - Date.parse(cache.checkedAt)) > P.REMOTE_PROBE_TTL_MS;

    const connections = I.findConnections(review, { root: ROOT });
    const external = await I.consultTwins({ review, twins: externalTwins(), root: ROOT });
    const incentive = I.earn({ handoff, review, connections, external, root: ROOT });
    return { review, connections, external, incentive };
}

/** The other twins, from config/twin-twins.json or $TWIN_EXTERNAL_TWINS. */
function externalTwins() {
    if (process.env.TWIN_EXTERNAL_TWINS) {
        try {
            const parsed = JSON.parse(process.env.TWIN_EXTERNAL_TWINS);
            return Array.isArray(parsed) ? parsed : (parsed.twins || []);
        } catch { /* fall through to the file */ }
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(TWINS_FILE, 'utf8'));
        return Array.isArray(parsed) ? parsed : (parsed.twins || []);
    } catch {
        return [];
    }
}

/**
 * The scripts GitHub has for the NEXT term.
 *
 * The check is by content hash, so only what changed is downloaded, and
 * it runs twice an hour rather than on every turn: the twin is working on
 * a goal, not polling GitHub.
 */
function refreshScripts() {
    const manifest = GH.readManifest(ROOT);
    const checkedAt = manifest.checkedAt ? Date.parse(manifest.checkedAt) : 0;
    if (checkedAt && Date.now() - checkedAt < GITHUB_FETCH_MS) {
        return { ok: true, updated: [], unchanged: [], cached: true };
    }
    const result = GH.fetchScripts({ root: ROOT });
    if (result.ok && result.updated.length) {
        process.stdout.write(`[agent] ${result.updated.length} updated script(s) from GitHub\n`);
    }
    return result;
}

/** One pass over the queue. Returns what it did, for the runner's log. */
async function onePass(store, {
    fetchScripts = true,
    run = workHandoff,
    canAfford = () => RESOURCES.canStartWork(ROOT),
} = {}) {
    H.sweepExpired(store);
    if (fetchScripts) refreshScripts();

    let handoff = H.nextHandoff(store);
    if (!handoff) return { action: 'idle' };

    // A paused swarm takes no NEW work.
    //
    // The pause flag is written by the dashboard's pause button, and it
    // was read by nothing: `isPaused()` was defined and never called, so
    // the button moved a file and the agent kept claiming handoffs
    // exactly as before. A control that does nothing is worse than no
    // control — it says "I have paused this" and means it.
    //
    // Work already claimed is NOT abandoned here: a paused swarm stops
    // taking new handoffs, and the lease on the one it holds will
    // expire and return it to the queue if the pass ends.
    if (isPaused()) return { action: 'paused' };

    // THE GOVERNOR — the machine has to be able to afford the work.
    //
    // A swarm on a laptop will happily take on enough work to make the
    // pointer stop moving, and there is no stack trace for that: the
    // machine is not broken, it is just busy. So before taking a
    // handoff the agent asks whether the machine has room, and when the
    // answer is no the work stays in the queue.
    //
    // The refusal is written onto the handoff's journal, so the record
    // shows the work was held back ON PURPOSE — not lost, not stuck,
    // not silently dropped.
    const room = canAfford();
    if (!room.ok) {
        const reason = `the machine is over its budget: ${room.reasons.join('; ')}`;
        store.mutate((state) => {
            const h = state.handoffs.find((x) => x.id === handoff.id);
            if (h) {
                h.journal.push({
                    t: new Date().toISOString(),
                    kind: 'refused',
                    text: reason,
                });
            }
        });
        return { action: 'refused', handoff, reason, room };
    }

    const holder = workerId();
    let claimed;
    try {
        claimed = H.claimHandoff(store, handoff.id, { holder, leaseSeconds: 900 });
    } catch (err) {
        // Someone else took it between the look and the claim. That is the
        // lease doing its job, not a failure.
        return { action: 'raced', detail: err.message };
    }

    // The scripts GitHub sent are for THIS term. The loop's memory is
    // part of its context block, so naming them there is how the agent
    // learns that it may run them.
    const scripts = GH.availableScripts(ROOT);
    if (scripts.length) {
        store.mutate((state) => {
            const h = state.handoffs.find((x) => x.id === claimed.id);
            if (h) {
                h.memory = { ...h.memory, 'scripts-from-github': scripts.join(' ') };
                h.journal.push({
                    t: new Date().toISOString(), kind: 'scripts',
                    text: `${scripts.length} script(s) available from GitHub`,
                });
            }
        });
    }

    heartbeat('working', { task: claimed.id, taskGoal: claimed.goal });
    const result = run(claimed);
    const state = readLoopState(result.statePath);

    if (result.exhausted) {
        // The pool is spent. Keep the lease (the work is still ours), sleep,
        // and try again — the loop resumes from the same state file.
        heartbeat('dormant', { task: claimed.id, taskGoal: claimed.goal, reason: 'the model pool is exhausted' });
        return { action: 'dormant', handoff: claimed, result };
    }

    if (result.code === 0 && state && state.status === 'done') {
        // The long horizon ends, so the twin pays itself out: it reviews
        // its own work, finds the threads it shares with everything it has
        // done before, asks the other twins, and earns an incentive whose
        // points are all measurements.
        const paid = await payout(claimed, state);
        process.stdout.write(
            `[agent] earned ${paid.incentive.score} for ${claimed.id} `
            + `(level ${paid.incentive.level}, ${paid.connections.length} connection(s), `
            + `${paid.incentive.quotaSaved} unit(s) of quota not spent)\n`,
        );
        // And it hands the work to GitHub: an issue carrying the goal, the
        // acceptance, the evidence and what it learned.
        const published = GH.publishHandoff(claimed, { review: paid.review });
        if (published.ok) {
            process.stdout.write(`[agent] handed ${claimed.id} to GitHub: ${published.url}\n`);
        }
        const done = H.completeHandoff(store, claimed.id, {
            holder,
            evidence: evidenceFrom(state, claimed),
            summary: (state.log || []).filter((e) => e.kind === 'done').map((e) => e.text).join(' ').slice(0, 500),
        });
        heartbeat('idle', { task: done.id, taskGoal: done.goal });
        return { action: 'completed', handoff: done };
    }

    if (state && state.status === 'blocked') {
        const blocked = H.blockHandoff(store, claimed.id, {
            holder,
            reason: (state.last_error || (state.log || []).slice(-1)[0]?.text || 'the agent is blocked').slice(0, 400),
        });
        heartbeat('blocked', { task: blocked.id, taskGoal: blocked.goal });
        return { action: 'blocked', handoff: blocked };
    }

    // Ran out of iterations, or the loop crashed. The work stays open: the
    // lease will expire and it returns to the queue with its state intact.
    H.releaseHandoff(store, claimed.id, { holder, reason: 'the run ended without finishing' });
    heartbeat('idle', { task: claimed.id, taskGoal: claimed.goal });
    return { action: 'incomplete', handoff: claimed, detail: result.stderr.slice(0, 300) };
}

/**
 * Remove the heartbeats of workers that are gone.
 *
 * A heartbeat file is written per worker, and a worker that dies leaves
 * its file behind. The dashboard calls those STALE, which is honest —
 * but a worker that died last week still takes a line on a phone
 * screen, and a dashboard whose job is to say "this machine is still
 * there" should not be cluttered with machines that are not.
 *
 * The agent owns this directory, so clearing it is the agent's job, not
 * the dashboard's: a GET request that deleted files would be a write
 * dressed as a read.
 *
 * A pid that is alive but not ours (EPERM) is left alone — that is
 * another user's process, and it might be a worker we cannot see.
 */
function sweepDeadHeartbeats() {
    let files = [];
    try {
        files = fs.readdirSync(WORKER_DIR).filter((f) => f.endsWith('.json'));
    } catch {
        return 0;
    }
    let removed = 0;
    for (const f of files) {
        const file = path.join(WORKER_DIR, f);
        let beat = null;
        try {
            beat = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            // A half-written heartbeat is not a worker: it cannot be read,
            // so it cannot be alive. It is debris from a write that was
            // cut short, and it is not going to become one.
            try { fs.rmSync(file, { force: true }); removed += 1; } catch { /* gone already */ }
            continue;
        }
        try {
            const pid = Number(beat.pid);
            if (!pid || pid === process.pid) continue;
            try {
                process.kill(pid, 0);          // the process is alive
                continue;
            } catch (err) {
                if (err && err.code === 'EPERM') continue;   // alive, but not ours
            }
            fs.rmSync(file, { force: true });
            removed += 1;
        } catch {
            /* the file vanished under us, or we cannot remove it */
        }
    }
    return removed;
}

/**
 * One pass, and the heartbeat that says the worker is alive.
 *
 * The heartbeat used to be written only when there was WORK to do — so a
 * worker sitting on an empty queue wrote one heartbeat at start-up and
 * then went quiet. Five minutes later the dashboard called it STALE, and
 * the one question the dashboard exists to answer ("is this machine still
 * there?") came back wrong for the most common case there is: a worker
 * with nothing to do.
 *
 * The heartbeat is the liveness signal, so it is written on every pass,
 * busy or not. `refreshState` is switchable so a test can run a pass
 * without spawning the python that reads the machine.
 */
async function tick(store, {
    refreshState = true,
    fetchScripts = true,
    run = workHandoff,
    canAfford = () => RESOURCES.canStartWork(ROOT),
} = {}) {
    let outcome;
    try {
        outcome = await onePass(store, { fetchScripts, run, canAfford });
    } catch (err) {
        outcome = { action: 'error', detail: err.message };
    }
    if (refreshState) refreshTwinState();

    if (outcome.action === 'idle' || outcome.action === 'raced') {
        heartbeat('idle', {});
    } else if (outcome.action === 'paused') {
        heartbeat('paused', {});
    } else if (outcome.action === 'refused') {
        heartbeat('refused', { reason: outcome.reason });
    } else if (outcome.action === 'error') {
        // Alive, but the last pass failed. Both facts are true, so the
        // heartbeat says both.
        heartbeat('error', { detail: outcome.detail });
    }
    return outcome;
}

async function main() {
    const store = H.openStore({ path: path.join(ROOT, 'data', 'twin', 'handoffs.json') });

    const goal = arg('goal', null);
    if (goal) {
        const created = H.createHandoff(store, {
            goal,
            owner: arg('owner', 'SWR-Twin'),
            acceptance: arg('acceptance', ''),
            evidence: arg('evidence', ''),
            twin: { host: os.hostname(), label: workerId() },
        });
        process.stdout.write(`[agent] created handoff ${created.id}\n`);
    }

    heartbeat('idle', {});
    const swept = sweepDeadHeartbeats();
    if (swept) {
        process.stdout.write(`[agent] cleared ${swept} heartbeat(s) of workers that are gone\n`);
    }
    process.stdout.write(`[agent] worker ${workerId()} up — polling every ${POLL}s\n`);

    // The last refusal, so the log says it ONCE and not every twenty
    // seconds for as long as the machine stays busy.
    let lastRefusal = null;

    for (;;) {
        const outcome = await tick(store);

        if (outcome.action === 'completed') {
            lastRefusal = null;
            process.stdout.write(`[agent] completed ${outcome.handoff.id}: ${outcome.handoff.goal}\n`);
        } else if (outcome.action === 'blocked') {
            lastRefusal = null;
            process.stdout.write(`[agent] blocked ${outcome.handoff.id}: ${outcome.handoff.blockedReason}\n`);
        } else if (outcome.action === 'refused') {
            if (lastRefusal !== outcome.reason) {
                lastRefusal = outcome.reason;
                process.stdout.write(`[agent] holding off — ${outcome.reason}\n`);
            }
        } else if (outcome.action === 'dormant') {
            process.stdout.write('[agent] the model pool is exhausted — sleeping\n');
            if (ONCE) return 0;
            await sleep(DORMANT_SLEEP * 1000);
            continue;
        } else if (outcome.action === 'error') {
            process.stdout.write(`[agent] pass failed: ${outcome.detail}\n`);
        }

        if (ONCE) return 0;
        await sleep(POLL * 1000);
    }
}

if (require.main === module) {
    main().then((code) => process.exit(code)).catch((err) => {
        process.stderr.write(`[agent] ${err.stack || err.message}\n`);
        process.exit(1);
    });
}

module.exports = {
    onePass, tick, workHandoff, workerId, heartbeat, evidenceFrom,
    pausedFile, isPaused, sweepDeadHeartbeats,
};
