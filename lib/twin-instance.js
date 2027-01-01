#!/usr/bin/env node
'use strict';
// lib/twin-instance.js — WHO this twin is.
//
// Every twin instance gets its own identity, written on first use:
//
//     data/twin/instance.json  { id, host, createdAt, port }
//
// The id is what makes the QR code UNIQUE. Two twins on two machines, or
// two twins on one machine, each carry a different id inside their QR
// payload — so scanning a code always lands on the right twin, and the
// dashboard can say which instance you are looking at.
//
// The identity is local state: it is not shipped, not shared, and not
// derived from anything that could collide.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const INSTANCE_FILE = path.join('data', 'twin', 'instance.json');

function instancePath(root) {
    return path.resolve(root || process.cwd(), INSTANCE_FILE);
}

/** This twin's identity, created on first use. */
function instance(root) {
    const file = instancePath(root);
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && parsed.id) return parsed;
    } catch {
        /* first run, or a file we cannot read: make a new identity */
    }
    const created = {
        id: crypto.randomBytes(8).toString('hex'),
        host: os.hostname(),
        createdAt: new Date().toISOString(),
        port: null,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(created, null, 2)}\n`);
    return created;
}

/** The address the phone opens, with the key so the scan just works. */
function connectUrl(root, { port } = {}) {
    const { lanAddress } = require('./twin-swarm-key.js');
    const { swarmKey } = require('./twin-swarm-key.js');
    const me = instance(root);
    const chosen = port || me.port || Number(process.env.TWIN_PORT) || 5173;
    const host = lanAddress() || '127.0.0.1';
    const key = swarmKey(root);
    const url = new URL(`http://${host}:${chosen}/pages/twin-swarm.html`);
    url.searchParams.set('i', me.id);
    // The key rides in the fragment (#key=…) — never sent to a server, not
    // logged, not a Referer (2027-01-01). The page reads it from there.
    if (key) url.hash = `key=${key}`;
    return url.toString();
}

module.exports = { instance, instancePath, connectUrl, INSTANCE_FILE };

if (require.main === module) {
    const me = instance(process.cwd());
    process.stdout.write(`${JSON.stringify({ ...me, url: connectUrl(process.cwd()) }, null, 2)}\n`);
}
