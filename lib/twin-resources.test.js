#!/usr/bin/env node
'use strict';
// lib/twin-resources.test.js — tests for the machine's budget and the
// verdict that comes out of it.
//
// Plain Node, no framework, no network. The VERDICT is tested with
// synthetic measurements, so the suite does not depend on how busy this
// machine happens to be at the moment it runs — a suite that flakes on a
// busy laptop is a suite nobody trusts.
//
// The real machine is measured once, at the end, and only for its SHAPE:
// which keys exist and which levels are possible. Its actual load and
// memory are not asserted, because those are the machine's business and
// not the module's.
//
// What has to hold, and why each one matters:
//
//   1. A quiet machine is 'ok' and work may start — the common case must
//      not be blocked.
//   2. A machine over the load limit is 'critical' and work may NOT start:
//      a frozen laptop is worse than a handoff that waits.
//   3. Too little free memory is 'critical' for the same reason.
//   4. Between the warning and the limit the verdict is 'busy' — but
//      busy is a WARNING, not a refusal. Work still starts.
//   5. Too many heavy tasks at once is 'critical'.
//   6. One process eating a core is worth saying out loud, by name.
//   7. A load that could not be READ is not a load of zero: the verdict
//      has to say so instead of waving a warning through.
//   8. The budget is the defaults, plus whatever config/twin-resources.json
//      says for this machine.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const R = require('./twin-resources.js');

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

const LIMITS = { ...R.DEFAULT_BUDGET };

/**
 * A synthetic measurement, in the shape `measure()` produces.
 *
 * The defaults are a quiet machine; the caller changes the part it is
 * about. Nothing here is read from the real machine.
 */
function measured({ system = {}, agents = {}, heavy = {} } = {}) {
    return {
        system: { loadPerCpu: 0.05, memoryFreeMb: 8192, ...system },
        agents: { agents: [], ...agents },
        heavy: { tasks: [], ...heavy },
    };
}

function agent(label, cpuPercent) {
    return { label, pid: 4242, alive: true, cpuPercent, rssBytes: 1024, uptime: '01:00:00' };
}

// ------------------------------------------------------------------ the verdict

check('a quiet machine is ok, and work may start', () => {
    const verdict = R.verdictOf(measured(), LIMITS);
    assert.equal(verdict.level, 'ok');
    assert.equal(verdict.mayStartWork, true);
    assert.deepEqual(verdict.reasons, []);
});

check('a machine over the load limit is critical, and work may not start', () => {
    const verdict = R.verdictOf(measured({ system: { loadPerCpu: LIMITS.maxLoadPerCpu + 0.5 } }), LIMITS);
    assert.equal(verdict.level, 'critical');
    assert.equal(verdict.mayStartWork, false);
    assert.ok(verdict.reasons.some((r) => /load/i.test(r)), `the reasons do not mention the load: ${verdict.reasons.join(' | ')}`);
});

check('too little free memory is critical', () => {
    const verdict = R.verdictOf(measured({ system: { memoryFreeMb: LIMITS.minFreeMemoryMb - 100 } }), LIMITS);
    assert.equal(verdict.level, 'critical');
    assert.equal(verdict.mayStartWork, false);
    assert.ok(verdict.reasons.some((r) => /memory/i.test(r)), `the reasons do not mention the memory: ${verdict.reasons.join(' | ')}`);
});

check('between the warning and the limit the machine is busy, but work still starts', () => {
    const load = (LIMITS.warnLoadPerCpu + LIMITS.maxLoadPerCpu) / 2;
    const verdict = R.verdictOf(measured({ system: { loadPerCpu: load } }), LIMITS);
    assert.equal(verdict.level, 'busy');
    assert.equal(verdict.mayStartWork, true, 'busy is a warning, not a refusal');
    assert.ok(verdict.reasons.some((r) => /load/i.test(r)));
});

check('too many heavy tasks at once is critical', () => {
    const tasks = [1, 2, 3].map((pid) => ({ pid, cpuPercent: 10, rssBytes: 1, uptime: '00:10:00', command: 'ffmpeg' }));
    const verdict = R.verdictOf(measured({ heavy: { tasks } }), LIMITS);
    assert.equal(verdict.level, 'critical');
    assert.equal(verdict.mayStartWork, false);
    assert.ok(verdict.reasons.some((r) => /heavy task/i.test(r)), `the reasons do not mention the heavy tasks: ${verdict.reasons.join(' | ')}`);
});

check('one process eating a core is named out loud', () => {
    const label = 'com.kaidjuric.digital-twin.agent';
    const verdict = R.verdictOf(measured({ agents: { agents: [agent(label, LIMITS.warnProcessCpu + 10)] } }), LIMITS);
    assert.ok(['busy', 'critical'].includes(verdict.level), `unexpected level: ${verdict.level}`);
    assert.equal(verdict.mayStartWork, true);
    assert.ok(verdict.reasons.some((r) => r.includes(label)), `the reasons do not name the agent: ${verdict.reasons.join(' | ')}`);
});

