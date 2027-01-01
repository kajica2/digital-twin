# Engrave — media to a music PDF, text to a spoken MP3

`lib/engrave/engrave.py` is the **talking score**: one command produces
an engraved PDF from a media file and, if you pass a text, a spoken MP3
beside it.

```bash
# both halves
npm run engrave -- media.mp4 --text "Here is the melody, read aloud." \
    --out ./out --title "Talking Fixture" --voice Samantha

# the score alone
npm run engrave -- media.mp4 --out ./out

# the suite (229 checks)
npm run test:engrave
```

The output folder holds `<slug>.musicxml`, `<slug>.pdf`, `<slug>.mp3`
and `manifest.json`. The manifest carries only basenames — never an
absolute path — the same rule the media library keeps.

## The two halves

### 1. Media → engraved PDF

1. **Decode** — any audio/video container is decoded by ffmpeg to mono
   PCM (22.05 kHz), so a phone movie works as well as a WAV.
2. **Detect notes** — frame RMS finds the note edges (a 256-sample
   window, 64-sample hop, 2.9 ms); autocorrelation finds the pitch of
   each note across its middle 60%. The lag chosen is the **smallest**
   local peak within 80% of the best, which stops a pure tone from
   reading an octave low.
3. **Measure the tempo** — the median inter-onset interval gives a first
   guess folded into 60–160 bpm; a least-squares fit of the sixteenth
   grid to the onsets refines it.
4. **Quantise** — onsets and durations snap to the sixteenth grid; notes
   that overlap are truncated at the next onset; a duplicate onset keeps
   the longer note.
5. **Write the bar** — notes that cross a barline are split into tied
   notes; every duration is decomposed into note values a type can
   express (a quarter plus a sixteenth, never 1.25). Every measure is
   checked to hold **exactly** 4/4 of sixteenths before the XML is
   written; an overfull measure raises.
6. **Engrave** — `mscore -f -o score.pdf score.musicxml` (MuseScore 4).
   The result is probed: `%PDF-` header, page count (pdfinfo, with a byte
   scan as fallback), creator, bytes.

### 2. Text → spoken MP3

`say` (macOS) speaks the text to AIFF, ffmpeg encodes it with
`libmp3lame` to MP3, and the result is measured before it is called
done: ffprobe says the codec is `mp3`, the duration is not zero, and
volumedetect says the mean level is not silence.

## What the numbers looked like on the synthetic fixture

The fixture is the 8-note melody C4 E4 G4 C5 B4 G4 E4 C4 at 100 bpm
(0.45 s of tone + 0.15 s of gap per beat), written as a WAV, then muxed
into an MP4 with a video track — so the input really is "media".

| what | measured |
|---|---|
| detected notes | 8, all 8 pitches exact |
| worst onset error | < 50 ms against the 0.6 s grid |
| worst pitch error | < 1 Hz against equal temperament |
| measured bpm | 100.22 (fixture 100.0) |
| MusicXML | 2 measures, each exactly 16 sixteenths |
| PDF | 1 page, MuseScore Studio 4.7.8, 0.783% ink when rasterised at 100 dpi |
| speech MP3 | mp3, 2.50 s, mean −16.5 dB, peak −2.2 dB |
| 3× text | 7.91 s (vs 2.50 s) |
| rate 110 vs 300 | 2.74 s vs 1.57 s |

## Two things measured the hard way

**`say` does NOT refuse an unknown voice.** `say -v NoSuchVoiceXYZ -o
out.aiff "test"` exits **0** and writes audio in the default voice. A
typo'd voice name would silently ship the wrong voice. The module
therefore checks the name against `say -v '?'` first and refuses with
the count of installed voices.

**`say -v '?'` is not column-aligned.** Short names are padded with
many spaces, long names with **one** ("Eddy (German (Germany))
de_DE"), and one language region is numeric (`ar_001` — Majed). A
`\s{2,}` split parsed 74 of the 184 lines; the parser now uses `\s+`
and allows a numeric region — 184 of 184 parse.

## Limits (honest ones)

- **Monophonic, single-staff melody.** Chords and polyphony collapse to
  one note per onset; there is no voice separation. A dense mix is not
  a transcription candidate.
- **No key detection.** The staff is written with `fifths = 0` (C
  major / A minor); pitch spelling uses sharps.
- **No lyric/text transcription.** The MP3 speaks the text you pass; it
  does not transcribe the media's speech (no STT model is cached here).
- **The speech half is macOS-only** (`say`). ffmpeg handles MP3 on any
  platform; the voice list is the Mac's.
- **The suite is machine-bound** (macOS `say`, MuseScore 4, poppler,
  ffmpeg, numpy) and is registered in `test:all` + `NON_PORTABLE`
  rather than `test:unit`.

## See also

- `lib/story/media.py` — the media shelf (ingest, frame extraction,
  audio extraction) that feeds this.
- `lib/musicxml-to-pdf.js` — the standalone MusicXML → PDF converter
  used by the chart pipeline.
- `docs/MEDIA-LIBRARY.md`, `docs/CHART-EXPORT-WORKFLOW.md`.
