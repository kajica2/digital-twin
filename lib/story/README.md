# lib/story — the twin's visualizer

The tools that turn a song and a pile of frames into a music video.

| file | what it does |
|---|---|
| `director.py` | the artistic director: measures the frames, cuts the ones that don't fit, matches the rest to the lyric, plans the cut (the shot lengths, the camera move, the look) and makes three versions — the last one the character's evolution |
| `lyrics.py` | the lyric layer: the words on the picture, timed to the shots (Pillow draws them, ffmpeg overlays them — `drawtext` is not in this machine's ffmpeg build) |
| `media.py` | the media library: a shelf of the clips the twin owns, each one probed once and recorded by content hash; `extract` pulls frames out of a clip for the director, `audio` pulls the sound out of a file |
| `wave_bands.py` | the track as seven frequency bands, per frame (numpy + scipy, in this project's venv) |
| `waveform.py` | draws the seven 1px waveform lines, fading in, pulsing on the beat (stdlib; runs the band analysis through this venv when it is asked for) |
| `clip_score.py` | the images × lines similarity matrix (torch + open_clip, in the Python named by `DT_CLIP_PYTHON`) |

Setup:

```bash
uv sync --project lib/story
```

The band analysis needs numpy and scipy; the drawing, the director and the
media library are stdlib-only and run on the system Python.

Tests:

```bash
npm run test:director     # the director's decisions
npm run test:media        # the media library's naming, probing and index
npm run test:lyrics       # the lyric layer's timing, wrapping and ffmpeg order
```
