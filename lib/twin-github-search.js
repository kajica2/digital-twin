#!/usr/bin/env node
'use strict';
// lib/twin-github-search.js — the twin's field scan of GitHub.
//
// THE PROBLEM
//
//   twin-github.js talks to ONE repository: the owner's own, scripts only.
//   That is the handshake. This is the FIELD — finding things on GitHub
//   that answer something the twin already knows it is missing.
//
// WHY NOT JUST SEARCH BY STARS
//
//   Measured, not assumed: `gh search repos "topic:segmentation
//   stars:>2000"` puts a course repo at #1 and a Jetson guide at #5,
//   next to the repo that was actually wanted. Stars are a POPULARITY
//   prior, not a fit signal.
//
//   The queries here are built from GAPS — the `**Open:**` blocks in the
//   sprint log — and every candidate is scored against the gap that
//   brought it: does its description mention the thing, is it maintained,
//   what is its licence, does its language fit the twin (Python/JS), how
//   much does it cost to install. Stars are a tiebreaker worth at most 10
//   of 100 points.
//
// THE ONE HARD-WON QUERY DECISION
//
//   A TOPIC IS A `--topic` FLAG, NEVER A `topic:...` QUERY WORD.
//   GitHub's search syntax reads `topic:segment-anything` as
//   `topic:segment` AND NOT `anything` — so the query silently returns
//   whatever is popular instead of what has that topic (verified: the
//   word form returned public-apis/public-apis, 507k stars, as its first
//   hit for `topic:segment-anything`). The flag form is passed through
//   verbatim and returns the right set. `buildQueries` emits the flag.
//
// WHAT IT DOES NOT DO
//
//   It does not download code and it does not run anything. A candidate
//   is a metadata record in data/twin/github-watch.json — the same
//   boundary twin-github.js draws around fetched scripts. It is a shelf
//   of names to look at, not a supply chain.
//
// FAILS QUIETLY
//
//   No `gh`, not logged in, rate-limited: a reason and an ok:false.
//   Nothing here throws into a caller. A run in which EVERY query failed
//   does not overwrite a good previous manifest.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_FILE = path.join('config', 'github-watch.json');
const MANIFEST_FILE = path.join('data', 'twin', 'github-watch.json');

/** The fields `gh search repos --json` is asked for. One list, one place. */
const FIELDS = [
    'fullName', 'description', 'stargazersCount', 'forksCount', 'openIssuesCount',
    'pushedAt', 'createdAt', 'updatedAt', 'isArchived', 'isFork', 'isDisabled',
    'language', 'license', 'url', 'size',
].join(',');

/** Languages the twin's own stack is written in. */
const FIT_LANGUAGE = new Set(['python', 'javascript', 'typescript']);

