#!/usr/bin/env node
'use strict';
// lib/twin-handoff.test.js — tests for the handoff state.
//
// Plain Node, no framework, no network. Temporary directories only: the
// suite never touches the artist's real handoff file.
//
// What has to hold, and why each one matters:
//
//   1. A handoff carries the whole contract — goal, owner, acceptance,
//      evidence — because a twin that receives one must be able to work
//      it without asking a human what "done" means.
//   2. A LEASE is exclusive. Two twins on the same machine must not work
//      the same handoff; the second claim fails while the lease is live.
//   3. A DEAD twin must not strand the work. The lease expires, and the
//      handoff returns to the queue by itself.
//   4. Writes are ATOMIC. A reader on the network never sees half a
//      document, and a killed writer leaves no partial file behind.
//   5. The bundle ROUND TRIPS. A handoff exported on one machine can be
//      adopted on another and still carry its plan and memory.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const H = require('./twin-handoff.js');

let passed = 0;
let failed = 0;
const pending = [];
// Checks are collected and run in order, because one of them is async:
// the race for a lease has to be awaited, and a summary printed before it
// resolved would be a summary that lied.
function check(name, fn) {
    pending.push({ name, fn });
}

function tmpStore(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `handoff-${name}-`));
    return H.openStore({ path: path.join(dir, 'handoffs.json') });
}

function sample(store, overrides = {}) {
    return H.createHandoff(store, {
        goal: 'Re-run the deploy-test loop against the deployed URL',
        owner: 'SWR-Twin',
        acceptance: ['the landing spec passes against the deployed URL'],
        evidence: ['e2e/artifacts/landing-deploy.png'],
        ...overrides,
    });
}

// ---------------------------------------------------------------- the contract

check('a handoff carries the whole contract', () => {
    const store = tmpStore('contract');
    const h = sample(store);
    assert.equal(h.goal, 'Re-run the deploy-test loop against the deployed URL');
    assert.equal(h.owner, 'SWR-Twin');
    assert.deepEqual(h.acceptance, ['the landing spec passes against the deployed URL']);
    assert.deepEqual(h.evidence, ['e2e/artifacts/landing-deploy.png']);
    assert.equal(h.status, 'open');
    assert.equal(h.lease, null);
    assert.ok(h.id, 'a handoff has an id');
    assert.ok(h.createdAt && h.updatedAt);
});

check('a handoff without a goal is refused', () => {
    const store = tmpStore('nogoal');
    assert.throws(() => H.createHandoff(store, { goal: '  ' }), /needs a goal/);
});

check('acceptance and evidence accept ;; separated lists', () => {
    const store = tmpStore('lists');
    const h = sample(store, { acceptance: 'a;;b', evidence: 'x;;y' });
    assert.deepEqual(h.acceptance, ['a', 'b']);
    assert.deepEqual(h.evidence, ['x', 'y']);
});

// ------------------------------------------------------------------- the lease

check('a claim takes a lease and marks the handoff in-progress', () => {
    const store = tmpStore('claim');
    const h = sample(store);
    const claimed = H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 60 });
    assert.equal(claimed.status, 'in-progress');
    assert.equal(claimed.lease.holder, 'twin@a');
    assert.ok(Date.parse(claimed.lease.expiresAt) > Date.now());
});

check('a live lease cannot be stolen', () => {
    const store = tmpStore('steal');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 60 });
    assert.throws(
        () => H.claimHandoff(store, h.id, { holder: 'twin@b', leaseSeconds: 60 }),
        /leased by twin@a/,
    );
});

check('the holder may re-claim its own handoff', () => {
    const store = tmpStore('reclaim');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 60 });
    const again = H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 120 });
    assert.equal(again.lease.holder, 'twin@a');
});

check('a dead twin does not strand the work: the lease expires', () => {
    const store = tmpStore('expire');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 60 });
    // A lease that ended in the past.
    const state = store.read();
    state.handoffs[0].lease.expiresAt = '2020-01-01T00:00:00Z';
    store.write(state);
    const freed = H.sweepExpired(store);
    assert.equal(freed, 1);
    const after = H.getHandoff(store, h.id);
    assert.equal(after.status, 'open');
    assert.equal(after.lease, null);
    assert.ok(after.journal.some((j) => j.kind === 'lease-expired'));
});

check('an expired lease can be claimed by someone else', () => {
    const store = tmpStore('takeover');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 60 });
    const state = store.read();
    state.handoffs[0].lease.expiresAt = '2020-01-01T00:00:00Z';
    store.write(state);
    const taken = H.claimHandoff(store, h.id, { holder: 'twin@b', leaseSeconds: 60 });
    assert.equal(taken.lease.holder, 'twin@b');
});

