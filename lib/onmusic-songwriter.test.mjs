// lib/onmusic-songwriter.test.mjs — the OnMusic Songwriter MCP naming client.
//
// No live network: a local mock HTTP server speaks the same JSON-RPC
// tools/call protocol as https://mcp.onmusic.ai/songwriter. What is pinned:
//   * the request is a real MCP tools/call for build_song_prompt, carrying
//     the tag idea, the inferred genre and vocals:"instrumental";
//   * the returned title_ideas are scored and junk/generic ideas rejected;
//   * transport works for application/json AND text/event-stream;
//   * results are cached by tag set; errors/timeouts throw so the caller can
//     fall back to the local album-track composer.

import http from 'node:http';
import assert from 'node:assert/strict';

import {
  inferGenre,
  buildIdea,
  pickTitle,
  sanitizeSongTitle,
  generateSongTitle,
  clearTitleCache,
  titleCacheSize,
  ONMUSIC_MCP_TOOL,
} from './onmusic-songwriter.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${e && e.message}`);
  }
}

const state = {
  requests: [],
  mode: 'json', // json | sse | error | junk | slow
  titles: ['Sine Wave', 'Song for Water'],
};

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
    state.requests.push(body);
    const respond = () => {
      if (state.mode === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      const payload = {
        jsonrpc: '2.0',
        id: body && body.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({ title_ideas: state.mode === 'junk' ? ['Instrumental Track', 'Sounds Sine', 'Untitled'] : state.titles }),
          }],
        },
      };
      if (state.mode === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      }
    };
    if (state.mode === 'slow') setTimeout(respond, 400);
    else respond();
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const MOCK_URL = `http://127.0.0.1:${server.address().port}/songwriter`;

