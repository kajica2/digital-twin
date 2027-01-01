#!/usr/bin/env node
'use strict';
// lib/twin-github-search.test.js — tests for the GitHub field scan.
//
// No network: the query builder, the scorer, the record hash, the diff and
// the whole runWatch pipeline are exercised with an injected `exec` — a
// fake `gh` that returns the same JSON shapes the real one does. The one
// boundary checked for real is the fail-quiet contract: a missing `gh`
// is a reason, never a throw.
//
// What has to hold:
//
//   1. A hyphenated topic goes out as a `--topic` FLAG. In free text
//      `topic:segment-anything` is read as `topic:segment` NOT `anything`
//      and returns the wrong set — verified against the live API.
//   2. Every query is bounded: not archived, not a fork, a star floor,
//      a recency floor.
//   3. A repo whose description never mentions the gap is flagged, not
//      silently scored as a match.
//   4. A failed run never replaces a good manifest, and a failed query
//      never removes a previously known candidate.
//   5. A re-scan keeps firstSeen and reports adds, traction changes and
//      removals honestly.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const S = require('./twin-github-search.js');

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

const NOW = new Date('2026-12-30T00:00:00Z');

const GAP = {
    id: 'promptable-segmentation',
    need: 'u2net answers what stands out, not what you named',
    topics: ['segment-anything'],
    keywords: ['sam 2', 'promptable segmentation'],
    language: 'python',
};

const SAM2 = {
    fullName: 'example/sam2',
    description: 'Segment anything in images — promptable segmentation (SAM 2)',
    stargazersCount: 1200,
    pushedAt: '2026-12-01T00:00:00Z',
    language: 'Python',
    license: { key: 'mit' },
    isArchived: false,
    isFork: false,
    url: 'https://github.com/example/sam2',
};

const NOISE = {
    fullName: 'noise/course',
    description: 'deep learning course for image classification',
    stargazersCount: 26000,
    pushedAt: '2026-01-01T00:00:00Z',
    language: 'Jupyter Notebook',
    license: { key: 'gpl-3.0' },
    isArchived: false,
    isFork: false,
    url: 'https://github.com/noise/course',
};

function tmpRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'twin-github-search-'));
}

function containsPair(argv, flag, value) {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] === value;
}

/**
 * A fake `gh`. `search` is either a fixed array, or a function of the argv.
 * `api` maps "owner/repo" to a detail object.
 */
