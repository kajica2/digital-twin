#!/usr/bin/env node
'use strict';
// lib/twin-github.js — the twin's handshake with GitHub.
//
// TWO DIRECTIONS, AND THEY ARE DIFFERENT THINGS
//
//   OUT  A finished handoff is PUBLISHED to GitHub as an issue: the goal,
//        the acceptance, the evidence, what the agent did, what it learned.
//        That is the twin handing work to whoever is watching the repo —
//        a human, a reviewer, or another machine.
//
//   IN   The twin CHECKS GitHub for updated scripts and makes them
//        available for the NEXT term. The check is by content hash, so
//        the twin only ever sees what actually changed, and the scripts
//        land in data/twin/scripts/ — local state, never committed.
//
// WHY THE INBOUND SIDE IS BOUNDED
//
//   A script that arrives from the internet and runs on this machine is a
//   supply chain, so the boundaries are explicit:
//
//     * only ONE configured repository, and one directory inside it
//     * only plain files, downloaded with `gh` (which carries the
//       owner's own credentials — no anonymous fetches)
//     * they land in data/twin/scripts/ and are run as ordinary commands
//       through the exec envelope, which already allowlists python3 and
//       node and refuses anything that chains
//
//   It is still a supply chain. It is a NARROW one, and it is the owner's
//   own repository, and the twin's journal records every run.
//
// NOTHING HERE THROWS INTO THE PIPELINE
//
//   If `gh` is missing, not logged in, or the repo is unreachable, every
//   function returns null with a reason. The twin keeps working; it just
//   does not talk to GitHub today.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_FILE = path.join('data', 'twin', 'github-scripts.json');
const SCRIPTS_DIR = path.join('data', 'twin', 'scripts');

/** Is GitHub reachable from here at all? */
function ghAvailable() {
    try {
        execFileSync('gh', ['--version'], { stdio: 'ignore', timeout: 10000 });
        return true;
    } catch {
        return false;
    }
}

/** The repository to talk to: the environment wins, then this repo's origin. */
function defaultRepo() {
    if (process.env.TWIN_GITHUB_REPO) return process.env.TWIN_GITHUB_REPO;
    try {
        const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
            cwd: ROOT, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        const m = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
        return m ? m[1] : null;
    } catch {
        return null;
    }
}

function gh(args, { timeout = 30000 } = {}) {
    return execFileSync('gh', args, {
        cwd: ROOT, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'],
    });
}

// ---------------------------------------------------------------------------
// OUT: publish a handoff as an issue
// ---------------------------------------------------------------------------

/** The issue body: everything a reader needs to pick the work up. */
function issueBody(handoff, review) {
    const lines = [
        `**Goal** — ${handoff.goal}`,
        '',
        handoff.acceptance && handoff.acceptance.length
            ? `**Acceptance**\n${handoff.acceptance.map((a) => `- ${a}`).join('\n')}`
            : '**Acceptance** — (not stated)',
        '',
        handoff.evidence && handoff.evidence.length
            ? `**Evidence required**\n${handoff.evidence.map((e) => `- ${e}`).join('\n')}`
            : '**Evidence required** — (not stated)',
        '',
        `**Evidence found** — ${(handoff.evidenceFound || []).join(', ') || '(none)'}`,
        '',
        `**Status** — ${handoff.status}`,
        `**Handoff id** — \`${handoff.id}\``,
        `**Owner** — ${handoff.owner}`,
    ];
    if (review) {
        lines.push('', '**Self-improvement review**', '```', review.text || '', '```');
    }
    if ((handoff.journal || []).length) {
        lines.push('', '**Journal**', '```');
        for (const entry of handoff.journal.slice(-20)) {
            lines.push(`${entry.t}  ${entry.kind}: ${entry.text}`);
        }
        lines.push('```');
    }
    return lines.join('\n');
}

/**
 * Publish a handoff to GitHub as an issue.
 * Returns { number, url } — or null, with a reason, when GitHub is not
 * available. Never throws.
 */
