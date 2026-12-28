// lib/onmusic-songwriter.mjs — song names from the OnMusic Songwriter MCP.
//
// Endpoint: https://mcp.onmusic.ai/songwriter (streamable HTTP MCP, tools:
// build_song_prompt, suggest_song_ideas, check_lyrics, ... — text only, no
// auth). We ask `build_song_prompt` for TITLE IDEAS from the tag cloud:
//
//   tools/call build_song_prompt {
//     idea: "a song about Water, Sine Wave, White Noise, ...",
//     genre: <inferred from the tags when we know it>,
//     vocals: "instrumental"
//   }
//   -> result.content[0].text is a JSON string with `title_ideas: [..]`
//
// `pickTitle()` scores the returned ideas and rejects the generic/mechanical
// ones ("Instrumental Track", "Sounds Sine", "Rain Built", "Untitled"...).
// If the MCP is unreachable, slow, or returns nothing usable, the caller
// falls back to the local album-track composer (albumTitle / album_title) —
// so renaming never hangs or blocks a tag.
//
// Results are cached in memory by the tag set: re-tagging the same file with
// a different threshold does not hit the network again.

import crypto from 'node:crypto';

export const ONMUSIC_MCP_URL = 'https://mcp.onmusic.ai/songwriter';
export const ONMUSIC_MCP_TOOL = 'build_song_prompt';
export const ONMUSIC_TIMEOUT_MS = 8000;

// Tags that map cleanly onto the MCP's canonical genre list
// (list_song_options). Passing the genre improves the title ideas.
export const GENRE_HINTS = {
  jazz: 'Jazz',
  swing: 'Jazz',
  house: 'House',
  trance: 'EDM / Dance',
  techno: 'EDM / Dance',
  dubstep: 'EDM / Dance',
  'drum & bass': 'EDM / Dance',
  dance: 'EDM / Dance',
  electronic: 'EDM / Dance',
  electronica: 'EDM / Dance',
  disco: 'EDM / Dance',
  synthwave: 'Synthwave / 80s',
  'hip hop': 'Hip-hop / Rap',
  afrobeat: 'Afrobeats',
  reggae: 'Reggae',
  blues: 'R&B / Soul',
  soul: 'R&B / Soul',
  funk: 'R&B / Soul',
  folk: 'Acoustic / Folk',
  classical: 'Cinematic / Orchestral',
  ambient: 'Lo-fi',
  rock: 'Rock',
  pop: 'Pop',
  country: 'Country',
};

const TITLE_CACHE = new Map();

export function inferGenre(tags) {
  for (const raw of tags || []) {
    const g = GENRE_HINTS[String(raw).toLowerCase().trim()];
    if (g) return g;
  }
  return null;
}

export function buildIdea(tags) {
  const clean = [];
  const seen = new Set();
  for (const raw of tags || []) {
    const s = String(raw ?? '').split(/\s+/).filter(Boolean).join(' ');
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    clean.push(s);
    if (clean.length >= 8) break;
  }
  return `a song about ${clean.join(', ')}`;
}

// Words/patterns the MCP's rule-based title generator emits that do not read
// like an album track. Rejected ideas fall through to the next candidate.
const JUNK_TITLE = [
  /^instrumental(\s+track)?$/i,
  /^untitled\b/i,
  /^track\s*\d+$/i,
  /^song\s+idea$/i,
  /^sounds\b/i,
  /^inspired\b/i,
  /^built\b/i,
  /\bbuilt$/i,
  /^song for$/i,
];

