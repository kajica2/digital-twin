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
//   * the key lives in `data/twin/swarm-key`, created on first use with
//     owner-only permissions (0600), and it is gitignored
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

const KEY_FILE = path.join('data', 'twin', 'swarm-key');

function keyPath(root) {
    return path.resolve(root || process.cwd(), KEY_FILE);
}

function swarmKey(root) {
    if (process.env.TWIN_SWARM_KEY) return process.env.TWIN_SWARM_KEY.trim();
    try {
        return fs.readFileSync(keyPath(root), 'utf8').trim() || null;
    } catch {
        return null;
    }
}

function ensureSwarmKey(root) {
    const existing = swarmKey(root);
    if (existing) return existing;
    const file = keyPath(root);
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
    return key ? `${url}?key=${key}` : url;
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
