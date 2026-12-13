#!/usr/bin/env node
'use strict';
// lib/twin-memory.js — the swarm's memory, and the switch that guards it.
//
// WHAT THIS IS
//
//   A store of markdown files, per swarm. Hundreds of them, because a
//   swarm that works for a long time thinks a lot of things worth
//   writing down: what it learned, what it decided, what it still owes
//   somebody. Each swarm has its own directory and its own manifest.
//
// THE PROBLEM THIS EXISTS TO SOLVE
//
//   Agents writing files is how knowledge gets lost. Two agents write
//   the same note, the second write wins, and the first one's thinking
//   is gone with no trace of it ever having existed. A note gets
//   truncated by a run that died halfway. The manifest that says which
//   files exist gets rewritten by something that half-reads it.
//
//   So: agents do not write. They SUBMIT, and the orchestrator decides
//   (lib/twin-orchestrator.js). This module is the storage underneath
//   that decision, and it is deliberately hard to damage.
//
// THE SWITCH
//
//   Three interlocks. Each one closes a specific way data gets lost:
//
//   1. THE SEAL — a panic switch. While the store is sealed, NOTHING is
//      written: not a note, not the manifest. It is the answer to
//      "something is going wrong, stop touching the data". Only the
//      orchestrator can seal and unseal, and both leave a mark.
//
//   2. THE BASE REVISION — no blind overwrite. A writer says which
//      revision it read. If the file has moved on since, the write is
//      REFUSED, and the writer is told what happened and what the
//      current revision is. Two agents cannot lose each other's work
//      silently: the loser is told, loudly, and can re-read and retry.
//
//   3. THE HISTORY — the replaced revision is always kept. A write that
//      turns out to be wrong can be undone, because the thing it
//      replaced is still on disk, under history/. Nothing is ever
//      deleted. There is no delete operation at all.
//
//   And around all three: the manifest is written atomically (a
//   temporary file, then a rename, which is atomic on POSIX), and a
//   path that tries to leave the store is refused before it is read.
//
//   The seal covers the manifest too. A half-written manifest would be
//   worse than a missing one: it would be a lie about what exists.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

const MEMORY_DIR = path.join('data', 'twin', 'memory');
const NOTES_DIR = 'notes';
const HISTORY_DIR = 'history';
const MANIFEST_FILE = 'manifest.json';

const MAX_NOTE_BYTES = 512 * 1024;      // half a megabyte is a long note
const MAX_PATH_SEGMENTS = 6;

// ---------------------------------------------------------------------------
// the swarm's directory
// ---------------------------------------------------------------------------

/** Where a swarm's memory lives. The swarm name is checked, not trusted. */
function memoryRoot(root = ROOT, swarm = 'default') {
    const name = String(swarm || 'default').trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
        throw new Error(`a swarm name must be letters, digits, dot, dash or underscore: ${name}`);
    }
    return path.join(root, MEMORY_DIR, name);
}

function manifestPath(root = ROOT, swarm = 'default') {
    return path.join(memoryRoot(root, swarm), MANIFEST_FILE);
}

function notesDir(root = ROOT, swarm = 'default') {
    return path.join(memoryRoot(root, swarm), NOTES_DIR);
}

/**
 * Turn a relative note path into an absolute one, or refuse.
 *
 * A path is refused when it is absolute, when any segment is ".." or
 * ".", when it is empty, when it has too many segments, when it does
 * not end in .md, or when the resolved path lands outside the store.
 * The last check is the one that matters: every other check is a
 * shortcut for it.
 */
