// e2e/twin-tools.spec.mjs — twin-tools (scripts/twin-tools.py): enable/disable the twin's
// persistent workers (launchd agents) over HTTP — the API behind ⌃⌥⇧1..9 and iOS Shortcuts.
//
// WHAT IT MUST PROVE (hermetic: --dry-run + a temp LaunchAgents dir + state file; no launchctl)
//
//   1. Discovers com.kaidjuric.digital-twin.* and com.kai.* agents (skips the togglers themselves).
//   2. GET /api/tools lists id / name / enabled / loaded / pid / description.
//   3. GET /api/do?toggle=<id> flips enabled → disabled → enabled, GET ?enable / ?disable / ?kick work.
//   4. POST /api/tools/<id>/<action> works too.
//   5. Unknown tool → 404 JSON; bad /api/do → 400.
//   6. CORS header present; /api/health ok. The real-machine script has the launchd plist template.
//
// Run:  cd e2e && node twin-tools.spec.mjs

import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 5400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

let server = null;
try {
    console.log(`[twin-tools] ${BASE}`);
    const dir = mkdtempSync(join(tmpdir(), 'twin-tools-'));
    const agents = join(dir, 'LaunchAgents');
    mkdirSync(agents, { recursive: true });
    const labels = [
        ['com.kaidjuric.digital-twin.chart-watcher', 'Chart watcher'],
        ['com.kaidjuric.digital-twin.social-worker', 'Social worker'],
        ['com.kai.midi-evolver', 'MIDI Evolver'],
        ['com.kai.twin-hotkeys', 'hotkeys (must be hidden)'],
        ['com.kai.twin-tools', 'tools (must be hidden)'],
        ['com.apple.something', 'not ours'],
    ];
    for (const [label] of labels) writeFileSync(join(agents, `${label}.plist`), `<plist><dict><key>Label</key><string>${label}</string></dict></plist>`);
    const stateFile = join(dir, 'state.json');

    server = spawn(process.env.PYTHON || 'python3', [join(ROOT, 'scripts', 'twin-tools.py'), '--port', String(PORT), '--dry-run',
        '--agents-dir', agents, '--state-file', stateFile], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    server.stdout.on('data', (d) => { out += d.toString(); });
    server.stderr.on('data', (d) => { out += d.toString(); });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* wait */ } if (!up) await sleep(150); }
    check('twin-tools starts and answers /api/health', up, up ? BASE : out.slice(0, 200));
    if (!up) throw new Error('server did not start');

    // ---- 1+2. discovery
    const res = await fetch(`${BASE}/api/tools`);
    const j = await res.json();
    const ids = (j.tools || []).map((t) => t.id);
    check('GET /api/tools lists the twin agents', j.ok === true && ids.includes('chart-watcher') && ids.includes('social-worker') && ids.includes('midi-evolver'), ids.join(', '));
    check('the togglers themselves (twin-hotkeys, twin-tools) and foreign agents are hidden', !ids.includes('twin-hotkeys') && !ids.includes('twin-tools') && ids.length === 3, `${ids.length} tools`);
    const cw = j.tools.find((t) => t.id === 'chart-watcher');
    check('each tool carries name / enabled / loaded / description', cw.name === 'Chart watcher' && cw.enabled === true && typeof cw.loaded === 'boolean' && typeof cw.description === 'string' && cw.description.length > 0, JSON.stringify({ name: cw.name, enabled: cw.enabled }));
    check('CORS header is open', res.headers.get('access-control-allow-origin') === '*');

    // ---- 3. GET /api/do actions
    const t1 = await (await fetch(`${BASE}/api/do?toggle=chart-watcher`)).json();
    check('?toggle flips chart-watcher enabled → disabled', t1.ok === true && t1.enabled === false && t1.tool.disabled === true && t1.tool.enabled === false);
    const t2 = await (await fetch(`${BASE}/api/do?toggle=chart-watcher`)).json();
    check('?toggle again flips it back to enabled', t2.enabled === true && t2.tool.enabled === true);
    const t3 = await (await fetch(`${BASE}/api/do?disable=social-worker`)).json();
    check('?disable turns a tool off', t3.ok === true && t3.tool.enabled === false);
    const t4 = await (await fetch(`${BASE}/api/do?enable=social-worker`)).json();
    check('?enable turns it back on', t4.ok === true && t4.tool.enabled === true);
    const t5 = await (await fetch(`${BASE}/api/do?kick=midi-evolver`)).json();
    check('?kick runs the tool now (state unchanged)', t5.ok === true && t5.action === 'kick' && t5.tool.enabled === true);

    // ---- 4. POST form
    const p1 = await (await fetch(`${BASE}/api/tools/midi-evolver/disable`, { method: 'POST' })).json();
    check('POST /api/tools/<id>/disable works', p1.ok === true && p1.tool.enabled === false);
    const p2 = await (await fetch(`${BASE}/api/tools/midi-evolver/toggle`, { method: 'POST' })).json();
    check('POST /api/tools/<id>/toggle flips it back', p2.ok === true && p2.tool.enabled === true);

    // ---- 5. errors
    const r404 = await fetch(`${BASE}/api/do?toggle=nope`);
    const e404 = await r404.json();
    check('unknown tool → 404 JSON with the available ids', r404.status === 404 && e404.ok === false && Array.isArray(e404.tools), JSON.stringify(e404).slice(0, 80));
    const r400 = await fetch(`${BASE}/api/do`);
    check('bare /api/do → 400 with a hint', r400.status === 400, String(r400.status));

    // ---- state persisted in dry-run (file), not only in memory
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));
    check('dry-run state is persisted to the state file', typeof st === 'object' && Object.keys(st).length >= 1, JSON.stringify(st));

    // ---- the launchd template ships with the repo
    check('launchd template + swift hotkey source are in the repo', existsSync(join(ROOT, 'lib', 'midi-evolver', 'launchd', 'com.kai.twin-tools.plist')) && existsSync(join(ROOT, 'scripts', 'twin-hotkeys.swift')));

    const passed = results.filter((r) => r.startsWith('PASS')).length;
    console.log(`\n[twin-tools] ${passed}/${results.length} checks passed`);
    if (failed) { console.log(`FAILED — ${failed} check(s) failed`); process.exitCode = 1; } else { console.log('OK — all twin-tools checks passed'); }
} catch (err) {
    console.error(`\n[twin-tools] ERROR: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
} finally {
    if (server) server.kill('SIGKILL');
}
