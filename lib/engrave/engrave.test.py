#!/usr/bin/env python3
"""Comprehensive tests for lib/engrave/engrave.py — the talking score.

    python3 lib/engrave/engrave.test.py

THE CONTRACT THIS HOLDS

  * MEDIA -> ENGRAVED PDF. A synthesized, known melody is written as a
    WAV, muxed into an MP4 (so the input really is "media"), decoded,
    pitched, quantised and engraved by MuseScore. The test checks the
    pitches it reads back, that the measures hold exactly 4/4, and —
    independently of anything the module reports — that MuseScore wrote
    the PDF, that pdfinfo sees at least one page, and that rasterising
    the page finds ink (a blank page has 0).

  * TEXT -> SPOKEN MP3. `say` speaks it, ffmpeg encodes MP3. The test
    re-probes the MP3 with its OWN ffprobe call, re-measures the level
    with its OWN volumedetect call, and checks that a longer text is
    longer audio and a slower rate is slower audio.

  * THE REFUSALS. Silence has no notes to engrave. An unknown voice is
    refused BEFORE `say` runs — measured: `say -v NoSuchVoice` exits 0
    and silently speaks in the default voice, so the module must check
    the voice list itself. Empty text, non-.mp3 output, missing media all
    raise a sentence.

  * NEGATIVE CONTROLS. The detection test also runs a transposed melody
    and asserts the result is DIFFERENT — proving the equality check has
    teeth; a wrong expectation is checked to fail.

This suite is machine-bound (macOS `say`, MuseScore 4, poppler, ffmpeg,
numpy): it is in test:all, not test:unit. Exits 0 when every check
passes, 1 otherwise.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
import xml.etree.ElementTree as ET

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import engrave as E  # noqa: E402

_failures = []
_count = 0


def check(cond, label):
    global _count
    _count += 1
    if cond:
        print("  \033[32mok\033[0m   %s" % label)
    else:
        print("  \033[31mFAIL\033[0m %s" % label)
        _failures.append(label)


def eq(got, want, label):
    check(got == want, "%s (got %r, want %r)" % (label, got, want))


def raises(fn, needle, label):
    """The call must raise EngraveError and the message must say why."""
    try:
        fn()
    except E.EngraveError as err:
        check(needle.lower() in str(err).lower(),
              "%s (raised: %r)" % (label, str(err)[:120]))
    except Exception as err:                      # noqa: BLE001
        check(False, "%s — raised %s, not EngraveError: %r"
              % (label, type(err).__name__, str(err)[:120]))
    else:
        check(False, "%s — did not raise" % label)


TMP = tempfile.mkdtemp(prefix='engrave-test-')
print("\n[engrave.test] tmp: %s\n" % TMP)


# ---------------------------------------------------------------------------
# Fixtures the test owns — independent of the module under test.
# ---------------------------------------------------------------------------
SR = 22050
MELODY = [(60, 1), (64, 1), (67, 1), (72, 1), (71, 1), (67, 1), (64, 1), (60, 1)]
MELODY_MIDI = [60, 64, 67, 72, 71, 67, 64, 60]
FIXTURE_BPM = 100.0


def synth(melody, bpm=FIXTURE_BPM, tone_frac=0.75, sr=SR):
    """A deterministic melody: 3 harmonics, 12 ms fades, 25% gate gap."""
    beat = 60.0 / bpm
    out = []
    for midi, beats in melody:
        f = 440.0 * 2 ** ((midi - 69) / 12.0)
        n = int(round(beats * beat * sr))
        t = np.arange(n) / sr
        tone_len = int(round(n * tone_frac))
        tt = t[:tone_len]
        env = np.clip(np.minimum(tt / 0.012, (tone_len / sr - tt) / 0.012), 0, 1)
        sig = np.zeros(n)
        sig[:tone_len] = (0.6 * np.sin(2 * np.pi * f * tt)
                          + 0.3 * np.sin(2 * np.pi * 2 * f * tt)
                          + 0.15 * np.sin(2 * np.pi * 3 * f * tt)) * env
        out.append(sig)
    return np.concatenate(out).astype(np.float32)


def write_wav(path, samples, sr=SR):
    pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return path


def mux_mp4(wav_path, mp4_path):
    """Audio + a tiny video track = a real 'media' container."""
    subprocess.run([
        'ffmpeg', '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=0x101418:s=320x180:r=10',
        '-i', wav_path, '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', mp4_path,
    ], check=True)
    return mp4_path


def xml_measures(xml_path):
    """[(total_duration, [midi...])] read with the stdlib parser."""
    root = ET.parse(xml_path).getroot()
    out = []
    for m in root.findall('./part/measure'):
        total = 0
        pitches = []
        for n in m.findall('note'):
            total += int(n.find('duration').text)
            p = n.find('pitch')
            if p is not None:
                step = p.find('step').text
                alter = int(p.find('alter').text) if p.find('alter') is not None else 0
                octave = int(p.find('octave').text)
                base = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}[step]
                midi = 12 * (octave + 1) + base + alter
                if not n.findall('tie[@type="stop"]'):
                    pitches.append(midi)     # tie continuations are not new notes
        out.append((total, pitches))
    return out


def raw_ffprobe(path):
    return subprocess.run(
        ['ffprobe', '-v', 'error', '-show_entries',
         'format=format_name,duration:stream=codec_name,sample_rate,channels',
         '-of', 'default=nw=1', str(path)],
        capture_output=True, text=True, check=True).stdout


def raw_pdfinfo(path):
    return subprocess.run(['pdfinfo', str(path)],
                          capture_output=True, text=True).stdout


def raster_ink(pdf_path, prefix, dpi=100):
    """Rasterise page 1 (poppler pdftoppm -> PGM) and count dark pixels.

    Parses the P5 PGM itself — the test does not trust a helper from the
    module, and does not need Pillow.
    """
    subprocess.run(['pdftoppm', '-r', str(dpi), '-gray', str(pdf_path), prefix],
                   check=True, capture_output=True)
    page = prefix + '-1.pgm'
    with open(page, 'rb') as fh:
        data = fh.read()
    parts = data.split(b'\n', 3)
    if parts[0].strip() != b'P5':
        return None
    w, h = [int(x) for x in parts[1].split()]
    raw = parts[3]
    dark = sum(1 for b in raw if b < 200)
    return {'w': w, 'h': h, 'pixels': len(raw),
            'dark_fraction': dark / float(len(raw)) if raw else 0.0}


# ---------------------------------------------------------------------------
# 1. Pitch maths and the frame-level detector
# ---------------------------------------------------------------------------
def test_pitch_math():
    print("\npitch maths")
    eq(E.hz_to_midi(440.0), 69.0, "A4 = MIDI 69")
    eq(E.midi_from_hz(440.0), 69, "440 Hz reads as 69")
    check(abs(E.hz_to_midi(261.63) - 60.0) < 0.01, "C4 261.63 Hz = MIDI 60")
    check(abs(E.midi_to_hz(69) - 440.0) < 1e-9, "MIDI 69 = 440 Hz")
    check(abs(E.midi_to_hz(60) - 261.6256) < 0.01, "MIDI 60 = 261.63 Hz")
    for m in (36, 60, 69, 84, 96):
        check(E.midi_from_hz(E.midi_to_hz(m)) == m,
              "round trip midi %d -> Hz -> midi" % m)
    check(E.midi_from_hz(444.0) == 69, "a sharp 440 (444 Hz) still reads 69")
    eq(E.midi_from_hz(455.0), 70, "455 Hz is closer to A#4 -> 70")


def test_f0_of_frame():
    print("\nautocorrelation f0")
    n = 2048
    t = np.arange(n) / float(SR)
    f_sine = E.f0_of_frame(0.5 * np.sin(2 * np.pi * 440.0 * t))
    check(f_sine is not None and abs(f_sine - 440.0) < 2.0,
          "440 Hz sine -> %.1f Hz" % (f_sine or -1))
    harmonic = (0.6 * np.sin(2 * np.pi * 261.63 * t)
                + 0.3 * np.sin(2 * np.pi * 2 * 261.63 * t)
                + 0.15 * np.sin(2 * np.pi * 3 * 261.63 * t))
    f_h = E.f0_of_frame(harmonic)
    check(f_h is not None and abs(f_h - 261.63) < 2.0,
          "C4 with harmonics -> %.1f Hz (no octave error)" % (f_h or -1))
    f_high = E.f0_of_frame(0.5 * np.sin(2 * np.pi * 880.0 * t))
    check(f_high is not None and abs(f_high - 880.0) < 4.0,
          "880 Hz -> %.1f Hz" % (f_high or -1))
    check(E.f0_of_frame(np.zeros(n)) is None, "silence frame -> None")
    low = E.f0_of_frame(1e-5 * np.sin(2 * np.pi * 440.0 * t))
    check(low is None or low > 0, "near-silent frame does not crash")


def test_detect_notes():
    print("\ndetect notes from PCM")
    notes = E.detect_notes(synth(MELODY))
    eq([n['midi'] for n in notes], MELODY_MIDI, "the 8 melody pitches, in order")
    expected_starts = [i * 0.6 for i in range(len(MELODY))]
    worst_ons = max(abs(n['start'] - s) for n, s in zip(notes, expected_starts))
    check(worst_ons < 0.05, "onsets land on the 0.6 s grid (worst %.3f s)" % worst_ons)
    worst_hz = max(abs(n['hz'] - E.midi_to_hz(m))
                   for n, m in zip(notes, MELODY_MIDI))
    check(worst_hz < 1.0, "each hz is within 1 Hz of its equal-tempered pitch "
                          "(worst %.3f Hz)" % worst_hz)
    worst_dur = max(abs((n['end'] - n['start']) - 0.45) for n in notes)
    check(worst_dur < 0.06, "note lengths are ~0.45 s (worst off %.3f s)" % worst_dur)

    # Negative control: transposition actually changes what is detected.
    transposed = E.detect_notes(synth([(m + 5, b) for m, b in MELODY]))
    eq([n['midi'] for n in transposed], [m + 5 for m in MELODY_MIDI],
       "a +5 semitone melody detects +5")
    check([n['midi'] for n in transposed] != MELODY_MIDI,
          "negative control: the transposed list is DIFFERENT from the original")

    repeated = E.detect_notes(synth([(60, 1), (60, 1)]))
    eq([n['midi'] for n in repeated], [60, 60],
       "the same pitch twice is two notes, not one")
    single = E.detect_notes(synth([(69, 1)]))
    eq([n['midi'] for n in single], [69], "a single A4 is one note")
    eq(E.detect_notes(np.zeros(SR * 2, dtype=np.float32)), [],
       "silence -> no notes")
    rng = np.random.default_rng(7)
    noise = (rng.normal(0, 0.002, SR * 2)).astype(np.float32)
    eq(E.detect_notes(noise), [], "quiet noise -> no notes (no invented pitches)")


# ---------------------------------------------------------------------------
# 2. Tempo and quantisation
# ---------------------------------------------------------------------------
def test_bpm():
    print("\ntempo estimate and refinement")
    eq(E.estimate_bpm([0.0, 0.6, 1.2, 1.8]), 100.0, "0.6 s spacing = 100 bpm")
    eq(E.estimate_bpm([0.0, 0.3, 0.6, 0.9, 1.2]), 100.0,
       "0.3 s spacing folds to 100 bpm (not 200)")
    eq(E.estimate_bpm([0.0, 0.5, 1.0, 1.5]), 120.0, "0.5 s spacing = 120 bpm")
    eq(E.estimate_bpm([]), E.DEFAULT_BPM, "no onsets -> default bpm")
    eq(E.estimate_bpm([3.0]), E.DEFAULT_BPM, "one onset -> default bpm")

    jittered = [0.004, 0.598, 1.203, 1.797, 2.401, 2.998]
    first = E.estimate_bpm(jittered)
    refined = E.refine_bpm(jittered, first)
    check(abs(refined - 100.0) < 0.3,
          "least-squares refinement lands within 0.3 of 100 bpm (got %.2f)" % refined)
    check(abs(refined - 100.0) <= abs(first - 100.0) + 0.5,
          "refinement is not worse than the first guess (%.2f -> %.2f)"
          % (first, refined))
    eq(E.refine_bpm([0.0], 100.0), 100.0, "refining one onset changes nothing")
    eq(E.refine_bpm([0.0, 0.6], 0), 0, "a zero bpm is returned unchanged")


def test_quantize():
    print("\nquantise to the sixteenth grid")
    # at 120 bpm a sixteenth is 0.125 s
    notes = [{'start': 0.0, 'end': 0.36, 'midi': 60},
             {'start': 0.5, 'end': 0.86, 'midi': 64}]
    ev = E.quantize_events(notes, 120.0)
    eq([e['start16'] for e in ev], [0, 4], "onsets land on 16th indices 0 and 4")
    eq([e['dur16'] for e in ev], [3, 3], "0.36 s at 120 bpm = 3 sixteenths")
    eq([e['midi'] for e in ev], [60, 64], "pitches carried through")

    overlapping = [{'start': 0.0, 'end': 0.6, 'midi': 60},
                   {'start': 0.3, 'end': 0.9, 'midi': 62}]
    ev2 = E.quantize_events(overlapping, 120.0)
    eq(len(ev2), 2, "two notes survive reads")
    eq(ev2[0]['dur16'], ev2[1]['start16'] - ev2[0]['start16'],
       "the first note is truncated exactly at the second onset")
    check(ev2[0]['start16'] + ev2[0]['dur16'] <= ev2[1]['start16'],
          "quantised notes never overlap")

    dup = [{'start': 0.0, 'end': 0.12, 'midi': 60},
           {'start': 0.001, 'end': 0.6, 'midi': 67}]
    ev3 = E.quantize_events(dup, 120.0)
    eq(len(ev3), 1, "two notes on one onset collapse to one")
    eq(ev3[0]['midi'], 67, "the longer note wins the onset")
    eq(E.quantize_events([], 100.0), [], "no notes -> no events")

    ev4 = E.quantize_events([{'start': 0.0, 'end': 0.36, 'midi': 60},
                             {'start': 0.0, 'end': 0.36, 'midi': 72}], 120.0)
    eq(len(ev4), 1, "identical onsets and lengths collapse to one")


def test_decompose_and_measures():
    print("\ndurations decompose and measures fill exactly")
    for n in range(1, 17):
        parts = E.decompose_duration(n)
        check(sum(p[0] for p in parts) == n,
              "%2d sixteenths decompose to a sum of %d" % (n, n))
    eq(E.decompose_duration(16), [(16, 'whole', 0)], "a full bar is a whole note")
    eq(E.decompose_duration(5), [(4, 'quarter', 0), (1, '16th', 0)],
       "5 = quarter + 16th, never an un-notatable 1.25")
    eq(E.decompose_duration(6), [(6, 'quarter', 1)], "6 = dotted quarter")
    eq(E.decompose_duration(3), [(3, 'eighth', 1)], "3 = dotted eighth")
    raises(lambda: E.decompose_duration(0), 'sixteenths',
           "0 sixteenths is refused")

    # A note crossing the barline is SPLIT into tied notes.
    measures = E.group_measures([{'start16': 12, 'dur16': 8, 'midi': 60}])
    eq(len(measures), 2, "the event opens a second measure")
    for i, items in enumerate(measures):
        eq(sum(it['dur16'] for it in items), E.BAR16,
           "measure %d holds exactly %d sixteenths" % (i + 1, E.BAR16))
        for it in items:
            check((it['dur16'], it['type'], it['dots']) in E.DURATIONS,
                  "measure %d item %r is an expressible note value"
                  % (i + 1, (it['dur16'], it['type'])))

    m1, m2 = measures
    last1, first2 = m1[-1], m2[0]
    check(last1['kind'] == 'note' and last1['tie_start'] and not last1['tie_stop'],
          "the note that crosses the barline ties OUT of measure 1")
    check(first2['kind'] == 'note' and first2['tie_stop'] and not first2['tie_start'],
          "and ties INTO measure 2")
    eq(first2['midi'], 60, "the tied continuation keeps its pitch")

    # Gapless run: no rests at all.
    gapless = E.group_measures([{'start16': 0, 'dur16': 8, 'midi': 60},
                                {'start16': 8, 'dur16': 8, 'midi': 64}])
    eq(len(gapless), 1, "two half notes fill one measure")
    check(all(it['kind'] == 'note' for it in gapless[0]),
          "no rest is inserted where the notes are contiguous")

    # Gaps and leading silence become rests that complete the bar.
    gaps = E.group_measures([{'start16': 4, 'dur16': 4, 'midi': 60}])
    eq(len(gaps), 1, "one measure for a single mid-bar note")
    eq(sum(it['dur16'] for it in gaps[0]), E.BAR16, "rests complete the bar")
    eq(gaps[0][0]['kind'], 'rest', "the leading silence is a rest")
    eq(gaps[0][0]['dur16'], 4, "the leading rest is a quarter")
    eq(gaps[0][-1]['kind'], 'rest', "the trailing silence is a rest")
    eq(gaps[0][-1]['dur16'], 8, "the trailing rest is a half note")

    # A full bar of rest for an empty score is still a legal bar.
    empty = E.group_measures([])
    eq(len(empty), 1, "an empty event list still has one measure")
    eq(empty[0][0]['dur16'], E.BAR16, "the empty measure is a whole-bar rest")


def test_musicxml():
    print("\nMusicXML — well-formed, exact, and escaped")
    events = [{'start16': 4 * i, 'dur16': 3, 'midi': m} for i, m in enumerate(MELODY_MIDI)]
    xml_text = E.build_musicxml(events, 100.0, title='A <Test> & "Song"', part_name='Lead')
    check(xml_text.startswith('<?xml version="1.0"'), "has the XML declaration")
    check('<score-partwise version="3.1">' in xml_text, "is score-partwise 3.1")
    root = ET.fromstring(xml_text)
    eq(root.tag, 'score-partwise', "parses as a score-partwise document")
    eq(root.findtext('./work/work-title'), 'A <Test> & "Song"',
       "the title survives escaping and parses back")
    eq(root.findtext('./part-list/score-part/part-name'), 'Lead',
       "the part name is written")
    eq(root.findtext('./part/measure/attributes/divisions'), '4',
       "divisions = 4 per quarter")
    eq(root.findtext('./part/measure/attributes/time/beats'), '4', "4/4 time")
    eq(root.findtext('./part/measure/attributes/clef/sign'), 'G', "treble clef")
    eq(root.find('./part/measure/direction/sound').get('tempo'), '100',
       "the tempo is stated on the sound element")

    path = os.path.join(TMP, 'unit.musicxml')
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(xml_text)
    measures = xml_measures(path)
    check(len(measures) >= 2, "8 quarter-ish notes span at least 2 bars")
    check(all(total == E.BAR16 for total, _ in measures),
          "every measure sums to exactly %d sixteenths" % E.BAR16)
    pitches = [m for _, ps in measures for m in ps]
    eq(pitches, MELODY_MIDI, "the written pitches are the input pitches")
    check('<tie ' not in xml_text, "an untied score carries no tie elements")

    # Spelling checks straight off the XML.
    one = E.build_musicxml([{'start16': 0, 'dur16': 4, 'midi': 61}], 100.0)
    check('<step>C</step><alter>1</alter><octave>4</octave>' in one,
          "MIDI 61 spells C#4")
    zero = E.build_musicxml([{'start16': 0, 'dur16': 4, 'midi': 60}], 100.0)
    check('<step>C</step><octave>4</octave>' in zero, "MIDI 60 spells C4 (no alter)")
    bar = E.build_musicxml([{'start16': 0, 'dur16': 4, 'midi': 60}], 100.0)
    check('<barline location="right">' in bar, "the last measure has a final barline")

    # Ties in the XML: crossing events produce paired tie start/stop tags.
    tied = E.build_musicxml([{'start16': 12, 'dur16': 8, 'midi': 60}], 100.0)
    troot = ET.fromstring(tied)
    starts = len(troot.findall('./part/measure/note/tie[@type="start"]'))
    stops = len(troot.findall('./part/measure/note/tie[@type="stop"]'))
    check(starts >= 1 and starts == stops,
          "ties are balanced: %d start, %d stop" % (starts, stops))

    # The 100 bpm tempo written as 100 — and a fractional bpm keeps a decimal.
    frac = E.build_musicxml(events, 100.26, title='f')
    check('per-minute>100.3<' in frac, "a fractional bpm is written to one decimal")


# ---------------------------------------------------------------------------
# 3. Command plans & parsers (pure)
# ---------------------------------------------------------------------------
def test_command_plans():
    print("\nsay / ffmpeg command plans")
    say_cmd = E.plan_say_command('say', 't.txt', 'o.aiff', voice='Samantha', rate=180)
    eq(say_cmd[0], 'say', "say argv starts with the binary")
    eq(say_cmd, ['say', '-v', 'Samantha', '-r', '180', '-o', 'o.aiff', '-f', 't.txt'],
       "the say argv is exactly what we expect")
    plain = E.plan_say_command('say', 't.txt', 'o.aiff')
    eq(plain, ['say', '-o', 'o.aiff', '-f', 't.txt'],
       "with no voice or rate, neither flag is passed")
    check(plain[-2:] == ['-f', 't.txt'],
          "the text goes through a file (-f), not a shell-quoted argument")

    mp3_cmd = E.plan_mp3_command('ffmpeg', 'o.aiff', 'o.mp3')
    eq(mp3_cmd[0], 'ffmpeg', "ffmpeg argv starts with the binary")
    check('libmp3lame' in mp3_cmd, "the MP3 encoder is libmp3lame")
    eq(mp3_cmd[-1], 'o.mp3', "the output path is the last argument")
    check('-y' in mp3_cmd, "it overwrites without prompting")
    check('o.aiff' in mp3_cmd, "the input AIFF is passed")

    eq(E.validate_speech_text('  hello  '), 'hello', "text is stripped for speaking")
    raises(lambda: E.validate_speech_text(''), 'empty', "empty text is refused")
    raises(lambda: E.validate_speech_text('   \n\t '), 'empty',
           "whitespace-only text is refused")
    raises(lambda: E.validate_speech_text('x' * (E.MAX_SPEECH_CHARS + 1)), 'limit',
           "text over the limit is refused")


def test_parsers():
    print("\nvoice / ffprobe / volumedetect / pdfinfo parsers")
    sample = (
        "Albert              en_US    # Hello! My name is Albert.\n"
        "Bad News            en_US    # Hello! My name is Bad News.\n"
        "Eddy (German (Germany)) de_DE    # Hallo! Ich heiße Eddy.\n"
        "Majed               ar_001   # hello\n"
        "not a voice line\n"
    )
    voices = E.parse_voices(sample)
    eq(len(voices), 4, "four voice lines parse, the junk line is skipped")
    eq(voices[0], {'name': 'Albert', 'lang': 'en_US'}, "simple name and lang")
    eq(voices[1]['name'], 'Bad News', "a name with a space keeps its space")
    eq(voices[2]['name'], 'Eddy (German (Germany))', "parenthesised name parses")
    eq(voices[3]['lang'], 'ar_001', "a numeric region (UN M.49) parses")
    eq(E.parse_voices(''), [], "no text -> no voices")

    real = E.list_voices()
    check(len(real) > 50, "this machine reports > 50 voices (%d)" % len(real))
    names = {v['name'] for v in real}
    check('Samantha' in names, "Samantha is among them")
    check(all('_' in v['lang'] or '-' in v['lang'] for v in real),
          "every real voice has a lang region")

    eq(E.parse_volumedetect('... mean_volume: -16.5 dB\n... max_volume: -2.2 dB\n'),
       (-16.5, -2.2), "volumedetect numbers parse")
    eq(E.parse_volumedetect('nothing here'), (None, None),
       "no volumedetect line -> (None, None)")

    payload = {'format': {'format_name': 'mp3', 'duration': '2.497'},
               'streams': [{'codec_name': 'mp3', 'codec_type': 'audio',
                            'sample_rate': '22050', 'channels': 1}]}
    parsed = E.parse_ffprobe(payload)
    eq(parsed['codec'], 'mp3', "ffprobe JSON: codec")
    eq(parsed['duration_s'], 2.497, "ffprobe JSON: duration")
    eq(parsed['sample_rate'], 22050, "ffprobe JSON: sample rate")
    eq(parsed['channels'], 1, "ffprobe JSON: channels")
    eq(E.parse_ffprobe({'format': {}, 'streams': [{'codec_type': 'video'}]}), None,
       "a video-only payload has no audio -> None")

    info = E.parse_pdfinfo('Title:           X\nCreator:         MuseScore Studio\n'
                           'Pages:           2\nPage size:       595 x 842 pts\n')
    eq(info['pages'], '2', "pdfinfo: pages")
    eq(info['creator'], 'MuseScore Studio', "pdfinfo: creator")
    check('pages' not in E.parse_pdfinfo('garbage'),
          "pdfinfo of garbage has no pages key")


# ---------------------------------------------------------------------------
# 4. Toolchain
# ---------------------------------------------------------------------------
def test_toolchain():
    print("\ntoolchain present")
    for tool in ('ffmpeg', 'ffprobe', 'mscore', 'say', 'pdfinfo', 'pdftoppm'):
        check(shutil.which(tool) is not None, "%s is on PATH" % tool)
    ver = subprocess.run(['mscore', '--version'], capture_output=True, text=True,
                         timeout=60).stdout
    check('MuseScore' in ver, "MuseScore answers its version (%s)" % ver.strip()[:40])


# ---------------------------------------------------------------------------
# 5. Media -> engraved PDF, end to end, against real tools
# ---------------------------------------------------------------------------
def test_engrave_media():
    print("\nmedia -> engraved PDF (end to end)")
    wav_path = write_wav(os.path.join(TMP, 'melody.wav'), synth(MELODY))
    mp4_path = mux_mp4(wav_path, os.path.join(TMP, 'melody.mp4'))
    check(os.path.getsize(mp4_path) > 10000, "the fixture MP4 has bytes")
    probe_text = raw_ffprobe(mp4_path)
    check('codec_name=h264' in probe_text, "the fixture really is a movie (h264)")
    check('codec_name=aac' in probe_text, "the movie carries AAC audio")

    out_dir = os.path.join(TMP, 'score-out')
    rec = E.engrave_media(mp4_path, out_dir, title='Melody Fixture')
    xml_path = os.path.join(out_dir, rec['musicxml'])
    pdf_path = os.path.join(out_dir, rec['pdf'])
    check(os.path.exists(xml_path), "the MusicXML was written")
    check(os.path.exists(pdf_path), "the PDF was written")

    eq(rec['notes'], 8, "eight notes in the score")
    eq(rec['detected_notes'], 8, "eight notes detected")
    eq(rec['midi'], MELODY_MIDI, "the pitches are the fixture melody")
    check(abs(rec['bpm'] - FIXTURE_BPM) <= 1.5,
          "measured bpm is ~100 (%.2f)" % rec['bpm'])
    check(rec['pages'] >= 1, "the PDF has at least one page")
    check(rec['pdf_bytes'] > 5000, "the PDF has real bytes (%d)" % rec['pdf_bytes'])
    check('MuseScore' in rec['pdf_creator'],
          "the PDF creator is MuseScore (%r)" % rec['pdf_creator'])
    eq(rec['media'], 'melody.mp4', "the record names the media by basename")
    check(out_dir not in json.dumps(rec) and '/Users/' not in json.dumps(rec),
          "the record carries no absolute path")

    # --- independent reads (the test does not trust the module's numbers) ---
    with open(pdf_path, 'rb') as fh:
        check(fh.read(5) == b'%PDF-', "the file starts with %PDF-")
    check(os.path.getsize(pdf_path) == rec['pdf_bytes'],
          "the measured PDF size matches the record")
    raw_info = raw_pdfinfo(pdf_path)
    pages_m = re.search(r'^Pages:\s+(\d+)', raw_info, re.M)
    check(pages_m is not None and int(pages_m.group(1)) == rec['pages'],
          "pdfinfo independently agrees on the page count")
    check('MuseScore' in raw_info, "pdfinfo independently says MuseScore made it")
    check('Melody Fixture' in raw_info, "the PDF title carries the work title")

    measures = xml_measures(xml_path)
    eq(len(measures), 2, "the MusicXML has 2 measures")
    check(all(total == E.BAR16 for total, _ in measures),
          "every measure holds exactly 16 sixteenths")
    eq([m for _, ps in measures for m in ps], MELODY_MIDI,
       "the MusicXML pitches equal the melody")

    ink = raster_ink(pdf_path, os.path.join(TMP, 'page'))
    check(ink is not None, "pdftoppm rasterised page 1")
    check(ink['w'] > 400 and ink['h'] > 500,
          "the page is a real page (%dx%d px)" % (ink['w'], ink['h']))
    check(0.001 < ink['dark_fraction'] < 0.25,
          "the engraved page has ink and is not blank (%.3f%% dark)"
          % (100 * ink['dark_fraction']))

    # Re-running is idempotent: same files, same numbers, nothing accumulates.
    before = sorted(os.listdir(out_dir))
    rec2 = E.engrave_media(mp4_path, out_dir, title='Melody Fixture')
    after = sorted(os.listdir(out_dir))
    eq(after, before, "re-running writes no extra files")
    eq(rec2['midi'], rec['midi'], "re-running finds the same pitches")
    eq(rec2['bpm'], rec['bpm'], "re-running finds the same bpm")

    # Refusals.
    silent = write_wav(os.path.join(TMP, 'silence.wav'),
                       np.zeros(SR * 2, dtype=np.float32))
    raises(lambda: E.engrave_media(silent, os.path.join(TMP, 'x')),
           'no pitched notes', "a silent file has nothing to engrave")
    raises(lambda: E.engrave_media(os.path.join(TMP, 'missing.mp4'), out_dir),
           'not found', "a missing media file is refused by name")
    corrupt = os.path.join(TMP, 'corrupt.mp4')
    with open(corrupt, 'wb') as fh:
        fh.write(b'not a movie')
    raises(lambda: E.engrave_media(corrupt, out_dir), 'decode',
           "a corrupt file is refused with the decoder's reason")
    return mp4_path


# ---------------------------------------------------------------------------
# 6. Text -> spoken MP3
# ---------------------------------------------------------------------------
def test_speech():
    print("\ntext -> spoken MP3 (end to end)")
    out_dir = os.path.join(TMP, 'speech-out')
    os.makedirs(out_dir, exist_ok=True)
    sentence = "The quick brown fox jumps over the lazy dog."
    mp3 = os.path.join(out_dir, 'short.mp3')
    rec = E.synthesize_speech(sentence, mp3, voice='Samantha')
    check(os.path.exists(mp3), "the MP3 exists")
    eq(rec['mp3'], 'short.mp3', "the record names the file by basename")
    eq(rec['codec'], 'mp3', "the measured codec is mp3")
    eq(rec['voice'], 'Samantha', "the record names the voice")
    check(0.8 < rec['duration_s'] < 12.0,
          "duration is plausible for one sentence (%.2f s)" % rec['duration_s'])
    check(rec['bytes'] > 5000, "the MP3 has real bytes (%d)" % rec['bytes'])
    check(-40.0 < rec['mean_db'] < -5.0,
          "the mean level is speech, not silence (%.1f dB)" % rec['mean_db'])
    check(rec['max_db'] is not None and rec['max_db'] <= 0.5,
          "the peak is below clipping (%.1f dB)" % rec['max_db'])
    check(isinstance(rec['sample_rate'], int) and rec['sample_rate'] > 8000,
          "a sample rate is recorded")

    # Independent probe.
    raw = raw_ffprobe(mp3)
    check('codec_name=mp3' in raw, "ffprobe independently says codec mp3")
    check('format_name=mp3' in raw, "ffprobe independently says the format is mp3")
    dur_m = re.search(r'^duration=([0-9.]+)', raw, re.M)
    check(dur_m is not None and abs(float(dur_m.group(1)) - rec['duration_s']) < 0.01,
          "ffprobe independently agrees on the duration")
    check(os.path.getsize(mp3) == rec['bytes'], "the file size matches the record")

    level = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', mp3,
                            '-af', 'volumedetect', '-f', 'null', '-'],
                           capture_output=True, text=True).stderr
    mean_m = re.search(r'mean_volume:\s*(-?[0-9.]+)\s*dB', level)
    check(mean_m is not None and abs(float(mean_m.group(1)) - rec['mean_db']) < 0.15,
          "volumedetect independently agrees on the mean level")

    # Longer text -> longer audio.
    long_text = sentence + " " + sentence + " " + sentence
    rec_long = E.synthesize_speech(long_text, os.path.join(out_dir, 'long.mp3'),
                                   voice='Samantha')
    check(rec_long['duration_s'] > rec['duration_s'] * 1.5,
          "a 3x longer text is >1.5x longer audio (%.2f vs %.2f s)"
          % (rec_long['duration_s'], rec['duration_s']))
    eq(rec_long['chars'], len(long_text), "the record carries the character count")

    # Slower rate -> slower audio.
    slow = E.synthesize_speech(sentence, os.path.join(out_dir, 'slow.mp3'),
                               voice='Samantha', rate=110)
    fast = E.synthesize_speech(sentence, os.path.join(out_dir, 'fast.mp3'),
                               voice='Samantha', rate=300)
    check(slow['duration_s'] > fast['duration_s'] * 1.25,
          "rate 110 is slower than rate 300 (%.2f vs %.2f s)"
          % (slow['duration_s'], fast['duration_s']))
    eq(slow['rate'], 110, "the record carries the rate")

    # Refusals — and the one measured trap: say exits 0 on an unknown voice.
    ghost = os.path.join(out_dir, 'ghost.mp3')
    raises(lambda: E.synthesize_speech(sentence, ghost, voice='No Such Voice 123'),
           'voice', "an unknown voice is refused")
    check(not os.path.exists(ghost),
          "…and the refusal happens BEFORE a file is written")
    raises(lambda: E.synthesize_speech(sentence, os.path.join(out_dir, 'x.wav')),
           'mp3', "a non-.mp3 output name is refused")
    raises(lambda: E.synthesize_speech('   ', os.path.join(out_dir, 'empty.mp3')),
           'empty', "whitespace text is refused")

    # Default voice (no -v) still produces a valid MP3.
    default_mp3 = os.path.join(out_dir, 'default.mp3')
    rec_def = E.synthesize_speech(sentence, default_mp3)
    eq(rec_def['codec'], 'mp3', "the system default voice produces an MP3")
    check(rec_def['duration_s'] > 0.5, "the default-voice MP3 has duration")


# ---------------------------------------------------------------------------
# 7. The combined talking score (manifest + both artifacts)
# ---------------------------------------------------------------------------
def test_talking_score(mp4_path):
    print("\nthe talking score — both artifacts + manifest")
    out_dir = os.path.join(TMP, 'talking-out')
    text = "Here is the melody, read aloud."
    manifest = E.build_talking_score(mp4_path, text, out_dir,
                                     title='Talking Fixture', voice='Samantha')
    files = sorted(os.listdir(out_dir))
    eq(files, ['manifest.json', 'talking-fixture.mp3',
               'talking-fixture.musicxml', 'talking-fixture.pdf'],
       "the folder holds exactly the two artifacts, their source, and the manifest")

    with open(os.path.join(out_dir, 'manifest.json'), encoding='utf-8') as fh:
        on_disk = json.load(fh)
    eq(on_disk['title'], 'Talking Fixture', "manifest title")
    eq(on_disk['media'], 'melody.mp4', "manifest names the media, not a path")
    eq(on_disk['score']['notes'], 8, "manifest: score notes")
    eq(on_disk['score']['midi'], MELODY_MIDI, "manifest: the score pitches")
    eq(on_disk['speech']['codec'], 'mp3', "manifest: speech codec")
    eq(on_disk['speech']['voice'], 'Samantha', "manifest: speech voice")
    check(on_disk['created_at'].endswith('+00:00'), "manifest carries a UTC timestamp")

    raw = json.dumps(on_disk)
    check(out_dir not in raw and '/Users/' not in raw,
          "the manifest carries no absolute path")

    # Independent re-measure against the files on disk.
    raw = raw_ffprobe(os.path.join(out_dir, 'talking-fixture.mp3'))
    check('codec_name=mp3' in raw, "the MP3 on disk is mp3 (ffprobe)")
    json_path = os.path.join(out_dir, 'talking-fixture.musicxml')
    measures = xml_measures(json_path)
    check(all(total == E.BAR16 for total, _ in measures),
          "the MusicXML on disk has exact measures")
    eq([m for _, ps in measures for m in ps], MELODY_MIDI,
       "the MusicXML on disk carries the melody")
    check(os.path.getsize(os.path.join(out_dir, 'talking-fixture.pdf')) ==
          on_disk['score']['pdf_bytes'], "the PDF on disk matches the manifest size")

    # The score half equals what a standalone engrave_media run reports.
    solo = E.engrave_media(mp4_path, os.path.join(TMP, 'solo-out'),
                           title='Talking Fixture')
    eq(solo['midi'], on_disk['score']['midi'], "solo and combined agree on pitches")
    eq(solo['bpm'], on_disk['score']['bpm'], "solo and combined agree on bpm")

    # Bad inputs are refused BEFORE the engraving starts — nothing half-done.
    bad_dir = os.path.join(TMP, 'bad-out')
    raises(lambda: E.build_talking_score(mp4_path, '   ', bad_dir),
           'empty', "empty speech text is refused in the combined build")
    check(not os.path.exists(bad_dir),
          "…and nothing is written for the failed build")
    bad_voice_dir = os.path.join(TMP, 'bad-voice-out')
    raises(lambda: E.build_talking_score(mp4_path, 'hello', bad_voice_dir,
                                         voice='No Such Voice 123'),
           'voice', "an unknown voice is refused in the combined build")
    check(not os.path.exists(bad_voice_dir),
          "…and nothing is written when the voice is unknown")
    raises(lambda: E.build_talking_score(os.path.join(TMP, 'nope.mp4'), 'hi',
                                         os.path.join(TMP, 'bad-out2')),
           'not found', "a missing media file is refused in the combined build")


# ---------------------------------------------------------------------------
# 8. CLI
# ---------------------------------------------------------------------------
def test_cli(mp4_path):
    print("\nthe CLI")
    out_dir = os.path.join(TMP, 'cli-out')
    script = os.path.join(HERE, 'engrave.py')
    proc = subprocess.run(
        [sys.executable, script, mp4_path, '--text', 'Command line test.',
         '--out', out_dir, '--title', 'CLI Fixture', '--voice', 'Samantha'],
        capture_output=True, text=True, timeout=300)
    eq(proc.returncode, 0, "CLI exit code on success")
    check('score:' in proc.stdout, "CLI prints the score line")
    check('speech:' in proc.stdout, "CLI prints the speech line")
    check('manifest:' in proc.stdout, "CLI prints the manifest path")
    check(os.path.exists(os.path.join(out_dir, 'cli-fixture.pdf')), "CLI wrote the PDF")
    check(os.path.exists(os.path.join(out_dir, 'cli-fixture.mp3')), "CLI wrote the MP3")

    help_proc = subprocess.run([sys.executable, script, '--help'],
                               capture_output=True, text=True, timeout=60)
    eq(help_proc.returncode, 0, "--help exits 0")
    check('Engrave' in help_proc.stdout, "--help names the job")

    bad = subprocess.run([sys.executable, script, os.path.join(TMP, 'missing.mp4'),
                          '--out', out_dir], capture_output=True, text=True, timeout=60)
    eq(bad.returncode, 1, "a missing input exits 1")
    check('not found' in bad.stderr, "the CLI error says what is missing")


# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------
def run_all():
    test_pitch_math()
    test_f0_of_frame()
    test_detect_notes()
    test_bpm()
    test_quantize()
    test_decompose_and_measures()
    test_musicxml()
    test_command_plans()
    test_parsers()
    test_toolchain()
    mp4 = test_engrave_media()
    test_speech()
    test_talking_score(mp4)
    test_cli(mp4)


if __name__ == '__main__':
    try:
        run_all()
    finally:
        if _failures:
            print("\n  (kept %s for inspection)" % TMP)
        else:
            shutil.rmtree(TMP, ignore_errors=True)
        print("\n[engrave.test] passed: %d, failed: %d" % (_count - len(_failures), len(_failures)))
        if _failures:
            for f in _failures:
                print("  FAILED: %s" % f)
            sys.exit(1)
        sys.exit(0)