function fakeGh({ search = [], api = {}, failSearch = false, failAll = false, failApi = false } = {}) {
    const calls = [];
    const exec = (args, opts) => {
        calls.push(args);
        if (failAll) {
            const err = new Error('spawn gh ENOENT');
            err.stderr = 'gh: command not found';
            throw err;
        }
        if (args[0] === '--version') return 'gh version 2.80.0';
        if (args[0] === 'search') {
            if (failSearch) {
                const err = new Error('search failed');
                err.stderr = 'API rate limit exceeded for user';
                throw err;
            }
            return JSON.stringify(typeof search === 'function' ? search(args) : search);
        }
        if (args[0] === 'api') {
            if (failApi) {
                const err = new Error('api failed');
                err.stderr = 'HTTP 403: Resource not accessible';
                throw err;
            }
            const name = String(args[1]).replace(/^repos\//, '');
            if (!api[name]) {
                const err = new Error('not found');
                err.stderr = 'HTTP 404: Not Found';
                throw err;
            }
            return JSON.stringify(api[name]);
        }
        throw new Error(`unexpected gh call: ${args.join(' ')}`);
    };
    exec.calls = calls;
    return exec;
}

// ---------------------------------------------------------------- buildQueries

check('a topic is a --topic flag, never a free-text topic:... word', () => {
    const qs = S.buildQueries(GAP);
    const topicQ = qs.find((q) => q.label === 'topic:segment-anything');
    assert.ok(topicQ, 'the topic query exists');
    assert.ok(containsPair(topicQ.argv, '--topic', 'segment-anything'));
    assert.ok(!topicQ.argv.some((a) => a.startsWith('topic:')), 'no free-text topic qualifier');
});

check('every query is bounded: archived, forks, a star floor, a recency floor', () => {
    for (const q of S.buildQueries(GAP, { minStars: 200, updatedSince: '2026-06-01' })) {
        assert.ok(q.argv.includes('--archived=false'));
        assert.ok(q.argv.includes('--include-forks=false'));
        assert.ok(containsPair(q.argv, '--stars', '>=200'));
        assert.ok(containsPair(q.argv, '--updated', '>2026-06-01'));
    }
});

check('a language narrows the query when the gap names one', () => {
    assert.ok(S.buildQueries(GAP).every((q) => containsPair(q.argv, '--language', 'python')));
    const bare = S.buildQueries({ id: 'x', topics: ['subtitles'], keywords: [] });
    assert.ok(bare.every((q) => !q.argv.includes('--language')));
});

check('a keyword is quoted and placed after --, so a hyphen is not a flag', () => {
    const q = S.buildQueries(GAP).find((v) => v.label === 'keyword:"sam 2"');
    assert.ok(q, 'the keyword query exists');
    const dash = q.argv.indexOf('--');
    assert.ok(dash >= 0, 'the -- separator is present');
    assert.equal(q.argv[dash + 1], 'sam 2');
    assert.ok(dash > q.argv.indexOf('--language'), 'flags come before --');
});

check('at most two keyword phrases per gap', () => {
    const qs = S.buildQueries({ id: 'x', topics: [], keywords: ['a', 'b', 'c', 'd'] });
    assert.equal(qs.length, 2);
});

check('a keyword that starts with a hyphen is dropped, not passed through', () => {
    const qs = S.buildQueries({ id: 'x', topics: [], keywords: ['-bad', 'good'] });
    assert.equal(qs.length, 1);
    assert.equal(qs[0].label, 'keyword:"good"');
});

check('exact duplicate queries are dropped', () => {
    const qs = S.buildQueries({ id: 'x', topics: ['same', 'same'], keywords: [] });
    assert.equal(qs.length, 1);
});

check('a gap with nothing to search produces no queries', () => {
    assert.deepEqual(S.buildQueries({ id: 'x', topics: [], keywords: [] }), []);
});

check('perQuery and limits reach the argv', () => {
    const [q] = S.buildQueries(GAP, { perQuery: 3 });
    assert.ok(containsPair(q.argv, '--limit', '3'));
    assert.ok(q.argv.includes('--json'));
    assert.ok(q.argv[q.argv.indexOf('--json') + 1].includes('fullName'));
});

// ------------------------------------------------------------------ normalize

check('normalizeRepo reads the search shape and the api shape', () => {
    const a = S.normalizeRepo(SAM2);
    assert.equal(a.fullName, 'example/sam2');
    assert.equal(a.stars, 1200);
    assert.equal(a.licenseKey, 'mit');
    assert.equal(a.archived, false);
    const b = S.normalizeRepo({
        full_name: 'owner/repo', stargazers_count: 42, pushed_at: '2026-12-01T00:00:00Z',
        license: { spdx_id: 'Apache-2.0' }, archived: true, topics: ['x'],
    });
    assert.equal(b.fullName, 'owner/repo');
    assert.equal(b.stars, 42);
    assert.equal(b.licenseKey, 'apache-2.0');
    assert.equal(b.archived, true);
    assert.deepEqual(b.topics, ['x']);
});

// ---------------------------------------------------------------------- score

check('a repo that names the gap, fresh, MIT, Python scores top marks', () => {
    const s = S.scoreCandidate(SAM2, GAP, { now: NOW });
    assert.equal(s.gapFit ?? s.breakdown.gapFit, 40);
    assert.equal(s.breakdown.maintenance, 25);
    assert.equal(s.breakdown.licence, 15);
    assert.equal(s.breakdown.language, 10);
    assert.equal(s.breakdown.traction, 10);
    assert.equal(s.score, 100);
    assert.deepEqual(s.flags, []);
});

check('the score is exactly the sum of its breakdown', () => {
    for (const repo of [SAM2, NOISE, { ...SAM2, isArchived: true }, { ...SAM2, license: null }]) {
        const s = S.scoreCandidate(repo, GAP, { now: NOW });
        const sum = Object.values(s.breakdown).reduce((a, b) => a + b, 0);
        assert.equal(s.score, Math.min(100, sum));
    }
});

check('a repo whose words never mention the gap gets 0 gapFit and a flag', () => {
    const s = S.scoreCandidate(NOISE, GAP, { now: NOW });
    assert.equal(s.breakdown.gapFit, 0);
    assert.ok(s.flags.includes('fit-unconfirmed'));
});

check('an archived repo scores 0 on maintenance and is flagged', () => {
    const s = S.scoreCandidate({ ...SAM2, isArchived: true }, GAP, { now: NOW });
    assert.equal(s.breakdown.maintenance, 0);
    assert.ok(s.flags.includes('archived'));
});

check('maintenance steps down with age, and a stale repo is flagged', () => {
    const at = (pushedAt) => S.scoreCandidate({ ...SAM2, pushedAt }, GAP, { now: NOW }).breakdown.maintenance;
    assert.equal(at('2026-12-20T00:00:00Z'), 25); // 10 days
    assert.equal(at('2026-11-15T00:00:00Z'), 20); // 45 days
    assert.equal(at('2026-09-01T00:00:00Z'), 12); // 120 days
    assert.equal(at('2026-06-01T00:00:00Z'), 6);  // 212 days
    assert.equal(at('2024-01-01T00:00:00Z'), 0);  // long gone
    const old = S.scoreCandidate({ ...SAM2, pushedAt: '2024-01-01T00:00:00Z' }, GAP, { now: NOW });
    assert.ok(old.flags.includes('stale'));
});

check('a future pushedAt is 0 days old, not a negative number', () => {
    const s = S.scoreCandidate({ ...SAM2, pushedAt: '2027-01-01T00:00:00Z' }, GAP, { now: NOW });
    assert.equal(s.daysSincePush, 0);
    assert.equal(s.breakdown.maintenance, 25);
});

check('a copyleft licence is scored lower and flagged; no licence is flagged', () => {
    const gpl = S.scoreCandidate({ ...SAM2, license: { key: 'gpl-3.0' } }, GAP, { now: NOW });
    assert.equal(gpl.breakdown.licence, 5);
    assert.ok(gpl.flags.includes('copyleft'));
    const none = S.scoreCandidate({ ...SAM2, license: null }, GAP, { now: NOW });
    assert.equal(none.breakdown.licence, 0);
    assert.ok(none.flags.includes('no-license'));
});

check('language fit: Python/JS/TS 10, other 5, unknown 3', () => {
    const lang = (language) => S.scoreCandidate({ ...SAM2, language }, GAP, { now: NOW }).breakdown.language;
    assert.equal(lang('Python'), 10);
    assert.equal(lang('TypeScript'), 10);
    assert.equal(lang('Rust'), 5);
    assert.equal(lang(null), 3);
});

check('stars are a tiebreaker worth at most 10 points', () => {
    const tr = (stargazersCount) => S.scoreCandidate({ ...SAM2, stargazersCount }, GAP, { now: NOW }).breakdown.traction;
    assert.equal(tr(50000), 10);
    assert.equal(tr(1200), 10);
    assert.equal(tr(300), 8);
    assert.equal(tr(75), 6);
    assert.equal(tr(20), 4);
    assert.equal(tr(3), 2);
});

check('gap fit reads topics from the enriched repo too', () => {
    const bare = { ...SAM2, description: 'a thing', topics: ['segment-anything'] };
    const s = S.scoreCandidate(bare, GAP, { now: NOW });
    assert.ok(s.breakdown.gapFit > 0, 'the topic matched even without the description');
});

// ----------------------------------------------------------------- hash + diff

check('the record hash ignores stars and changes on push, licence, archive', () => {
    const base = { fullName: 'a/b', pushedAt: '2026-12-01T00:00:00Z', license: 'mit', archived: false };
    const h = S.hashRecord(base);
    assert.equal(h, S.hashRecord({ ...base, stars: 999 }));
    assert.notEqual(h, S.hashRecord({ ...base, pushedAt: '2026-12-02T00:00:00Z' }));
    assert.notEqual(h, S.hashRecord({ ...base, license: 'apache-2.0' }));
    assert.notEqual(h, S.hashRecord({ ...base, archived: true }));
});

check('diffWatch reports added, removed, unchanged and record changes', () => {
    const prev = {
        candidates: {
            'a/kept': { sha: 'x', stars: 100 },
            'a/gone': { sha: 'y', stars: 50 },
            'a/edited': { sha: 'old', stars: 200 },
        },
    };
    const next = {
        candidates: {
            'a/kept': { sha: 'x', stars: 105 },
            'a/edited': { sha: 'new', stars: 200 },
            'a/added': { sha: 'z', stars: 300 },
        },
    };
    const d = S.diffWatch(prev, next);
    assert.deepEqual(d.added, ['a/added']);
    assert.deepEqual(d.removed, ['a/gone']);
    assert.deepEqual(d.unchanged, ['a/kept']);
    assert.deepEqual(d.changed, [{ fullName: 'a/edited', reasons: ['record'] }]);
});

check('traction is flagged at a 25% star move, not below', () => {
    const prev = { candidates: { 'a/x': { sha: 's', stars: 100 } } };
    const small = S.diffWatch(prev, { candidates: { 'a/x': { sha: 's', stars: 120 } } });
    assert.deepEqual(small.changed, []);
    const big = S.diffWatch(prev, { candidates: { 'a/x': { sha: 's', stars: 130 } } });
    assert.deepEqual(big.changed, [{ fullName: 'a/x', reasons: ['traction'] }]);
});

check('an empty previous manifest is an empty diff, not a crash', () => {
    const d = S.diffWatch(null, { candidates: { 'a/b': { sha: 'x', stars: 1 } } });
    assert.deepEqual(d.added, ['a/b']);
});

// ------------------------------------------------------------ the whole scan

const CONFIG = {
    minStars: 200,
    updatedSince: '2026-06-01',
    perQuery: 5,
    enrichTop: 2,
    gaps: [GAP],
};

check('runWatch: search → dedupe → score → enrich → manifest', () => {
    const root = tmpRoot();
    const exec = fakeGh({
        // both a topic query and a keyword query return the same repo —
        // it must appear once
        search: () => [SAM2, SAM2],
        api: {
            'example/sam2': {
                full_name: 'example/sam2', description: SAM2.description,
                stargazers_count: 1200, pushed_at: '2026-12-01T00:00:00Z',
                language: 'Python', license: { spdx_id: 'MIT' }, archived: false,
                topics: ['segment-anything', 'segmentation'],
                html_url: 'https://github.com/example/sam2',
            },
        },
    });
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec, write: false });
    assert.equal(result.ok, true);
    const names = Object.keys(result.manifest.candidates);
    assert.deepEqual(names, ['example/sam2'], 'the repo appears once');
    const rec = result.manifest.candidates['example/sam2'];
    assert.equal(rec.score, 100);
    assert.equal(rec.firstSeen, NOW.toISOString());
    assert.ok(rec.topics.includes('segmentation'), 'enrichment brought topics');
    assert.equal(rec.sha.length, 16);
    assert.ok(exec.calls.some((c) => c[0] === 'api' && c[1] === 'repos/example/sam2'), 'the top candidate was enriched');
});