export function sanitizeSongTitle(raw) {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^["'“”„]+|["'“”„]+$/g, '').trim();
  s = s
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  if (!s) return '';
  // Title-case ALLCAPS/lowercase answers; leave mixed-case titles alone.
  if (s === s.toLowerCase() || s === s.toUpperCase()) {
    s = s.split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
      .join(' ');
  }
  if (s.length > 90) s = s.slice(0, 90).replace(/[ .—\-(]+$/g, '');
  return s;
}

export function pickTitle(ideas, opts = {}) {
  const list = Array.isArray(ideas) ? ideas : [];
  const cues = new Set((opts.cues || []).map((c) => String(c).toLowerCase().trim()));
  const scored = [];
  list.forEach((raw, i) => {
    const title = sanitizeSongTitle(raw);
    if (!title || title.length < 3) return;
    if (JUNK_TITLE.some((re) => re.test(title))) return;
    // A bare tag ("Wind", "Speech", "Keyboard") is not a song name; neither
    // is "Song for Music" — reject so the local composer gets a turn.
    if (!title.includes(' ') && cues.has(title.toLowerCase())) return;
    if (/^song for (music|sound|audio|noise)$/i.test(title)) return;
    let score = 0;
    score += Math.max(0, 3 - i);                    // earlier ideas preferred
    const words = title.split(' ');
    if (words.length >= 2 && words.length <= 4) score += 3;
    if (words.length === 1) score += 1;
    if (title.length >= 6 && title.length <= 28) score += 2;
    if (/^song for\b/i.test(title)) score -= 2;      // last-resort pattern
    scored.push({ title, score, i });
  });
  if (!scored.length) return null;
  scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
  return { title: scored[0].title, rejected: list.length - scored.length };
}

function parseSse(text) {
  // text/event-stream: collect `data:` payloads and parse the last JSON one.
  let last = null;
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.*)$/);
    if (!m) continue;
    try { last = JSON.parse(m[1]); } catch { /* keep looking */ }
  }
  return last;
}

export async function callSongwriterTool(tool, args, opts = {}) {
  const url = opts.url || process.env.ONMUSIC_MCP_URL || ONMUSIC_MCP_URL;
  const timeoutMs = opts.timeoutMs ?? ONMUSIC_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl || fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool, arguments: args },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`OnMusic MCP HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    let msg;
    if (ct.includes('text/event-stream')) msg = parseSse(await res.text());
    else msg = await res.json();
    if (!msg) throw new Error('OnMusic MCP returned an empty response');
    if (msg.error) throw new Error(msg.error.message || 'OnMusic MCP error');
    const content = (msg.result && msg.result.content) || [];
    const text = content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
    if (!text) throw new Error('OnMusic MCP returned no text content');
    try { return JSON.parse(text); } catch { return { raw: text }; }
  } finally {
    clearTimeout(timer);
  }
}

export function clearTitleCache() {
  TITLE_CACHE.clear();
}

/**
 * Ask the OnMusic Songwriter MCP for song-name ideas from `tags`.
 * Returns { title, candidates, rejected, genre, idea, cached } or null when
 * the MCP answered but nothing usable came back. Network/HTTP errors THROW
 * (callers fall back to the local composer and record titleSource:'local').
 */
export async function generateSongTitle(tags, opts = {}) {
  const clean = [];
  const seen = new Set();
  for (const t of tags || []) {
    const s = String(t ?? '').trim();
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    clean.push(s);
  }
  if (!clean.length) return null;
  const key = clean.map((t) => t.toLowerCase()).sort().join('|');
  const cacheKey = `${opts.url || process.env.ONMUSIC_MCP_URL || ONMUSIC_MCP_URL}::${key}`;
  if (!opts.noCache && TITLE_CACHE.has(cacheKey)) {
    return { ...TITLE_CACHE.get(cacheKey), cached: true };
  }
  const genre = opts.genre !== undefined ? opts.genre : inferGenre(clean);
  const idea = buildIdea(clean);
  const args = { idea, vocals: 'instrumental' };
  if (genre) args.genre = genre;
  const data = await callSongwriterTool(ONMUSIC_MCP_TOOL, args, opts);
  const ideas = data && Array.isArray(data.title_ideas) ? data.title_ideas : [];
  const picked = pickTitle(ideas, { cues: clean });
  if (!picked) return null;
  const result = {
    title: picked.title,
    candidates: ideas,
    rejected: picked.rejected,
    genre,
    idea,
    cached: false,
  };
  if (!opts.noCache) TITLE_CACHE.set(cacheKey, { ...result, cached: false });
  return result;
}

export function titleCacheSize() {
  return TITLE_CACHE.size;
}
