#!/usr/bin/env node
'use strict';

// lib/boot.js — the digital-twin boot core. Fires at login via
// ~/Library/LaunchAgents/com.kaidjuric.digital-twin.boot.plist, which
// runs boot-launcher.sh, which execs this file.
//
// WHY NODE AND NOT BASH
// ---------------------
// launchd's spawn context on Sequoia cannot exec *or even read* a
// script under $HOME/Documents: TCC grants filesystem access per
// binary, and /bin/bash has no grant for that tree. The old
// bin/boot.sh died on every login with
//
//   /bin/bash: .../bin/boot.sh: Operation not permitted   (exit 126)
//
// Node (from ~/.hermes/node) does have the grant — that is the same
// reason lib/serve.js exists (AGENTS.md sprint 0.27) and the same
// shape every watcher launcher uses. The boot sequence therefore runs
// here, in Node, and bin/boot.sh is gone.
//
// Steps, in order:
//   1. auto-update  — fetch, fast-forward, reload agents whose code moved
//   2. server       — ensure the server LaunchAgent is loaded + running
//   3. health       — wait for http://127.0.0.1:$PORT/
//   4. browser      — open the Twin OS PWA
//   5. optional     — --terminal (tail the server log), --notes (status note)
//
// Calm by default: no Terminal window, no Notes app brought forward.
// Both are opt-in flags, because "opens two app windows on every
// login" is the opposite of what the twin is for.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const HOME = os.homedir();
const LOGDIR = path.join(REPO, 'logs');
const UID = typeof process.getuid === 'function' ? process.getuid() : 0;
const LAUNCHCTL = '/bin/launchctl';
const CURL = '/usr/bin/curl';
const GIT = '/usr/bin/git';

const SERVER_LABEL = 'com.kaidjuric.digital-twin.server';
const SERVER_PLIST = path.join(HOME, 'Library', 'LaunchAgents', `${SERVER_LABEL}.plist`);

// Which LaunchAgents read which files. A pull that touches one of
// these needs that agent reloaded to pick the new code up — otherwise
// the running process keeps the old module in memory until the next
// login (the same trap sprint 0.46 hit with the social worker).
//
// An agent may read MORE than one file. The server does not only read
// lib/serve.js — it imports the API router, which imports the handoff
// routes, which import the handoff contract. A pull that changes any of
// those changes what the server ANSWERS, and a server that is not
// reloaded keeps answering with the old routes. The same is true of the
// agent runner, which reads the handoff contract and the incentive
// ledger. So the entry is a LIST: every file that agent loads.
const AGENTS = [
  ['com.kaidjuric.digital-twin.chart-watcher', 'lib/chart-watcher.js'],
  ['com.kaidjuric.digital-twin.songs-watcher', 'lib/songs-watcher.js'],
  ['com.kaidjuric.digital-twin.mj-watcher', 'lib/mj-watcher.js'],
  ['com.kaidjuric.digital-twin.reel-watcher', 'lib/reel-watcher.js'],
  ['com.kaidjuric.digital-twin.server', [
    'lib/serve.js',
    'lib/api/router.mjs',
    'lib/api/handoff-routes.mjs',
    'lib/twin-handoff.js',
    'lib/twin-provider.js',
    'lib/twin-swarm-key.js',
    'lib/twin-qr.js',
    'lib/twin-instance.js',
  ]],
  ['com.kaidjuric.digital-twin.agent', [
    'lib/twin-agent-runner.js',
    'lib/twin-handoff.js',
    'lib/twin-incentive.js',
    'lib/twin-github.js',
    'lib/twin-provider.js',
  ]],
  ['com.kaidjuric.digital-twin.daily-pipeline', 'lib/daily-pipeline.js'],
  ['com.kaidjuric.digital-twin.daily-content', 'lib/daily-content.js'],
  ['com.kaidjuric.digital-twin.marketplace-hourly', 'lib/marketplace-hourly.js'],
  ['com.kaidjuric.digital-twin.social-worker', 'lib/social-engine.js'],
  ['com.kaidjuric.digital-twin.gumroad-sync', 'lib/gumroad.js'],
];

// ---------------------------------------------------------------------------
// pure helpers (unit-tested without a browser, launchd or a network)
// ---------------------------------------------------------------------------

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function dayKey(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** The launchd state word from `launchctl print`, or null when absent. */
function parseLaunchctlState(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/^\s*state\s*=\s*(\S.*?)\s*$/m);
  return m ? m[1] : null;
}

