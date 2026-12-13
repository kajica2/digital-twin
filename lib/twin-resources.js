#!/usr/bin/env node
'use strict';
// lib/twin-resources.js — what the machine is spending, and whether it can
// afford to start something else.
//
// THE PROBLEM
//
//   The twin runs a lot at once: the server, the agent, the watchers, a
//   render, a long python horizon. None of them is big on its own. On a
//   laptop, together, they take the machine to the point where the fan
//   is the loudest thing in the room and the pointer stops moving —
//   which is the failure the owner actually feels, and the one nobody
//   gets a stack trace for.
//
//   So the machine is MEASURED, and the measurement is a budget. This
//   module is the measurement and the verdict. The refusal — actually
//   not starting work — lives in the agent runner, which asks before
//   it takes a handoff.
//
// WHAT IS MEASURED
//
//   The system: how many cores, how loaded they are, how much memory
//   is free, how much is wired and compressed. Memory pressure on
//   macOS is not "free bytes": a machine can have plenty of free pages
//   and still be swapping. So the number that matters is the one
//   macOS itself publishes: the memory pressure.
//
//   The twin's own agents: each one the twin runs, with its pid, its
//   CPU and its resident memory. "Alive" is measured, not remembered.
//
//   The heavy things: whatever is currently doing the expensive work —
//   a render, a horizon loop. These are what the warning is about.
//
// EVERY ANSWER IS A MEASUREMENT
//
//   A source that could not be read says so in an `available` flag.
//   "unknown" is not "zero". A machine whose load could not be read is
//   NOT a machine with no load, and the verdict must say so rather than
//   wave a warning through.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

/**
 * The twin's own launchd agents.
 *
 * This is the canonical list: the fleet in the API and the agents in
 * this report are the same agents, so they are named once.
 */
const AGENT_LABELS = [
    'com.kaidjuric.digital-twin.server',
    'com.kaidjuric.digital-twin.agent',
    'com.kaidjuric.digital-twin.chart-watcher',
    'com.kaidjuric.digital-twin.songs-watcher',
    'com.kaidjuric.digital-twin.mj-watcher',
    'com.kaidjuric.digital-twin.reel-watcher',
];

/**
 * The budget. What the machine may spend, and what it must keep back.
 *
 * The numbers are deliberately conservative on a laptop and adjustable
 * per machine in config/twin-resources.json — a desktop with 32 cores
 * and 64 GB can afford far more than a 8-core laptop with 8 GB.
 */
const DEFAULT_BUDGET = {
    // Load average PER CORE. 1.0 means every core is fully busy.
    warnLoadPerCpu: 0.8,
    maxLoadPerCpu: 1.5,
    // Free memory that must remain, in megabytes.
    warnFreeMemoryMb: 800,
    minFreeMemoryMb: 400,
    // How many heavy tasks may run at once.
    maxConcurrentHeavy: 2,
    // A single process using more than this share of a core is a
    // "cpu intensive task" worth warning about.
    warnProcessCpu: 80,
    // What counts as heavy on THIS machine. A machine that renders
    // videos wants more of these; a machine that only runs agents wants
    // fewer.
    heavyPatterns: [
        'persistent-agent-loop\\.py',
        'ffmpeg',
        'mj-submitter',
        'suno-mutator',
        'build-showcase',
    ],
};

const BUDGET_FILE = path.join('config', 'twin-resources.json');

/** The budget for this machine, with the file's overrides on top. */
function budget(root = ROOT) {
    const out = { ...DEFAULT_BUDGET };
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, BUDGET_FILE), 'utf8'));
        for (const [k, v] of Object.entries(parsed)) {
            if (k.startsWith('_')) continue;
            if (Object.prototype.hasOwnProperty.call(out, k) && typeof v === typeof out[k]) {
                out[k] = v;
            }
        }
    } catch {
        /* the defaults are the budget */
    }
    return out;
}

// ---------------------------------------------------------------------------
// measuring
// ---------------------------------------------------------------------------

