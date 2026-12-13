#!/usr/bin/env node
'use strict';
// lib/twin-network.js — who else is out there.
//
// WHAT THIS IS
//
//   The twin is not alone. There is one on this machine, and there may
//   be one on the laptop in the other room, and one on the machine at
//   the studio. Each has an identity (lib/twin-instance.js), each runs
//   its own agents, and each knows its own address.
//
//   This module is how a twin says "here I am" and how a twin asks
//   "who is here". The presence it publishes carries the identifiers
//   that matter — the twin's id, the host, the addresses, the place it
//   says it is — plus what its agents are doing and what the machine is
//   spending, so the network page can show a swarm rather than a list
//   of hostnames.
//
// THE REGISTRY
//
//   Where the presences live is a choice, and it is made per machine:
//
//     local      a JSON file under data/twin/network/. Works today, with
//                no account, no project, no network. A shared volume
//                makes it a network of several twins on one disk.
//
//     firestore  Google Cloud Firestore, which is the registry that
//                spans machines. It is used when the machine has a
//                Firebase project configured AND the caller can prove
//                who they are.
//
//   The provider is chosen by what is available, never by a flag that
//   can lie: a Firestore registry that cannot be read falls back to
//   local and says so.
//
// THE SECURITY LAYER
//
//   Two layers, and they do different jobs.
//
//   The swarm key (lib/twin-swarm-key.js) is the FIRST layer: it gates
//   this machine's own API, so a device on the same Wi-Fi cannot read
//   the swarm without it.
//
//   The cloud identity is the SECOND: whoever writes to the shared
//   registry proves who they are to the cloud. A Firestore write
//   carries the caller's Firebase ID token, which the cloud checks
//   against its own rules. The token is obtained in the browser —
//   anonymously, or through an OAuth sign-in — and this machine never
//   holds a Firebase credential of its own.
//
//   An anonymous identity is a real identity for this purpose: it is
//   stable per device, it cannot be used to reach anything else, and it
//   is what lets a phone show the network without asking anyone to
//   make an account first. Signing in with a real provider on top of it
//   adds a verified name; it is not required.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const REGISTRY_DIR = path.join('data', 'twin', 'network');
const REGISTRY_FILE = 'registry.json';
const FIREBASE_CONFIG = path.join('config', 'firebase.json');

// A peer that has not been heard from in this long is stale. It is
// still LISTED — a twin that is off does not erase itself from the
// network, it just stops being current.
const DEFAULT_TTL_SECONDS = 90;

// ---------------------------------------------------------------------------
// this twin's presence
// ---------------------------------------------------------------------------

/** Every address this machine has, so the network page can say where it is. */
function addresses() {
    const out = [];
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
            if (net.family !== 'IPv4' && net.family !== '4') continue;
            out.push({
                interface: name,
                address: net.address,
                internal: Boolean(net.internal),
            });
        }
    }
    // The LAN address first: it is the one a sibling twin can reach.
    out.sort((a, b) => Number(a.internal) - Number(b.internal));
    return out;
}

/**
 * The place this twin says it is.
 *
 * A declared label, because "which room is this in" is not something a
 * machine can measure — the owner knows, and the owner writes it down.
 * It is stored in config/twin-network.json next to the other settings.
 */
function location(root = ROOT) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, 'config', 'twin-network.json'), 'utf8'));
        const label = parsed && parsed.location ? String(parsed.location) : '';
        return label ? label.slice(0, 80) : null;
    } catch {
        return null;
    }
}

/** A friendly name for this twin, if the owner gave it one. */
function label(root = ROOT) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, 'config', 'twin-network.json'), 'utf8'));
        const name = parsed && parsed.label ? String(parsed.label) : '';
        return name ? name.slice(0, 80) : null;
    } catch {
        return null;
    }
}

/** The Firebase project config, if this machine has one. */
function firebaseConfig(root = ROOT) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, FIREBASE_CONFIG), 'utf8'));
        if (!parsed || !parsed.projectId) return null;
        return parsed;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// the registries
// ---------------------------------------------------------------------------

/** The local registry: a JSON file on this disk. */
function localRegistryPath(root = ROOT) {
    return path.join(root, REGISTRY_DIR, REGISTRY_FILE);
}

function readLocalRegistry(root = ROOT) {
    try {
        const parsed = JSON.parse(fs.readFileSync(localRegistryPath(root), 'utf8'));
        return parsed && Array.isArray(parsed.presences) ? parsed.presences : [];
    } catch {
        return [];
    }
}