/** Agent labels to reload given the repo-relative paths a pull touched. */
function reloadTargets(changedPaths, agents = AGENTS) {
  const changed = new Set((changedPaths || []).map((p) => String(p).trim()).filter(Boolean));
  const labels = [];
  for (const [label, files] of agents) {
    const list = Array.isArray(files) ? files : [files];
    if (list.some((f) => changed.has(f))) labels.push(label);
  }
  return labels;
}

/** Argv → options. `error` is set for an unknown flag: this CLI opens
 *  windows and starts services, so a typo must not be a silent no-op. */
function parseArgs(argv) {
  const opts = {
    updateOnly: false,
    open: true,
    floating: true,
    terminal: false,
    notes: false,
    port: Number(process.env.TWIN_PORT || 5173),
    help: false,
    error: null,
  };
  const args = argv || [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--update-only') opts.updateOnly = true;
    else if (a === '--no-open') opts.open = false;
    else if (a === '--floating') opts.floating = true;
    else if (a === '--no-floating') opts.floating = false;
    else if (a === '--terminal') opts.terminal = true;
    else if (a === '--notes') opts.notes = true;
    else if (a === '--no-notes') opts.notes = false;
    else if (a === '--port') {
      const v = Number(args[i + 1]);
      if (!Number.isInteger(v) || v <= 0 || v > 65535) {
        opts.error = `--port needs a port number, got ${JSON.stringify(args[i + 1])}`;
        return opts;
      }
      opts.port = v;
      i += 1;
    } else {
      opts.error = `unknown flag: ${a}`;
      return opts;
    }
  }
  return opts;
}

function usage() {
  return [
    'usage: node lib/boot.js [--update-only] [--no-open] [--floating|--no-floating] [--terminal] [--notes] [--port N]',
    '',
    '  --update-only   fetch + fast-forward + reload changed agents, then exit',
    '  --no-open       start the server but do not open the browser (or the floating window)',
    '  --floating      open the floating toolset window too (default when opening)',
    '  --no-floating   open Twin OS only, no floating toolset window',
    '  --terminal      also open a Terminal tailing the server log',
    '  --notes         also post a status note to Apple Notes',
    '  --port N        server port (default 5173, or $TWIN_PORT)',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// side effects
// ---------------------------------------------------------------------------

const LOG_FILE = () => path.join(LOGDIR, `boot-${dayKey()}.log`);

function log(line) {
  const text = `${line}\n`;
  process.stdout.write(text);
  try {
    fs.mkdirSync(LOGDIR, { recursive: true });
    fs.appendFileSync(LOG_FILE(), text);
  } catch {
    // A boot that cannot write its log still has to boot.
  }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    cwd: opts.cwd || REPO,
  });
  return {
    ok: res.status === 0,
    status: res.status,
    out: (res.stdout || '').trim(),
    err: (res.stderr || '').trim(),
  };
}

function launchctlPrint(label) {
  const res = run(LAUNCHCTL, ['print', `gui/${UID}/${label}`], { timeout: 10000 });
  return res.ok ? res.out : null;
}

function agentLoaded(label) {
  return launchctlPrint(label) !== null;
}

function kickstart(label) {
  return run(LAUNCHCTL, ['kickstart', '-k', `gui/${UID}/${label}`], { timeout: 15000 }).ok;
}

/**
 * The `arguments = { ... }` block from `launchctl print`, or null.
 * launchd reports the argv it ACTUALLY loaded, which can disagree with
 * the plist on disk: rewriting a plist does not re-read a loaded job.
 */
function parseLaunchctlArguments(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/^\s*arguments = \{\n([\s\S]*?)^\s*\}/m);
  if (!m) return null;
  return m[1].split('\n').map((line) => line.trim()).filter(Boolean);
}