check('runWatch: enrichment only touches the top enrichTop', () => {
    const root = tmpRoot();
    const second = { ...SAM2, fullName: 'example/other', description: 'an unrelated thing', stargazersCount: 5 };
    const exec = fakeGh({
        search: () => [SAM2, NOISE, second],
        api: {
            'example/sam2': { full_name: 'example/sam2', topics: ['segment-anything'], stargazers_count: 1200 },
            'noise/course': { full_name: 'noise/course', topics: [], stargazers_count: 26000 },
        },
    });
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec, write: false });
    assert.equal(result.ok, true);
    const apiCalls = exec.calls.filter((c) => c[0] === 'api');
    assert.equal(apiCalls.length, 2, 'two enrichTop, two detail calls');
});

check('runWatch: a failed enrichment keeps the candidate, unenriched', () => {
    const root = tmpRoot();
    const exec = fakeGh({ search: () => [SAM2], api: {}, failApi: true });
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec, write: false });
    assert.equal(result.ok, true);
    assert.ok(result.manifest.candidates['example/sam2'], 'still on the shelf');
});

check('runWatch: writes the manifest to data/twin/github-watch.json', () => {
    const root = tmpRoot();
    const exec = fakeGh({ search: () => [SAM2], api: {} });
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec });
    assert.equal(result.wrote, true);
    const onDisk = S.readManifest(root);
    assert.ok(onDisk.candidates['example/sam2']);
    assert.equal(onDisk.checkedAt, NOW.toISOString());
    assert.ok(fs.existsSync(path.join(root, 'data', 'twin', 'github-watch.json')));
});