function writeLocalRegistry(root = ROOT, presences = []) {
    const dir = path.join(root, REGISTRY_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, REGISTRY_FILE);
    const tmp = path.join(dir, `.${REGISTRY_FILE}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, presences }, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return file;
}

/**
 * The Firestore registry.
 *
 * The write carries the CALLER'S Firebase ID token. This machine has
 * no Firebase credential of its own: the cloud checks the token against
 * its rules, exactly as it would for any client.
 */
function firestoreBase(config) {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}`
        + '/databases/(default)/documents';
}

function firestoreDocumentId(id) {
    // Firestore document ids may not contain a slash and may not be
    // "." or "..".
    return encodeURIComponent(String(id).replace(/[/\\]/g, '_'));
}

async function firestoreWrite(config, collection, id, fields, token) {
    if (!token) {
        return { ok: false, reason: 'a Firestore write needs the caller\'s identity token' };
    }
    const body = { fields: firestoreFields(fields) };
    const url = `${firestoreBase(config)}/${encodeURIComponent(collection)}/${firestoreDocumentId(id)}`;
    const res = await fetch(url, {
        method: 'PATCH',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
        },
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, reason: `Firestore said ${res.status}: ${text.slice(0, 200)}` };
    }
    return { ok: true };
}

async function firestoreList(config, collection, token) {
    if (!token) {
        return { ok: false, reason: 'a Firestore read needs the caller\'s identity token' };
    }
    const url = `${firestoreBase(config)}/${encodeURIComponent(collection)}?pageSize=200`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, reason: `Firestore said ${res.status}: ${text.slice(0, 200)}` };
    }
    const json = await res.json();
    const presences = (json.documents || []).map((doc) => firestoreFromDocument(doc));
    return { ok: true, presences };
}

/** Firestore wants {stringValue: 'x'} and friends, not plain values. */
function firestoreFields(fields) {
    const out = {};
    for (const [key, value] of Object.entries(fields)) {
        out[key] = firestoreValue(value);
    }
    return out;
}

function firestoreValue(value) {
    if (value === null || value === undefined) return { nullValue: null };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'number') return { doubleValue: value };
    if (Array.isArray(value)) return { arrayValue: { values: value.map(firestoreValue) } };
    if (typeof value === 'object') return { mapValue: { fields: firestoreFields(value) } };
    return { stringValue: String(value) };
}

function firestoreFromValue(value) {
    if (!value || typeof value !== 'object') return null;
    if ('stringValue' in value) return value.stringValue;
    if ('booleanValue' in value) return value.booleanValue;
    if ('doubleValue' in value) return value.doubleValue;
    if ('integerValue' in value) return Number(value.integerValue);
    if ('nullValue' in value) return null;
    if ('timestampValue' in value) return value.timestampValue;
    if ('arrayValue' in value) {
        return (value.arrayValue.values || []).map(firestoreFromValue);
    }
    if ('mapValue' in value) {
        const out = {};
        for (const [k, v] of Object.entries(value.mapValue.fields || {})) out[k] = firestoreFromValue(v);
        return out;
    }
    return null;
}

function firestoreFromDocument(doc) {
    const out = { id: doc.name ? doc.name.split('/').pop() : null };
    for (const [key, value] of Object.entries(doc.fields || {})) {
        out[key] = firestoreFromValue(value);
    }
    return out;
}

// ---------------------------------------------------------------------------
// the presence record
// ---------------------------------------------------------------------------

/**
 * This twin's presence, measured now.
 *
 * It carries what the network page needs: the identifiers (the twin's
 * id, the host, the label), where it is (the addresses and the
 * declared place), and what it is doing (its agents, and what the
 * machine is spending).
 */
function presence(root = ROOT, { resourceReport = null } = {}) {
    let instance = null;
    let twin = null;
    try {
        instance = require('./twin-instance.js').instance(root);
    } catch { /* the identity is optional */ }
    try {
        twin = require('./twin-swarm-key.js').dashboardUrl(Number(process.env.TWIN_PORT || 5173), root);
    } catch { /* the url is optional */ }

    let agents = [];
    let resources = null;
    try {
        const R = require('./twin-resources.js');
        const report = resourceReport || R.measure(root);
        agents = report.agents.agents.map((a) => ({
            label: a.label,
            alive: a.alive,
            pid: a.pid,
            cpuPercent: a.cpuPercent,
            rssBytes: a.rssBytes,
        }));
        resources = {
            loadPerCpu: report.system.loadPerCpu,
            memoryFreeMb: report.system.memoryFreeMb,
            memoryUsedMb: report.system.memoryUsedMb,
            cpus: report.system.cpus,
            verdict: report.verdict.level,
        };
    } catch { /* the measurement is optional */ }

    return {
        id: instance ? instance.id : null,
        host: os.hostname(),
        label: label(root),
        location: location(root),
        addresses: addresses(),
        url: twin,
        agents,
        resources,
        seenAt: new Date().toISOString(),
        platform: `${os.platform()} ${os.release()}`,
    };
}

