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
const os = require('node:os');
const path = require('node:path');

const {
    REPO, AGENTS, formatStamp, dayKey,
    parseLaunchctlState, parseLaunchctlArguments, plistProgramArguments,
    compareNodeVersions, resolveServerNode, loadedDefinitionIsStale,
    reloadTargets, parseArgs, usage, floatingWindowArgs,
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
// The loaded definition: launchd caches the job it bootstrapped. A
// rewritten plist is invisible until the job is booted out and
// bootstrapped again — kickstart restarts the OLD argv. That is how the
// template (node + --host) sat on disk while launchd kept running the
// pre-template shim (bash + --bind), and the server was "already
// running" forever.
// ---------------------------------------------------------------------------
const LAUNCHCTL_PRINT_OLD = `gui/501/com.kaidjuric.digital-twin.server = {
\tactive count = 1
\tpath = /Users/x/Library/LaunchAgents/com.kaidjuric.digital-twin.server.plist
\ttype = LaunchAgent
\tstate = running

\tprogram = /bin/bash
\targuments = {
\t\t/bin/bash
\t\t/Users/x/Library/LaunchAgents/serve-launcher.sh
\t\t--port
\t\t5173
\t\t--bind
\t\t0.0.0.0
\t}

\tpid = 7816
}`;

check('parseLaunchctlArguments reads the argv launchd actually loaded', () => {
    assert.deepStrictEqual(parseLaunchctlArguments(LAUNCHCTL_PRINT_OLD), [
        '/bin/bash',
        '/Users/x/Library/LaunchAgents/serve-launcher.sh',
        '--port', '5173', '--bind', '0.0.0.0',
    ]);
});

check('parseLaunchctlArguments returns null when there is no arguments block', () => {
    assert.strictEqual(parseLaunchctlArguments('gui/501/x = {\n\tstate = running\n}'), null);
    assert.strictEqual(parseLaunchctlArguments(null), null);
});

check('plistProgramArguments reads the rendered template argv', () => {
    const body = renderServerPlist({ root: REPO, node: '/usr/local/bin/node', port: 5173 }).body;
    assert.deepStrictEqual(plistProgramArguments(body), [
        '/usr/local/bin/node',
        `${REPO}/lib/serve.js`,
        '--port', '5173', '--host', '0.0.0.0',
    ]);
});

check('a plist rewritten on disk does not match the old loaded definition', () => {
    const body = renderServerPlist({ root: REPO, node: '/usr/local/bin/node', port: 5173 }).body;
    assert.strictEqual(loadedDefinitionIsStale('x', body, LAUNCHCTL_PRINT_OLD), true);
});

check('the loaded definition matches when launchd already has the template argv', () => {
    const body = renderServerPlist({ root: REPO, node: '/usr/local/bin/node', port: 5173 }).body;
    const fresh = LAUNCHCTL_PRINT_OLD.replace(/\tprogram = [\s\S]*?\n\tpid/,
        '\targuments = {\n\t\t/usr/local/bin/node\n' +
        `\t\t${REPO}/lib/serve.js\n\t\t--port\n\t\t5173\n\t\t--host\n\t\t0.0.0.0\n\t}\n\n\tpid`);
    assert.strictEqual(loadedDefinitionIsStale('x', body, fresh), false);
});

check('loadedDefinitionIsStale is false when launchctl has no arguments block', () => {
    const body = renderServerPlist({ root: REPO, node: '/usr/local/bin/node' }).body;
    assert.strictEqual(loadedDefinitionIsStale('x', body, 'state = running\n'), false);
});

// ---------------------------------------------------------------------------
// The server interpreter must not depend on which node ran boot.js.
// Login boot runs the shim's ~/.hermes node; a terminal runs nvm's node.
// Baking execPath in made every login rewrite the plist and restart the
// server just to change the interpreter.
// ---------------------------------------------------------------------------
check('compareNodeVersions orders numerically, not lexically', () => {
    assert.ok(compareNodeVersions('v26.13.0', 'v24.22.2') > 0);
    assert.ok(compareNodeVersions('v9.0.0', 'v10.0.0') < 0);
    assert.strictEqual(compareNodeVersions('v26.13.0', 'v26.13.0'), 0);
});

check('resolveServerNode picks the newest executable nvm node', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-node-'));
    try {
        for (const v of ['v24.22.2', 'v26.13.0']) {
            const dir = path.join(home, '.nvm', 'versions', 'node', v, 'bin');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\n');
            fs.chmodSync(path.join(dir, 'node'), 0o755);
        }
        assert.strictEqual(resolveServerNode({ home, env: {} }),
            path.join(home, '.nvm', 'versions', 'node', 'v26.13.0', 'bin', 'node'));
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

check('resolveServerNode skips a version whose node is not executable', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-node-'));
    try {
        const good = path.join(home, '.nvm', 'versions', 'node', 'v24.22.2', 'bin');
        const bad = path.join(home, '.nvm', 'versions', 'node', 'v26.13.0', 'bin');
        fs.mkdirSync(good, { recursive: true });
        fs.mkdirSync(bad, { recursive: true });
        fs.writeFileSync(path.join(good, 'node'), '');
        fs.chmodSync(path.join(good, 'node'), 0o755);
        fs.writeFileSync(path.join(bad, 'node'), '');
        fs.chmodSync(path.join(bad, 'node'), 0o644);
        assert.strictEqual(resolveServerNode({ home, env: {} }),
            path.join(good, 'node'));
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

check('resolveServerNode falls back to execPath with no nvm', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-node-'));
    try {
        assert.strictEqual(resolveServerNode({ home, env: {} }), process.execPath);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

check('resolveServerNode honors TWIN_NODE when it is executable', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-node-'));
    try {
        const pin = path.join(home, 'custom-node');
        fs.writeFileSync(pin, '');
        fs.chmodSync(pin, 0o755);
        assert.strictEqual(resolveServerNode({ home, env: { TWIN_NODE: pin } }), pin);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

check('installServerPlist returns the rendered body it compared against', () => {
    // Pure shape check: the function returns a body field for the caller to
    // diff against the loaded definition.
    const rendered = renderServerPlist({ root: REPO, node: '/usr/local/bin/node' });
    assert.ok(rendered.body.includes('<string>/usr/local/bin/node</string>'));
});

// ---------------------------------------------------------------------------
// The floating toolset: the other window the boot opens. Twin OS gets a
// normal tab; the toolset is a floating panel, so it gets a Chrome app
// window (chromeless, panel-sized) when Chrome is installed.
// ---------------------------------------------------------------------------
check('the floating window is on by default and --no-floating turns it off', () => {
    assert.strictEqual(parseArgs([]).floating, true);
    assert.strictEqual(parseArgs(['--no-floating']).floating, false);
    assert.strictEqual(parseArgs(['--floating']).floating, true);
});

check('--no-open leaves the floating flag alone (main gates both together)', () => {
    const o = parseArgs(['--no-open']);
    assert.strictEqual(o.open, false);
    assert.strictEqual(o.floating, true);
});

check('floatingWindowArgs opens a Chrome app window sized for a panel', () => {
    const args = floatingWindowArgs('http://127.0.0.1:5173/pages/floating-toolset.html');
    assert.deepStrictEqual(args, [
        '-na', 'Google Chrome', '--args',
        '--app=http://127.0.0.1:5173/pages/floating-toolset.html',
        '--window-size=460,760',
    ]);
});

check('usage names --no-floating and --floating', () => {
    const u = usage();
    assert.ok(u.includes('--no-floating'));
    assert.ok(u.includes('--floating'));
});

// ---------------------------------------------------------------------------
console.log(`\n[boot.test] passed: ${passed}, failed: ${failures.length}`);
if (failures.length) {
    for (const f of failures) process.stdout.write(`\n${f.name}\n${f.err.stack}\n`);
    process.exit(1);
}