function sysctl(name) {
    try {
        return execFileSync('/usr/sbin/sysctl', ['-n', name], {
            encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
    } catch {
        return null;
    }
}

/**
 * The system, measured.
 *
 * `memory.available` is false when the numbers could not be read, and
 * the verdict then treats memory as unknown — not as plentiful.
 */
function measureSystem() {
    const out = {
        available: false,
        cpus: os.cpus().length || 1,
        load1: null, load5: null, load15: null,
        loadPerCpu: null,
        memoryTotal: null,
        memoryFreeMb: null,
        memoryUsedMb: null,
        memoryPressure: null,
        swapUsedMb: null,
        reasons: [],
    };

    const cpus = Number(sysctl('hw.ncpu'));
    if (Number.isFinite(cpus) && cpus > 0) out.cpus = cpus;

    // The load average. macOS puts it in vm.loadavg as "{ 4.69 4.93 8.67 }".
    const loadRaw = sysctl('vm.loadavg');
    if (loadRaw) {
        const nums = loadRaw.match(/[\d.]+/g);
        if (nums && nums.length >= 3) {
            out.load1 = Number(nums[0]);
            out.load5 = Number(nums[1]);
            out.load15 = Number(nums[2]);
            out.loadPerCpu = Number((out.load1 / out.cpus).toFixed(3));
        }
    }
    if (out.load1 === null) {
        // Linux and anything else that wants to try.
        try {
            out.load1 = os.loadavg()[0];
            out.load5 = os.loadavg()[1];
            out.load15 = os.loadavg()[2];
            out.loadPerCpu = Number((out.load1 / out.cpus).toFixed(3));
        } catch {
            out.reasons.push('the load average could not be read');
        }
    }

    const total = Number(sysctl('hw.memsize'));
    if (Number.isFinite(total) && total > 0) out.memoryTotal = total;

    // vm_stat reports pages. The page size is in the header.
    try {
        const vm = execFileSync('/usr/bin/vm_stat', [], {
            encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
        });
        const pageSize = Number((vm.match(/page size of (\d+)/) || [])[1]) || 4096;
        const pages = (name) => {
            const m = vm.match(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm'));
            return m ? Number(m[1]) : 0;
        };
        const free = pages('free');
        const active = pages('active');
        const inactive = pages('inactive');
        const speculative = pages('speculative');
        const wired = pages('wired down');
        const compressed = pages('occupied by compressor');
        // What the machine can hand out right now: free, plus the
        // inactive pages it can reclaim, plus the speculative ones.
        const available = (free + inactive + speculative) * pageSize;
        const used = (active + wired + compressed) * pageSize;
        out.memoryFreeMb = Math.round(available / (1024 * 1024));
        out.memoryUsedMb = Math.round(used / (1024 * 1024));
        if (!out.memoryTotal) {
            out.memoryTotal = (free + active + inactive + speculative + wired + compressed) * pageSize;
        }
    } catch {
        out.reasons.push('the memory numbers could not be read');
    }

    // The pressure is the number macOS itself publishes, and it is the
    // one that knows about swapping, which free bytes do not.
    try {
        const raw = execFileSync('/usr/bin/memory_pressure', [], {
            encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        });
        const pct = raw.match(/System-wide memory free percentage:\s*(\d+)%/i);
        if (pct) out.memoryPressure = Number(pct[1]);
    } catch {
        out.reasons.push('the memory pressure could not be read');
    }

    const swap = sysctl('vm.swapusage');
    if (swap) {
        const m = swap.match(/used\s*([\d.]+[KMG])\s*(?:\([^)]*\))?/i);
        if (m) out.swapUsedMb = m[1];
    }

    // `available` means the SYSTEM could be measured — the load at
    // least. It does not claim the memory was readable: that is
    // reported by memoryFreeMb being null, and by the reasons.
    out.available = out.load1 !== null;
    return out;
}

/**
 * The twin's own agents, measured.
 *
 * "Alive" is not remembered — it is read from launchd right now, and
 * the process is asked for its CPU and its resident memory.
 */
function measureAgents(root = ROOT) {
    const out = { available: false, agents: [], reasons: [] };
    const loaded = new Map();
    try {
        const text = execFileSync('/bin/launchctl', ['list'], {
            encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        });
        for (const line of text.split('\n')) {
            const parts = line.trim().split(/\s+/);
            if (parts.length >= 3 && parts[2].startsWith('com.kaidjuric.')) {
                loaded.set(parts[2], { pid: parts[0], status: parts[1] });
            }
        }
        out.available = true;
    } catch {
        out.reasons.push('launchd could not be read');
        return out;
    }

    const agents = AGENT_LABELS.map((label) => {
        const live = loaded.get(label);
        const running = live && live.pid && live.pid !== '-';
        return {
            label,
            pid: running ? Number(live.pid) : null,
            alive: Boolean(running),
            cpuPercent: null,
            rssBytes: null,
            uptime: null,
            heavy: false,
        };
    });

    // One ps for every live pid.
    const pids = agents.filter((a) => a.pid).map((a) => a.pid);
    if (pids.length) {
        try {
            const text = execFileSync('/bin/ps', ['-o', 'pid=,%cpu=,rss=,etime=', '-p', pids.join(',')], {
                encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
            });
            const byPid = new Map();
            for (const line of text.split('\n')) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 4) {
                    byPid.set(Number(parts[0]), {
                        cpuPercent: Number(parts[1]),
                        rssBytes: Number(parts[2]) * 1024,
                        uptime: parts[3],
                    });
                }
            }
            for (const agent of agents) {
                const stat = agent.pid ? byPid.get(agent.pid) : null;
                if (!stat) continue;
                agent.cpuPercent = stat.cpuPercent;
                agent.rssBytes = stat.rssBytes;
                agent.uptime = stat.uptime;
            }
        } catch {
            out.reasons.push('the agents could not be measured');
        }
    }

    out.agents = agents;
    return out;
}