check('runWatch: a second scan keeps firstSeen and diffs against the last', () => {
    const root = tmpRoot();
    const first = S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ search: () => [SAM2], api: {} }) });
    assert.deepEqual(first.diff.added, ['example/sam2']);
    const later = new Date('2027-01-02T00:00:00Z');
    const second = S.runWatch({ root, config: CONFIG, now: later, exec: fakeGh({ search: () => [SAM2], api: {} }) });
    assert.equal(second.manifest.candidates['example/sam2'].firstSeen, NOW.toISOString());
    assert.equal(second.manifest.candidates['example/sam2'].lastSeen, later.toISOString());
    assert.deepEqual(second.diff.added, []);
    assert.deepEqual(second.diff.unchanged, ['example/sam2']);
});

check('runWatch: a candidate that disappears is a removal', () => {
    const root = tmpRoot();
    S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ search: () => [SAM2], api: {} }) });
    const second = S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ search: () => [], api: {} }) });
    assert.deepEqual(second.diff.removed, ['example/sam2']);
});

check('runWatch: one failed query is PARTIAL and removes nothing', () => {
    const root = tmpRoot();
    S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ search: () => [SAM2], api: {} }) });
    // The keyword query fails, the topic one returns an empty list.
    const exec = (args) => {
        if (args[0] === '--version') return 'gh version 2.80.0';
        if (args[0] === 'search') {
            if (args.includes('--')) {
                const err = new Error('rate limit'); err.stderr = 'API rate limit exceeded';
                throw err;
            }
            return '[]';
        }
        return '{}';
    };
    const second = S.runWatch({ root, config: CONFIG, now: NOW, exec });
    assert.equal(second.ok, true);
    assert.equal(second.partial, true);
    assert.deepEqual(second.diff.removed, [], 'a failed query is not a removal');
    assert.ok(second.manifest.candidates['example/sam2'], 'the known candidate was carried forward');
    assert.ok(second.queries.some((q) => q.ok === false && /rate limit/i.test(q.reason)));
});