/** The ProgramArguments from a rendered plist body, or null. */
function plistProgramArguments(body) {
  if (typeof body !== 'string') return null;
  const m = body.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/);
  if (!m) return null;
  return [...m[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((x) => x[1]);
}

/** Compare two nvm version dir names ("v24.22.2" < "v26.13.0"). */
function compareNodeVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

/**
 * The node binary the server LaunchAgent should run on.
 *
 * It must NOT be process.execPath: the login boot runs the shim's
 * ~/.hermes node (v22), while a terminal runs nvm's node (v26, this
 * shell's `node`). Baking execPath into the plist made every login
 * rewrite the plist and restart the server just to change interpreter
 * — and every manual boot flipped it back. Pin the newest nvm node
 * when there is one, so both paths render the same plist.
 * $TWIN_NODE overrides.
 */
function resolveServerNode({ home = HOME, env = process.env } = {}) {
  if (env.TWIN_NODE) {
    try {
      fs.accessSync(env.TWIN_NODE, fs.constants.X_OK);
      return env.TWIN_NODE;
    } catch {
      // fall through to discovery
    }
  }
  const base = path.join(home, '.nvm', 'versions', 'node');
  let versions = [];
  try {
    versions = fs.readdirSync(base).filter((v) => /^v\d+\.\d+\.\d+$/.test(v));
  } catch {
    versions = [];
  }
  versions.sort((a, b) => compareNodeVersions(b, a));
  for (const v of versions) {
    const candidate = path.join(base, v, 'bin', 'node');
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try the next version
    }
  }
  return process.execPath;
}

function git(args, timeout = 60000) {
  return run(GIT, args, { timeout });
}

/** fetch, fast-forward, and report what changed. Never throws. */
function autoUpdate(branch = process.env.TWIN_UPDATE_BRANCH || 'main') {
  const result = { status: 'unknown', commits: 0, changed: [], reloaded: [], detail: '' };

  if (!git(['rev-parse', '--git-dir']).ok) {
    result.status = 'not-a-repo';
    result.detail = `${REPO} is not a git checkout`;
    return result;
  }

  const fetch = git(['fetch', 'origin', branch], 120000);
  if (!fetch.ok) {
    result.status = 'offline';
    result.detail = 'fetch failed — offline or auth? continuing at current HEAD';
    return result;
  }

  const behind = git(['rev-list', '--count', `HEAD..origin/${branch}`]);
  const count = Number(behind.out || 0);
  if (!behind.ok || count === 0) {
    result.status = 'current';
    result.detail = `up to date (HEAD = origin/${branch})`;
    return result;
  }

  const dirty = git(['status', '--porcelain']);
  if (dirty.out) {
    result.status = 'dirty';
    result.detail = `REFUSED: ${dirty.out.split('\n').length} uncommitted change(s)`;
    return result;
  }

  const before = git(['rev-parse', 'HEAD']).out;
  const pull = git(['merge', '--ff-only', `origin/${branch}`], 180000);
  if (!pull.ok) {
    result.status = 'failed';
    result.detail = `fast-forward failed: ${pull.err.split('\n')[0] || 'not a fast-forward'}`;
    return result;
  }

  const after = git(['rev-parse', 'HEAD']).out;
  const diff = git(['diff', '--name-only', `${before}..${after}`]);
  result.status = 'updated';
  result.commits = count;
  result.changed = diff.out ? diff.out.split('\n').filter(Boolean) : [];
  result.detail = `${count} commit(s) fast-forwarded, ${result.changed.length} file(s) changed`;

  for (const label of reloadTargets(result.changed)) {
    if (!agentLoaded(label)) continue;
    if (kickstart(label)) result.reloaded.push(label);
  }
  return result;
}

/**
 * Render the server's LaunchAgent from the template in the repo.
 *
 * The plist used to live only in ~/Library/LaunchAgents, which made the
 * server's configuration untracked — and it HAD drifted: it bound the
 * server to loopback while the swarm dashboard's QR encodes the LAN
 * address, so the QR pointed at an address nothing was listening on.
 *
 * Rendering it from a tracked template means the configuration is
 * reviewable, and that a machine which has never had the plist gets
 * the SAME one this repo says it should have.
 */
function renderServerPlist({ root = REPO, node = process.execPath, port = 5173 } = {}) {
  const template = path.join(root, 'config', 'launchd', 'com.kaidjuric.digital-twin.server.plist');
  let text;
  try {
    text = fs.readFileSync(template, 'utf8');
  } catch {
    return { ok: false, detail: `template missing: ${template}` };
  }
  const body = text
    .replace(/__NODE__/g, node)
    .replace(/__REPO__/g, root)
    .replace(/__HOME__/g, HOME)
    .replace(/__PORT__/g, String(port));
  return { ok: true, body, template };
}

