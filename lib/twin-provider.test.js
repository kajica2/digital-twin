#!/usr/bin/env node
'use strict';
// lib/twin-provider.test.js — tests for the provider plugins.
//
// The registry decides where the twin's thinking comes from, so the rules
// it must hold are:
//
//   1. A plugin the owner wrote is OFF until they turn it on. Dropping a
//      file into config/ must never quietly start spending quota.
//   2. LOCAL FIRST. A provider that runs on this machine — Ollama, a box
//      on the LAN — costs nobody a token, so it wins over anything that
//      bills a plan, even a plan that is working.
//   3. A provider whose quota is spent is SKIPPED until its backoff ends.
//      The agent goes dormant; it does not switch vendors.
//   4. A credential is read at CALL TIME from where it lives, and a
//      missing credential is a clear "no credential", not a crash.
//
// No network: the tests never call a provider. They test the decisions.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const P = require('./twin-provider.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}`);
        console.log(`      ${e && e.message}`);
    }
}

function tmpRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-provider-'));
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data', 'twin'), { recursive: true });
    return dir;
}

function writePlugin(root, providers) {
    fs.writeFileSync(
        path.join(root, 'config', 'twin-providers.json'),
        JSON.stringify({ providers }, null, 2),
    );
}

function seed(root, id, patch) {
    const cachePath = path.join(root, 'data', 'twin', 'providers.json');
    const cache = fs.existsSync(cachePath)
        ? JSON.parse(fs.readFileSync(cachePath, 'utf8'))
        : { providers: {} };
    cache.providers[id] = { checkedAt: new Date().toISOString(), ...patch };
    fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2));
}

// ------------------------------------------------------------------ the built-ins

check('the built-ins are there, and only one is on by default', () => {
    const root = tmpRoot();
    const plugins = P.loadPlugins(root);
    const ids = plugins.map((p) => p.id);
    assert.ok(ids.includes('minimax-gateway'));
    assert.ok(ids.includes('ollama-local'));
    assert.ok(ids.includes('copilot'));
    const on = plugins.filter((p) => p.enabled).map((p) => p.id);
    assert.deepEqual(on, ['minimax-gateway'], 'the chosen pool is the only one that starts on');
});

check('a plugin file is loaded', () => {
    const root = tmpRoot();
    writePlugin(root, [{
        id: 'lan-box', kind: 'openai-compatible', model: 'qwen2.5-32b',
        baseUrl: 'http://192.168.1.50:1234/v1', authEnv: 'LAN_BOX_KEY',
    }]);
    const plugin = P.loadPlugins(root).find((p) => p.id === 'lan-box');
    assert.ok(plugin, 'the custom plugin is in the registry');
    assert.equal(plugin.kind, 'openai-compatible');
    assert.equal(plugin.baseUrl, 'http://192.168.1.50:1234/v1');
});

check('a custom plugin is OFF until the owner turns it on', () => {
    const root = tmpRoot();
    writePlugin(root, [{ id: 'lan-box', kind: 'openai-compatible', baseUrl: 'http://x/v1' }]);
    const plugin = P.loadPlugins(root).find((p) => p.id === 'lan-box');
    assert.equal(plugin.enabled, false, 'adding a file must not start spending quota');

    writePlugin(root, [{ id: 'lan-box', kind: 'openai-compatible', baseUrl: 'http://x/v1', enabled: true }]);
    const on = P.loadPlugins(root).find((p) => p.id === 'lan-box');
    assert.equal(on.enabled, true, 'the owner said yes');
});

// ------------------------------------------------------------------- the choice

check('LOCAL wins over a remote pool that is working', () => {
    const root = tmpRoot();
    writePlugin(root, [{
        id: 'lan-box', kind: 'openai-compatible', model: 'local-model',
        baseUrl: 'http://127.0.0.1:11434/v1', enabled: true,
    }]);
    seed(root, 'minimax-gateway', { status: 'available', model: 'MiniMax-M2.7-highspeed' });
    seed(root, 'lan-box', { status: 'available', model: 'local-model' });

    const chosen = P.chooseModel(root);
    assert.equal(chosen.entry.id, 'lan-box', 'a local model costs nobody a token');
    assert.equal(chosen.model, 'local-model');
});