/**
 * The heavy things: whatever is currently doing the expensive work.
 *
 * These are the processes the warning is about — a render, a horizon
 * loop. They are found by what they are running, not by a list the
 * twin maintains, and WHICH things count as heavy is the machine's
 * choice (see config/twin-resources.json).
 */
const DEFAULT_HEAVY_PATTERNS = [
    /persistent-agent-loop\.py/,
    /ffmpeg/i,
    /mj-submitter/,
    /suno-mutator/,
    /build-showcase/,
];

/** The patterns for this machine: the config's, or the defaults. */
function heavyPatterns(limits = DEFAULT_BUDGET) {
    const configured = limits && Array.isArray(limits.heavyPatterns)
        ? limits.heavyPatterns
        : DEFAULT_BUDGET.heavyPatterns;
    const out = [];
    for (const p of configured) {
        try {
            out.push(new RegExp(p, 'i'));
        } catch {
            /* a pattern that will not compile is not a reason to stop */
        }
    }
    return out.length ? out : DEFAULT_HEAVY_PATTERNS;
}

function measureHeavy(limits = DEFAULT_BUDGET) {
    const out = { available: false, tasks: [], reasons: [] };
    const patterns = heavyPatterns(limits);
    try {
        const text = execFileSync('/bin/ps', ['-o', 'pid=,%cpu=,rss=,etime=,command=', '-ax'], {
            encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        });
        out.available = true;
        const seen = new Set();
        for (const line of text.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const parts = trimmed.split(/\s+/);
            if (parts.length < 5) continue;
            const command = trimmed.slice(trimmed.indexOf(parts[4]));
            if (!patterns.some((p) => p.test(command))) continue;
            const pid = Number(parts[0]);
            if (seen.has(pid)) continue;
            seen.add(pid);
            out.tasks.push({
                pid,
                cpuPercent: Number(parts[1]),
                rssBytes: Number(parts[2]) * 1024,
                uptime: parts[3],
                command: command.slice(0, 140),
            });
        }
    } catch {
        out.reasons.push('the running tasks could not be listed');
    }
    out.tasks.sort((a, b) => (b.cpuPercent || 0) - (a.cpuPercent || 0));
    return out;
}

// ---------------------------------------------------------------------------
// the verdict
// ---------------------------------------------------------------------------

/**
 * The verdict: ok, busy, or critical.
 *
 * `busy` means work may still start — the dashboard says so, and the
 * owner is told. `critical` means it may not: the runner refuses to
 * take a handoff, and the work stays in the queue for when the machine
 * has room again. Refusing is better than a frozen machine, and
 * better than a half-finished render.
 */
