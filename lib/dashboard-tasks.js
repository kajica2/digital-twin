#!/usr/bin/env node
// lib/dashboard-tasks.js — keep the task dashboards populated from the
// one real backlog.
//
// WHY
//
//     The chatgpt.site dashboards do not share a store. KAI OS holds the
//     live task list at `/api/workspace`; the Chief of Staff holds a
//     separate `/items` list. On 2026-12-28 KAI OS carried seven real
//     tasks (SHARPE application, See → Hear lesson, First Breath, ...)
//     and the Chief of Staff carried one stray word ("sharp") — so the
//     dashboard built to review the work could not see any of it.
//
// WHAT IT DOES
//
//     `sync` reads the KAI OS workspace, maps each task to a Chief of
//     Staff item, and creates (or updates) only what is missing. It is
//     idempotent: a second run reports 0 created / 0 updated.
//
//     It never deletes and never re-opens an item that was checked off
//     by hand — the Chief of Staff is where a human closes things.
//
// HOW IT AUTHENTICATES
//
//     The chatgpt.site session is an HttpOnly cookie in the user's
//     browser; a plain fetch from Node gets 401. So the network calls
//     run IN the already-signed-in tab through the `browse` CLI (the
//     same relay the agent uses). No cookie is copied to disk.
//
// Run:
//     node lib/dashboard-tasks.js sync [--dry-run] [--json]
//
// Scheduled: ~/Library/LaunchAgents/com.kaidjuric.digital-twin.dashboard-tasks.plist
// (hourly).

'use strict';

const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const KAI_OS = 'https://kai-os.tamepapaya1.chatgpt.site';
const CHIEF = 'https://kai-chief-of-staff.tamepapaya1.chatgpt.site';

const TABS = {
    kaios: 'dash-tasks-kaios',
    chief: 'dash-tasks-chief',
};

// The five KAI OS workstreams, named the way the Chief of Staff's
// Projects view reads them.
const STREAM_PROJECTS = {
    artist: 'Artist & bookings',
    education: 'Music education',
    products: 'Digital products',
    tech: 'Creative technology',
    skills: 'Reusable skills',
};

const COS_TITLE_MAX = 180;

// ── pure planning — no network, no browser, unit-tested ───────────────────