/** Write the rendered plist into ~/Library/LaunchAgents, if it differs. */
function installServerPlist(opts = {}) {
  const rendered = renderServerPlist(opts);
  if (!rendered.ok) return rendered;
  let current = null;
  try {
    current = fs.readFileSync(SERVER_PLIST, 'utf8');
  } catch {
    current = null;
  }
  if (current === rendered.body) {
    return { ok: true, written: false, body: rendered.body,
      detail: 'the installed plist already matches the template' };
  }
  try {
    fs.mkdirSync(path.dirname(SERVER_PLIST), { recursive: true });
    fs.writeFileSync(SERVER_PLIST, rendered.body);
  } catch (err) {
    return { ok: false, detail: `could not write ${SERVER_PLIST}: ${err.message}` };
  }
  return {
    ok: true,
    written: true,
    body: rendered.body,
    detail: current === null
      ? `installed ${SERVER_PLIST} from the repo's template`
      : `updated ${SERVER_PLIST} from the repo's template (it had drifted)`,
  };
}

/**
 * Does the job launchd has LOADED match the plist on disk?
 *
 * `launchctl print` reports the argv launchd actually loaded. Rewriting
 * the plist file does nothing to a loaded job until it is booted out
 * and bootstrapped again — kickstart restarts the OLD definition. That
 * is how the repo's template (node + --host) sat on disk while launchd
 * kept running the pre-template shim (bash + --bind): the server was
 * "already running", so boot never touched it.
 */
function loadedDefinitionIsStale(label = SERVER_LABEL, body, printText = null) {
  const expected = plistProgramArguments(body);
  if (!expected) return false;
  const text = printText === null ? (launchctlPrint(label) || '') : printText;
  const current = parseLaunchctlArguments(text);
  if (!current) return false;
  return current.join('\0') !== expected.join('\0');
}

/**
 * Boot the job out (if loaded) and bootstrap it again so launchd
 * re-reads the plist. `bootout` returns before the service is fully
 * removed, so an immediate `bootstrap` can fail with "5: Input/output
 * error" — retry for a few hundred ms before giving up.
 */
function reloadAgent(label, plistPath) {
  if (agentLoaded(label)) {
    run(LAUNCHCTL, ['bootout', `gui/${UID}/${label}`], { timeout: 15000 });
  }
  let last = '';
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const boot = run(LAUNCHCTL, ['bootstrap', `gui/${UID}`, plistPath], { timeout: 20000 });
    if (boot.ok) return { ok: true, detail: '' };
    last = boot.err || String(boot.status);
    // Another loader won the race: the job exists, which is what we wanted.
    if (/already|exists/i.test(last)) return { ok: true, detail: last };
    sleepSync(250);
  }
  return { ok: false, detail: last };
}

/** Make sure the server agent is loaded with the current plist, and running. */
function ensureServer() {
  let bootstrapped = false;
  const installed = installServerPlist({ root: REPO, node: resolveServerNode() });
  if (!installed.ok) return { ok: false, detail: installed.detail };
  const drifted = installed.written || loadedDefinitionIsStale(SERVER_LABEL, installed.body);
  if (drifted || !agentLoaded(SERVER_LABEL)) {
    // The plist changed (or launchd's loaded argv disagrees with it):
    // kickstart restarts the OLD definition, so boot out and bootstrap
    // again — the file becomes the truth.
    if (!fs.existsSync(SERVER_PLIST)) {
      return { ok: false, detail: `plist missing: ${SERVER_PLIST}` };
    }
    const reload = reloadAgent(SERVER_LABEL, SERVER_PLIST);
    if (!reload.ok) {
      return { ok: false, detail: `bootstrap failed: ${reload.detail}` };
    }
    bootstrapped = true;
  }
  const state = parseLaunchctlState(launchctlPrint(SERVER_LABEL) || '');
  if (state === 'running') {
    return { ok: true, detail: bootstrapped ? 'bootstrapped, running' : 'already running' };
  }
  if (kickstart(SERVER_LABEL)) {
    return { ok: true, detail: bootstrapped ? 'bootstrapped, kickstarted' : 'kickstarted' };
  }
  return { ok: false, detail: `not running (state=${state})` };
}

function probe(port) {
  return run(CURL, ['-fsS', '-o', '/dev/null', '--max-time', '1', `http://127.0.0.1:${port}/`],
    { timeout: 4000 }).ok;
}