try {
  console.log('\n[onmusic-songwriter.test]');

  await check('inferGenre maps known tags to the MCP genre list', () => {
    assert.equal(inferGenre(['Saxophone', 'Jazz', 'Techno']), 'Jazz');
    assert.equal(inferGenre(['Trance', 'House']), 'EDM / Dance');
    assert.equal(inferGenre(['Synthwave']), 'Synthwave / 80s');
    assert.equal(inferGenre(['Water', 'Sine Wave']), null);
    assert.equal(inferGenre([]), null);
  });

  await check('buildIdea names the tags and caps at 8 unique tags', () => {
    const idea = buildIdea(['Water', 'water', 'Sine Wave', 'White Noise']);
    assert(idea.startsWith('a song about '), idea);
    assert(idea.includes('Water') && idea.includes('Sine Wave') && idea.includes('White Noise'), idea);
    assert.equal((idea.match(/water/gi) || []).length, 1, idea);
    const many = buildIdea(Array.from({ length: 12 }, (_, i) => `Tag${i}`));
    assert(many.includes('Tag0') && many.includes('Tag7') && !many.includes('Tag8'), many);
  });

  await check('sanitizeSongTitle strips quotes/illegal characters and normalises case', () => {
    assert.equal(sanitizeSongTitle('  “Midnight Tides”  '), 'Midnight Tides');
    assert.equal(sanitizeSongTitle('a/b:c*d?'), 'A B C D');
    assert.equal(sanitizeSongTitle('SINE WAVE'), 'Sine Wave');
    assert.equal(sanitizeSongTitle('saxophone dancing'), 'Saxophone Dancing');
    assert.equal(sanitizeSongTitle('McCartney Live'), 'McCartney Live');
    assert.equal(sanitizeSongTitle('   '), '');
    assert(sanitizeSongTitle('A'.repeat(120)).length <= 90);
  });

  await check('pickTitle prefers a real name and rejects junk ideas', () => {
    const a = pickTitle(['Instrumental Track', 'Sounds Sine', 'Rain Built', 'Untitled', 'Song for Water']);
    assert.equal(a.title, 'Song for Water', JSON.stringify(a));
    const b = pickTitle(['Song for Water', 'Late Night']);
    assert.equal(b.title, 'Late Night', JSON.stringify(b));
    const c = pickTitle(['Sine Wave', 'Song for Water']);
    assert.equal(c.title, 'Sine Wave', JSON.stringify(c));
    assert.equal(pickTitle(['Instrumental Track', 'Sounds Sine', 'Untitled', '']), null);
    assert.equal(pickTitle([]), null);
    assert.equal(pickTitle(null), null);
  });

  await check('pickTitle prefers 2-3 word titles over one-word or long ones', () => {
    const r = pickTitle(['Water', 'Midnight Tides']);
    assert.equal(r.title, 'Midnight Tides', JSON.stringify(r));
    const r2 = pickTitle(['Midnight Tides', 'A Very Long Winding Title That Keeps Going On']);
    assert.equal(r2.title, 'Midnight Tides', JSON.stringify(r2));
  });

  await check('pickTitle rejects a bare tag and "Song for Music"; a real idea still wins', () => {
    assert.equal(pickTitle(['Speech', 'Song for Music'], { cues: ['Speech', 'Music'] }), null);
    assert.equal(pickTitle(['Wind', 'Song for Music'], { cues: ['Wind', 'Music'] }), null);
    const r = pickTitle(['Wind', 'Song for Birdsong'], { cues: ['Wind', 'Birdsong'] });
    assert.equal(r.title, 'Song for Birdsong', JSON.stringify(r));
    const r2 = pickTitle(['Sine Wave', 'Song for Water'], { cues: ['Water', 'Sine Wave'] });
    assert.equal(r2.title, 'Sine Wave', JSON.stringify(r2));
  });

  await check('generateSongTitle calls the MCP build_song_prompt tool correctly', async () => {
    state.mode = 'json';
    state.titles = ['Sine Wave', 'Song for Water'];
    state.requests = [];
    clearTitleCache();
    const got = await generateSongTitle(['Water', 'Sine Wave', 'White Noise', 'Pink Noise'], { url: MOCK_URL });
    assert(got && got.title === 'Sine Wave', JSON.stringify(got));
    assert.deepEqual(got.candidates, ['Sine Wave', 'Song for Water']);
    assert.equal(got.genre, null);
    assert.equal(titleCacheSize(), 1);
    const req = state.requests[0];
    assert.equal(req.method, 'tools/call');
    assert.equal(req.params.name, ONMUSIC_MCP_TOOL);
    assert.equal(req.params.arguments.vocals, 'instrumental');
    assert(req.params.arguments.idea.includes('Water, Sine Wave'), req.params.arguments.idea);
  });

  await check('the inferred genre is sent to the MCP', async () => {
    state.requests = [];
    state.titles = ['Late Night'];
    clearTitleCache();
    const got = await generateSongTitle(['Saxophone', 'Jazz', 'Drum & Bass'], { url: MOCK_URL });
    assert(got && got.title === 'Late Night', JSON.stringify(got));
    assert.equal(got.genre, 'Jazz');
    assert.equal(state.requests[0].params.arguments.genre, 'Jazz');
  });

  await check('results are cached by tag set (no second network call)', async () => {
    state.requests = [];
    state.titles = ['Sine Wave', 'Song for Water'];
    clearTitleCache();
    const first = await generateSongTitle(['Water', 'Sine Wave'], { url: MOCK_URL });
    const second = await generateSongTitle(['Sine Wave', 'Water', 'water'], { url: MOCK_URL });
    assert.equal(state.requests.length, 1, `requests: ${state.requests.length}`);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(second.title, first.title);
    const third = await generateSongTitle(['Dog', 'Bark'], { url: MOCK_URL });
    assert.equal(state.requests.length, 2, 'a different tag set calls again');
    assert(third && third.title, JSON.stringify(third));
  });

  await check('an SSE (text/event-stream) response parses the same', async () => {
    state.mode = 'sse';
    state.titles = ['Midnight Tides'];
    clearTitleCache();
    const got = await generateSongTitle(['Water', 'Rain'], { url: MOCK_URL });
    assert(got && got.title === 'Midnight Tides', JSON.stringify(got));
    state.mode = 'json';
  });

  await check('junk-only answers return null (caller falls back locally)', async () => {
    state.mode = 'junk';
    clearTitleCache();
    const got = await generateSongTitle(['Water', 'Rain'], { url: MOCK_URL });
    assert.equal(got, null);
    state.mode = 'json';
  });

  await check('an HTTP error throws (caller catches and falls back)', async () => {
    state.mode = 'error';
    clearTitleCache();
    let threw = false;
    try { await generateSongTitle(['Water'], { url: MOCK_URL }); } catch { threw = true; }
    assert(threw, 'expected throw');
    state.mode = 'json';
  });

  await check('a slow MCP times out (aborted, bounded wait)', async () => {
    state.mode = 'slow';
    clearTitleCache();
    const t0 = Date.now();
    let threw = false;
    try { await generateSongTitle(['Water'], { url: MOCK_URL, timeoutMs: 60 }); } catch { threw = true; }
    assert(threw, 'expected timeout throw');
    assert(Date.now() - t0 < 380, `took ${Date.now() - t0}ms`);
    state.mode = 'json';
  });

  await check('no tags never calls the network', async () => {
    state.requests = [];
    const got = await generateSongTitle([], { url: MOCK_URL });
    assert.equal(got, null);
    assert.equal(state.requests.length, 0);
  });
} finally {
  server.close();
}

console.log(`\n[onmusic-songwriter.test] passed: ${passed}, failed: ${failed}`);
if (failed) process.exit(1);