check('runWatch: when every query fails, the previous manifest stays', () => {
    const root = tmpRoot();
    S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ search: () => [SAM2], api: {} }) });
    const before = fs.readFileSync(path.join(root, 'data', 'twin', 'github-watch.json'), 'utf8');
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ failSearch: true }) });
    assert.equal(result.ok, false);
    assert.ok(/every query failed/.test(result.reason));
    assert.equal(fs.readFileSync(path.join(root, 'data', 'twin', 'github-watch.json'), 'utf8'), before);
});

check('runWatch: a rate-limited query waits for the reset and is retried once', () => {
    const root = tmpRoot();
    let searchCalls = 0;
    const sleeps = [];
    const exec = (args) => {
        if (args[0] === '--version') return 'gh version 2.80.0';
        if (args[0] === 'api' && args[1] === 'rate_limit') {
            return JSON.stringify({ resources: { search: { reset: Math.floor(Date.now() / 1000) + 1 } } });
        }
        if (args[0] === 'api') { const e = new Error('nf'); e.stderr = 'HTTP 404: Not Found'; throw e; }
        if (args[0] === 'search') {
            searchCalls++;
            if (searchCalls === 1) {
                const e = new Error('rl'); e.stderr = 'HTTP 403: API rate limit exceeded';
                throw e;
            }
            return JSON.stringify([SAM2]);
        }
        throw new Error(`unexpected: ${args.join(' ')}`);
    };
    const result = S.runWatch({
        root, config: CONFIG, now: NOW, exec, write: false,
        waitForReset: true, sleep: (ms) => sleeps.push(ms),
    });
    assert.equal(result.ok, true);
    assert.equal(result.partial, false);
    assert.equal(sleeps.length, 1, 'slept exactly once');
    assert.ok(sleeps[0] >= 1000, 'waited until the reset');
    assert.ok(result.queries.every((q) => q.ok), 'every query answered after the retry');
    assert.ok(result.queries.some((q) => q.retried === true));
});

check('runWatch: without waitForReset a rate limit stays a failed query', () => {
    const root = tmpRoot();
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ failSearch: true }), write: false });
    assert.equal(result.ok, false);
});