function publishHandoff(handoff, { repo = defaultRepo(), labels = [], review = null } = {}) {
    if (!ghAvailable()) return { ok: false, reason: 'the gh CLI is not installed' };
    if (!repo) return { ok: false, reason: 'no repository is configured' };
    const args = ['issue', 'create', '--repo', repo, '--title', handoff.goal.slice(0, 120),
        '--body', issueBody(handoff, review)];
    for (const label of labels) args.push('--label', label);
    try {
        const out = gh(args).trim();
        const m = out.match(/(\d+)\s*$/);
        return { ok: true, number: m ? Number(m[1]) : null, url: m ? `${repo}/issues/${m[1]}` : out };
    } catch (err) {
        return { ok: false, reason: String(err.stderr || err.message).slice(0, 300) };
    }
}

// ---------------------------------------------------------------------------
// IN: updated scripts for the next term
// ---------------------------------------------------------------------------

function readManifest(root) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_FILE), 'utf8'));
        return parsed && parsed.files ? parsed.files : {};
    } catch {
        return {};
    }
}

function writeManifest(root, files) {
    const file = path.join(root, MANIFEST_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ checkedAt: new Date().toISOString(), files }, null, 2)}\n`);
}

/**
 * Look for updated scripts in the configured repository directory.
 *
 * Returns { ok, updated: [{ path, local, sha }], unchanged: [...], reason }.
 * A file whose content hash has not changed is not downloaded again.
 */
function fetchScripts({ repo = defaultRepo(), dir = 'scripts', ref = 'main', root = ROOT } = {}) {
    if (!ghAvailable()) return { ok: false, reason: 'the gh CLI is not installed', updated: [], unchanged: [] };
    if (!repo) return { ok: false, reason: 'no repository is configured', updated: [], unchanged: [] };

    let listing = [];
    try {
        const raw = gh(['api', `repos/${repo}/contents/${dir}?ref=${encodeURIComponent(ref)}`]);
        listing = JSON.parse(raw);
    } catch (err) {
        return {
            ok: false,
            reason: String(err.stderr || err.message).slice(0, 300),
            updated: [],
            unchanged: [],
        };
    }
    if (!Array.isArray(listing)) {
        return { ok: false, reason: `${dir} is not a directory in ${repo}`, updated: [], unchanged: [] };
    }

    const previous = readManifest(root);
    const now = {};
    const updated = [];
    const unchanged = [];

    fs.mkdirSync(path.join(root, SCRIPTS_DIR), { recursive: true });

    for (const item of listing) {
        if (item.type !== 'file') continue;
        if (!/\.(py|js|mjs|sh)$/.test(item.name)) continue;      // scripts only
        const sha = item.sha;
        now[item.path] = sha;
        if (previous[item.path] === sha) {
            unchanged.push(item.path);
            continue;
        }
        const local = path.join(root, SCRIPTS_DIR, path.basename(item.path));
        try {
            const body = gh(['api', `repos/${repo}/contents/${item.path}?ref=${encodeURIComponent(ref)}`,
                '-H', 'Accept: application/vnd.github.raw']);
            fs.writeFileSync(local, body);
            updated.push({ path: item.path, local, sha });
        } catch (err) {
            updated.push({ path: item.path, local: null, sha, error: String(err.stderr || err.message).slice(0, 200) });
        }
    }

    writeManifest(root, now);
    return { ok: true, updated, unchanged, checkedAt: new Date().toISOString() };
}

/** The scripts that are on disk right now, for the next term to use. */
function availableScripts(root = ROOT) {
    try {
        return fs.readdirSync(path.join(root, SCRIPTS_DIR))
            .filter((f) => /\.(py|js|mjs|sh)$/.test(f))
            .map((f) => path.join('data', 'twin', 'scripts', f));
    } catch {
        return [];
    }
}

module.exports = {
    ghAvailable, defaultRepo, issueBody, publishHandoff,
    fetchScripts, availableScripts, readManifest, writeManifest,
    MANIFEST_FILE, SCRIPTS_DIR,
};

if (require.main === module) {
    const command = process.argv[2] || 'fetch';
    if (command === 'publish') {
        const H = require('./twin-handoff.js');
        const store = H.openStore({ path: path.join(ROOT, 'data', 'twin', 'handoffs.json') });
        const id = process.argv[3];
        const handoff = id ? H.getHandoff(store, id) : null;
        if (!handoff) {
            process.stderr.write('give a handoff id\n');
            process.exit(1);
        }
        process.stdout.write(`${JSON.stringify(publishHandoff(handoff), null, 2)}\n`);
    } else {
        process.stdout.write(`${JSON.stringify(fetchScripts(), null, 2)}\n`);
    }
}
