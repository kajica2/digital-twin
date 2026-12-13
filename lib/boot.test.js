#!/usr/bin/env node
// lib/boot.test.js — the pure half of lib/boot.js.
//
// No launchd, no browser, no network, no git. Everything that decides
// something (flag parsing, the launchd state reader, which agents a
// pull needs to reload) is a pure function precisely so it can be
// tested here: the boot agent runs at login, where a failure is
// expensive to notice and impossible to debug by hand.
//
// The bug this file exists for
// ----------------------------
// bin/boot.sh ran at login for months and never worked:
//
//   /bin/bash: .../bin/boot.sh: Operation not permitted   (exit 126)
//
// launchd's spawn context cannot read anything under $HOME/Documents
// (per-binary TCC grant; bash has none). `launchctl print` said
// `state = not running` and the only trace was in a log nobody read.
// So the boot sequence moved to Node — and the first assertion below
// is that the old bash entry point is gone, because a second boot path
// that silently fails is exactly how this hid for so long.

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
    REPO, AGENTS, formatStamp, dayKey,
    parseLaunchctlState, reloadTargets, parseArgs, usage,
    renderServerPlist, installServerPlist,
} = require('./boot.js');

let passed = 0;
const failures = [];

function check(name, fn) {
    try {
        fn();
        passed += 1;
        process.stdout.write(`ok   ${name}\n`);
    } catch (err) {
        failures.push({ name, err });
        process.stdout.write(`FAIL ${name}\n`);
    }
}

// ---------------------------------------------------------------------------
// 1. the old entry point is gone (one boot path, not two)
// ---------------------------------------------------------------------------
check('bin/boot.sh is gone — lib/boot.js is the only boot path', () => {
    const old = path.join(REPO, 'bin', 'boot.sh');
    assert.strictEqual(fs.existsSync(old), false, `${old} still exists`);
});

check('lib/boot.js exists where the launcher shim points', () => {
    assert.strictEqual(fs.existsSync(path.join(REPO, 'lib', 'boot.js')), true);
});

check('bin/auto-update.sh delegates to lib/boot.js --update-only', () => {
    const text = fs.readFileSync(path.join(REPO, 'bin', 'auto-update.sh'), 'utf8');
    assert.ok(text.includes('lib/boot.js'), 'no reference to lib/boot.js');
    assert.ok(text.includes('--update-only'), 'not invoked with --update-only');
});

// ---------------------------------------------------------------------------
// 2. timestamps and the log file name
// ---------------------------------------------------------------------------
check('formatStamp pads every field', () => {
    const d = new Date(2026, 0, 5, 4, 7, 9);
    assert.strictEqual(formatStamp(d), '2026-01-05 04:07:09');
});

check('formatStamp round-trips a two-digit month and day', () => {
    assert.strictEqual(formatStamp(new Date(2026, 11, 31, 23, 59, 59)), '2026-12-31 23:59:59');
});

check('dayKey is YYYYMMDD with no separators', () => {
    assert.strictEqual(dayKey(new Date(2026, 9, 25, 4, 40, 0)), '20261025');
});

// ---------------------------------------------------------------------------
// 3. the launchd state reader
// ---------------------------------------------------------------------------
const PRINT_RUNNING = `gui/501/com.kaidjuric.digital-twin.server = {
\tactive count = 1
\tpath = /Users/x/Library/LaunchAgents/com.kaidjuric.digital-twin.server.plist
\tstate = running

\tprogram = /bin/bash
\targuments = {
\t\t/bin/bash
\t}
}`;

check('parseLaunchctlState reads "running"', () => {
    assert.strictEqual(parseLaunchctlState(PRINT_RUNNING), 'running');
});

check('parseLaunchctlState reads "not running"', () => {
    assert.strictEqual(parseLaunchctlState('\tstate = not running\n'), 'not running');
});

check('parseLaunchctlState does not match a nested/indented "state" in another line', () => {
    // `state = active` appears inside endpoints; the first `state =`
    // in launchctl's own output is the agent's. Assert it picks the
    // first one rather than the last.
    const text = '\tstate = running\n\t\tstate = active\n\t\tstate = active\n';
    assert.strictEqual(parseLaunchctlState(text), 'running');
});

check('parseLaunchctlState is null for absent output', () => {
    assert.strictEqual(parseLaunchctlState(null), null);
    assert.strictEqual(parseLaunchctlState(undefined), null);
    assert.strictEqual(parseLaunchctlState(''), null);
});

check('parseLaunchctlState is null when there is no state line', () => {
    assert.strictEqual(parseLaunchctlState('Could not find service\n'), null);
});

