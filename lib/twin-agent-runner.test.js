#!/usr/bin/env node
// lib/twin-agent-runner.test.js — the runner's liveness contract.
//
// THE BUG THIS FILE EXISTS FOR
// ----------------------------
//
// The heartbeat is how the dashboard knows a machine is still there. The
// dashboard asks "is this worker alive?", and the answer comes from one
// file on disk that the worker rewrites as long as it is running.
//
// The runner wrote that file only when it had WORK to do. A worker
// sitting on an empty queue — which is the normal state of a healthy
// swarm between bursts — wrote one heartbeat at start-up and then went
// quiet forever. Five minutes later the dashboard called it STALE, and
// the one question the dashboard exists to answer came back WRONG for
// the most common case there is.
//
// The fix is one line in the pass: every pass writes the heartbeat, busy
// or not. The test that matters is therefore not "does it heartbeat when
// it works" but "does it heartbeat when it has NOTHING to do".

'use strict';

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The heartbeat directory is read at module load, so the override has to
// be in place BEFORE the runner is required.
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-runner-'));
const WORKER_DIR = path.join(SCRATCH, 'workers');
const STORE_DIR = path.join(SCRATCH, 'store');
fs.mkdirSync(WORKER_DIR, { recursive: true });
fs.mkdirSync(STORE_DIR, { recursive: true });
process.env.TWIN_WORKER_DIR = WORKER_DIR;
process.env.TWIN_PAUSED_FILE = path.join(SCRATCH, 'swarm-paused.json');

const H = require('./twin-handoff.js');
const RUNNER = require('./twin-agent-runner.js');

// The dashboard the long horizon loop writes to. It is a TRACKED file
// — the loop auto-discovers it and rewrites it in place, so the swap
// from placeholder to live state is seamless.
//
// Which means: a test that runs the real loop rewrites a tracked file
// in the repository, and the repository's committed dashboard ends up
// holding a test's goal string. That happened, and the test that did
// it was not the test that looked responsible.
//
// So the file is measured before and after, and a change is a FAILURE.
// Every check in this file runs against a stubbed loop; this is the
// check that says so, rather than assuming it.
const DASHBOARD = path.join(__dirname, '..', 'pages', 'agent-dashboard.html');
function dashboardFingerprint() {
    try {
        return crypto.createHash('sha256').update(fs.readFileSync(DASHBOARD)).digest('hex');
    } catch {
        return 'absent';
    }
}
const dashboardBefore = dashboardFingerprint();

let passed = 0;
const failures = [];

function check(name, fn) {
    try {
        const result = fn();
        if (result && typeof result.then === 'function') {
            throw new Error('this check must be synchronous');
        }
        passed += 1;
        process.stdout.write(`  ✓ ${name}\n`);
    } catch (err) {
        failures.push({ name, err });
        process.stdout.write(`  ✗ ${name}\n      ${err && err.message}\n`);
    }
}

async function checkAsync(name, fn) {
    try {
        await fn();
        passed += 1;
        process.stdout.write(`  ✓ ${name}\n`);
    } catch (err) {
        failures.push({ name, err });
        process.stdout.write(`  ✗ ${name}\n      ${err && err.message}\n`);
    }
}

/**
 * A store with nothing in it — the state a healthy idle worker is in.
 *
 * Each call gets its OWN file. A shared file would let one test's
 * handoff show up in the next test's queue, and the next test would
 * then be asserting about the previous test's leftovers.
 */
let storeSeq = 0;
function emptyStore() {
    storeSeq += 1;
    return H.openStore({ path: path.join(STORE_DIR, `handoffs-${storeSeq}.json`) });
}

/** The heartbeat file the runner just wrote, or null. */
function readHeartbeat() {
    const files = fs.readdirSync(WORKER_DIR).filter((f) => f.endsWith('.json'));
    if (!files.length) return null;
    return JSON.parse(fs.readFileSync(path.join(WORKER_DIR, files[0]), 'utf8'));
}

/**
 * Wipe the heartbeat directory.
 *
 * Without this, a check like "an idle pass writes a heartbeat" can pass
 * on a file left behind by an EARLIER check — which is a test that
 * proves nothing. Each liveness check starts from an empty directory,
 * so "a heartbeat exists" means "this pass wrote one".
 */