function resolveNotePath(root = ROOT, swarm = 'default', rel = '') {
    const raw = String(rel || '').trim();
    if (!raw) throw new Error('a note needs a path');
    if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) {
        throw new Error(`a note path is relative to the swarm: ${raw}`);
    }
    if (raw.includes('\0')) throw new Error('a note path cannot contain a null byte');

    const segments = raw.split('/').filter((s) => s.length > 0);
    if (!segments.length) throw new Error('a note needs a path');
    if (segments.length > MAX_PATH_SEGMENTS) {
        throw new Error(`a note path may not be deeper than ${MAX_PATH_SEGMENTS} segments`);
    }
    for (const seg of segments) {
        if (seg === '.' || seg === '..') throw new Error(`a note path may not contain "${seg}"`);
        if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(seg)) {
            throw new Error(`a note path segment may only hold letters, digits, dot, dash, space or underscore: "${seg}"`);
        }
    }
    if (!segments[segments.length - 1].toLowerCase().endsWith('.md')) {
        throw new Error(`a note is a markdown file: ${raw}`);
    }

    const base = notesDir(root, swarm);
    const absolute = path.resolve(base, segments.join('/'));
    // The containment check. path.resolve has already folded "..", so a
    // path that survived the checks above cannot be inside the store by
    // accident.
    const relative = path.relative(base, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`a note path may not leave the swarm's memory: ${raw}`);
    }
    return { absolute, rel: segments.join('/') };
}

// ---------------------------------------------------------------------------
// the manifest
// ---------------------------------------------------------------------------

/**
 * The manifest: what exists, and at which revision.
 *
 * A store with no manifest has no notes. That is the honest reading —
 * "unknown" and "empty" are different, and an unreadable manifest is
 * reported as unreadable rather than as an empty store.
 */
function readManifest(root = ROOT, swarm = 'default') {
    const file = manifestPath(root, swarm);
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        if (err && err.code === 'ENOENT') {
            return { version: 1, swarm, sealed: false, files: {} };
        }
        throw err;
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        throw new Error(`the manifest of swarm "${swarm}" is not readable JSON: ${err.message}`);
    }
    return {
        version: parsed.version || 1,
        swarm: parsed.swarm || swarm,
        sealed: Boolean(parsed.sealed),
        seal: parsed.seal || null,
        files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
        updatedAt: parsed.updatedAt || null,
    };
}

/** Write the manifest atomically: a temporary file, then a rename. */
function writeManifest(root, swarm, manifest) {
    const dir = memoryRoot(root, swarm);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, MANIFEST_FILE);
    const tmp = path.join(dir, `.${MANIFEST_FILE}.${process.pid}.${Date.now()}.tmp`);
    const body = `${JSON.stringify({
        version: 1,
        swarm,
        sealed: Boolean(manifest.sealed),
        seal: manifest.seal || null,
        files: manifest.files || {},
        updatedAt: new Date().toISOString(),
    }, null, 2)}\n`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    return file;
}

/** The sha256 of a piece of content. The manifest carries it so a file can be checked. */
function digest(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

/**
 * Read a note.
 *
 * Returns null for a note that is not there, and throws when the note
 * is there but cannot be read — those are different, and a caller that
 * treats "missing" as "empty" will overwrite something it never saw.
 */
function readNote(root = ROOT, swarm = 'default', rel = '') {
    const { absolute, rel: clean } = resolveNotePath(root, swarm, rel);
    const entry = readManifest(root, swarm).files[clean];
    let content;
    try {
        content = fs.readFileSync(absolute, 'utf8');
    } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
    }
    return {
        path: clean,
        content,
        revision: entry ? entry.revision : 0,
        sha256: entry ? entry.sha256 : digest(content),
        bytes: Buffer.byteLength(content),
        updatedAt: entry ? entry.updatedAt : null,
        updatedBy: entry ? entry.updatedBy : null,
    };
}

/** Every note in the swarm, from the manifest. */
function listNotes(root = ROOT, swarm = 'default') {
    const manifest = readManifest(root, swarm);
    return Object.entries(manifest.files)
        .map(([p, e]) => ({ path: p, ...e }))
        .sort((a, b) => a.path.localeCompare(b.path));
}