check('release returns the handoff to the queue', () => {
    const store = tmpStore('release');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a' });
    const released = H.releaseHandoff(store, h.id, { holder: 'twin@a', reason: 'paused' });
    assert.equal(released.status, 'open');
    assert.equal(released.lease, null);
});

check('a twin that is not the holder cannot release or complete', () => {
    const store = tmpStore('nottheowner');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a' });
    assert.throws(() => H.releaseHandoff(store, h.id, { holder: 'twin@b' }), /leased by twin@a/);
    assert.throws(() => H.completeHandoff(store, h.id, { holder: 'twin@b' }), /leased by twin@a/);
});

check('completing records the evidence and the summary', () => {
    const store = tmpStore('complete');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a' });
    const done = H.completeHandoff(store, h.id, {
        holder: 'twin@a', evidence: 'e2e/artifacts/landing-deploy.png', summary: 'the deployed URL is green',
    });
    assert.equal(done.status, 'done');
    assert.deepEqual(done.evidenceFound, ['e2e/artifacts/landing-deploy.png']);
    assert.equal(done.summary, 'the deployed URL is green');
    assert.ok(done.completedAt);
    assert.equal(done.lease, null);
});

check('a done handoff cannot be claimed again', () => {
    const store = tmpStore('redone');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a' });
    H.completeHandoff(store, h.id, { holder: 'twin@a' });
    assert.throws(() => H.claimHandoff(store, h.id, { holder: 'twin@b' }), /already done/);
});

check('blocking keeps the reason', () => {
    const store = tmpStore('block');
    const h = sample(store);
    H.claimHandoff(store, h.id, { holder: 'twin@a' });
    const blocked = H.blockHandoff(store, h.id, { holder: 'twin@a', reason: 'the deploy key expired' });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.blockedReason, 'the deploy key expired');
});

// ------------------------------------------------------------------ the queue

check('next picks an open handoff and skips leased ones', () => {
    const store = tmpStore('next');
    const a = sample(store, { goal: 'first' });
    const b = sample(store, { goal: 'second' });
    assert.equal(H.nextHandoff(store).id, a.id);
    H.claimHandoff(store, a.id, { holder: 'twin@a' });
    assert.equal(H.nextHandoff(store).id, b.id);
});

check('next respects the owner filter', () => {
    const store = tmpStore('owner');
    sample(store, { goal: 'for ops', owner: 'SWR-Ops' });
    sample(store, { goal: 'for twin', owner: 'SWR-Twin' });
    assert.equal(H.nextHandoff(store, { owner: 'SWR-Twin' }).goal, 'for twin');
});

// ------------------------------------------------------------------- atomicity

check('the file on disk is always whole', () => {
    const store = tmpStore('atomic');
    const h = sample(store);
    for (let i = 0; i < 20; i++) {
        H.claimHandoff(store, h.id, { holder: 'twin@a', leaseSeconds: 600 });
        const raw = fs.readFileSync(store.file, 'utf8');
        const parsed = JSON.parse(raw);            // must never throw
        assert.equal(parsed.handoffs.length, 1);
    }
    const leftovers = fs.readdirSync(path.dirname(store.file)).filter((f) => f.includes('.tmp-'));
    assert.deepEqual(leftovers, [], 'no partial file is left behind');
});

// Two twins on the same machine, racing for the same handoff. The lease is
// the whole point of the store: exactly ONE of them may take it.
check('twins racing for the same handoff: exactly one wins', async () => {
    const store = tmpStore('race');
    const h = sample(store);
    const script = `
        const H = require(${JSON.stringify(path.join(__dirname, 'twin-handoff.js'))});
        const store = H.openStore({ path: ${JSON.stringify(store.file)} });
        try {
            H.claimHandoff(store, ${JSON.stringify(h.id)}, { holder: process.argv[1], leaseSeconds: 600 });
            process.stdout.write('WON');
        } catch (err) {
            process.stdout.write('LOST:' + err.code);
        }
    `;
    const results = await Promise.all(
        [0, 1, 2, 3, 4].map((i) => new Promise((resolve) => {
            const child = require('node:child_process').spawn(
                process.execPath, ['-e', script, `twin@racer${i}`],
                { stdio: ['ignore', 'pipe', 'ignore'] },
            );
            let out = '';
            child.stdout.on('data', (c) => { out += c; });
            child.on('close', () => resolve(out));
        })),
    );
    const won = results.filter((r) => r === 'WON');
    assert.equal(won.length, 1, `exactly one twin may take the lease (got ${won.length}: ${results.join(', ')})`);
    const after = H.getHandoff(store, h.id);
    assert.equal(after.status, 'in-progress');
    assert.ok(after.lease.holder.startsWith('twin@racer'));
});

check('a stale lock does not wedge the queue', () => {
    const store = tmpStore('stale');
    const lock = `${store.file}.lock`;
    fs.mkdirSync(path.dirname(store.file), { recursive: true });
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(lock, old, old);
    const h = sample(store);                       // must not time out
    assert.equal(h.status, 'open');
});

