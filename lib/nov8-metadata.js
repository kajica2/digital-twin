// The metadata for the three nov8 cuts.
//
// WHY A GENERATOR AND NOT THREE HAND-WRITTEN STRINGS
//
// The poster tool's own default title is "Sainted Word - <mood>", which is
// accurate and invisible: nothing about it says what the film IS, and the
// audience for a music video finds it by the picture and the title, not by
// the channel name. So the copy lives here, next to the thing it describes,
// and each entry says what the film is rather than what it is called.
//
// The three entries differ in ONE way that matters: the v3 film is the
// "evolution" cut — the same song, the same character, the pictures ordered
// by how close they are to each other in CLIP space instead of by the
// lyric. That is a genuinely different film and it deserves a title that
// says so.
//
// Copy rules, in order:
//   1. The first line is what a teenager sees in the search results. It says
//      what the video IS.
//   2. No fake engagement bait ("YOU WON'T BELIEVE", "part 1 of 999").
//      The algorithm punishes it and the audience reads it as spam.
//   3. Every hashtag earns its place: the subject, the medium, the tool, the
//      feeling. Not 30 of them.
//   4. The description says how the film was MADE, because that is the part
//      a creative teenager is actually here for.
//
// node lib/nov8-metadata.mjs          # print the plan
// node lib/nov8-metadata.mjs --json   # machine-readable

const SHARED_TAGS = [
  'animation',
  'shortfilm',
  'musicvideo',
  'generativeart',
  'aivideo',
  'indieanimation',
  'linocut',
  'ambientmusic',
  'visualizer',
  'saintedwordrecords',
];

const ENTRIES = [
  {
    id: 'v1-curtain',
    file: 'nov8-v1-curtain.mp4',
    title: 'the sound of the room, drawn in light',
    description: [
      'A man walks a corridor he cannot leave. The song is not scored over the picture — it IS the picture.',
      '',
      'Every frame is a linocut-style still, cut by hand into a film. Then seven lines are drawn across it — one per frequency band of the track — and each line moves only when its own band does. The bass line swells where the bass swells; the hiss line flickers where the hiss does.',
      '',
      'The colours are the printmaker\'s: cream, deep blue, coral, black ink. The lines are copper.',
      '',
      'Made with Midjourney stills, a Python director that cut the frames, and a frequency-band visualiser.',
      '',
      'Part of a series. Three cuts of one song.',
    ].join('\n'),
    tags: SHARED_TAGS.concat(['waveform', 'frequencyanalysis', 'printmaking']),
  },
  {
    id: 'v2-lines',
    file: 'nov8-v2-lines.mp4',
    title: 'the same song, the second cut',
    description: [
      'Same song. Same corridor. A different set of moments.',
      '',
      'The first film took the strongest picture for each line of the lyric. This one takes the SECOND strongest — the runner-up — and the result is a looser, quieter film that never quite lands on the obvious image.',
      '',
      'Seven frequency-band lines are drawn across the picture, one per band, each moving only with its own.',
      '',
      'Made with Midjourney stills, a Python director that cut the frames, and a frequency-band visualiser.',
      '',
      'Part of a series. Three cuts of one song.',
    ].join('\n'),
    tags: SHARED_TAGS.concat(['waveform', 'experimentalfilm']),
  },
  {
    id: 'v3-lines',
    file: 'nov8-v3-lines.mp4',
    title: 'the evolution of one man, ordered by feeling',
    description: [
      'The third cut is the strange one.',
      '',
      'The pictures are not in lyric order and not in file order. They are in the order of how close they look to each other — a walk through the space of the film, nearest neighbour first. So the character does not tell a story so much as MOVE through a mood: the same man, arriving at the same corridor from every direction at once.',
      '',
      'Measured on the finished film: the picture travels 1.79 in CLIP space over the cut. The lyric order would have travelled 2.69. The evolution is smoother, and it was not chosen by hand.',
      '',
      'Seven frequency-band lines are drawn across the picture, one per band, each moving only with its own.',
      '',
      'Made with Midjourney stills, a Python director that cut the frames, and a frequency-band visualiser.',
      '',
      'Part of a series. Three cuts of one song.',
    ].join('\n'),
    tags: SHARED_TAGS.concat(['waveform', 'generativecinema', 'aiart']),
  },
];

function hashtagLine(entry) {
  return entry.tags.map((t) => '#' + t.replace(/[^a-z0-9]/gi, '')).join(' ');
}

/**
 * The full description: the body, then the hashtags, then the credits.
 *
 * The hashtags go LAST on purpose — YouTube reads the first two lines for
 * the search snippet, and the tags are also set as real chips in the
 * uploader (a separate field), so the visible line is for the human.
 */
function fullDescription(entry) {
  return [entry.description, '', hashtagLine(entry), '', 'Sainted Word Records'].join('\n');
}

/**
 * The title YouTube shows: 100 characters is the hard limit, and the
 * channel name is already on the video — so the title is the HOOK, not the
 * label.
 */
function fullTitle(entry) {
  const title = entry.title;
  if (title.length <= 100) return title;
  return title.slice(0, 97).trim() + '...';
}

const PLAN = ENTRIES.map((entry) => ({
  id: entry.id,
  file: entry.file,
  title: fullTitle(entry),
  description: fullDescription(entry),
  tags: entry.tags,
}));

if (require.main === module) {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(PLAN, null, 2));
  } else {
    for (const p of PLAN) {
      console.log('=== ' + p.id + '  (' + p.file + ')');
      console.log('title: ' + p.title);
      console.log('tags : ' + p.tags.join(', '));
      console.log('desc :\n' + p.description.split('\n').map((l) => '   ' + l).join('\n'));
      console.log();
    }
  }
}

module.exports = { PLAN, ENTRIES, fullTitle, fullDescription, hashtagLine, SHARED_TAGS };