/** Licences that are fine for an MIT project to lean on. */
const PERMISSIVE = new Set(['mit', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause']);
const WEAK_PERMISSIVE = new Set(['isc', 'mpl-2.0', '0bsd', 'unlicense', 'bsl-1.0']);
const COPYLEFT = new Set(['gpl-2.0', 'gpl-3.0', 'agpl-3.0', 'lgpl-2.1', 'lgpl-3.0', 'eupl-1.2']);

// ---------------------------------------------------------------------------
// THE PURE HALVES — nothing below until the "network" banner talks to GitHub
// ---------------------------------------------------------------------------

function squeeze(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Turn one gap from the watch config into `gh search repos` argument lists.
 *
 * Every query is bounded the same way — not archived, not a fork, a star
 * floor, a recency floor — because a dead repo is not a resource to grow
 * with. Returns [{ gap, label, argv }] with exact-command duplicates
 * removed.
 */
function buildQueries(gap, opts = {}) {
    const minStars = Number.isFinite(opts.minStars) ? opts.minStars : 200;
    const updatedSince = opts.updatedSince || '2026-06-01';
    const perQuery = Number.isFinite(opts.perQuery) ? opts.perQuery : 8;
    const out = [];
    const seen = new Set();

    const add = (label, extra) => {
        const argv = [
            'repos', '--json', FIELDS, '--limit', String(perQuery),
            '--archived=false', '--include-forks=false',
            '--stars', `>=${minStars}`, '--updated', `>${updatedSince}`,
            ...extra,
        ];
        const key = argv.join('\u0000');
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ gap: gap.id, label, argv });
    };

    const language = gap.language ? ['--language', gap.language] : [];

    for (const topic of gap.topics || []) {
        // THE FLAG, NOT `topic:${topic}` — see the header. A hyphenated
        // topic in free text is read as an exclusion and loses its tail.
        add(`topic:${topic}`, ['--topic', topic, ...language]);
    }

    // Two keyword phrases at most: a gap with a synonym list should not
    // blow the 30-requests-a-minute search budget on one gap.
    for (const keyword of (gap.keywords || []).slice(0, 2)) {
        const term = String(keyword).trim();
        if (!term || term.startsWith('-')) continue;
        // `--` before the term: a free-text query may contain a hyphen,
        // which gh would otherwise try to read as a flag.
        add(`keyword:"${term}"`, [...language, '--', term]);
    }

    return out;
}

/**
 * Accept either shape a repository arrives in — `gh search repos --json`
 * (camelCase) or `gh api repos/{owner}/{repo}` (snake_case) — and return
 * one flat record the scorer can read.
 */
function normalizeRepo(raw) {
    const r = raw || {};
    const licence = r.license && (r.license.key || r.license.spdx_id || r.license.name);
    const fullName = r.fullName || r.full_name || '';
    return {
        fullName,
        description: r.description || '',
        stars: r.stargazersCount ?? r.stargazers_count ?? 0,
        pushedAt: r.pushedAt || r.pushed_at || null,
        language: r.language || null,
        licenseKey: licence ? String(licence).toLowerCase() : null,
        archived: Boolean(r.isArchived ?? r.archived ?? false),
        fork: Boolean(r.isFork ?? r.fork ?? false),
        topics: Array.isArray(r.topics) ? r.topics : [],
        url: r.url || r.html_url || (fullName ? `https://github.com/${fullName}` : ''),
        sizeKb: r.size ?? null,
    };
}

/**
 * Score one candidate against the gap that brought it. 0–100, and the
 * breakdown is returned with it so the number can be argued with:
 *
 *   gapFit       0–40  does the repo's own words name the thing?
 *   maintenance  0–25  was it pushed within the last 30/90/180/365 days?
 *   licence      0–15  permissive 15, weak-permissive 10, copyleft 5, none 0
 *   language     0–10  Python/JS/TS 10, other 5, unknown 3
 *   traction     0–10  stars, a tiebreaker and nothing more
 *
 * An archived repo scores 0 on maintenance and is flagged; a repo whose
 * words never mention the gap is flagged `fit-unconfirmed` so nobody
 * mistakes a number for a match.
 */
function scoreCandidate(repo, gap, { now = new Date() } = {}) {
    const r = normalizeRepo(repo);
    const g = gap || {};

    const hay = squeeze(`${r.fullName} ${r.description} ${r.topics.join(' ')}`);
    const terms = [...new Set([...(g.keywords || []), ...(g.topics || [])].map(squeeze).filter(Boolean))];
    const hits = terms.filter((t) => hay.includes(t));
    const gapFit = Math.min(40, hits.length * 15);

    let maintenance = 0;
    let days = null;
    if (r.pushedAt) {
        const ms = now.getTime() - Date.parse(r.pushedAt);
        if (Number.isFinite(ms)) {
            days = Math.max(0, Math.floor(ms / 86400000));
            if (days <= 30) maintenance = 25;
            else if (days <= 90) maintenance = 20;
            else if (days <= 180) maintenance = 12;
            else if (days <= 365) maintenance = 6;
        }
    }
    if (r.archived) maintenance = 0;

    const lk = r.licenseKey;
    let licence = 0;
    if (lk && PERMISSIVE.has(lk)) licence = 15;
    else if (lk && WEAK_PERMISSIVE.has(lk)) licence = 10;
    else if (lk && COPYLEFT.has(lk)) licence = 5;

    let language = 3;
    if (r.language) language = FIT_LANGUAGE.has(r.language.toLowerCase()) ? 10 : 5;

    let traction = 2;
    if (r.stars >= 1000) traction = 10;
    else if (r.stars >= 200) traction = 8;
    else if (r.stars >= 50) traction = 6;
    else if (r.stars >= 10) traction = 4;

    const flags = [];
    if (r.archived) flags.push('archived');
    if (r.fork) flags.push('fork');
    if (days !== null && days > 365) flags.push('stale');
    if (lk && COPYLEFT.has(lk)) flags.push('copyleft');
    if (!lk) flags.push('no-license');
    if (!hits.length) flags.push('fit-unconfirmed');

    const breakdown = { gapFit, maintenance, licence, language, traction };
    const score = Math.max(0, Math.min(100, gapFit + maintenance + licence + language + traction));
    return { fullName: r.fullName, score, breakdown, flags, daysSincePush: days };
}

/**
 * What a re-scan compares: the things that mean a repo CHANGED, not the
 * things that tick every day. Stars are deliberately outside the hash —
 * they move constantly; `diffWatch` looks at them separately, as traction.
 */
function hashRecord(record) {
    const stable = JSON.stringify({
        fullName: record.fullName,
        pushedAt: record.pushedAt || null,
        licence: record.license || null,
        archived: Boolean(record.archived),
    });
    return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 16);
}

