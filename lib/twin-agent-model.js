#!/usr/bin/env node
'use strict';
// lib/twin-agent-model.js — the model's half of the persistent agent loop.
//
// The loop owns the state machine and the disk. This file owns ONE thing:
// turning the loop's context block (piped in on stdin) into ONE JSON
// decision (printed on stdout) that the loop understands.
//
//     node lib/twin-agent-model.js            # read stdin, print one decision
//     node lib/twin-agent-model.js --probe    # measure the providers, print a report
//     node lib/twin-agent-model.js --probe --provider ollama-local
//
// WHICH MODEL
//
//   The provider is a PLUGIN (lib/twin-provider.js). Which plugin answers
//   is a MEASUREMENT, not a constant: the last probe's cache says which
//   provider was available, how fast it answered, and what it cost. A
//   provider that answered 429 is parked until its backoff expires, and
//   the agent goes DORMANT rather than switching to another vendor —
//   which is the owner's call, not this file's.
//
// WHEN THE POOL IS SPENT
//
//   Exit code 3 means "the pool is exhausted": the loop records it as a
//   blocked step and the runner puts the agent to sleep. It is not an
//   error to be retried in a tight loop, and it is not a reason to spend
//   somebody else's quota.
//
//   Exit code 4 means "no provider is available at all".
//
// NOTHING BUT THE DECISION GOES TO STDOUT
//
//   The loop parses stdout as the model's reply. Diagnostics go to stderr,
//   because a stray line on stdout is a parse failure.

const fs = require('node:fs');
const path = require('node:path');

const P = require('./twin-provider.js');

const ROOT = path.resolve(__dirname, '..');
const VERBS = new Set(['complete', 'fail', 'plan', 'remember', 'note', 'exec', 'finish', 'blocked']);

function readStdin() {
    try {
        return fs.readFileSync(0, 'utf8');
    } catch {
        return '';
    }
}

/** Pull the first balanced JSON object out of a model reply. */
function extractJson(text) {
    const start = text.indexOf('{');
    if (start < 0) throw new Error('the model reply contained no JSON object');
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return JSON.parse(text.slice(start, i + 1));
        }
    }
    throw new Error('unbalanced JSON in the model reply');
}

/** A decision the loop can apply, whatever the model said. */
function normalise(decision) {
    const d = decision && typeof decision === 'object' ? decision : {};
    let action = String(d.action || 'note').trim().toLowerCase();
    if (!VERBS.has(action)) action = 'note';
    let args = d.args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
    return {
        thought: String(d.thought || '').slice(0, 2000),
        action,
        args,
    };
}

function decide(prompt, { providerId } = {}) {
    const chosen = P.chooseModel(ROOT, { prefer: providerId });
    if (!chosen) {
        return { code: 4, decision: null, reason: 'no provider is available: probe the plugins first (--probe)' };
    }
    const { entry, model } = chosen;

    return P.callProvider(entry, model, prompt, { timeoutMs: 180000 }).then((result) => {
        if (result.exhausted) {
            P.recordProbe(ROOT, entry.id, {
                status: 'exhausted',
                exhaustedUntil: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
                error: result.error,
                latencyMs: result.latencyMs,
            });
            return { code: 3, decision: null, reason: `POOL_EXHAUSTED: the ${entry.id} pool is spent — ${result.error}` };
        }
        if (!result.ok) {
            P.recordProbe(ROOT, entry.id, {
                status: 'unavailable',
                error: result.error,
                latencyMs: result.latencyMs,
            });
            return {
                code: 0,
                decision: {
                    thought: `the model call failed: ${result.error}`,
                    action: 'note',
                    args: { text: `model call failed (${entry.id}/${model}): ${result.error}` },
                },
                reason: result.error,
            };
        }

        P.recordProbe(ROOT, entry.id, {
            status: 'available',
            model,
            latencyMs: result.latencyMs,
            usage: result.usage,
            error: null,
            exhaustedUntil: null,
        });

        let raw = '';
        const data = result.data;
        if (data && Array.isArray(data.content)) {
            raw = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        } else if (data && Array.isArray(data.choices) && data.choices[0]) {
            raw = data.choices[0].message && data.choices[0].message.content
                ? data.choices[0].message.content : '';
        }
        if (!raw) {
            return {
                code: 0,
                decision: {
                    thought: 'the model replied with no text',
                    action: 'note',
                    args: { text: 'the model replied with no usable text' },
                },
                reason: 'empty reply',
            };
        }
        try {
            return { code: 0, decision: normalise(extractJson(raw)), reason: null };
        } catch (err) {
            return {
                code: 0,
                decision: {
                    thought: 'the model did not answer with a decision',
                    action: 'note',
                    args: { text: `the model reply was not a decision: ${err.message}` },
                },
                reason: err.message,
            };
        }
    });
}

async function main() {
    const argv = process.argv.slice(2);
    const wantsProbe = argv.includes('--probe');
    const providerArg = argv.includes('--provider')
        ? argv[argv.indexOf('--provider') + 1] : null;

    if (wantsProbe) {
        const plugins = P.loadPlugins(ROOT);
        const report = [];
        for (const entry of plugins) {
            if (entry.enabled === false && providerArg !== entry.id) {
                report.push({ id: entry.id, status: 'disabled', enabled: false });
                continue;
            }
            const measured = await P.probeProvider(entry, { root: ROOT, force: true });
            report.push(measured);
        }
        process.stdout.write(`${JSON.stringify({ checkedAt: new Date().toISOString(), providers: report }, null, 2)}\n`);
        return 0;
    }

    const prompt = readStdin();
    if (!prompt.trim()) {
        process.stderr.write('no context on stdin\n');
        return 2;
    }

    const result = await decide(prompt, { providerId: providerArg });
    if (result.decision) {
        process.stdout.write(`${JSON.stringify(result.decision)}\n`);
    }
    if (result.reason) process.stderr.write(`${result.reason}\n`);
    return result.code;
}

if (require.main === module) {
    main().then((code) => process.exit(code)).catch((err) => {
        process.stderr.write(`${err.stack || err.message}\n`);
        process.exit(1);
    });
}

module.exports = { extractJson, normalise, decide, VERBS };