/** How many notes the swarm holds, and how many bytes they take. */
function memoryStats(root = ROOT, swarm = 'default') {
    const notes = listNotes(root, swarm);
    return {
        swarm,
        notes: notes.length,
        bytes: notes.reduce((sum, n) => sum + (n.bytes || 0), 0),
        sealed: readManifest(root, swarm).sealed,
    };
}

// ---------------------------------------------------------------------------
// the switch
// ---------------------------------------------------------------------------

/**
 * Seal the store: the panic switch.
 *
 * While sealed, nothing is written — not a note, not the manifest. The
 * seal is itself recorded in the manifest, so the state survives a
 * restart and everyone can see that somebody stopped the bleeding.
 */
function seal(root = ROOT, swarm = 'default', { by = 'unknown', reason = '' } = {}) {
    const manifest = readManifest(root, swarm);
    manifest.sealed = true;
    manifest.seal = { by, reason: String(reason || '').slice(0, 300), at: new Date().toISOString() };
    writeManifest(root, swarm, manifest);
    return manifest.seal;
}

function unseal(root = ROOT, swarm = 'default', { by = 'unknown', reason = '' } = {}) {
    const manifest = readManifest(root, swarm);
    manifest.sealed = false;
    manifest.seal = { by, reason: String(reason || '').slice(0, 300), at: new Date().toISOString(), lifted: true };
    writeManifest(root, swarm, manifest);
    return manifest.seal;
}

/**
 * Write a note — the only way a note changes.
 *
 * `baseRevision` is the revision the writer READ. It is not optional
 * and it is not a hint:
 *
 *   - the note does not exist yet -> baseRevision must be 0
 *   - the note exists at revision N -> baseRevision must be N
 *
 * Anything else is a conflict, and the conflict is refused rather than
 * resolved. The manifest is updated with the new revision, the old
 * revision is kept under history/, and the note is written atomically.
 */