/** Wait for the server to answer. Returns the seconds it took, or null. */
function waitForServer(port, tries = 40, stepMs = 250) {
  for (let i = 1; i <= tries; i += 1) {
    if (probe(port)) return (i * stepMs) / 1000;
    sleepSync(stepMs);
  }
  return null;
}

function openTwinOS(port) {
  const url = `http://127.0.0.1:${port}/pages/twin-os/`;
  const res = run('/usr/bin/open', [url], { timeout: 15000 });
  return { ok: res.ok, url, detail: res.ok ? 'opened' : (res.err || `open exit ${res.status}`) };
}

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** `open` args for the floating toolset. Chrome app mode gives a
 *  chromeless window (no tabs, no URL bar) at a panel-sized frame —
 *  the toolset is a floating panel, not a browser session. */
function floatingWindowArgs(url) {
  return ['-na', 'Google Chrome', '--args', `--app=${url}`, '--window-size=460,760'];
}

function openFloatingToolset(port) {
  const url = `http://127.0.0.1:${port}/pages/floating-toolset.html`;
  const chrome = fs.existsSync(CHROME_BIN);
  const res = chrome
    ? run('/usr/bin/open', floatingWindowArgs(url), { timeout: 15000 })
    : run('/usr/bin/open', [url], { timeout: 15000 });
  return {
    ok: res.ok,
    url,
    detail: res.ok
      ? (chrome ? 'opened (Chrome app window)' : 'opened')
      : (res.err || `open exit ${res.status}`),
  };
}

function runAppleScript(script, args) {
  const res = run('/usr/bin/osascript', [path.join(REPO, 'bin', script), ...args],
    { timeout: 30000 });
  return { ok: res.ok, detail: res.ok ? res.out : (res.err || `exit ${res.status}`) };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    process.stderr.write(`${opts.error}\n\n${usage()}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  log(`[${formatStamp()}] digital-twin boot start (node ${process.version}, port ${opts.port})`);

  // --- 1. auto-update ---------------------------------------------------
  const upd = autoUpdate();
  const tag = { updated: 'updated', current: 'current', dirty: 'refused', offline: 'offline',
    failed: 'FAILED', 'not-a-repo': 'FATAL' }[upd.status] || upd.status;
  log(`  auto-update: ${tag} — ${upd.detail}`);
  for (const label of upd.reloaded) log(`  reloaded ${label}`);

  if (opts.updateOnly) {
    log(`[${formatStamp()}] digital-twin boot end (update only)`);
    return upd.status === 'failed' ? 1 : 0;
  }

  // --- 2. server --------------------------------------------------------
  const server = ensureServer();
  log(`  server agent: ${server.detail}`);

  // --- 3. health --------------------------------------------------------
  let healthy = false;
  if (server.ok) {
    const secs = waitForServer(opts.port);
    healthy = secs !== null;
    log(healthy ? `  server up after ${secs.toFixed(2)}s` : '  WARN: server did not answer — continuing');
  }

  // --- 4. browser -------------------------------------------------------
  if (opts.open && healthy) {
    const opened = openTwinOS(opts.port);
    log(`  twin os: ${opened.detail} ${opened.url}`);
    if (opts.floating) {
      const flo = openFloatingToolset(opts.port);
      log(`  floating toolset: ${flo.detail} ${flo.url}`);
    }
  } else if (!opts.open) {
    log('  twin os: skipped (--no-open)');
    if (opts.floating) log('  floating toolset: skipped (--no-open)');
  }

  // --- 5. opt-in extras -------------------------------------------------
  if (opts.terminal) {
    const t = runAppleScript('terminal-log.applescript', [path.join(LOGDIR, 'server.log')]);
    log(`  terminal: ${t.detail}`);
  }
  if (opts.notes) {
    const n = runAppleScript('notes.applescript', ['twin OS', formatStamp(), String(opts.port)]);
    log(`  notes: ${n.detail}`);
  }

  log(`[${formatStamp()}] digital-twin boot end`);
  return healthy ? 0 : 1;
}

module.exports = {
  REPO,
  AGENTS,
  formatStamp,
  dayKey,
  parseLaunchctlState,
  parseLaunchctlArguments,
  plistProgramArguments,
  compareNodeVersions,
  resolveServerNode,
  loadedDefinitionIsStale,
  reloadTargets,
  parseArgs,
  usage,
  autoUpdate,
  ensureServer,
  renderServerPlist,
  installServerPlist,
  waitForServer,
  floatingWindowArgs,
  main,
};

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