check('parseLaunchctlState trims the value', () => {
    assert.strictEqual(parseLaunchctlState('  state =   waiting   \n'), 'waiting');
});

// ---------------------------------------------------------------------------
// 4. which agents a pull has to reload
// ---------------------------------------------------------------------------
check('a changed serve.js reloads the server', () => {
    assert.deepStrictEqual(reloadTargets(['lib/serve.js']),
        ['com.kaidjuric.digital-twin.server']);
});

check('a changed API router reloads the server', () => {
    // The router is loaded ONCE at server start. A pull that changes the
    // routes but not serve.js leaves a server answering with the old
    // routes — the exact "old module in memory" trap, one directory down.
    assert.deepStrictEqual(reloadTargets(['lib/api/router.mjs']),
        ['com.kaidjuric.digital-twin.server']);
});

check('a changed handoff route reloads the server', () => {
    assert.deepStrictEqual(reloadTargets(['lib/api/handoff-routes.mjs']),
        ['com.kaidjuric.digital-twin.server']);
});

check('a changed handoff contract reloads BOTH the server and the agent', () => {
    // They read the same contract, so they change together. Each label
    // appears ONCE — a file that two agents read must not reload twice.
    assert.deepStrictEqual(reloadTargets(['lib/twin-handoff.js']), [
        'com.kaidjuric.digital-twin.server',
        'com.kaidjuric.digital-twin.agent',
    ]);
});

check('a changed incentive ledger reloads the agent', () => {
    assert.deepStrictEqual(reloadTargets(['lib/twin-incentive.js']),
        ['com.kaidjuric.digital-twin.agent']);
});

check('an agent is never listed twice for one pull', () => {
    const labels = reloadTargets([
        'lib/serve.js',
        'lib/api/router.mjs',
        'lib/api/handoff-routes.mjs',
        'lib/twin-handoff.js',
        'lib/twin-provider.js',
    ]);
    assert.deepStrictEqual(labels.length, new Set(labels).size);
});

// ---------------------------------------------------------------------------
// 4b. the server's LaunchAgent is rendered from the repo
// ---------------------------------------------------------------------------
// The plist used to live only in ~/Library/LaunchAgents, so the server's
// configuration was untracked — and it HAD drifted: it bound the server
// to loopback while the swarm dashboard's QR encodes the LAN address,
// so the QR pointed at an address nothing was listening on.
//
// These checks make the template the source of truth.
check('the server plist renders from the template in the repo', () => {
    const rendered = renderServerPlist({
        root: REPO, node: '/usr/local/bin/node', port: 5173,
    });
    assert.ok(rendered.ok, rendered.detail);
    assert.ok(!rendered.body.includes('__NODE__'), 'the node path was not filled in');
    assert.ok(!rendered.body.includes('__REPO__'), 'the repo path was not filled in');
    assert.ok(!rendered.body.includes('__HOME__'), 'the home path was not filled in');
    assert.ok(!rendered.body.includes('__PORT__'), 'the port was not filled in');
});

check('the rendered plist binds on every interface, for the QR', () => {
    const rendered = renderServerPlist({ root: REPO, node: '/usr/local/bin/node' });
    // The QR encodes the LAN address, so the server has to LISTEN there.
    assert.ok(rendered.body.includes('<string>0.0.0.0</string>'),
        'the server does not bind on every interface — the QR points at the LAN address');
});

check('the rendered plist carries no admin key', () => {
    const rendered = renderServerPlist({ root: REPO, node: '/usr/local/bin/node' });
    // The key lives outside the repo, with owner-only permissions. A key
    // in a tracked plist would be a key in a public repo.
    //
    // The COMMENT is allowed to NAME the default key — that is
    // documentation, and it is what a reader needs to see. What must
    // not appear is a key in a VALUE, so the comments come out first.
    const values = rendered.body.replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(!/AIza|dev-admin-key/.test(values),
        'the rendered plist carries a key in a value');
});

check('the rendered plist names the right label and port', () => {
    const rendered = renderServerPlist({ root: REPO, node: '/usr/local/bin/node', port: 5199 });
    assert.ok(rendered.body.includes('com.kaidjuric.digital-twin.server'));
    assert.ok(rendered.body.includes('<string>5199</string>'));
});

check('an unrelated file reloads nothing', () => {
    assert.deepStrictEqual(reloadTargets(['pages/landing.html', 'README.md']), []);
});

check('several changed files reload several agents', () => {
    const labels = reloadTargets(['lib/chart-watcher.js', 'lib/reel-watcher.js']);
    assert.deepStrictEqual(labels, [
        'com.kaidjuric.digital-twin.chart-watcher',
        'com.kaidjuric.digital-twin.reel-watcher',
    ]);
});

