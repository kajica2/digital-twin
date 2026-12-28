#!/usr/bin/env node
// e2e/fixtures/audio-tagger-fake-worker.mjs — a stand-in for worker.py.
//
// Speaks the same JSON-lines protocol (status / tag / zip / shutdown) but
// needs no Python, no torch and no model weights: it copies the input bytes
// to the output path, returns deterministic scores, and writes a real
// (STORE) zip. The browser e2e and the route unit test use it through
// AUDIO_TAGGER_WORKER_CMD, so the WHOLE Node half — upload, route, client,
// worker framing, download headers, bundle — is exercised on CI with zero
// Python dependencies.
//
// Env knobs for tests:
//   FAKE_WORKER_CRASH_ONCE=1  exit 1 without answering the first tag
//   FAKE_WORKER_FAIL_ALL=1    answer ok:false to every tag
//   FAKE_WORKER_SLOW_MS=200   delay every response

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_SCORES = [
  ['Music', 0.91],
  ['Speech', 0.13],
  ['Dog', 0.03],
];

// ---- minimal STORE zip writer (no deps) -----------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  chunks.push(cdBuf, eocd);
  return Buffer.concat(chunks);
}

// ---- protocol --------------------------------------------------------------
function answer(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function tag(req) {
  if (process.env.FAKE_WORKER_FAIL_ALL === '1') {
    return { ok: false, error: 'fake worker: decode failed on purpose' };
  }
  const src = String(req.path || '');
  const output = String(req.output || '');
  if (!src || !fs.existsSync(src)) return { ok: false, error: 'input file not found' };
  if (!output) return { ok: false, error: 'output path is required' };
  const threshold = req.threshold === undefined ? 0.08 : Number(req.threshold);
  const maxTags = req.maxTags === undefined ? 24 : Number(req.maxTags);
  const accepted = FAKE_SCORES.filter(([, s]) => s >= threshold).slice(0, maxTags);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(src, output); // bytes stand in for "tagged MP3" (no ID3 in Node)
  return {
    ok: true,
    result: {
      name: path.basename(src),
      durationSec: 1.5,
      segmentCount: 1,
      tags: accepted.map(([l]) => l),
      decisions: FAKE_SCORES.map(([label, score]) => ({
        label,
        score,
        peak_time_sec: 0,
        accepted: score >= threshold,
        accepted_tags: score >= threshold ? [label] : [],
        reason: score >= threshold ? 'accepted' : 'below_threshold',
      })),
      threshold,
      maxTags,
      normalizationVersion: '3',
      field: 'ID3 COMM + TXXX',
      reused: false,
      model: { id: 'fake/ast-deterministic', release: 'fake-1', fake: true },
      outputBytes: fs.statSync(output).size,
    },
  };
}

function embedCover(req) {
  const audio = String(req.audio || '');
  const image = String(req.image || '');
  if (!audio || !fs.existsSync(audio)) return { ok: false, error: 'audio file not found' };
  if (!image || !fs.existsSync(image)) return { ok: false, error: 'cover image not found' };
  const mime = String(req.mime || 'image/png');
  return { ok: true, result: { embedded: true, mime, bytes: fs.statSync(image).size, field: 'ID3 APIC (front cover)' } };
}

function zipCmd(req) {
  const output = String(req.output || '');
  const entries = Array.isArray(req.entries) ? req.entries : [];
  if (!output || !entries.length) return { ok: false, error: 'output and at least one entry are required' };
  const used = new Set();
  const payload = [];
  for (const e of entries) {
    const src = String(e.src || '');
    if (!src || !fs.existsSync(src)) return { ok: false, error: `file to zip is missing: ${e.name || src}` };
    let name = path.basename(String(e.name || path.basename(src))) || path.basename(src);
    const dot = name.lastIndexOf('.');
    let i = 2;
    let arc = name;
    while (used.has(arc)) {
      arc = dot > 0 ? `${name.slice(0, dot)}-${i}${name.slice(dot)}` : `${name}-${i}`;
      i += 1;
    }
    used.add(arc);
    payload.push({ name: arc, data: fs.readFileSync(src) });
  }
  const buf = makeZip(payload);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, buf);
  return { ok: true, result: { count: payload.length, bytes: buf.length } };
}

function main() {
  let buf = '';
  let crashed = false;
  const slow = Number(process.env.FAKE_WORKER_SLOW_MS || 0);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let req;
      try { req = JSON.parse(line); } catch { continue; }
      const handle = () => {
        const id = req.id;
        try {
          if (req.cmd === 'status') {
            return answer({ id, ok: true, result: { ready: true, fake: true, modelId: 'MIT/ast-finetuned-audioset-10-10-0.4593', modelCached: true, device: 'fake', upstreamCommit: 'fake', pid: process.pid } });
          }
          if (req.cmd === 'tag') {
            if (process.env.FAKE_WORKER_CRASH_ONCE === '1' && !crashed) {
              crashed = true;
              process.stderr.write('fake worker: crashing once on purpose\n');
              process.exit(1);
            }
            const r = tag(req);
            return answer(r.ok ? { id, ok: true, result: r.result } : { id, ok: false, error: r.error });
          }
          if (req.cmd === 'embed-cover') {
            const r = embedCover(req);
            return answer(r.ok ? { id, ok: true, result: r.result } : { id, ok: false, error: r.error });
          }
          if (req.cmd === 'zip') {
            const r = zipCmd(req);
            return answer(r.ok ? { id, ok: true, result: r.result } : { id, ok: false, error: r.error });
          }
          if (req.cmd === 'shutdown') {
            answer({ id, ok: true, result: { stopping: true } });
            setTimeout(() => process.exit(0), 5);
            return undefined;
          }
          return answer({ id, ok: false, error: `unknown command: ${req.cmd}` });
        } catch (e) {
          return answer({ id, ok: false, error: String(e && e.message ? e.message : e) });
        }
      };
      if (slow > 0) setTimeout(handle, slow); else handle();
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