check('a LAN box counts as local', () => {
    assert.equal(P.isLocal({ kind: 'openai-compatible', baseUrl: 'http://192.168.1.50:1234/v1' }), true);
    assert.equal(P.isLocal({ kind: 'ollama-local' }), true);
    assert.equal(P.isLocal({ kind: 'minimax-gateway' }), false);
    assert.equal(P.isLocal({ kind: 'openai-compatible', baseUrl: 'https://api.example.com/v1' }), false);
});

check('a spent pool is skipped until its backoff ends', () => {
    const root = tmpRoot();
    seed(root, 'minimax-gateway', {
        status: 'exhausted',
        exhaustedUntil: new Date(Date.now() + 60000).toISOString(),
    });
    assert.equal(P.chooseModel(root), null, 'the agent goes dormant rather than switch vendor');

    seed(root, 'minimax-gateway', {
        status: 'exhausted',
        exhaustedUntil: new Date(Date.now() - 1000).toISOString(),
    });
    const chosen = P.chooseModel(root);
    assert.ok(chosen, 'once the backoff is over the pool is usable again');
});

check('a provider that was never probed is not chosen', () => {
    const root = tmpRoot();
    assert.equal(P.chooseModel(root), null, 'nothing measured, nothing chosen');
});

// ---------------------------------------------------------------- the credential

check('a missing environment credential reads as no credential', () => {
    const previous = process.env.LAN_BOX_KEY;
    delete process.env.LAN_BOX_KEY;
    try {
        const entry = { id: 'lan-box', kind: 'openai-compatible', baseUrl: 'http://x/v1', authEnv: 'LAN_BOX_KEY' };
        assert.equal(P.credentialFor(entry), null);
    } finally {
        if (previous !== undefined) process.env.LAN_BOX_KEY = previous;
    }
});

check('an environment credential is read at call time', () => {
    const previous = process.env.LAN_BOX_KEY;
    process.env.LAN_BOX_KEY = 'secret-value';
    try {
        const entry = { id: 'lan-box', kind: 'openai-compatible', baseUrl: 'http://x/v1', authEnv: 'LAN_BOX_KEY' };
        const cred = P.credentialFor(entry);
        assert.ok(cred);
        assert.equal(cred.value, 'Bearer secret-value');
    } finally {
        if (previous === undefined) delete process.env.LAN_BOX_KEY;
        else process.env.LAN_BOX_KEY = previous;
    }
});

check('a local provider needs no credential at all', () => {
    const cred = P.credentialFor({ id: 'ollama-local', kind: 'ollama-local' });
    assert.ok(cred, 'a local model is not behind a login');
    assert.equal(cred.header, null);
});

// -------------------------------------------------------------------- the report

check('the report says what was measured, and what was not', () => {
    const root = tmpRoot();
    seed(root, 'minimax-gateway', {
        status: 'available', model: 'MiniMax-M2.7-highspeed',
        latencyMs: 720, usage: { input_tokens: 75, output_tokens: 8 },
    });
    const report = P.providerReport(root);
    const gateway = report.find((p) => p.id === 'minimax-gateway');
    assert.equal(gateway.status, 'available');
    assert.equal(gateway.latencyMs, 720);
    assert.equal(gateway.usage.output_tokens, 8);
    assert.equal(gateway.source, 'measured');
    assert.equal(gateway.local, false);

    const ollama = report.find((p) => p.id === 'ollama-local');
    assert.equal(ollama.status, 'unknown', 'never probed is unknown, not zero');
    assert.equal(ollama.local, true);
});

console.log(`\n[twin-provider.test] passed: ${passed}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