check('git diff output with blank lines and \r does not reload everything', () => {
    const labels = reloadTargets(['lib/serve.js\r', '', '  ']);
    assert.deepStrictEqual(labels, ['com.kaidjuric.digital-twin.server']);
});

check('an empty change list reloads nothing', () => {
    assert.deepStrictEqual(reloadTargets([]), []);
    assert.deepStrictEqual(reloadTargets(null), []);
});

check('a changed file with no owning agent reloads nothing', () => {
    assert.deepStrictEqual(reloadTargets(['lib/boot.js']), []);
});

check('every agent entry names a lib file and a twin label', () => {
    for (const [label, files] of AGENTS) {
        assert.match(label, /^com\.kaidjuric\.digital-twin\./, `bad label: ${label}`);
        const list = Array.isArray(files) ? files : [files];
        assert.ok(list.length > 0, `no files for ${label}`);
        for (const file of list) {
            assert.match(file, /^lib\/[a-z0-9./-]+\.(js|mjs)$/, `bad file: ${file}`);
            // The file has to EXIST. A map entry pointing at a file that
            // was renamed is a reload that never fires — the agent keeps
            // running the old code and nothing says so.
            assert.ok(fs.existsSync(path.join(REPO, file)), `missing file: ${file}`);
        }
    }
});

check('no agent is listed twice', () => {
    const labels = AGENTS.map(([l]) => l);
    assert.strictEqual(new Set(labels).size, labels.length, 'duplicate label');
});

check('the server is in the reload map', () => {
    assert.ok(AGENTS.some(([l]) => l === 'com.kaidjuric.digital-twin.server'));
});

// ---------------------------------------------------------------------------
// 5. argv
// ---------------------------------------------------------------------------
check('defaults: open the browser, no terminal, no notes, port 5173', () => {
    const o = parseArgs([]);
    assert.strictEqual(o.error, null);
    assert.strictEqual(o.open, true);
    assert.strictEqual(o.terminal, false);
    assert.strictEqual(o.notes, false);
    assert.strictEqual(o.updateOnly, false);
    assert.strictEqual(o.port, 5173);
});

check('--update-only', () => {
    assert.strictEqual(parseArgs(['--update-only']).updateOnly, true);
});

check('--no-open', () => {
    assert.strictEqual(parseArgs(['--no-open']).open, false);
});

check('--terminal and --notes are opt-in', () => {
    const o = parseArgs(['--terminal', '--notes']);
    assert.strictEqual(o.terminal, true);
    assert.strictEqual(o.notes, true);
});

check('--no-notes wins over --notes regardless of order', () => {
    assert.strictEqual(parseArgs(['--notes', '--no-notes']).notes, false);
    assert.strictEqual(parseArgs(['--no-notes', '--notes']).notes, true);
});

check('--port N', () => {
    assert.strictEqual(parseArgs(['--port', '5199']).port, 5199);
});

check('--port with no value is an error, not a silent default', () => {
    const o = parseArgs(['--port']);
    assert.ok(o.error, 'expected an error');
    assert.match(o.error, /--port/);
});

check('--port garbage is an error', () => {
    assert.match(parseArgs(['--port', 'abc']).error, /--port/);
});

check('--port out of range is an error', () => {
    assert.match(parseArgs(['--port', '70000']).error, /--port/);
    assert.match(parseArgs(['--port', '0']).error, /--port/);
});

check('an unknown flag is refused — a boot CLI must not no-op a typo', () => {
    const o = parseArgs(['--opne']);
    assert.ok(o.error);
    assert.match(o.error, /unknown flag: --opne/);
});

check('an unknown flag after a valid one is still refused', () => {
    assert.match(parseArgs(['--update-only', '--verbose']).error, /unknown flag/);
});

check('--help and -h', () => {
    assert.strictEqual(parseArgs(['--help']).help, true);
    assert.strictEqual(parseArgs(['-h']).help, true);
});

check('--help does not swallow a later bad flag into a silent run', () => {
    const o = parseArgs(['--help', '--nope']);
    assert.ok(o.error, 'expected the unknown flag to be reported');
});

check('usage names every flag', () => {
    const u = usage();
    for (const flag of ['--update-only', '--no-open', '--terminal', '--notes', '--port']) {
        assert.ok(u.includes(flag), `usage is missing ${flag}`);
    }
});

// ---------------------------------------------------------------------------
console.log(`\n[boot.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) process.stdout.write(`\n${f.name}\n${f.err.stack}\n`);
    process.exit(1);
}