check('a load that could not be read is reported, not read as no load', () => {
    const verdict = R.verdictOf(measured({ system: { loadPerCpu: null } }), LIMITS);
    assert.ok(
        verdict.reasons.some((r) => /load could not be measured/i.test(r)),
        `the reasons do not say the load is unknown: ${verdict.reasons.join(' | ')}`,
    );
    assert.ok(verdict.reasons.length > 0, 'an unknown load must not be a silent, clean verdict');
});

check('a load that was never measured at all is reported too', () => {
    // `undefined` is not `null`: an absent number must not be read as a
    // perfectly quiet machine.
    const verdict = R.verdictOf({ system: { memoryFreeMb: 8192 }, agents: { agents: [] }, heavy: { tasks: [] } }, LIMITS);
    assert.ok(
        verdict.reasons.some((r) => /load could not be measured/i.test(r)),
        `the reasons do not say the load is unknown: ${verdict.reasons.join(' | ')}`,
    );
});

check('an unknown load does not excuse a machine that is really out of memory', () => {
    const verdict = R.verdictOf(measured({ system: { loadPerCpu: null, memoryFreeMb: 10 } }), LIMITS);
    assert.equal(verdict.level, 'critical');
    assert.equal(verdict.mayStartWork, false);
});

check('the verdict is a pure function of the measurement', () => {
    const input = measured({ system: { loadPerCpu: 0.4 } });
    assert.deepEqual(R.verdictOf(input, LIMITS), R.verdictOf(input, LIMITS));
});

// --------------------------------------------------------------------- budget

check('the budget is the defaults when the machine has no configuration', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-resources-'));
    try {
        const b = R.budget(root);
        assert.equal(b.maxLoadPerCpu, R.DEFAULT_BUDGET.maxLoadPerCpu);
        assert.equal(b.warnLoadPerCpu, R.DEFAULT_BUDGET.warnLoadPerCpu);
        assert.equal(b.minFreeMemoryMb, R.DEFAULT_BUDGET.minFreeMemoryMb);
        assert.equal(b.maxConcurrentHeavy, R.DEFAULT_BUDGET.maxConcurrentHeavy);
        assert.equal(b.warnProcessCpu, R.DEFAULT_BUDGET.warnProcessCpu);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

check('the configuration overrides the budget for this machine', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-resources-'));
    try {
        fs.mkdirSync(path.join(root, 'config'), { recursive: true });
        fs.writeFileSync(
            path.join(root, 'config', 'twin-resources.json'),
            JSON.stringify({ maxLoadPerCpu: 0.25 }),
        );
        assert.equal(R.budget(root).maxLoadPerCpu, 0.25);
        assert.equal(R.budget(root).warnLoadPerCpu, R.DEFAULT_BUDGET.warnLoadPerCpu, 'the other limits stay');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

check('a configuration that is not a number does not change the budget', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-resources-'));
    try {
        fs.mkdirSync(path.join(root, 'config'), { recursive: true });
        fs.writeFileSync(
            path.join(root, 'config', 'twin-resources.json'),
            JSON.stringify({ maxLoadPerCpu: 'lots', unknownKey: 1 }),
        );
        assert.equal(R.budget(root).maxLoadPerCpu, R.DEFAULT_BUDGET.maxLoadPerCpu);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

// ------------------------------------------------------------------- the shape

check('the module publishes the budget it is judged against', () => {
    assert.ok(Array.isArray(R.AGENT_LABELS) && R.AGENT_LABELS.length > 0);
    assert.ok(R.DEFAULT_BUDGET && typeof R.DEFAULT_BUDGET === 'object');
    assert.equal(R.BUDGET_FILE, path.join('config', 'twin-resources.json'));
    // The patterns are published under one name or the other, depending on
    // how the module spells it; what matters is that the machine's heavy
    // tasks are described by regular expressions.
    const patterns = R.HEAVY_PATTERNS || R.DEFAULT_HEAVY_PATTERNS;
    assert.ok(Array.isArray(patterns) && patterns.length > 0, 'the heavy patterns are published');
    for (const pattern of patterns) {
        assert.ok(pattern instanceof RegExp, 'a heavy pattern is not a regular expression');
    }
});

check('the real machine measures into the shape the verdict expects', () => {
    const m = R.measure(R.ROOT);
    assert.ok(m.system && typeof m.system === 'object', 'there is a system measurement');
    assert.ok(m.agents && typeof m.agents === 'object', 'there is an agents measurement');
    assert.ok(m.heavy && typeof m.heavy === 'object', 'there is a heavy measurement');
    assert.ok(m.limits && typeof m.limits === 'object', 'there are the limits');
    assert.ok(m.verdict && typeof m.verdict === 'object', 'there is a verdict');
    assert.ok(['ok', 'busy', 'critical'].includes(m.verdict.level), `unexpected level: ${m.verdict.level}`);
    assert.equal(typeof m.verdict.mayStartWork, 'boolean');
    assert.ok(Array.isArray(m.verdict.reasons));
});

check('the agent runner gets a yes or a no, with a reason', () => {
    const answer = R.canStartWork(R.ROOT);
    assert.equal(typeof answer.ok, 'boolean');
    assert.ok(['ok', 'busy', 'critical'].includes(answer.level), `unexpected level: ${answer.level}`);
    assert.ok(Array.isArray(answer.reasons));
    assert.ok(answer.measuredAt, 'the answer says when it was measured');
});

console.log(`\n[twin-resources.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