function clearHeartbeats() {
    for (const f of fs.readdirSync(WORKER_DIR)) {
        fs.rmSync(path.join(WORKER_DIR, f), { force: true });
    }
}

/**
 * A stand-in for the work itself.
 *
 * Running a handoff for real spawns the long horizon loop, which makes
 * model calls and can take half an hour. A unit test must never reach
 * it, so every pass in this file runs against this stub. The stub
 * records that it was called, which is how the pause tests prove that a
 * paused swarm did no work at all.
 */
/**
 * A stand-in for the governor.
 *
 * The real one asks the machine whether it can afford more work, which
 * depends on the load at that moment. A unit test must not depend on
 * how busy the machine is when it runs, so the governor is stubbed:
 * always room, unless a test says otherwise.
 */
function stubRoom(answer = { ok: true, level: 'ok', reasons: [] }) {
    return () => answer;
}

function stubRun(calls) {
    return () => {
        calls.push(true);
        return {
            code: 1,
            stdout: '',
            stderr: 'stubbed',
            exhausted: false,
            statePath: path.join(SCRATCH, 'no-such-state.json'),
        };
    };
}

async function main() {
    console.log('\n[twin-agent-runner.test]');

    // ------------------------------------------------------------------
    // 1. the worker identity
    // ------------------------------------------------------------------
    check('the worker id is host:pid', () => {
        const id = RUNNER.workerId();
        assert.match(id, /^[a-zA-Z0-9.-]+:\d+$/, id);
    });

    check('the heartbeat says who, what and when', () => {
        const payload = RUNNER.heartbeat('idle', { task: 'h-0001' });
        assert.strictEqual(payload.status, 'idle');
        assert.strictEqual(payload.task, 'h-0001');
        assert.strictEqual(payload.pid, process.pid);
        assert.ok(payload.since, 'the heartbeat has no timestamp');
    });

    check('the heartbeat lands on disk, named after the worker', () => {
        const files = fs.readdirSync(WORKER_DIR).filter((f) => f.endsWith('.json'));
        assert.strictEqual(files.length, 1, `expected one heartbeat, saw ${files.length}`);
        const expected = RUNNER.workerId().replace(/[^a-zA-Z0-9._-]/g, '_');
        assert.strictEqual(files[0], `${expected}.json`);
    });

    // ------------------------------------------------------------------
    // 2. THE REGRESSION: an idle worker still says it is alive
    // ------------------------------------------------------------------
    await checkAsync('a pass with an empty queue writes a heartbeat', async () => {
        clearHeartbeats();
        const store = emptyStore();
        const outcome = await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom(),
        });
        assert.strictEqual(outcome.action, 'idle', `outcome was ${outcome.action}`);
        const beat = readHeartbeat();
        assert.ok(beat, 'no heartbeat was written on an idle pass');
        assert.strictEqual(beat.status, 'idle');
    });

    await checkAsync('the idle heartbeat is fresh, not left over', async () => {
        clearHeartbeats();
        const store = emptyStore();
        await RUNNER.tick(store, { refreshState: false, fetchScripts: false, run: stubRun([]), canAfford: stubRoom() });
        const beat = readHeartbeat();
        assert.ok(beat, 'no heartbeat at all');
        const age = Date.now() - Date.parse(beat.since);
        assert.ok(age < 5000, `the heartbeat is ${age}ms old — it was not refreshed`);
    });

    await checkAsync('a second pass refreshes the heartbeat again', async () => {
        const store = emptyStore();
        await RUNNER.tick(store, { refreshState: false, fetchScripts: false, run: stubRun([]), canAfford: stubRoom() });
        const first = readHeartbeat().since;
        await new Promise((r) => setTimeout(r, 25));
        await RUNNER.tick(store, { refreshState: false, fetchScripts: false, run: stubRun([]), canAfford: stubRoom() });
        const second = readHeartbeat().since;
        assert.notStrictEqual(second, first, 'the heartbeat was not refreshed');
    });

    // ------------------------------------------------------------------
    // 3. a failing pass is still a living worker
    // ------------------------------------------------------------------
    await checkAsync('a pass that throws still writes a heartbeat', async () => {
        clearHeartbeats();
        const broken = {
            read() { throw new Error('the store is broken'); },
            mutate() { throw new Error('the store is broken'); },
        };
        const outcome = await RUNNER.tick(broken, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom(),
        });
        assert.strictEqual(outcome.action, 'error');
        const beat = readHeartbeat();
        assert.ok(beat, 'a failed pass wrote no heartbeat — the worker looked dead');
        assert.strictEqual(beat.status, 'error');
        assert.match(beat.detail, /the store is broken/);
    });

    // ------------------------------------------------------------------
    // 4. the pause flag actually pauses
    // ------------------------------------------------------------------
    // The dashboard's pause button writes a file and says "I have paused
    // this". `isPaused()` was defined in the runner and never called, so
    // the button moved a file and the agent kept claiming handoffs
    // exactly as before. A control that does nothing is worse than no
    // control: it says "I have paused this" and means it.
    //
    // The work itself is stubbed. Running a handoff spawns the long
    // horizon loop, which makes real model calls — a unit test must never
    // do that, and it is not what this test is about anyway.
    await checkAsync('a paused swarm takes no work at all', async () => {
        const store = emptyStore();
        H.createHandoff(store, { goal: 'the work that must NOT be claimed' });
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: true }));

        const calls = [];
        const outcome = await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun(calls),
            canAfford: stubRoom(),
        });
        assert.strictEqual(outcome.action, 'paused', `outcome was ${outcome.action}`);
        assert.strictEqual(calls.length, 0, 'a paused swarm ran the work anyway');
    });

    await checkAsync('a paused swarm leaves the handoff in the queue', async () => {
        const store = emptyStore();
        H.createHandoff(store, { goal: 'the work that must stay queued' });
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: true }));

        await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom(),
        });
        const state = store.read();
        assert.strictEqual(state.handoffs.length, 1, 'the handoff went missing');
        assert.strictEqual(state.handoffs[0].status, 'open',
            'a paused swarm claimed the handoff anyway');
    });

    await checkAsync('clearing the pause lets the work run', async () => {
        const store = emptyStore();
        H.createHandoff(store, { goal: 'the work that SHOULD run' });
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: false }));

        const calls = [];
        const outcome = await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun(calls),
            canAfford: stubRoom(),
        });
        assert.notStrictEqual(outcome.action, 'paused',
            'the swarm stayed paused after the flag was cleared');
        assert.strictEqual(calls.length, 1, 'the work never ran');
    });

    await checkAsync('the heartbeat says the worker is paused', async () => {
        clearHeartbeats();
        const store = emptyStore();
        H.createHandoff(store, { goal: 'work that stays put' });
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: true }));
        await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom(),
        });
        const beat = readHeartbeat();
        assert.ok(beat, 'a paused pass wrote no heartbeat');
        assert.strictEqual(beat.status, 'paused');
        fs.rmSync(RUNNER.pausedFile(), { force: true });
    });

    await checkAsync('the pause flag is read from the file the dashboard writes', async () => {
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: true, by: 'dashboard' }));
        assert.strictEqual(RUNNER.isPaused(), true);
        fs.writeFileSync(RUNNER.pausedFile(), JSON.stringify({ paused: false }));
        assert.strictEqual(RUNNER.isPaused(), false);
        fs.rmSync(RUNNER.pausedFile(), { force: true });
        assert.strictEqual(RUNNER.isPaused(), false, 'no flag file means not paused');
    });

    // ------------------------------------------------------------------
    // 5. the governor refuses work the machine cannot afford
    // ------------------------------------------------------------------
    // The swarm on a laptop will happily take on enough work to make the
    // pointer stop moving, and there is no stack trace for that: the
    // machine is not broken, it is busy. So before taking a handoff the
    // agent asks whether the machine has room, and when the answer is no
    // the work stays in the queue.
    await checkAsync('a machine over budget refuses the work', async () => {
        const store = emptyStore();
        H.createHandoff(store, { goal: 'the work the machine cannot afford' });

        const calls = [];
        const outcome = await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun(calls),
            canAfford: stubRoom({
                ok: false,
                level: 'critical',
                reasons: ['the load is 2.4 per core, over the limit of 1.5'],
            }),
        });

        assert.strictEqual(outcome.action, 'refused', `outcome was ${outcome.action}`);
        assert.strictEqual(calls.length, 0, 'the work ran on a machine that could not afford it');
    });

    await checkAsync('the refusal is written onto the handoff, so the work is not lost', async () => {
        const store = emptyStore();
        const created = H.createHandoff(store, { goal: 'the work that was held back' });

        await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom({
                ok: false,
                level: 'critical',
                reasons: ['the load is 2.4 per core, over the limit of 1.5'],
            }),
        });

        const state = store.read();
        const h = state.handoffs.find((x) => x.id === created.id);
        assert.ok(h, 'the handoff vanished');
        assert.strictEqual(h.status, 'open', 'the handoff left the queue');
        const refusal = (h.journal || []).find((j) => j.kind === 'refused');
        assert.ok(refusal, 'nothing recorded why the work was held back');
        assert.match(refusal.text, /over its budget/);
        assert.match(refusal.text, /2\.4 per core/);
    });

    await checkAsync('a machine with room takes the work', async () => {
        const store = emptyStore();
        H.createHandoff(store, { goal: 'the work the machine can afford' });

        const calls = [];
        const outcome = await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun(calls),
            canAfford: stubRoom({ ok: true, level: 'ok', reasons: [] }),
        });
        assert.notStrictEqual(outcome.action, 'refused', 'a machine with room refused the work');
        assert.strictEqual(calls.length, 1, 'the work never ran');
    });

    // ------------------------------------------------------------------
    // 6. an idle pass does not touch the queue
    // ------------------------------------------------------------------
    await checkAsync('an idle pass claims nothing and creates nothing', async () => {
        const store = emptyStore();
        // The stub is here for the same reason as everywhere else: a real
        // run spawns the long horizon loop and makes model calls. This
        // test must never reach it.
        await RUNNER.tick(store, {
            refreshState: false,
            fetchScripts: false,
            run: stubRun([]),
            canAfford: stubRoom(),
        });
        const state = store.read();
        assert.strictEqual(state.handoffs.length, 0, 'an idle pass touched the queue');
    });

    // ------------------------------------------------------------------
    // 5. the heartbeat is the liveness signal the dashboard reads
    // ------------------------------------------------------------------
    check('the heartbeat carries the fields the dashboard reads', () => {
        const beat = readHeartbeat();
        for (const field of ['id', 'label', 'pid', 'status', 'since']) {
            assert.ok(beat[field] !== undefined, `the heartbeat has no "${field}"`);
        }
        assert.strictEqual(beat.label, os.hostname());
    });

    // ------------------------------------------------------------------
    // 6. the dead workers are swept up
    // ------------------------------------------------------------------
    // A worker that dies leaves its heartbeat behind. The dashboard calls
    // those STALE, which is honest, but a worker that died last week
    // still takes a line on a phone screen. The agent owns that
    // directory, so the agent clears it.
    check('a heartbeat for a process that is gone is removed', () => {
        clearHeartbeats();
        fs.writeFileSync(
            path.join(WORKER_DIR, 'ghost.json'),
            JSON.stringify({ id: 'ghost:999999', label: 'ghost', pid: 999999, status: 'idle', since: new Date().toISOString() }),
        );
        const removed = RUNNER.sweepDeadHeartbeats();
        assert.strictEqual(removed, 1, `expected one removal, got ${removed}`);
        assert.ok(!fs.existsSync(path.join(WORKER_DIR, 'ghost.json')), 'the ghost is still there');
    });

    check('a heartbeat for a live process is kept', () => {
        clearHeartbeats();
        fs.writeFileSync(
            path.join(WORKER_DIR, 'live.json'),
            JSON.stringify({ id: `live:${process.pid}`, label: 'live', pid: process.pid, status: 'idle', since: new Date().toISOString() }),
        );
        const removed = RUNNER.sweepDeadHeartbeats();
        assert.strictEqual(removed, 0, `expected no removals, got ${removed}`);
        assert.ok(fs.existsSync(path.join(WORKER_DIR, 'live.json')), 'a live worker was swept away');
    });

    check('a half-written heartbeat is not a worker and is cleared', () => {
        clearHeartbeats();
        fs.writeFileSync(path.join(WORKER_DIR, 'torn.json'), '{ this is not json');
        RUNNER.sweepDeadHeartbeats();
        assert.ok(!fs.existsSync(path.join(WORKER_DIR, 'torn.json')),
            'a torn heartbeat was left behind');
    });

    await checkAsync('managed job renews beyond original lease and excludes another worker', async () => {
        const store = emptyStore();
        const h = H.createHandoff(store, {goal: 'synthetic long run'});
        const file = path.join(SCRATCH, 'long.json');
        fs.writeFileSync(file, JSON.stringify({status:'done',log:[]}));
        let published = 0;
        const task = RUNNER.onePass(store, {
            fetchScripts:false, canAfford:stubRoom(), leaseSeconds:3, renewMs:100,
            run: async () => {
                await new Promise(resolve => setTimeout(resolve, 3400));
                assert.throws(() => H.claimHandoff(store,h.id,{holder:'other'}), /leased/);
                assert.equal(H.sweepExpired(store),0);
                return {code:0,statePath:file};
            },
            pay:async()=>({review:{}}), publish:async()=>{ published++; return {ok:true}; },
        });
        const result = await task;
        assert.equal(result.action,'completed');
        assert.equal(published,1);
        assert.equal(H.getHandoff(store,h.id).status,'done');
    });

    await checkAsync('renewal failure aborts child and quarantines even a late success', async () => {
        const store = emptyStore();
        const h = H.createHandoff(store,{goal:'synthetic lost lease'});
        const file = path.join(SCRATCH,'late.json');
        fs.writeFileSync(file,JSON.stringify({status:'done',log:[]}));
        let renewals=0, publishes=0;
        const result=await RUNNER.onePass(store,{
            fetchScripts:false, canAfford:stubRoom(), leaseSeconds:3, renewMs:50,
            renew:(...args)=>{if(++renewals>1) throw Error('injected renewal failure'); return H.renewHandoff(...args);},
            run:async (claimed,{signal})=>{
                await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
                return {code:0,statePath:file};
            },
            pay:async()=>{throw Error('must not review after loss');}, publish:()=>{publishes++;return{ok:true};},
        });
        assert.equal(result.action,'blocked');
        assert.equal(publishes,0);
        assert.equal(H.getHandoff(store,h.id).status,'blocked');
        assert.equal(H.nextHandoff(store),null);
    });

    await checkAsync('failure to start is recoverable; unknown outcome is not automatically retried', async()=>{
        const store=emptyStore(), h=H.createHandoff(store,{goal:'synthetic never started'});
        const options={fetchScripts:false,canAfford:stubRoom()};
        assert.equal((await RUNNER.onePass(store,{...options,run:()=>({notStarted:true})})).action,'incomplete');
        assert.equal(H.getHandoff(store,h.id).status,'open');
        assert.equal((await RUNNER.onePass(store,{...options,run:()=>{throw Error('unknown');}})).action,'blocked');
        assert.equal(H.nextHandoff(store),null);
    });

    await checkAsync('lost ownership during review refuses stale publication',async()=>{
        const store=emptyStore(),h=H.createHandoff(store,{goal:'synthetic stale review'});
        const file=path.join(SCRATCH,'stale-review.json');
        fs.writeFileSync(file,JSON.stringify({status:'done',log:[]}));
        let publishes=0;
        const result=await RUNNER.onePass(store,{
            fetchScripts:false,canAfford:stubRoom(),
            run:()=>({code:0,statePath:file}),
            pay:async()=>{
                store.mutate(s=>{s.handoffs[0].lease.expiresAt='2020-01-01T00:00:00Z';});
                H.sweepExpired(store);
                return {review:{}};
            },
            publish:()=>{publishes++;return {ok:true};},
        });
        assert.equal(result.action,'blocked'); assert.equal(publishes,0);
        assert.equal(H.getHandoff(store,h.id).status,'blocked');
    });

    // ------------------------------------------------------------------
    // 7. this suite did not write into the repository
    // ------------------------------------------------------------------
    check('the tracked dashboard was not rewritten by this suite', () => {
        const after = dashboardFingerprint();
        assert.strictEqual(after, dashboardBefore,
            'pages/agent-dashboard.html changed — a check ran the real loop');
    });

    // ------------------------------------------------------------------
    console.log(`\n[twin-agent-runner.test] passed: ${passed}, failed: ${failures.length}`);
    try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* scratch */ }
    process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