function verdictOf(measurement, limits = DEFAULT_BUDGET) {
    const reasons = [];
    let level = 'ok';

    const system = measurement.system || {};
    const agents = measurement.agents || {};
    const heavy = measurement.heavy || {};

    // An unknown load is `null` OR `undefined`. Number(undefined) is NaN
    // and Number(null) is 0, so both have to be caught by name —
    // otherwise a load that was never measured reads as a perfectly
    // quiet machine, and the verdict waves a warning through.
    const loadKnown = typeof system.loadPerCpu === 'number' && isFinite(system.loadPerCpu);
    if (loadKnown) {
        if (system.loadPerCpu > limits.maxLoadPerCpu) {
            level = 'critical';
            reasons.push(`the load is ${system.loadPerCpu} per core, over the limit of ${limits.maxLoadPerCpu}`);
        } else if (system.loadPerCpu > limits.warnLoadPerCpu) {
            if (level === 'ok') level = 'busy';
            reasons.push(`the load is ${system.loadPerCpu} per core, over the warning of ${limits.warnLoadPerCpu}`);
        }
    } else {
        reasons.push('the load could not be measured');
    }

    const freeKnown = typeof system.memoryFreeMb === 'number' && isFinite(system.memoryFreeMb);
    if (freeKnown && system.memoryFreeMb < limits.minFreeMemoryMb) {
        level = 'critical';
        reasons.push(`only ${system.memoryFreeMb}MB of memory is free, under the floor of ${limits.minFreeMemoryMb}MB`);
    } else if (freeKnown && system.memoryFreeMb < limits.warnFreeMemoryMb) {
        if (level === 'ok') level = 'busy';
        reasons.push(`only ${system.memoryFreeMb}MB of memory is free, under the warning of ${limits.warnFreeMemoryMb}MB`);
    }

    const heavyCount = (heavy.tasks || []).length;
    if (heavyCount > limits.maxConcurrentHeavy) {
        level = 'critical';
        reasons.push(`${heavyCount} heavy tasks are running, over the limit of ${limits.maxConcurrentHeavy}`);
    }

    // A single process eating a core is worth saying out loud, whatever
    // the rest of the machine is doing.
    const hot = (agents.agents || []).filter((a) => (a.cpuPercent || 0) > limits.warnProcessCpu);
    for (const agent of hot) {
        if (level === 'ok') level = 'busy';
        reasons.push(`${agent.label} is using ${agent.cpuPercent}% of a core`);
    }

    return { level, reasons, mayStartWork: level !== 'critical' };
}

/**
 * Everything at once: the system, the agents, the heavy things, and
 * the verdict.
 */
function measure(root = ROOT) {
    const limits = budget(root);
    const system = measureSystem();
    const agents = measureAgents(root);
    const heavy = measureHeavy(limits);
    const measurement = { system, agents, heavy, limits, measuredAt: new Date().toISOString() };
    return { ...measurement, verdict: verdictOf(measurement, limits) };
}

/**
 * May the twin start something new?
 *
 * This is the question the agent runner asks before it takes a
 * handoff. The answer is a yes or a no with a reason, and the reason
 * is written into the handoff's journal — so the record shows that the
 * work was NOT lost, it was held back on purpose.
 *
 * The measurement is cached for a few seconds. Measuring costs a
 * handful of process spawns, and the agent asks this on every pass;
 * asking a machine that is already busy how busy it is, several times
 * a second, would be a small way of making the problem worse.
 */
const CACHE_MS = 8000;
let cached = null;

function canStartWork(root = ROOT, { fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && cached && cached.root === root && (now - cached.at) < CACHE_MS) {
        return cached.answer;
    }
    const measurement = measure(root);
    const { level, reasons, mayStartWork } = measurement.verdict;
    const answer = {
        ok: mayStartWork,
        level,
        reasons,
        loadPerCpu: measurement.system.loadPerCpu,
        memoryFreeMb: measurement.system.memoryFreeMb,
        measuredAt: measurement.measuredAt,
    };
    cached = { root, at: now, answer };
    return answer;
}

module.exports = {
    ROOT, AGENT_LABELS, DEFAULT_BUDGET, BUDGET_FILE,
    DEFAULT_HEAVY_PATTERNS, HEAVY_PATTERNS: DEFAULT_HEAVY_PATTERNS,
    budget, measureSystem, measureAgents, measureHeavy, heavyPatterns,
    verdictOf, measure, canStartWork,
};

// ---------------------------------------------------------------------------
// the CLI
// ---------------------------------------------------------------------------

function main() {
    const args = process.argv.slice(2);
    if (args.includes('--help') || args.includes('-h')) {
        process.stdout.write([
            'twin-resources — what the machine is spending, and whether it can afford more',
            '',
            '  node lib/twin-resources.js            the measurement and the verdict, as JSON',
            '  node lib/twin-resources.js --root DIR measure a different tree',
            '',
            'The verdict is one of:',
            '  ok         the machine has room',
            '  busy       the machine is warm — work may still start, and you are told',
            '  critical   the machine is over its budget — new work is REFUSED',
            '',
            'The budget lives in config/twin-resources.json; the defaults are in the module.',
            'Exit code is 2 when the verdict is critical, so a script can act on it.',
            '',
        ].join('\n'));
        return 0;
    }
    const i = args.indexOf('--root');
    const root = i >= 0 && args[i + 1] ? args[i + 1] : ROOT;
    const measurement = measure(root);
    process.stdout.write(`${JSON.stringify(measurement, null, 2)}\n`);
    return measurement.verdict.level === 'critical' ? 2 : 0;
}

if (require.main === module) process.exit(main());
