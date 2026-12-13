#!/usr/bin/env node
'use strict';
// lib/serve-guard.js — may the server be reachable from the network?
//
// WHY THIS EXISTS
//
//   The twin's server has two jobs at once. It serves the static site,
//   which is public anyway ✓, and it serves the API that spends the
//   twin's render credits ✓. On a loopback bind, only this machine can
//   reach either ✓, and the well-known default admin key is harmless
//   because there is nobody else to use it ✓.
//
//   But the swarm dashboard's QR needs the opposite ✓: it encodes the
//   machine's LAN address ✓, so a phone on the same Wi-Fi can open the
//   dashboard ✓, so the server has to be reachable from the LAN ✓,
//   and a LAN is not a private network ✓ — every device on the Wi-Fi can
//   reach the port ✓.
//
//   So the two requirements collide ✓, and this is where they are
//   settled ✓: the server may be reachable from the network ONLY with a
//   REAL admin key ✓, set by the owner ✓, never the literal default ✓.
//
//   The default is `dev-admin-key` ✓, which is a string anyone can
//   type ✓. Exposing the render API with it would let the neighbours
//   spend the twin's credits ✓.
//
//   This is a pure module ✓ — no side effects, no listening, no
//   network ✓ — so the rule can be tested without a socket ✓.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The key that is fine on a loopback bind and a hole on a LAN bind. */
const DEFAULT_ADMIN_KEY = 'dev-admin-key';

/** Where the admin key lives when it is a file rather than an env var. */
function defaultKeyFile(home = process.env.HOME || os.homedir()) {
    return path.join(home, '.digital-twin', 'admin-key');
}

/**
 * The admin key, and where it came from.
 *
 * Three sources, in order: the environment ✓, a FILE outside the repo
 * ✓ — the house pattern, the same one the swarm key and the cookie
 * jars follow ✓ — and finally the default ✓.
 */
function resolveAdminKey({ env = process.env, home } = {}) {
    const fromEnv = env.ADMIN_KEY;
    if (fromEnv && String(fromEnv).trim()) {
        return { key: String(fromEnv).trim(), source: 'env' };
    }
    const file = env.ADMIN_KEY_FILE || defaultKeyFile(home);
    try {
        const fromFile = fs.readFileSync(file, 'utf8').trim();
        if (fromFile) return { key: fromFile, source: 'file' };
    } catch {
        /* no key file: fall through to the default */
    }
    return { key: DEFAULT_ADMIN_KEY, source: 'default' };
}

/** Is this address only this machine? */
function isLoopback(host) {
    const h = String(host || '').trim();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '127.0.0.1:0';
}

/**
 * May the server listen where it is about to listen?
 *
 * Returns { ok, reason } ✓. A refusal is not an error in the code ✓ —
 * it is a decision ✓, and the reason says what to do instead ✓.
 */
function bindCheck({ host, adminKey, adminKeySource, keyFile } = {}) {
    if (isLoopback(host)) return { ok: true, reason: null };

    const real = adminKeySource === 'env' || adminKeySource === 'file';
    if (!real || !adminKey || adminKey === DEFAULT_ADMIN_KEY) {
        return {
            ok: false,
            reason: `refusing to listen on ${host} with the default admin key. `
                + 'Anyone on this network could spend the twin\'s render credits. '
                + 'Put a real key in $ADMIN_KEY, or in '
                + `${keyFile || defaultKeyFile()}`
                + ' — and then bind to the network on purpose.',
        };
    }
    return { ok: true, reason: null };
}

module.exports = {
    DEFAULT_ADMIN_KEY, defaultKeyFile, resolveAdminKey, isLoopback, bindCheck,
};