/**
 * Compare two manifests. Adds, removals, and changes worth a look:
 * the record moved (new push, licence change, archived), or stars moved
 * by at least 25% since the last scan.
 */
function diffWatch(previous, next) {
    const before = (previous && previous.candidates) || {};
    const after = (next && next.candidates) || {};
    const added = [];
    const changed = [];
    const unchanged = [];
    const removed = [];

    for (const [name, rec] of Object.entries(after)) {
        const old = before[name];
        if (!old) { added.push(name); continue; }
        const reasons = [];
        if (old.sha !== rec.sha) reasons.push('record');
        const delta = (rec.stars || 0) - (old.stars || 0);
        if (Math.abs(delta) / Math.max(1, old.stars || 1) >= 0.25) reasons.push('traction');
        if (reasons.length) changed.push({ fullName: name, reasons });
        else unchanged.push(name);
    }
    for (const name of Object.keys(before)) {
        if (!after[name]) removed.push(name);
    }
    return { added, changed, removed, unchanged };
}

// ---------------------------------------------------------------------------
// THE NETWORK HALF — every call fails to a reason, never to a throw
// ---------------------------------------------------------------------------

function cleanReason(err) {
    const raw = err && (err.stderr || err.message);
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || 'unknown error');
    const first = text.split('\n').map((s) => s.trim()).filter(Boolean)[0] || 'unknown error';
    return first.slice(0, 200);
}

function ghExec(args, opts = {}) {
    return execFileSync('gh', args, {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: opts.timeout ?? 60000,
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 8 * 1024 * 1024,
    });
}

function ghAvailable(exec = ghExec) {
    try {
        exec(['--version'], { timeout: 10000 });
        return true;
    } catch {
        return false;
    }
}

function runQuery(query, { exec = ghExec } = {}) {
    try {
        const parsed = JSON.parse(exec(['search', ...query.argv]));
        if (!Array.isArray(parsed)) return { ok: false, reason: 'gh returned a non-list', items: [] };
        return { ok: true, items: parsed };
    } catch (err) {
        return { ok: false, reason: cleanReason(err), items: [] };
    }
}

function fetchRepoDetail(fullName, { exec = ghExec } = {}) {
    try {
        return { ok: true, repo: JSON.parse(exec(['api', `repos/${fullName}`])) };
    } catch (err) {
        return { ok: false, reason: cleanReason(err) };
    }
}

/** Is this failure the 30-a-minute search budget, and therefore temporary? */
function isRateLimit(reason) {
    return /rate limit/i.test(String(reason || ''));
}

function sleepMs(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** When the search budget resets (epoch seconds), or null if unreadable. */
function searchResetEpoch(exec = ghExec) {
    try {
        const raw = JSON.parse(exec(['api', 'rate_limit'], { timeout: 15000 }));
        const reset = raw && raw.resources && raw.resources.search && raw.resources.search.reset;
        return Number.isFinite(reset) ? reset : null;
    } catch {
        return null;
    }
}

function readManifest(root = ROOT) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_FILE), 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function writeManifest(root, manifest) {
    const file = path.join(root, MANIFEST_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

function loadConfig(root, configPath = CONFIG_FILE) {
    const file = path.isAbsolute(configPath) ? configPath : path.join(root, configPath);
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || !Array.isArray(parsed.gaps) || !parsed.gaps.length) {
            return { ok: false, reason: `${configPath} names no gaps` };
        }
        return { ok: true, config: parsed };
    } catch (err) {
        return { ok: false, reason: `no watch config at ${configPath} (${err.code || err.message})` };
    }
}

/**
 * Run the whole scan: every gap → every query → dedupe → score → enrich
 * the top `enrichTop` → write the manifest → diff against the last one.
 *
 * `exec` is injectable so the entire pipeline can be tested offline.
 */