function cleanTitle(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function normTitle(s) {
    return cleanTitle(s).toLowerCase();
}

function projectForStream(stream) {
    return STREAM_PROJECTS[stream] || 'General';
}

// Priority > blocked > ordinary task. "waiting" in KAI OS means it is
// waiting on someone or something — the Chief of Staff shows that under
// Blocked.
function kindForTask(task) {
    if (task.priority === 'P0') return 'Priority';
    if (task.status === 'waiting') return 'Blocked';
    return 'Task';
}

// The Chief of Staff computes its own "today" in Europe/Belgrade.
function todayInBelgrade(now = new Date()) {
    return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Belgrade' });
}

function desiredItemFields(task, today) {
    return {
        t: cleanTitle(task.title).slice(0, COS_TITLE_MAX),
        p: projectForStream(task.stream),
        k: kindForTask(task),
        d: task.due || '',
        done: task.status === 'done' ? today : '',
    };
}

/**
 * buildPlan — compare the source tasks with the current Chief of Staff
 * items and return what to create and what to update.
 *
 * @param {Array} sourceTasks  KAI OS tasks ({id,title,stream,priority,due,status})
 * @param {Array} existing     Chief of Staff items ({id,rev,t,p,k,d,done})
 * @param {string} today       YYYY-MM-DD (Europe/Belgrade)
 */
function buildPlan(sourceTasks, existing, today) {
    const items = Array.isArray(existing) ? existing : [];
    const tasks = Array.isArray(sourceTasks) ? sourceTasks : [];
    const byTitle = new Map();
    for (const item of items) {
        const key = normTitle(item && item.t);
        if (key && !byTitle.has(key)) byTitle.set(key, item);
    }

    const creates = [];
    const updates = [];
    let matched = 0;
    let unchanged = 0;

    for (const task of tasks) {
        if (!task) continue;
        const want = desiredItemFields(task, today);
        if (!want.t) continue;

        const cur = byTitle.get(normTitle(want.t));
        if (!cur) {
            creates.push({ id: randomUUID(), rev: 0, ...want });
            continue;
        }
        matched++;

        // A human may have checked the item off in the Chief of Staff.
        // Sync completion IN, never reopen or rewrite a finished item.
        const patch = {};
        if (want.done && !cur.done) patch.done = want.done;
        if (!cur.done && !want.done) {
            if ((cur.p || '') !== want.p) patch.p = want.p;
            if ((cur.k || 'Task') !== want.k) patch.k = want.k;
            if ((cur.d || '') !== want.d) patch.d = want.d;
        }
        if (Object.keys(patch).length) {
            updates.push({ ...cur, ...patch });
        } else {
            unchanged++;
        }
    }

    return { creates, updates, matched, unchanged };
}

// ── the browser bridge (browse CLI, same signed-in session) ──────────────

function browse(args, opts = {}) {
    const res = spawnSync('browse', args, {
        encoding: 'utf8',
        timeout: opts.timeout || 60000,
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
        const why = (res.stderr || res.stdout || '').trim().slice(0, 400);
        throw new Error(`browse ${args[0]} failed: ${why || 'exit ' + res.status}`);
    }
    const out = String(res.stdout || '').trim();
    if (!out) return null;
    try { return JSON.parse(out); } catch { return out; }
}

function ensureTab(tabId, base) {
    browse(['tabs', '--action', 'new', '--id', tabId, '--url', base + '/', '--keepOpen']);
    const nav = browse(['navigate', '--tab', tabId, '--url', base + '/', '--timeout', '30000']);
    if (nav && typeof nav === 'object' && nav.status && nav.status >= 400) {
        throw new Error(`${base} answered ${nav.status}`);
    }
    return tabId;
}

function evalIn(tabId, expression) {
    return browse(['eval', '--tab', tabId, '--expression', expression, '--timeout', '30000']);
}

function readKaiOs(tabId) {
    return evalIn(tabId, `(async () => {
        const r = await fetch('/api/workspace', { cache: 'no-store' });
        if (!r.ok) throw new Error('workspace ' + r.status);
        const d = await r.json();
        return { revision: d.revision, tasks: (d.state && d.state.tasks) || [] };
    })()`);
}

function readChief(tabId) {
    return evalIn(tabId, `(async () => {
        const r = await fetch('/items', { cache: 'no-store' });
        if (!r.ok) throw new Error('items ' + r.status);
        const d = await r.json();
        return Array.isArray(d) ? d : [];
    })()`);
}

function applyChief(tabId, list) {
    const payload = JSON.stringify(list);
    return evalIn(tabId, `(async () => {
        const list = ${payload};
        const results = [];
        for (const item of list) {
            const r = await fetch('/items', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(item),
            });
            results.push({ title: item.t, status: r.status, body: (await r.text()).slice(0, 200) });
        }
        return results;
    })()`);
}

// ── the sync ──────────────────────────────────────────────────────────────

async function sync({ dryRun = false, today } = {}) {
    const day = today || todayInBelgrade();

    try {
        ensureTab(TABS.kaios, KAI_OS);
        const src = readKaiOs(TABS.kaios);
        if (!src || !Array.isArray(src.tasks)) throw new Error('could not read KAI OS tasks');
        if (src.tasks.length === 0) throw new Error('KAI OS returned no tasks — refusing to sync an empty backlog');

        ensureTab(TABS.chief, CHIEF);
        const existing = readChief(TABS.chief);
        if (!Array.isArray(existing)) throw new Error('could not read Chief of Staff items');

        const plan = buildPlan(src.tasks, existing, day);
        const report = {
            date: day,
            source: src.tasks.length,
            existing: existing.length,
            created: 0,
            updated: 0,
            unchanged: plan.unchanged,
            failed: [],
            dryRun,
        };

        if (dryRun) {
            report.wouldCreate = plan.creates.map(x => x.t);
            report.wouldUpdate = plan.updates.map(x => x.t);
            return report;
        }

        if (plan.creates.length) {
            const res = applyChief(TABS.chief, plan.creates);
            for (const r of Array.isArray(res) ? res : []) {
                if (r.status >= 200 && r.status < 300) report.created++;
                else report.failed.push(`${r.title}: HTTP ${r.status}`);
            }
        }

        if (plan.updates.length) {
            const res = applyChief(TABS.chief, plan.updates);
            for (const r of Array.isArray(res) ? res : []) {
                if (r.status >= 200 && r.status < 300) report.updated++;
                else report.failed.push(`${r.title}: HTTP ${r.status}`);
            }
        }

        return report;
    } finally {
        // Leave no tabs behind — the job runs hourly and should not
        // accumulate a tab per run in the user's window.
        for (const id of Object.values(TABS)) {
            try { browse(['tabs', '--action', 'close', '--tab', id]); } catch { /* already closed */ }
        }
    }
}

module.exports = {
    STREAM_PROJECTS,
    TABS,
    KAI_OS,
    CHIEF,
    cleanTitle,
    normTitle,
    projectForStream,
    kindForTask,
    todayInBelgrade,
    desiredItemFields,
    buildPlan,
    sync,
};

// ── CLI ───────────────────────────────────────────────────────────────────

if (require.main === module) {
    const args = process.argv.slice(2);
    const cmd = args[0] || 'sync';
    if (cmd !== 'sync') {
        console.error('usage: node lib/dashboard-tasks.js sync [--dry-run] [--json]');
        process.exit(2);
    }
    const dryRun = args.includes('--dry-run');
    const asJson = args.includes('--json');

    sync({ dryRun }).then((report) => {
        const line = `dashboard-tasks ${report.date}: ${report.source} source tasks → ` +
            `${report.created} created, ${report.updated} updated, ${report.unchanged} unchanged` +
            (report.failed.length ? `, ${report.failed.length} failed` : '') +
            (report.dryRun
                ? ` (dry run: would create ${report.wouldCreate.length}, update ${report.wouldUpdate.length})`
                : '');
        console.log(asJson ? JSON.stringify(report, null, 2) : line);
        for (const f of report.failed) console.error('  FAILED ' + f);
        process.exit(report.failed.length ? 1 : 0);
    }).catch((err) => {
        console.error('dashboard-tasks: ' + (err && err.message ? err.message : err));
        process.exit(1);
    });
}
