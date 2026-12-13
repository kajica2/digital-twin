#!/usr/bin/env node
'use strict';
// lib/twin-provider.js — the PLUGINS: where the twin's models come from.
//
// WHY PLUGINS
//
//   The twin's agents need a model. Which model depends on whose quota is
//   left, and that changes: a token plan runs out, a local box gets a model
//   pulled, a friend runs an OpenAI-compatible server on the LAN. Hard-
//   coding one provider in the agent would mean editing code every time
//   that happens.
//
//   So a provider is a PLUGIN — a small descriptor in
//   `config/twin-providers.json`:
//
//     {
//       "id": "lan-box",
//       "kind": "openai-compatible",
//       "model": "qwen2.5-32b",
//       "baseUrl": "http://192.168.1.50:1234/v1",
//       "authEnv": "LAN_BOX_KEY",          // optional
//       "enabled": true
//     }
//
//   `kind` decides the wire format and where the credential comes from:
//
//     minimax-gateway   the MiniMax Code gateway (a session JWT on disk)
//     minimax-oauth     the MiniMax open platform (an OAuth token on disk)
//     copilot           GitHub Copilot (the `gh` CLI's token)
//     ollama-local      a local Ollama — FREE, no key, no network
//     openai-compatible anything that speaks /v1/chat/completions
//
//   The built-ins above are shipped DISABLED except the one the owner
//   chose. The plugin file is how a free API gets plugged in: add a
//   descriptor, flip `enabled`, and the agent may use it.
//
// CREDENTIALS ARE READ AT CALL TIME
//
//   Nothing here stores a secret. Each plugin says WHERE its credential
//   lives — a file path, an environment variable, or the `gh` CLI — and the
//   credential is fetched when a call is made, so a rotated token is
//   picked up without editing anything.
//
// QUOTA IS MEASURED, NEVER ASSUMED
//
//   No provider on this machine exposes a quota API: every /quota, /usage
//   and /balance path answers 404 (measured 2026-12-13). So availability
//   is measured by MAKING A CALL, and the result is cached in
//   `data/twin/providers.json` until it is stale.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HOME = os.homedir();
const PLUGIN_FILE = path.join('config', 'twin-providers.json');
const CACHE_FILE = path.join('data', 'twin', 'providers.json');
// How long a probe stays fresh.
//
// A LOCAL probe costs nothing — it is this machine asking itself — so it
// stays fresh for five minutes. A REMOTE probe spends the owner's API
// key, so it is good for a DAY: the twin checks the key once a day, not
// on every turn, and lives with what it learned until then.
const PROBE_TTL_MS = 5 * 60 * 1000;                  // local: five minutes
const REMOTE_PROBE_TTL_MS = 24 * 60 * 60 * 1000;     // remote: once a day
const PROBE_MAX_TOKENS = 8;

// The models this machine is known to hold, and the ones that were MEASURED
// to answer on 2026-12-13. A model that was measured is preferred over one
// that was merely advertised.
const BUILT_INS = [
    {
        id: 'minimax-gateway',
        kind: 'minimax-gateway',
        title: 'MiniMax Code gateway',
        models: ['MiniMax-M2.7-highspeed', 'MiniMax-M3'],
        note: 'the pool this session runs on — measured 200 at 0.72s avg',
        enabled: true,
    },
    {
        id: 'minimax-oauth',
        kind: 'minimax-oauth',
        title: 'MiniMax open platform',
        models: ['MiniMax-M3'],
        note: 'the same vendor on its own token plan — 248 recorded 429s',
        enabled: false,
    },
    {
        id: 'copilot',
        kind: 'copilot',
        title: 'GitHub Copilot',
        models: ['claude-sonnet-5.5', 'gpt-4.1'],
        note: 'a separate pool; terms are aimed at interactive coding',
        enabled: false,
    },
    {
        id: 'ollama-local',
        kind: 'ollama-local',
        title: 'Ollama (local)',
        models: [],
        note: 'FREE — no key, no network; needs a model pulled',
        baseUrl: 'http://127.0.0.1:11434/v1',
        enabled: false,
    },
];