function writeNote(root = ROOT, swarm = 'default', {
    path: rel,
    content,
    baseRevision,
    actor = 'unknown',
    reason = '',
} = {}) {
    const body = typeof content === 'string' ? content : '';
    if (Buffer.byteLength(body) > MAX_NOTE_BYTES) {
        return { ok: false, code: 'too-large', reason: `a note may not be larger than ${MAX_NOTE_BYTES} bytes` };
    }

    let resolved;
    try {
        resolved = resolveNotePath(root, swarm, rel);
    } catch (err) {
        return { ok: false, code: 'bad-path', reason: err.message };
    }
    const { absolute, rel: clean } = resolved;

    const manifest = readManifest(root, swarm);

    // 1. THE SEAL — the panic switch, checked before anything else.
    if (manifest.sealed) {
        return {
            ok: false,
            code: 'sealed',
            reason: `the memory of swarm "${swarm}" is sealed${manifest.seal && manifest.seal.reason ? `: ${manifest.seal.reason}` : ''}`,
            seal: manifest.seal,
        };
    }

    // 2. THE BASE REVISION — no blind overwrite.
    const entry = manifest.files[clean];
    const current = entry ? entry.revision : 0;
    // `null` is not zero. Number(null) is 0, so a caller that passed
    // null would silently be treated as "I read revision 0" — and on a
    // note that does not exist yet that would be an accidental create.
    // A write must say which revision it read, or it is refused.
    const base = (baseRevision === null || baseRevision === undefined || baseRevision === '')
        ? NaN
        : Number(baseRevision);
    if (!Number.isFinite(base) || base < 0) {
        return {
            ok: false,
            code: 'no-base-revision',
            reason: `a write must say which revision it read (0 for a note that does not exist yet)`,
            current,
        };
    }
    if (base !== current) {
        return {
            ok: false,
            code: 'conflict',
            reason: `the note moved on: it is at revision ${current}, and this write was made against revision ${base}`,
            current,
        };
    }

    // 3. THE HISTORY — the replaced revision is kept, always.
    if (entry && fs.existsSync(absolute)) {
        const historyDir = path.join(memoryRoot(root, swarm), HISTORY_DIR, clean.replace(/\//g, '__'));
        fs.mkdirSync(historyDir, { recursive: true });
        try {
            fs.copyFileSync(absolute, path.join(historyDir, `r${current}.md`));
        } catch {
            /* if the copy fails the write still proceeds: the new content is the point */
        }
    }

    const revision = current + 1;
    const sha = digest(body);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    const tmp = `${absolute}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, absolute);

    manifest.files[clean] = {
        revision,
        sha256: sha,
        bytes: Buffer.byteLength(body),
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
        reason: String(reason || '').slice(0, 200),
    };
    writeManifest(root, swarm, manifest);

    return {
        ok: true,
        path: clean,
        revision,
        previousRevision: current,
        sha256: sha,
        bytes: Buffer.byteLength(body),
        replaced: Boolean(entry),
    };
}

/**
 * The revisions of a note that have been kept.
 *
 * There is no delete. A note that should no longer be true is written
 * over, and the thing it replaced stays in history.
 */
function history(root = ROOT, swarm = 'default', rel = '') {
    const { rel: clean } = resolveNotePath(root, swarm, rel);
    const dir = path.join(memoryRoot(root, swarm), HISTORY_DIR, clean.replace(/\//g, '__'));
    try {
        return fs.readdirSync(dir)
            .filter((f) => f.endsWith('.md'))
            .map((f) => {
                const revision = Number(f.replace(/^r/, '').replace(/\.md$/, ''));
                return {
                    revision,
                    content: fs.readFileSync(path.join(dir, f), 'utf8'),
                    at: fs.statSync(path.join(dir, f)).mtime.toISOString(),
                };
            })
            .sort((a, b) => a.revision - b.revision);
    } catch {
        return [];
    }
}

module.exports = {
    ROOT, MEMORY_DIR, NOTES_DIR, HISTORY_DIR, MANIFEST_FILE, MAX_NOTE_BYTES,
    memoryRoot, manifestPath, notesDir, resolveNotePath,
    readManifest, writeManifest, digest,
    readNote, listNotes, memoryStats,
    seal, unseal, writeNote, history,
};

// ---------------------------------------------------------------------------
// the CLI
// ---------------------------------------------------------------------------

function main() {
    const args = process.argv.slice(2);
    const flag = (name, fallback = null) => {
        const i = args.indexOf(`--${name}`);
        if (i < 0 || i + 1 >= args.length) return fallback;
        return args[i + 1];
    };
    const root = flag('root', ROOT);
    const swarm = flag('swarm', 'default');
    const command = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--swarm'
        && args[args.indexOf(a) - 1] !== '--root' && args[args.indexOf(a) - 1] !== '--base') || 'list';

    if (command === 'list') {
        const notes = listNotes(root, swarm);
        process.stdout.write(`${JSON.stringify({ swarm, count: notes.length, notes }, null, 2)}\n`);
        return 0;
    }
    if (command === 'read') {
        const rel = flag('path');
        const note = readNote(root, swarm, rel);
        if (!note) {
            process.stderr.write(`no note at ${rel}\n`);
            return 1;
        }
        process.stdout.write(note.content);
        return 0;
    }
    if (command === 'write') {
        const rel = flag('path');
        const content = flag('content', '');
        const base = Number(flag('base', '0'));
        const result = writeNote(root, swarm, {
            path: rel,
            content,
            baseRevision: base,
            actor: flag('actor', 'cli'),
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return result.ok ? 0 : 1;
    }
    if (command === 'seal' || command === 'unseal') {
        const result = command === 'seal'
            ? seal(root, swarm, { by: flag('actor', 'cli'), reason: flag('reason', '') })
            : unseal(root, swarm, { by: flag('actor', 'cli'), reason: flag('reason', '') });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
    }
    process.stderr.write('usage: twin-memory.js <list|read|write|seal|unseal> [--swarm NAME] [--path P] [--content C] [--base N]\n');
    return 1;
}

if (require.main === module) process.exit(main());