// ---------------------------------------------------------------- the bundle

check('a handoff exports as a portable bundle', () => {
    const store = tmpStore('export');
    const h = sample(store, { plan: [{ id: 1, text: 'run the spec', status: 'pending' }], memory: { deploy: 'green' } });
    const bundle = H.exportBundle(store, h.id);
    assert.equal(bundle.kind, 'twin-handoff');
    assert.equal(bundle.version, H.VERSION);
    assert.equal(bundle.handoff.goal, h.goal);
    assert.deepEqual(bundle.handoff.plan, h.plan);
    assert.deepEqual(bundle.handoff.memory, { deploy: 'green' });
});

check('a bundle from another twin is adopted, plan and memory intact', () => {
    const source = tmpStore('source');
    const target = tmpStore('target');
    const h = sample(source, {
        plan: [{ id: 1, text: 'run the spec', status: 'pending' }],
        memory: { deploy: 'green' },
        acceptance: ['the deployed URL is green'],
    });
    const bundle = H.exportBundle(source, h.id);
    const adopted = H.adoptBundle(target, bundle);
    assert.notEqual(adopted.id, h.id);
    assert.equal(adopted.goal, h.goal);
    assert.deepEqual(adopted.acceptance, h.acceptance);
    assert.deepEqual(adopted.plan, h.plan);
    assert.deepEqual(adopted.memory, { deploy: 'green' });
    assert.equal(adopted.status, 'open');
    assert.equal(adopted.lease, null);
});

check('adopting something that is not a bundle is refused', () => {
    const store = tmpStore('notbundle');
    assert.throws(() => H.adoptBundle(store, { hello: 'world' }), /not a handoff bundle/);
});

check('the bundle is JSON on disk — another twin can fetch it', () => {
    const store = tmpStore('portable');
    const h = sample(store);
    const bundle = H.exportBundle(store, h.id);
    const raw = JSON.stringify(bundle);
    const back = JSON.parse(raw);
    assert.equal(back.handoff.id, h.id);
    assert.ok(raw.includes('"kind":"twin-handoff"'));
});

/**
 * The runner.
 *
 * The checks are COLLECTED first and run afterwards, because one of them is
 * async: the race for a lease has to be awaited, and a summary printed
 * before it resolved would be a summary that lied.
 *
 * The guard at the end is the important part. A suite that collects its
 * checks and forgets to run them prints "passed: 0, failed: 0" and exits 0
 * — a GREEN suite that asserts nothing. That is the worst kind of broken:
 * it reports success while covering no ground at all. So the count of
 * executed checks is compared against the count of collected ones, and a
 * mismatch is a FAILURE, not a note.
 */
check('managed lease fencing prevents stale mutation and quarantines a crashed worker', () => {
    const store=tmpStore('managed-fence'), h=sample(store);
    const claim=H.claimHandoff(store,h.id,{holder:'same',managed:true,leaseSeconds:900});
    const token=claim.lease.token;
    assert.throws(()=>H.claimHandoff(store,h.id,{holder:'same',managed:true}),/leased/);
    assert.throws(()=>H.completeHandoff(store,h.id,{holder:'same'}),/managed lease/);
    assert.throws(()=>H.releaseHandoff(store,h.id,{holder:'same',token:'wrong'}),/managed lease/);
    H.renewHandoff(store,h.id,{holder:'same',token,leaseSeconds:900});
    store.mutate(s=>{s.handoffs[0].lease.expiresAt='2020-01-01T00:00:00Z';});
    assert.throws(()=>H.completeHandoff(store,h.id,{holder:'same',token}),/managed lease/);
    assert.equal(H.sweepExpired(store),1);
    assert.equal(H.getHandoff(store,h.id).status,'blocked');
    assert.equal(H.nextHandoff(store),null);
    assert.throws(()=>H.completeHandoff(store,h.id,{holder:'same',token}),/managed lease/);
    assert.equal(H.quarantineHandoff(store,h.id,{holder:'same',token}),null);
});

async function runAll() {
    for (const { name, fn } of pending) {
        try {
            await fn();
            passed++;
            console.log(`  ✓ ${name}`);
        } catch (e) {
            failed++;
            console.log(`  ✗ ${name}`);
            console.log(`      ${e && e.message}`);
        }
    }

    const executed = passed + failed;
    if (executed !== pending.length) {
        failed++;
        console.log(`  ✗ every collected check was executed`);
        console.log(`      ${pending.length} collected, ${executed} executed`);
    } else {
        console.log(`  ✓ every collected check was executed (${executed})`);
    }

    console.log(`\n[twin-handoff.test] passed: ${passed}, failed: ${failed}`);
    process.exit(failed ? 1 : 0);
}

runAll().catch((err) => {
    console.error(err);
    process.exit(1);
});