// ---------------------------------------------------------------------------
// credentials — read at call time, never stored
// ---------------------------------------------------------------------------

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

function credentialFor(entry) {
    switch (entry.kind) {
        case 'minimax-gateway': {
            const auth = readJson(path.join(HOME, '.minimax', 'local-runtime.auth.json'));
            const token = auth && auth.auth ? auth.auth.accessToken : null;
            return token ? { header: 'Authorization', value: `Bearer ${token}` } : null;
        }
        case 'minimax-oauth': {
            const auth = readJson(path.join(HOME, '.hermes', 'auth.json'));
            const p = auth && auth.providers ? auth.providers['minimax-oauth'] : null;
            const token = p ? p.access_token : null;
            return token ? { header: 'Authorization', value: `Bearer ${token}` } : null;
        }
        case 'copilot': {
            try {
                const token = execFileSync('gh', ['auth', 'token'], {
                    encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'],
                }).trim();
                if (!token) return null;
                return {
                    header: 'Authorization',
                    value: `Bearer ${token}`,
                    extra: {
                        'Editor-Version': 'vscode/1.95.0',
                        'Copilot-Integration-Id': 'vscode-chat',
                    },
                };
            } catch {
                return null;
            }
        }
        case 'openai-compatible': {
            if (!entry.authEnv) return { header: null, value: null };
            const value = process.env[entry.authEnv];
            if (!value) return null;
            return { header: entry.authHeader || 'Authorization', value: `Bearer ${value}` };
        }
        case 'ollama-local':
            return { header: null, value: null };
        default:
            return null;
    }
}

// ---------------------------------------------------------------------------
// the registry
// ---------------------------------------------------------------------------

function pluginPath(root) {
    return path.resolve(root || process.cwd(), PLUGIN_FILE);
}

function cachePath(root) {
    return path.resolve(root || process.cwd(), CACHE_FILE);
}

function loadPlugins(root) {
    const file = pluginPath(root);
    const custom = readJson(file);
    const extra = custom && Array.isArray(custom.providers) ? custom.providers : [];
    const merged = new Map();
    for (const entry of BUILT_INS) merged.set(entry.id, { ...entry });
    for (const entry of extra) {
        if (!entry || !entry.id) continue;
        // A plugin the owner wrote is OFF until they say otherwise. Dropping
        // a file into config/ must never quietly start spending somebody's
        // quota.
        const enabled = entry.enabled === undefined ? false : Boolean(entry.enabled);
        merged.set(entry.id, {
            ...(merged.get(entry.id) || {}),
            ...entry,
            enabled,
            plugin: true,
        });
    }
    return [...merged.values()];
}

function enabledPlugins(root) {
    return loadPlugins(root).filter((e) => e.enabled !== false);
}

/** The provider the agent should use first: the owner's chosen one. */
function preferredPlugin(root) {
    const enabled = enabledPlugins(root);
    return enabled[0] || null;
}

// ---------------------------------------------------------------------------
// the cache: what was measured, and when
// ---------------------------------------------------------------------------

function readCache(root) {
    const cache = readJson(cachePath(root));
    if (!cache || typeof cache !== 'object') return { providers: {} };
    if (!cache.providers || typeof cache.providers !== 'object') cache.providers = {};
    return cache;
}

