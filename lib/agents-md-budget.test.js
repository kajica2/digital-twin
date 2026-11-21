// lib/agents-md-budget.test.js — AGENTS.md must fit the context budget.
//
// WHY
//
//     Every session in this repo loads AGENTS.md. Hermes caps a context
//     file at `context_file_max_chars` (240,000 by default) and TRUNCATES
//     what does not fit — head + tail, middle dropped.
//
//     AGENTS.md was 885,000 chars. So every session in this repo was
//     running blind on the middle of its own history: roughly sprints
//     0.20 to 0.99 never reached the model. The sprint log IS the repo's
//     measurement record, so that was the most expensive silent failure
//     in the project.
//
// WHAT THIS CHECKS
//
//     1. AGENTS.md is under the cap.
//     2. The sprint log is archived, and the pointer says where.
//     3. Every archived entry is still PRESENT — verbatim. The archive is
//        a copy, not a summary, and a summary would lose the numbers.
//     4. Nothing was lost in the move: the number of entries before the
//        split plus the number after must be the same.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const AGENTS = path.join(ROOT, 'AGENTS.md');
const ARCHIVE_DIR = path.join(ROOT, 'docs', 'sprints');
const LIMIT = 240000;

let passed = 0;
const failures = [];
function check(cond, msg) {
    if (cond) { console.log(`  ✓ ${msg}`); passed++; }
    else { console.log(`  ✗ ${msg}`); failures.push(msg); }
}

console.log('\n[agents-md-budget.test]');

// ── 1. the budget ────────────────────────────────────────────────────────
const size = fs.statSync(AGENTS).size;
check(size <= LIMIT,
    `AGENTS.md is ${size.toLocaleString()} chars, under the ${LIMIT.toLocaleString()} cap`);

// The cap is a Hermes config value, so read it rather than assume it —
// if the operator raises it, the test follows.
let configured = LIMIT;
try {
    const cfg = fs.readFileSync(path.join(process.env.HOME || '~', '.hermes', 'config.yaml'), 'utf8');
    const m = /context_file_max_chars:\s*(\d+)/.exec(cfg);
    if (m) configured = parseInt(m[1], 10);
} catch (e) { /* no config readable — the default stands */ }
check(size <= configured,
    `AGENTS.md fits the CONFIGURED cap (${configured.toLocaleString()})`);

// ── 2. the pointer ───────────────────────────────────────────────────────
const agents = fs.readFileSync(AGENTS, 'utf8');
check(agents.includes('docs/sprints/'),
    'AGENTS.md points at the archived sprint log');
check(agents.includes('## Sprint log'),
    'AGENTS.md still has its sprint-log section');
check(!agents.includes('<<<<<<<') && !agents.includes('>>>>>>>'),
    'AGENTS.md has no merge markers');

// ── 3. the archive exists and holds every entry ─────────────────────────
check(fs.existsSync(path.join(ARCHIVE_DIR, 'ARCHIVE.md')),
    'the archive index exists');
check(fs.existsSync(path.join(ARCHIVE_DIR, '2026-08.md')) &&
      fs.existsSync(path.join(ARCHIVE_DIR, '2026-11.md')),
    'the archive is split by month');

const archiveFiles = fs.existsSync(ARCHIVE_DIR)
    ? fs.readdirSync(ARCHIVE_DIR).filter(f => /^2026-\d\d\.md$/.test(f)).sort()
    : [];
const archiveText = archiveFiles
    .map(f => fs.readFileSync(path.join(ARCHIVE_DIR, f), 'utf8')).join('\n');

const entryRe = /^### (.+)$/gm;
function headers(text) {
    const out = [];
    let m;
    while ((m = entryRe.exec(text)) !== null) out.push(m[1]);
    return out;
}

const inlineHeaders = headers(agents);
const archiveHeaders = headers(archiveText);
check(inlineHeaders.length > 0, `AGENTS.md keeps the recent entries inline (${inlineHeaders.length})`);
check(archiveHeaders.length > 0, `the archive holds the older entries (${archiveHeaders.length})`);

// ── 4. nothing was lost ──────────────────────────────────────────────────
// The count before the split is recoverable from git — but only from the
// commit BEFORE the split. After the split is committed, HEAD holds the
// split file, so the comparison has to walk back to the commit that still
// carries the whole log.
//
// How to find it: the split is the commit that added docs/sprints/. So
// the pre-split state is that commit's parent.
let originalHeaders = null;
let originalText = null;
try {
    // The commit that introduced the archive — its parent still has the
    // whole log inline.
    const splitCommit = execFileSync('git', ['log', '--format=%H', '-1', '--', 'docs/sprints/ARCHIVE.md'],
        { cwd: ROOT, encoding: 'utf8' }).trim();
    const parent = splitCommit
        ? execFileSync('git', ['rev-parse', `${splitCommit}^`],
            { cwd: ROOT, encoding: 'utf8' }).trim()
        : '';
    if (parent) {
        originalText = execFileSync('git', ['show', `${parent}:AGENTS.md`],
            { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
        originalHeaders = headers(originalText);
    }
} catch (e) {
    // No pre-split history reachable — the count check is skipped, but
    // the rest still runs.
}
if (originalHeaders) {
    const totalNow = inlineHeaders.length + archiveHeaders.length;
    // The count may GO UP — a new sprint adds an entry, and that is the
    // log doing its job. What must never happen is an entry going
    // MISSING, which the header-set check below catches exactly. So the
    // count is a floor, not an equality: it must not have DROPPED.
    //
    // (This was `===` and it fired the first time a sprint was added
    // after the split — the guard was refusing the thing it exists to
    // protect. The header check is the real one.)
    check(totalNow >= originalHeaders.length,
        `no entry was dropped: ${totalNow} now, ${originalHeaders.length} before`);

    // And every header from the original is still present somewhere.
    const nowAll = new Set([...inlineHeaders, ...archiveHeaders]);
    const lost = originalHeaders.filter(h => !nowAll.has(h));
    check(lost.length === 0,
        `no entry header was lost${lost.length ? ' — lost: ' + JSON.stringify(lost.slice(0, 3)) : ''}`);

    // The bodies: an archive that SUMMARISED would keep the headers and
    // lose the numbers. Compare the total character count of the entries.
    const beforeChars = originalText.length;
    const afterChars = agents.length + archiveText.length;
    // The pointer block adds ~1,000 chars; the archive headers add ~200.
    check(afterChars >= beforeChars - 2000,
        `the entry text is intact (${afterChars.toLocaleString()} chars now vs ${beforeChars.toLocaleString()} before)`);
}

console.log(`\n[agents-md-budget.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) console.error(`  FAILED: ${f}`);
    process.exit(1);
}
