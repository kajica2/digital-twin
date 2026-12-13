#!/usr/bin/env node
'use strict';
// lib/twin-github.test.js — tests for the GitHub handshake.
//
// No network: the parts that talk to GitHub are exercised through their
// pure halves (the issue body, the manifest), and the networked parts are
// checked for the property that matters most — that they FAIL QUIETLY.
//
// What has to hold:
//
//   1. The issue body carries the whole handoff contract: goal,
//      acceptance, evidence, status, and the journal. An issue that drops
//      the acceptance criteria is a handoff nobody can pick up.
//   2. The manifest tracks scripts by content hash, so only what CHANGED
//      is offered again.
//   3. A missing `gh` is a reason, not a crash: the twin keeps working
//      when GitHub is not there.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const GH = require('./twin-github.js');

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

function tmpRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-github-'));
    fs.mkdirSync(path.join(dir, 'data', 'twin'), { recursive: true });
    return dir;
}

const SAMPLE = {
    id: 'h-0001-abc123',
    goal: 'Re-run the deploy-test loop against the deployed URL',
    owner: 'SWR-Twin',
    status: 'done',
    acceptance: ['the landing spec passes against the deployed URL'],
    evidence: ['e2e/artifacts/landing-deploy.png'],
    evidenceFound: ['e2e/artifacts/landing-deploy.png'],
    journal: [
        { t: '2026-12-13T02:00:00Z', kind: 'claim', text: 'claimed by agent@mac' },
        { t: '2026-12-13T02:10:00Z', kind: 'exec', text: '$ npm run e2e:landing → exit 0' },
    ],
};

// ------------------------------------------------------------- the issue body

check('the issue body carries the whole contract', () => {
    const body = GH.issueBody(SAMPLE, null);
    assert.ok(body.includes('Re-run the deploy-test loop'));
    assert.ok(body.includes('the landing spec passes against the deployed URL'));
    assert.ok(body.includes('e2e/artifacts/landing-deploy.png'));
    assert.ok(body.includes('h-0001-abc123'));
    assert.ok(body.includes('SWR-Twin'));
});

check('the issue body carries the journal, so the run can be read', () => {
    const body = GH.issueBody(SAMPLE, null);
    assert.ok(body.includes('claimed by agent@mac'));
    assert.ok(body.includes('npm run e2e:landing'));
});

check('the review rides along with the handoff', () => {
    const body = GH.issueBody(SAMPLE, { text: 'LESSONS:\n  · one command at a time' });
    assert.ok(body.includes('Self-improvement review'));
    assert.ok(body.includes('one command at a time'));
});

check('a handoff with no acceptance says so, rather than nothing', () => {
    const body = GH.issueBody({ ...SAMPLE, acceptance: [], evidence: [] }, null);
    assert.ok(body.includes('(not stated)'));
});

// ----------------------------------------------------------------- the manifest

check('the manifest tracks scripts by content hash', () => {
    const root = tmpRoot();
    GH.writeManifest(root, { 'scripts/a.py': 'sha-aaa' });
    const read = GH.readManifest(root);
    assert.equal(read['scripts/a.py'], 'sha-aaa');
});

check('a manifest that does not exist reads as empty, not as an error', () => {
    const root = tmpRoot();
    assert.deepEqual(GH.readManifest(root), {});
});

check('the scripts on disk are listed for the next term', () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'data', 'twin', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'twin', 'scripts', 'check.py'), '#!/usr/bin/env python3\n');
    fs.writeFileSync(path.join(root, 'data', 'twin', 'scripts', 'notes.txt'), 'not a script');
    const scripts = GH.availableScripts(root);
    assert.deepEqual(scripts, [path.join('data', 'twin', 'scripts', 'check.py')]);
});

// ------------------------------------------------------------- failing quietly

check('a missing gh is a reason, not a crash', () => {
    const previous = process.env.PATH;
    process.env.PATH = '/nonexistent';
    try {
        assert.equal(GH.ghAvailable(), false);
        const published = GH.publishHandoff(SAMPLE, { repo: 'kajica2/digital-twin' });
        assert.equal(published.ok, false);
        assert.ok(published.reason, 'the reason is a sentence');
        const fetched = GH.fetchScripts({ repo: 'kajica2/digital-twin' });
        assert.equal(fetched.ok, false);
        assert.deepEqual(fetched.updated, []);
    } finally {
        process.env.PATH = previous;
    }
});

check('a missing repository is a reason, not a crash', () => {
    const published = GH.publishHandoff(SAMPLE, { repo: null });
    assert.equal(published.ok, false);
    assert.ok(/repository/i.test(published.reason));
});

console.log(`\n[twin-github.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
