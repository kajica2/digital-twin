#!/usr/bin/env node
// e2e/fixtures/cover-fake-worker.mjs — stand-in for lib/cover-generator/worker.py.
//
// Same JSON-lines protocol (status / generate / shutdown) with NO Python, NO
// torch and NO FLUX.2 weights: it builds a deterministic prompt from the tags
// and writes a real solid-colour PNG. The browser e2e and the route unit test
// point AUDIO_COVER_WORKER_CMD at this file, so the whole Node half (route,
// client, embedding call, cover serving, zip) is exercised on CI.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(kind, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(kind, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

export function solidPng(width, height, [r, g, b]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildPrompt(tags, title) {
  const clean = [...new Set((tags || []).map((t) => String(t).trim()).filter(Boolean))];
  if (!clean.length) throw new Error('no tags — nothing to draw a cover from');
  const titlePart = title ? ` for the track titled "${title}"` : '';
  return `Create a square album cover image${titlePart} that represents the feeling of these sound tags: ${clean.join(', ')}. No text, no lettering, no words, no watermark, no border.`;
}

function answer(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function main() {
  let buf = '';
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
      const id = req.id;
      try {
        if (req.cmd === 'status') {
          answer({ id, ok: true, result: { ready: true, fake: true, model: 'FLUX.2-klein-4B', modelDir: 'fake', modelPresent: true, device: 'fake', upstreamCommit: 'fake', pid: process.pid } });
        } else if (req.cmd === 'generate') {
          if (process.env.FAKE_COVER_FAIL === '1') throw new Error('fake cover renderer failed on purpose');
          const prompt = buildPrompt(req.tags, req.title);
          const width = Number(req.width || 512);
          const height = Number(req.height || 512);
          const out = String(req.out || '');
          if (!out) throw new Error('out path is required');
          const seed = Number(req.seed || 0);
          const r = 40 + ((seed * 53 + prompt.length) % 180);
          const g = 40 + ((seed * 31 + prompt.length * 2) % 180);
          const b = 40 + ((seed * 17 + prompt.length * 3) % 180);
          const png = solidPng(width, height, [r, g, b]);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, png);
          answer({
            id, ok: true,
            result: {
              out, prompt, width, height, requestedWidth: width, requestedHeight: height,
              seed, steps: Number(req.steps || 12), guidance: Number(req.guidance || 3.5),
              model: 'FLUX.2-klein-4B', fake: true, bytes: png.length, seconds: 0.01,
            },
          });
        } else if (req.cmd === 'shutdown') {
          answer({ id, ok: true, result: { stopping: true } });
          setTimeout(() => process.exit(0), 5);
        } else {
          answer({ id, ok: false, error: `unknown command: ${req.cmd}` });
        }
      } catch (e) {
        answer({ id, ok: false, error: String(e && e.message ? e.message : e) });
      }
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