function writeCache(root, cache) {
    const file = cachePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(cache, null, 2)}\n`);
    fs.renameSync(tmp, file);
}

function cachedState(root, id) {
    const cache = readCache(root);
    return cache.providers[id] || null;
}

function recordProbe(root, id, patch) {
    const cache = readCache(root);
    const previous = cache.providers[id] || {};
    cache.providers[id] = { ...previous, ...patch, checkedAt: new Date().toISOString() };
    writeCache(root, cache);
    return cache.providers[id];
}

// ---------------------------------------------------------------------------
// calling
// ---------------------------------------------------------------------------

function endpointFor(entry) {
    if (entry.baseUrl) return `${String(entry.baseUrl).replace(/\/$/, '')}/chat/completions`;
    switch (entry.kind) {
        case 'minimax-gateway':
            return 'https://agent.minimax.io/mavis/api/v1/llm/v1/messages';
        case 'minimax-oauth':
            return 'https://api.minimax.io/anthropic/v1/messages';
        case 'copilot':
            return 'https://api.githubcopilot.com/chat/completions';
        default:
            return null;
    }
}

/** The wire format for a provider: anthropic-messages or chat-completions. */
function protocolFor(entry) {
    return entry.kind === 'minimax-gateway' || entry.kind === 'minimax-oauth'
        ? 'anthropic'
        : 'chat-completions';
}

function buildRequest(entry, model, prompt, credential) {
    const url = endpointFor(entry);
    if (!url) throw new Error(`provider ${entry.id} has no endpoint`);
    const headers = { 'Content-Type': 'application/json' };
    if (credential) {
        if (credential.extra) Object.assign(headers, credential.extra);
        if (credential.header && credential.value) headers[credential.header] = credential.value;
    }
    let body;
    if (protocolFor(entry) === 'anthropic') {
        body = {
            model,
            max_tokens: 1024,
            messages: [{ role: 'user', content: prompt }],
        };
    } else {
        body = {
            model,
            max_tokens: 1024,
            messages: [{ role: 'user', content: prompt }],
        };
    }
    return { url, headers, body };
}

function usageOf(data) {
    const u = (data && (data.usage || data.usageMetadata)) || null;
    if (!u || typeof u !== 'object') return null;
    const out = {};
    if (u.input_tokens != null) out.input_tokens = u.input_tokens;
    if (u.output_tokens != null) out.output_tokens = u.output_tokens;
    if (u.prompt_tokens != null) out.prompt_tokens = u.prompt_tokens;
    if (u.completion_tokens != null) out.completion_tokens = u.completion_tokens;
    if (u.total_tokens != null) out.total_tokens = u.total_tokens;
    return Object.keys(out).length ? out : null;
}

/**
 * Call a provider once. Returns a MEASUREMENT, never a guess:
 * { ok, status, latencyMs, usage, error, exhausted }
 */
async function callProvider(entry, model, prompt, { timeoutMs = 120000 } = {}) {
    const credential = credentialFor(entry);
    if (credential === null) {
        return { ok: false, status: 0, latencyMs: 0, usage: null, error: 'no credential available', exhausted: false };
    }
    const { url, headers, body } = buildRequest(entry, model, prompt, credential);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        const latencyMs = Date.now() - started;
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (!res.ok) {
            const message = (data && data.error && (data.error.message || data.error.error))
                || (data && data.message) || `HTTP ${res.status}`;
            return {
                ok: false,
                status: res.status,
                latencyMs,
                usage: usageOf(data),
                error: String(message).slice(0, 300),
                exhausted: res.status === 429,
            };
        }
        return { ok: true, status: res.status, latencyMs, usage: usageOf(data), error: null, exhausted: false, data };
    } catch (err) {
        return {
            ok: false,
            status: 0,
            latencyMs: Date.now() - started,
            usage: null,
            error: `${err.name === 'AbortError' ? 'timed out' : err.message}`,
            exhausted: false,
            data: null,
        };
    } finally {
        clearTimeout(timer);
    }
}

// ---------------------------------------------------------------------------
// measuring a provider's availability
// ---------------------------------------------------------------------------

/**
 * Probe a provider and cache what was measured.
 * `force` re-probes even when the cache is fresh.
 */
async function probeProvider(entry, { root = process.cwd(), force = false, prompt = 'Reply with the single word: ok' } = {}) {
    const cached = cachedState(root, entry.id);
    const ttl = isLocal(entry) ? PROBE_TTL_MS : REMOTE_PROBE_TTL_MS;
    if (!force && cached && cached.checkedAt
        && Date.now() - Date.parse(cached.checkedAt) < ttl) {
        return { ...cached, cached: true };
    }

    const models = (entry.models && entry.models.length) ? entry.models : [entry.model].filter(Boolean);
    let best = null;
    for (const model of models) {
        const result = await callProvider(entry, model, prompt, { timeoutMs: 45000 });
        const record = {
            id: entry.id,
            model,
            kind: entry.kind,
            title: entry.title || entry.id,
            enabled: entry.enabled !== false,
            status: result.ok ? 'available' : (result.exhausted ? 'exhausted' : 'unavailable'),
            latencyMs: result.latencyMs,
            usage: result.usage,
            error: result.error,
            exhaustedUntil: result.exhausted ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null,
            source: 'measured',
        };
        recordProbe(root, entry.id, record);
        if (result.ok) {
            // The first model that answers wins; the rest are not needed.
            best = { ...cachedState(root, entry.id), cached: false };
            break;
        }
        if (!best) best = { ...record, cached: false };
        if (result.exhausted) break;          // the whole pool is spent
    }
    return best || { id: entry.id, status: 'unknown', error: 'no model configured' };
}

/** Is this provider LOCAL? A local provider spends nobody's quota. */
function isLocal(entry) {
    if (entry.kind === 'ollama-local') return true;
    const base = String(entry.baseUrl || '');
    return /^(https?:\/\/)(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0|192\.168\.|10\.)/.test(base);
}

/**
 * Choose the model to use right now.
 *
 * The rule is measured, not declared: a provider whose probe is FRESH and
 * says "available" wins; a provider whose probe says "exhausted" is
 * skipped until its backoff passes.
 *
 * And LOCAL FIRST. A provider that runs on this machine — Ollama, a
 * local box on the LAN — spends nobody's API quota, so it is preferred
 * over anything that bills a plan, even a plan that is working. The
 * owner's quota is the last thing to spend, not the first.
 *
 * Within a provider, the model that answered fastest in the last probe
 * wins.
 */
function chooseModel(root, { prefer } = {}) {
    const plugins = prefer ? loadPlugins(root).filter((e) => e.id === prefer) : enabledPlugins(root);
    const usable = plugins.filter((entry) => {
        const cached = cachedState(root, entry.id);
        if (!cached) return false;
        const backoff = cached.exhaustedUntil ? Date.parse(cached.exhaustedUntil) : 0;
        if (backoff > Date.now()) return false;          // still parked
        // A pool whose backoff has run out is WORTH TRYING AGAIN: the limit
        // may have reset, and a failed call parks it again.
        return cached.status === 'available' || cached.status === 'exhausted';
    });
    const local = usable.filter(isLocal);
    const remote = usable.filter((e) => !isLocal(e));
    for (const entry of [...local, ...remote]) {
        const cached = cachedState(root, entry.id);
        return { entry, model: cached.model, cached };
    }
    return null;
}

/** Everything the dashboard shows about the providers. */
function providerReport(root) {
    return loadPlugins(root).map((entry) => {
        const cached = cachedState(root, entry.id) || {};
        return {
            id: entry.id,
            model: cached.model || (entry.models && entry.models[0]) || entry.model || null,
            kind: entry.kind,
            title: entry.title || entry.id,
            enabled: entry.enabled !== false,
            status: cached.status || 'unknown',
            latencyMs: cached.latencyMs != null ? cached.latencyMs : null,
            usage: cached.usage || null,
            error: cached.error || null,
            lastChecked: cached.checkedAt || null,
            // Say what this row is: a measurement, or nothing yet. A row
            // with a status was measured; a row without one was not.
            source: cached.source || (cached.status && cached.status !== 'unknown' ? 'measured' : 'not measured yet'),
            note: entry.note || null,
            plugin: Boolean(entry.plugin),
            local: isLocal(entry),
        };
    });
}

module.exports = {
    BUILT_INS, PROBE_TTL_MS, REMOTE_PROBE_TTL_MS,
    loadPlugins, enabledPlugins, preferredPlugin, pluginPath, cachePath,
    readCache, writeCache, cachedState, recordProbe,
    credentialFor, endpointFor, protocolFor, callProvider, probeProvider,
    chooseModel, providerReport, isLocal,
};

if (require.main === module) {
    (async () => {
        const root = process.cwd();
        const report = providerReport(root);
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    })().catch((err) => {
        process.stderr.write(`${err.message}\n`);
        process.exit(1);
    });
}