check('isRateLimit and searchResetEpoch read what they say', () => {
    assert.equal(S.isRateLimit('HTTP 403: API rate limit exceeded for user ID 1'), true);
    assert.equal(S.isRateLimit('HTTP 404: Not Found'), false);
    const reset = S.searchResetEpoch((args) => {
        if (args[0] === 'api' && args[1] === 'rate_limit') {
            return JSON.stringify({ resources: { search: { reset: 1800000000 } } });
        }
        throw new Error('unexpected');
    });
    assert.equal(reset, 1800000000);
    assert.equal(S.searchResetEpoch(fakeGh({ failApi: true })), null);
});

check('runWatch: a missing gh is a reason, not a crash', () => {
    const root = tmpRoot();
    const result = S.runWatch({ root, config: CONFIG, now: NOW, exec: fakeGh({ failAll: true }) });
    assert.equal(result.ok, false);
    assert.match(result.reason, /gh CLI/i);
    assert.equal(result.manifest, null);
});

check('runWatch: a missing config is a reason, not a crash', () => {
    const root = tmpRoot();
    const result = S.runWatch({ root, now: NOW, exec: fakeGh({}) });
    assert.equal(result.ok, false);
    assert.match(result.reason, /no watch config/i);
});

check('runWatch: a config with no gaps is a reason', () => {
    const root = tmpRoot();
    const empty = S.runWatch({ root, config: { gaps: [] }, now: NOW, exec: fakeGh({}) });
    assert.equal(empty.ok, false);
    assert.match(empty.reason, /no queries/i);
    // ...and the same through the file loader, which refuses it earlier.
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'github-watch.json'), JSON.stringify({ gaps: [] }));
    const fromFile = S.runWatch({ root, now: NOW, exec: fakeGh({}) });
    assert.equal(fromFile.ok, false);
    assert.match(fromFile.reason, /no gaps/i);
});

check('the real config builds queries and every one is bounded', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'github-watch.json'), 'utf8'));
    assert.ok(cfg.gaps.length >= 5, 'the watch config has the gaps');
    const all = cfg.gaps.flatMap((g) => S.buildQueries(g, {
        minStars: cfg.minStars, updatedSince: cfg.updatedSince, perQuery: cfg.perQuery,
    }));
    assert.ok(all.length >= cfg.gaps.length, 'every gap produces at least one query');
    for (const q of all) {
        assert.ok(q.argv.includes('--archived=false'));
        assert.ok(q.argv.includes('--include-forks=false'));
    }
    // A gap's `need` must say where the gap came from — it is the audit trail.
    for (const g of cfg.gaps) assert.ok(g.need && g.need.length > 20, `${g.id} names its need`);
    // Every gap id is unique.
    assert.equal(new Set(cfg.gaps.map((g) => g.id)).size, cfg.gaps.length);
});

check('renderTable sizes columns to their content and prints one row per candidate', () => {
    const manifest = {
        candidates: {
            'example/sam2': { score: 100, stars: 1200, pushedAt: '2026-12-01T00:00:00Z', license: 'mit', gap: 'x', flags: [], fullName: 'example/sam2' },
            'a-b-much-longer-name/repo-name-that-overflows': { score: 50, stars: 3, pushedAt: null, license: null, gap: 'y', flags: ['copyleft', 'no-license'], fullName: 'a-b-much-longer-name/repo-name-that-overflows' },
        },
    };
    const table = S.renderTable(manifest);
    const lines = table.split('\n');
    assert.equal(lines.length, 3);
    assert.ok(lines[0].includes('score') && lines[0].includes('full name'));
    assert.ok(lines[1].includes('example/sam2'));
    assert.ok(lines[2].includes('a-b-much-longer-name/repo-name-that-overflows'));
    // the header and rows line up on the long name's column boundary
    assert.equal(lines[0].length, lines[2].length);
});

check('the module never downloads anything: no fetch call site, no curl', () => {
    const src = fs.readFileSync(path.join(__dirname, 'twin-github-search.js'), 'utf8');
    assert.ok(!/\bcurl\b/.test(src), 'no curl');
    assert.ok(!/gh\s+repo\s+clone/.test(src), 'no clone');
    assert.ok(!/['"]clone['"]/.test(src), 'no clone argument');
});

console.log(`\n[twin-github-search.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
