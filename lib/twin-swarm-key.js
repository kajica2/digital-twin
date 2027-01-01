#!/usr/bin/env node
'use strict';
// lib/twin-swarm-key.js — the key that lets the phone talk to the swarm.
//
// The swarm's API is reachable from the local network: that is the whole
// point of a dashboard you open on your phone while the Mac does the
// work. A local network is not a private network — every other device on
// the Wi-Fi can reach the port — so the mutating routes are gated by a
// key.
//
//   * the key lives in `~/.digital-twin/swarm-key` — OUTSIDE the
//     repository (2027-01-01: it used to live in `data/twin/swarm-key`,
//     inside the tree the static server answers; a LAN caller could read
//     it straight off the wire). Created on first use with owner-only
//     permissions (0600). A stale in-repo key from before the move is
//     migrated out and deleted on first read.
//   * it may also come from $TWIN_SWARM_KEY, for a machine where the file
//     is awkward
//   * it is sent as `x-twin-key` or `Authorization: Bearer`
//
// It is a shared secret between two devices on the same network, not a
// password. It is also never written to the page, the log, or the repo.
//
//   node lib/twin-swarm-key.js          # create it if needed, print it
//   node lib/twin-swarm-key.js --url    # print the URL the phone should open

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Relative to HOME, never to the repo — the same pattern the admin key uses
// (~/.digital-twin/admin-key, lib/serve-guard.js).
const KEY_FILE = path.join('.digital-twin', 'swarm-key');
// Where the key used to live (inside the repo tree). Read once, moved out,
// deleted. Kept only so an existing machine does not lose its key.
const LEGACY_KEY_FILE = path.join('data', 'twin', 'swarm-key');

function homeDir() {
    return process.env.HOME || os.homedir();
}

/** The key's path. `home` overrides the home directory (tests). */
function keyPath(home) {
    return path.join(home || homeDir(), KEY_FILE);
}

/** Move a pre-2027-01-01 in-repo key out of the served tree. Best effort. */
function migrateLegacy(root) {
    try {
        const legacy = path.resolve(root || process.cwd(), LEGACY_KEY_FILE);
        if (!fs.existsSync(legacy)) return;
        const dest = keyPath();
        if (!fs.existsSync(dest)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, fs.readFileSync(legacy), { mode: 0o600 });
        }
        fs.rmSync(legacy, { force: true });
    } catch { /* the migration is a convenience; reading still falls through */ }
}

function swarmKey(root) {
    if (process.env.TWIN_SWARM_KEY) return process.env.TWIN_SWARM_KEY.trim();
    migrateLegacy(root);
    try {
        return fs.readFileSync(keyPath(), 'utf8').trim() || null;
    } catch {
        return null;
    }
}

function ensureSwarmKey(root) {
    const existing = swarmKey(root);
    if (existing) return existing;
    const file = keyPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const key = require('node:crypto').randomBytes(24).toString('hex');
    fs.writeFileSync(file, `${key}\n`, { mode: 0o600 });
    return key;
}

/** The address the phone should open: this machine on the local network. */
function lanAddress() {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
            if (net.family === 'IPv4' && !net.internal) return net.address;
        }
    }
    return null;
}

function dashboardUrl(port = 5173, root = process.cwd()) {
    const host = lanAddress() || '127.0.0.1';
    const key = swarmKey(root);
    const url = `http://${host}:${port}/pages/twin-swarm.html`;
    // The key goes in the FRAGMENT, not the query (2027-01-01): a fragment
    // is never sent to a server, never logged, never in a Referer. The page
    // reads it, strips it from the address bar and sends it as a header.
    return key ? `${url}#key=${key}` : url;
}

function main() {
    const root = process.cwd();
    const key = ensureSwarmKey(root);
    process.stdout.write(`${key}\n`);
    if (process.argv.includes('--url')) {
        const port = process.env.TWIN_PORT || 5173;
        process.stdout.write(`${dashboardUrl(Number(port), root)}\n`);
    }
}

module.exports = { swarmKey, ensureSwarmKey, keyPath, lanAddress, dashboardUrl, KEY_FILE };

if (require.main === module) main();