// ---------------------------------------------------------------------------
// publishing and reading
// ---------------------------------------------------------------------------

/**
 * Publish this twin's presence.
 *
 * With a Firebase identity and a configured project, the presence goes
 * to Firestore — that is the registry that spans machines. Otherwise it
 * goes to the local file, which spans the machines that share a disk.
 *
 * Either way the answer says WHERE it went, so the caller knows whether
 * the network it just joined is the network it meant to join.
 */
async function publish(root = ROOT, { token = null, resourceReport = null } = {}) {
    const record = presence(root, { resourceReport });
    const config = firebaseConfig(root);

    if (config && token) {
        const result = await firestoreWrite(config, 'twin-presences', record.id || record.host, record, token);
        if (result.ok) {
            return { ok: true, registry: 'firestore', presence: record };
        }
        // The cloud refused. Do not pretend it worked: fall back to the
        // local registry and say why.
        const presences = upsert(readLocalRegistry(root), record);
        writeLocalRegistry(root, presences);
        return {
            ok: true,
            registry: 'local',
            presence: record,
            warning: `Firestore refused the write: ${result.reason}`,
        };
    }

    const presences = upsert(readLocalRegistry(root), record);
    writeLocalRegistry(root, presences);
    return {
        ok: true,
        registry: config ? 'local' : 'local',
        presence: record,
        warning: config
            ? 'this caller has no Firebase identity, so the presence went to the local registry'
            : null,
    };
}

/** Read the network: every twin known, newest first. */
async function peers(root = ROOT, { token = null } = {}) {
    const config = firebaseConfig(root);
    const local = readLocalRegistry(root);
    let cloud = [];

    if (config && token) {
        const result = await firestoreList(config, 'twin-presences', token);
        if (result.ok) {
            cloud = result.presences;
        } else {
            return {
                ok: true,
                registry: 'local',
                presences: local,
                warning: `Firestore could not be read: ${result.reason}`,
            };
        }
    }

    const merged = upsert(cloud, ...local);
    const now = Date.now();
    const ttl = (() => {
        try {
            const parsed = JSON.parse(fs.readFileSync(path.join(root, 'config', 'twin-network.json'), 'utf8'));
            return Number(parsed.ttlSeconds) > 0 ? Number(parsed.ttlSeconds) : DEFAULT_TTL_SECONDS;
        } catch {
            return DEFAULT_TTL_SECONDS;
        }
    })();

    const enriched = merged.map((p) => {
        const seen = Date.parse(p.seenAt || 0);
        const age = isFinite(seen) ? Math.round((now - seen) / 1000) : null;
        return {
            ...p,
            ageSeconds: age,
            stale: age === null ? true : age > ttl,
            self: Boolean(p.id && p.id === (() => {
                try { return require('./twin-instance.js').instance(root).id; } catch { return null; }
            })()),
        };
    }).sort((a, b) => {
        if (a.self !== b.self) return a.self ? -1 : 1;
        return (a.ageSeconds ?? 1e9) - (b.ageSeconds ?? 1e9);
    });

    return {
        ok: true,
        registry: cloud.length ? 'firestore' : 'local',
        presences: enriched,
        count: enriched.length,
    };
}

/** Put a presence into a list, replacing the twin that already claimed that id. */
function upsert(list, ...records) {
    const out = Array.isArray(list) ? list.slice() : [];
    for (const record of records) {
        if (!record) continue;
        const key = record.id || record.host;
        const at = out.findIndex((p) => (p.id || p.host) === key);
        if (at >= 0) out[at] = record;
        else out.push(record);
    }
    return out;
}

module.exports = {
    ROOT, REGISTRY_DIR, REGISTRY_FILE, FIREBASE_CONFIG, DEFAULT_TTL_SECONDS,
    addresses, location, label, firebaseConfig,
    localRegistryPath, readLocalRegistry, writeLocalRegistry,
    firestoreWrite, firestoreList, firestoreFields, firestoreFromValue, firestoreFromDocument,
    presence, publish, peers, upsert,
};

// ---------------------------------------------------------------------------
// the CLI
// ---------------------------------------------------------------------------

async function main() {
    const args = process.argv.slice(2);
    const flag = (name, fallback = null) => {
        const i = args.indexOf(`--${name}`);
        if (i < 0 || i + 1 >= args.length) return fallback;
        return args[i + 1];
    };
    const root = flag('root', ROOT);
    const command = args.find((a) => !a.startsWith('--')) || 'peers';

    if (command === 'publish') {
        const result = await publish(root, { token: flag('token') });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    const result = await peers(root, { token: flag('token') });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
}

if (require.main === module) main();