function runWatch(options = {}) {
    const {
        root = ROOT,
        configPath = CONFIG_FILE,
        config: givenConfig = null,
        now = new Date(),
        write = true,
        exec = ghExec,
        enrichTop = null,
    } = options;

    const loaded = givenConfig ? { ok: true, config: givenConfig } : loadConfig(root, configPath);
    if (!loaded.ok) return { ok: false, reason: loaded.reason, manifest: null, diff: null };
    const config = loaded.config;

    if (!ghAvailable(exec)) {
        return { ok: false, reason: 'the gh CLI is not installed', manifest: null, diff: null };
    }

    const offers = (config.gaps || []).flatMap((gap) => buildQueries(gap, {
        minStars: config.minStars,
        updatedSince: config.updatedSince,
        perQuery: config.perQuery,
    }));
    if (!offers.length) {
        return { ok: false, reason: 'the watch config names no queries', manifest: null, diff: null };
    }

    const waitForReset = options.waitForReset === true;
    const sleep = typeof options.sleep === 'function' ? options.sleep : sleepMs;

    const gapById = Object.fromEntries((config.gaps || []).map((g) => [g.id, g]));
    const queryRecords = [];
    const found = new Map(); // fullName -> { repo, gap }

    for (const q of offers) {
        let result = runQuery(q, { exec });
        let retried = false;
        // GitHub's search budget is 30 requests a minute. A sweep of many
        // gaps can outrun it — and the failure is TEMPORARY, so wait for
        // the reset and try the query once more instead of losing a gap.
        if (!result.ok && waitForReset && isRateLimit(result.reason)) {
            const reset = searchResetEpoch(exec);
            if (reset !== null) {
                sleep(Math.max(1000, (reset - Date.now() / 1000 + 1) * 1000));
                retried = true;
                result = runQuery(q, { exec });
            }
        }
        const record = { gap: q.gap, label: q.label, ok: result.ok, count: result.items.length };
        if (retried) record.retried = true;
        if (!result.ok) record.reason = result.reason;
        queryRecords.push(record);
        if (!result.ok) continue;
        for (const item of result.items) {
            if (!item || !item.fullName) continue;
            if (!found.has(item.fullName)) found.set(item.fullName, { repo: item, gap: gapById[q.gap] || { id: q.gap } });
        }
    }

    const queriesOk = queryRecords.filter((q) => q.ok).length;
    const partial = queriesOk < queryRecords.length;
    // A run in which nothing answered is not an empty field — it is a
    // failed read, and it must not replace the manifest.
    if (queriesOk === 0) {
        return {
            ok: false,
            reason: `every query failed (${queryRecords.length}): ${queryRecords[0].reason || 'unknown'}`,
            manifest: null,
            diff: null,
            queries: queryRecords,
        };
    }

    let scored = [...found.values()].map(({ repo, gap }) => {
        const s = scoreCandidate(repo, gap, { now });
        return { repo, gap, ...s };
    });
    scored.sort((a, b) => b.score - a.score
        || (b.repo.stargazersCount || 0) - (a.repo.stargazersCount || 0)
        || a.fullName.localeCompare(b.fullName));

    const topN = Number.isFinite(enrichTop) ? enrichTop
        : (Number.isFinite(config.enrichTop) ? config.enrichTop : 10);
    const enriched = [];
    for (let i = 0; i < scored.length; i++) {
        const c = scored[i];
        if (i < topN) {
            const detail = fetchRepoDetail(c.fullName, { exec });
            if (detail.ok) {
                // The API answer is richer — topics especially, which the
                // search listing does not carry and the gap-fit reads.
                const merged = { ...c.repo, ...detail.repo };
                const s = scoreCandidate(merged, c.gap, { now });
                enriched.push({ repo: merged, gap: c.gap, ...s });
                continue;
            }
            enriched.push({ ...c, enrichReason: detail.reason });
        } else {
            enriched.push(c);
        }
    }

    const previous = readManifest(root);
    const prevCandidates = (previous && previous.candidates) || {};
    const candidates = {};
    for (const c of enriched) {
        const r = normalizeRepo(c.repo);
        const record = {
            fullName: r.fullName,
            url: r.url,
            description: r.description,
            gap: c.gap ? c.gap.id : null,
            score: c.score,
            breakdown: c.breakdown,
            flags: c.flags,
            stars: r.stars,
            language: r.language,
            license: r.licenseKey,
            pushedAt: r.pushedAt,
            archived: r.archived,
            topics: r.topics,
        };
        record.sha = hashRecord(record);
        record.firstSeen = (prevCandidates[r.fullName] && prevCandidates[r.fullName].firstSeen) || now.toISOString();
        record.lastSeen = now.toISOString();
        candidates[r.fullName] = record;
    }

    if (partial) {
        // One failed query is not a removal: whatever the previous scan
        // knew and this scan did not see stays, untouched.
        for (const [name, rec] of Object.entries(prevCandidates)) {
            if (!candidates[name]) candidates[name] = rec;
        }
    }

    const manifest = { checkedAt: now.toISOString(), partial, queries: queryRecords, candidates };
    const diff = diffWatch(previous, manifest);
    if (partial) diff.removed = [];
    if (write) writeManifest(root, manifest);

    return { ok: true, partial, manifest, diff, wrote: write, queries: queryRecords };
}

// ---------------------------------------------------------------------------
// THE TABLE — a manifest a person can read
// ---------------------------------------------------------------------------

function renderTable(manifest) {
    const rows = Object.values((manifest && manifest.candidates) || {})
        .sort((a, b) => (b.score || 0) - (a.score || 0) || String(a.fullName).localeCompare(String(b.fullName)));
    if (!rows.length) return '  (no candidates)';

    const header = ['score', 'stars', 'pushed', 'license', 'gap', 'flags', 'full name'];
    const cells = rows.map((r) => [
        String(r.score ?? ''),
        String(r.stars ?? 0),
        r.pushedAt ? String(r.pushedAt).slice(0, 10) : '-',
        r.license || '-',
        r.gap || '-',
        (r.flags && r.flags.length) ? r.flags.join(',') : '-',
        r.fullName,
    ]);
    // Columns size to their own content — a fixed width drifts a row away
    // from its header as soon as one cell is longer than the guess.
    const widths = header.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
    const line = (cols) => `  ${cols.map((c, i) => c.padEnd(widths[i])).join('  ')}`;
    return [line(header), ...cells.map(line)].join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main(argv) {
    const command = argv[0] || 'watch';
    const root = ROOT;

    if (command === 'queries') {
        const loaded = loadConfig(root, CONFIG_FILE);
        if (!loaded.ok) { process.stderr.write(`${loaded.reason}\n`); process.exit(1); }
        const config = loaded.config;
        for (const gap of config.gaps) {
            process.stdout.write(`\n[${gap.id}] ${gap.need || ''}\n`);
            for (const q of buildQueries(gap, {
                minStars: config.minStars, updatedSince: config.updatedSince, perQuery: config.perQuery,
            })) {
                process.stdout.write(`  ${q.label}\n    gh ${['search', ...q.argv].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`);
            }
        }
        return;
    }

    if (command === 'manifest') {
        const manifest = readManifest(root);
        if (!manifest) { process.stderr.write('no manifest yet — run `npm run github:watch` first\n'); process.exit(1); }
        process.stdout.write(`github-watch — checked ${manifest.checkedAt}\n`);
        process.stdout.write(`${renderTable(manifest)}\n`);
        return;
    }

    // watch
    const result = runWatch({
        root,
        now: new Date(),
        write: !argv.includes('--no-write'),
        waitForReset: !argv.includes('--no-wait'),
    });
    if (!result.ok) {
        process.stderr.write(`github-watch: ${result.reason}\n`);
        process.exit(1);
    }
    if (argv.includes('--json')) {
        process.stdout.write(`${JSON.stringify(result.manifest, null, 2)}\n`);
        return;
    }
    const m = result.manifest;
    const d = result.diff;
    process.stdout.write(`github-watch — ${Object.keys(m.candidates).length} candidate(s) across ${m.queries.length} quer${m.queries.length === 1 ? 'y' : 'ies'} — checked ${m.checkedAt}${m.partial ? ' — PARTIAL' : ''}\n`);
    process.stdout.write(`  added ${d.added.length} · changed ${d.changed.length} · removed ${d.removed.length} · unchanged ${d.unchanged.length}\n\n`);
    process.stdout.write(`${renderTable(m)}\n`);
}

module.exports = {
    FIELDS, CONFIG_FILE, MANIFEST_FILE, FIT_LANGUAGE, PERMISSIVE, WEAK_PERMISSIVE, COPYLEFT,
    buildQueries, normalizeRepo, scoreCandidate, hashRecord, diffWatch,
    ghExec, ghAvailable, runQuery, fetchRepoDetail,
    isRateLimit, sleepMs, searchResetEpoch,
    readManifest, writeManifest, loadConfig, runWatch, renderTable,
};

if (require.main === module) main(process.argv.slice(2));
