#!/usr/bin/env python3
"""lib/engrave/engrave.py — media to an engraved PDF, text to a spoken MP3.

WHAT IT DOES

Two halves of one output folder — a "talking score":

  1. ENGRAVE — a media file (audio or video) is decoded to mono PCM,
     pitched into notes, quantised onto a sixteenth grid, written out as
     MusicXML, and engraved to PDF by MuseScore (`mscore -f -o`).
  2. SPEAK — a text is spoken by the macOS `say` synthesiser to AIFF,
     encoded to MP3 (libmp3lame) by ffmpeg, and checked (codec, length,
     level) before it is called done.

Every number in the manifest is MEASURED — bpm from the onsets, notes
from the pitch track, pages from pdfinfo, duration and level from
ffprobe/ffmpeg — and the test re-measures independently.

THE DECISIONS WORTH KNOWING

  * The pitch detector is autocorrelation (numpy only, no model, no
    network). A frame's lag is the SMALLEST strong peak, so a pure tone
    with equal-strength periods does not report an octave below itself.
  * BPM is not assumed. The median inter-onset interval gives a first
    guess, folded into 60–160, then a least-squares fit on the sixteenth
    grid refines it — so a 100 BPM take reads 100, not 103.8.
  * The bar is a FACT, not a hope. Every measure is checked to hold
    exactly 4/4 of sixteenths before the XML is written; notes that
    cross a barline are split into tied notes; every duration is one a
    note type can express (a quarter plus a sixteenth, never 1.25).
  * The voice is VALIDATED by us, not by `say`. Measured: `say -v
    NoSuchVoiceXYZ` exits 0 and writes audio in the default voice — a
    typo'd voice would silently ship the wrong voice. So the name is
    checked against `say -v '?'` first, and an unknown one is an error.
  * No file paths go into the manifest — basenames only, the same rule
    the media library uses.

Requires: numpy, ffmpeg + ffprobe (libmp3lame), MuseScore (`mscore`),
macOS `say`, poppler's `pdfinfo` (optional — page count falls back to a
byte scan). CLI flags on stderr with --help.

Usage:
  python3 lib/engrave/engrave.py media.mp4 --text "..." --out ./out
  python3 lib/engrave/engrave.py media.mp4 --out ./out            # score only
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from xml.sax.saxutils import escape as xml_escape

import numpy as np

# --------------------------------------------------------------------------
# Constants — the analysis frame sizes and the notation grid.
# --------------------------------------------------------------------------
SAMPLE_RATE = 22050
PITCH_WIN = 2048          # 93 ms — enough to see a 65 Hz period
PITCH_HOP = 512           # step between pitch frames
SILENCE_WIN = 256         # 11.6 ms — fine envelope for note edges
SILENCE_HOP = 64          # 2.9 ms
MIN_NOTE_S = 0.06         # shorter than a 32nd at 200 bpm is a blip
ACTIVE_FRACTION = 0.10    # of the loudest frame
FLOOR_RMS = 0.003
FMIN, FMAX = 65.0, 1200.0 # C2 .. D6
PEAK_THRESHOLD = 0.30     # autocorrelation peak, relative to lag 0
MIN_BPM, MAX_BPM = 60.0, 160.0
DEFAULT_BPM = 120.0
GRID = 4                  # sixteenths per beat
DIVISIONS = 4             # MusicXML divisions per quarter (a 16th = 1)
BEATS_PER_BAR = 4
BAR16 = GRID * BEATS_PER_BAR
MAX_SPEECH_CHARS = 10000

# Expressible note values, longest first. (sixteenths, type, dots)
DURATIONS = [
    (16, 'whole', 0),
    (12, 'half', 1),
    (8, 'half', 0),
    (6, 'quarter', 1),
    (4, 'quarter', 0),
    (3, 'eighth', 1),
    (2, 'eighth', 0),
    (1, '16th', 0),
]

# Pitch-class spelling (sharps; no key estimation yet).
SPELLING = [
    ('C', 0), ('C', 1), ('D', 0), ('D', 1), ('E', 0), ('F', 0),
    ('F', 1), ('G', 0), ('G', 1), ('A', 0), ('A', 1), ('B', 0),
]


class EngraveError(Exception):
    """A refusal with a sentence a person can act on."""


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------
def _tail(text, limit=300):
    text = (text or '').strip()
    return text[-limit:] if len(text) > limit else text


def _run(argv, timeout=None):
    """Run argv, return stdout bytes. Missing binary is a named error."""
    try:
        proc = subprocess.run(
            argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=timeout)
    except FileNotFoundError:
        raise EngraveError(
            'missing tool %r — is it installed and on PATH? (tried: %s)'
            % (argv[0], ' '.join(str(a) for a in argv[:3])))
    except subprocess.TimeoutExpired:
        raise EngraveError('%s timed out after %ss' % (argv[0], timeout))
    if proc.returncode != 0:
        raise EngraveError(
            '%s failed (exit %d): %s'
            % (argv[0], proc.returncode, _tail(proc.stderr.decode('utf-8', 'replace'))))
    return proc.stdout


def slug(text):
    """A filename stem: lowercase, alnum + hyphens."""
    out = re.sub(r'[^a-z0-9]+', '-', (text or '').lower()).strip('-')
    return out or 'talking-score'


# --------------------------------------------------------------------------
# 1. Decode — any media into mono PCM
# --------------------------------------------------------------------------
def decode_to_mono(path, sr=SAMPLE_RATE, ffmpeg='ffmpeg'):
    """Decode a media file to float32 mono at `sr`, via ffmpeg."""
    if not os.path.exists(path):
        raise EngraveError('media not found: %s' % path)
    argv = [ffmpeg, '-v', 'error', '-i', str(path), '-vn',
            '-ac', '1', '-ar', str(sr), '-f', 's16le', '-']
    try:
        proc = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        raise EngraveError('ffmpeg not found — install it and retry')
    if proc.returncode != 0:
        raise EngraveError(
            'ffmpeg could not decode %s: %s'
            % (os.path.basename(str(path)),
               _tail(proc.stderr.decode('utf-8', 'replace'))))
    if len(proc.stdout) < 2:
        raise EngraveError(
            '%s has no audio — there is nothing to transcribe'
            % os.path.basename(str(path)))
    return np.frombuffer(proc.stdout, dtype='<i2').astype(np.float32) / 32768.0


# --------------------------------------------------------------------------
# 2. Pitch — autocorrelation, smallest strong peak wins
# --------------------------------------------------------------------------
def hz_to_midi(hz):
    return 69.0 + 12.0 * math.log2(float(hz) / 440.0)


def midi_to_hz(midi):
    return 440.0 * 2.0 ** ((float(midi) - 69.0) / 12.0)


def midi_from_hz(hz):
    return int(round(hz_to_midi(hz)))


def frame_rms(samples, win, hop):
    """RMS per frame, O(n) via cumulative sum."""
    if len(samples) < win:
        return np.zeros(0, dtype=np.float64)
    sq = np.cumsum(np.asarray(samples, dtype=np.float64) ** 2)
    sq = np.concatenate(([0.0], sq))
    starts = np.arange(0, len(samples) - win + 1, hop)
    energy = (sq[starts + win] - sq[starts]) / float(win)
    return np.sqrt(np.maximum(energy, 0.0))


def f0_of_frame(frame, sr=SAMPLE_RATE, fmin=FMIN, fmax=FMAX):
    """Fundamental of one frame by autocorrelation, or None."""
    x = np.asarray(frame, dtype=np.float64)
    x = x - x.mean()
    energy = float(np.dot(x, x))
    if energy <= 1e-9:
        return None
    n = len(x)
    nfft = 1 << (2 * n - 1).bit_length()
    spec = np.fft.rfft(x, nfft)
    ac = np.fft.irfft(spec * np.conj(spec), nfft)[:n]
    if ac[0] <= 0:
        return None
    ac = ac / ac[0]
    lag_min = max(1, int(sr / fmax))
    lag_max = min(int(sr / fmin), n - 2)
    if lag_max <= lag_min:
        return None
    seg = ac[lag_min:lag_max + 1]
    best = float(seg.max())
    if best < PEAK_THRESHOLD:
        return None
    # The SMALLEST local peak within 20% of the best — protects against
    # reading a pure tone one octave low (its 2x period peak is near-equal).
    lag = lag_min + int(np.argmax(seg))
    for k in range(1, len(seg) - 1):
        if seg[k] >= seg[k - 1] and seg[k] >= seg[k + 1] and seg[k] >= 0.80 * best:
            lag = lag_min + k
            break
    # Parabolic interpolation around the chosen lag.
    if 0 < lag < n - 1:
        a, b, c = ac[lag - 1], ac[lag], ac[lag + 1]
        denom = a - 2.0 * b + c
        if denom != 0:
            lag = lag + 0.5 * (a - c) / denom
    if lag <= 0:
        return None
    hz = sr / lag
    if hz < fmin or hz > fmax:
        return None
    return float(hz)


def detect_notes(samples, sr=SAMPLE_RATE):
    """Segment mono PCM into pitched notes.

    Returns [{start, end, hz, midi}] in seconds. Silence returns [].
    """
    if len(samples) < SILENCE_WIN:
        return []
    env = frame_rms(samples, SILENCE_WIN, SILENCE_HOP)
    peak = float(env.max()) if env.size else 0.0
    if peak < FLOOR_RMS:
        return []
    active = env > max(FLOOR_RMS, ACTIVE_FRACTION * peak)

    # Runs of active frames; a note closes after GAP_FRAMES quiet frames.
    gap_frames = max(2, int(round(0.011 * sr / SILENCE_HOP)))
    segments = []
    start = None
    quiet = 0
    for i, on in enumerate(active):
        if on:
            if start is None:
                start = i
            quiet = 0
            end = i
        elif start is not None:
            quiet += 1
            if quiet >= gap_frames:
                segments.append((start, end))
                start = None
    if start is not None:
        segments.append((start, len(active) - 1))

    notes = []
    for s, e in segments:
        # Frame-CENTRE times: the frame covers [i*hop, i*hop + win], so
        # its centre is the better estimate of where the sound is.
        centre = SILENCE_WIN / 2.0
        t0 = (s * SILENCE_HOP + centre) / float(sr)
        t1 = (e * SILENCE_HOP + centre) / float(sr)
        if t1 - t0 < MIN_NOTE_S:
            continue
        # Pitch from the middle 60% of the segment, hopping over it.
        a = int((t0 + 0.2 * (t1 - t0)) * sr)
        b = int((t1 - 0.2 * (t1 - t0)) * sr)
        a = max(0, min(a, len(samples) - 1))
        b = max(a + 1, min(b, len(samples)))
        span = b - a
        if span < PITCH_WIN:
            # short note: one frame centred on the segment
            mid = (a + b) // 2
            f0s = []
            fr = samples[max(0, mid - PITCH_WIN // 2): max(0, mid - PITCH_WIN // 2) + PITCH_WIN]
            if len(fr) >= 256:
                f = f0_of_frame(fr, sr)
                if f:
                    f0s.append(f)
        else:
            f0s = []
            for off in range(a, b - PITCH_WIN + 1, PITCH_HOP):
                f = f0_of_frame(samples[off:off + PITCH_WIN], sr)
                if f:
                    f0s.append(f)
        if not f0s:
            continue
        hz = float(np.median(f0s))
        midi = int(round(hz_to_midi(hz)))
        if midi < 21 or midi > 108:
            continue
        notes.append({'start': round(t0, 4), 'end': round(t1, 4),
                      'hz': round(hz, 2), 'midi': midi})
    return notes


# --------------------------------------------------------------------------
# 3. Rhythm — bpm estimate, refinement, quantise to the sixteenth grid
# --------------------------------------------------------------------------
def estimate_bpm(onsets):
    """First guess from the median inter-onset interval, folded to range."""
    onsets = sorted(float(t) for t in onsets)
    if len(onsets) < 2:
        return DEFAULT_BPM
    diffs = [b - a for a, b in zip(onsets, onsets[1:]) if b - a > 1e-6]
    if not diffs:
        return DEFAULT_BPM
    ioi = float(np.median(diffs))
    bpm = 60.0 / ioi
    while bpm > MAX_BPM:
        bpm /= 2.0
    while bpm < MIN_BPM:
        bpm *= 2.0
    return round(bpm, 2)


def refine_bpm(onsets, bpm):
    """Least-squares fit of the sixteenth grid to the onsets.

    Assumes `bpm` is close enough (within half a grid step at the end of
    the phrase) that rounding assigns the right sixteenth index to each
    onset. Returns the fitted bpm; returns `bpm` unchanged when it cannot
    improve the fit.
    """
    onsets = sorted(float(t) for t in onsets)
    if len(onsets) < 2 or bpm <= 0:
        return bpm
    t0 = onsets[0]
    step = 60.0 / bpm / GRID
    ks = []
    deltas = []
    for t in onsets:
        k = int(round((t - t0) / step))
        if k > 0:
            ks.append(k)
            deltas.append(t - t0)
    if not ks:
        return bpm
    ks_arr = np.asarray(ks, dtype=np.float64)
    d_arr = np.asarray(deltas, dtype=np.float64)
    denom = float(np.dot(ks_arr, ks_arr))
    if denom <= 0:
        return bpm
    slope = float(np.dot(ks_arr, d_arr)) / denom   # seconds per sixteenth
    if slope <= 0:
        return bpm
    fitted = 60.0 / (slope * GRID)
    if fitted < MIN_BPM or fitted > MAX_BPM:
        return bpm
    return round(fitted, 2)


def quantize_events(notes, bpm):
    """Notes (seconds) -> [{start16, dur16, midi}] on the 16th grid.

    Truncates overlapping notes at the next onset, drops zero-length
    leftovers, and collapses a duplicate onset to the longer note.
    """
    if not notes:
        return []
    step = 60.0 / bpm / GRID
    t0 = min(n['start'] for n in notes)
    events = []
    for n in sorted(notes, key=lambda n: (n['start'], -n['end'])):
        start16 = int(round((n['start'] - t0) / step))
        end16 = int(round((n['end'] - t0) / step))
        dur16 = max(1, end16 - start16)
        events.append({'start16': start16, 'dur16': dur16, 'midi': int(n['midi'])})

    # One note per onset — the longer one wins (a harmonic blip is short).
    by_start = {}
    for ev in events:
        cur = by_start.get(ev['start16'])
        if cur is None or ev['dur16'] > cur['dur16']:
            by_start[ev['start16']] = ev
    events = [by_start[k] for k in sorted(by_start)]

    # Truncate each note at the next onset; a note swallowed entirely
    # (delta 0) is kept because it was deduped by onset already.
    for i, ev in enumerate(events):
        if ev['start16'] < 0:
            ev['start16'] = 0
        if i + 1 < len(events):
            limit = events[i + 1]['start16'] - ev['start16']
            if limit < ev['dur16']:
                ev['dur16'] = max(1, limit)
    return events


# --------------------------------------------------------------------------
# 4. Notation — decompose durations, fill measures, write MusicXML
# --------------------------------------------------------------------------
def decompose_duration(dur16):
    """Split N sixteenths into expressible note values (greedy).

    Returns [(sixteenths, type, dots)], e.g. 5 -> quarter + 16th.
    """
    if dur16 < 1:
        raise EngraveError('cannot notate a duration of %r sixteenths' % (dur16,))
    parts = []
    left = int(dur16)
    for value, typ, dots in DURATIONS:
        while left >= value:
            parts.append((value, typ, dots))
            left -= value
    if left != 0:
        raise EngraveError('duration %d left %d sixteenths' % (dur16, left))
    return parts


def group_measures(events, bar16=BAR16):
    """Lay events (start16/dur16/midi) into bars; returns list of bars.

    Each bar is a list of items:
      {"kind": "note"|"rest", "dur16", "type", "dots",
       "midi" (notes only), "tie_start": bool, "tie_stop": bool}
    The sum of dur16 in every bar is exactly bar16.
    """
    events = sorted(events, key=lambda e: e['start16'])
    if not events:
        return [[{'kind': 'rest', 'dur16': bar16, 'type': 'whole',
                  'dots': 0, 'tie_start': False, 'tie_stop': False}]]
    total_end = max(e['start16'] + e['dur16'] for e in events)
    count = max(1, (total_end + bar16 - 1) // bar16)
    started = [False] * len(events)
    ei = 0
    measures = []
    for m in range(count):
        m_start = m * bar16
        m_end = m_start + bar16
        cursor = m_start
        items = []
        while cursor < m_end:
            while ei < len(events) and events[ei]['start16'] + events[ei]['dur16'] <= cursor:
                ei += 1
            ev = events[ei] if ei < len(events) else None
            if ev is not None and ev['start16'] <= cursor:
                ev_end = ev['start16'] + ev['dur16']
                piece_end = min(ev_end, m_end)
                piece = piece_end - cursor
                continues = ev_end > piece_end
                parts = decompose_duration(piece)
                for k, (value, typ, dots) in enumerate(parts):
                    tie_stop = (k > 0) or started[ei]
                    tie_start = (k < len(parts) - 1) or continues
                    items.append({'kind': 'note', 'dur16': value, 'type': typ,
                                  'dots': dots, 'midi': int(ev['midi']),
                                  'tie_start': tie_start, 'tie_stop': tie_stop})
                started[ei] = True
                cursor = piece_end
                if piece_end >= ev_end:
                    ei += 1
            else:
                stop = min(ev['start16'] if ev is not None else m_end, m_end)
                gap = max(0, stop - cursor)
                if gap == 0:
                    if ev is None:
                        gap = m_end - cursor
                    else:
                        cursor = m_end
                        continue
                for value, typ, dots in decompose_duration(gap):
                    items.append({'kind': 'rest', 'dur16': value, 'type': typ,
                                  'dots': dots, 'tie_start': False, 'tie_stop': False})
                cursor += gap
        total = sum(it['dur16'] for it in items)
        if total != bar16:
            raise EngraveError(
                'measure %d holds %d sixteenths, not %d' % (m + 1, total, bar16))
        measures.append(items)
    return measures


def _pitch_xml(midi):
    pc = int(midi) % 12
    octave = int(midi) // 12 - 1
    step, alter = SPELLING[pc]
    return '<pitch><step>%s</step>%s<octave>%d</octave></pitch>' % (
        step, ('<alter>%d</alter>' % alter) if alter else '', octave)


def build_musicxml(events, bpm, title='Untitled', part_name='Melody'):
    """Events on the 16th grid -> a MusicXML 3.1 score-partwise string."""
    measures = group_measures(events)
    title_x = xml_escape(str(title or 'Untitled'))
    part_x = xml_escape(str(part_name or 'Melody'))
    per_min = ('%d' % round(bpm)) if abs(bpm - round(bpm)) < 0.05 else ('%.1f' % bpm)
    lines = []
    add = lines.append
    add('<?xml version="1.0" encoding="UTF-8"?>')
    add('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" '
        '"http://www.musicxml.org/dtds/partwise.dtd">')
    add('<score-partwise version="3.1">')
    add('  <work><work-title>%s</work-title></work>' % title_x)
    add('  <identification><encoding><software>digital_twin engrave</software>'
        '</encoding></identification>')
    add('  <part-list>')
    add('    <score-part id="P1"><part-name>%s</part-name></score-part>' % part_x)
    add('  </part-list>')
    add('  <part id="P1">')
    for mi, items in enumerate(measures):
        add('    <measure number="%d">' % (mi + 1))
        if mi == 0:
            add('      <attributes>')
            add('        <divisions>%d</divisions>' % DIVISIONS)
            add('        <key><fifths>0</fifths><mode>major</mode></key>')
            add('        <time><beats>%d</beats><beat-type>%d</beat-type></time>'
                % (BEATS_PER_BAR, 4))
            add('        <clef><sign>G</sign><line>2</line></clef>')
            add('      </attributes>')
            add('      <direction placement="above">')
            add('        <direction-type><metronome><beat-unit>quarter</beat-unit>'
                '<per-minute>%s</per-minute></metronome></direction-type>'
                % per_min)
            add('        <sound tempo="%s"/>' % per_min)
            add('      </direction>')
        for it in items:
            add('      <note>')
            if it['kind'] == 'note':
                add('        ' + _pitch_xml(it['midi']))
            else:
                add('        <rest/>')
            add('        <duration>%d</duration>' % it['dur16'])
            if it['kind'] == 'note':
                if it['tie_stop']:
                    add('        <tie type="stop"/>')
                if it['tie_start']:
                    add('        <tie type="start"/>')
            add('        <voice>1</voice>')
            add('        <type>%s</type>' % it['type'])
            for _ in range(it['dots']):
                add('        <dot/>')
            if it['kind'] == 'note' and (it['tie_stop'] or it['tie_start']):
                add('        <notations>')
                if it['tie_stop']:
                    add('          <tied type="stop"/>')
                if it['tie_start']:
                    add('          <tied type="start"/>')
                add('        </notations>')
            add('      </note>')
        if mi == len(measures) - 1:
            add('      <barline location="right"><bar-style>light-heavy</bar-style></barline>')
        add('    </measure>')
    add('  </part>')
    add('</score-partwise>')
    return '\n'.join(lines) + '\n'


# --------------------------------------------------------------------------
# 5. PDF — MuseScore, + probing
# --------------------------------------------------------------------------
def parse_pdfinfo(text):
    """Parse `pdfinfo` output into a dict (lower-case keys)."""
    out = {}
    for line in (text or '').splitlines():
        if ':' in line:
            key, _, value = line.partition(':')
            if key.strip():
                out[key.strip().lower()] = value.strip()
    return out


def probe_pdf(path, pdfinfo='pdfinfo'):
    """Measure a PDF: bytes, page count, creator/title when pdfinfo exists."""
    if not os.path.exists(path):
        raise EngraveError('PDF not found: %s' % path)
    size = os.path.getsize(path)
    with open(path, 'rb') as fh:
        head = fh.read(5)
    if head != b'%PDF-':
        raise EngraveError('%s is not a PDF (header %r)' % (path, head))
    info = {}
    try:
        data = _run([pdfinfo, str(path)], timeout=30).decode('utf-8', 'replace')
        info = parse_pdfinfo(data)
    except EngraveError:
        info = {}
    pages = None
    if info.get('pages'):
        try:
            pages = int(info['pages'])
        except ValueError:
            pages = None
    if pages is None:
        with open(path, 'rb') as fh:
            blob = fh.read()
        pages = len(re.findall(rb'/Type\s*/Page\b', blob)) or 1
    return {'pages': pages, 'bytes': size,
            'creator': info.get('creator', ''),
            'title': info.get('title', '')}


def render_pdf(musicxml_path, pdf_path, mscore='mscore', timeout=180):
    """Engrave a MusicXML file to PDF with MuseScore; verify the result."""
    if not os.path.exists(musicxml_path):
        raise EngraveError('MusicXML not found: %s' % musicxml_path)
    if os.path.exists(pdf_path):
        os.remove(pdf_path)
    argv = [mscore, '-f', '-o', str(pdf_path), str(musicxml_path)]
    try:
        proc = subprocess.run(argv, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=timeout)
    except FileNotFoundError:
        raise EngraveError(
            'mscore not found — install MuseScore 4 (brew install --cask musescore)')
    except subprocess.TimeoutExpired:
        raise EngraveError('MuseScore timed out after %ss' % timeout)
    if proc.returncode != 0:
        raise EngraveError('MuseScore failed (exit %d): %s'
                           % (proc.returncode,
                              _tail(proc.stderr.decode('utf-8', 'replace'))))
    if not os.path.exists(pdf_path):
        raise EngraveError('MuseScore exited 0 but wrote no PDF at %s' % pdf_path)
    probe = probe_pdf(pdf_path)
    if probe['pages'] < 1:
        raise EngraveError('engraved PDF has no pages: %s' % pdf_path)
    return probe


# --------------------------------------------------------------------------
# 6. Speech — say -> AIFF -> ffmpeg -> MP3, verified
# --------------------------------------------------------------------------
# `say -v '?'` pads long names with a SINGLE space ("Eddy (German
# (Germany)) de_DE") and short ones with many — so the separator is
# \s+, not \s{2,}. Measured: \s{2,} parsed 74 of the 184 lines.
# The region can be a UN M.49 code ("ar_001" — Majed), so it is not just
# two letters. Measured: that one line was the last of 184 to parse.
VOICE_RE = re.compile(
    r'^(?P<name>.+?)\s+(?P<lang>[a-z]{2,3}[_-][A-Z0-9]{2,3})(?:\s+#.*)?$')


def parse_voices(text):
    """Parse `say -v '?'` lines into [{'name', 'lang'}]."""
    out = []
    for line in (text or '').splitlines():
        m = VOICE_RE.match(line.strip())
        if not m:
            continue
        out.append({'name': m.group('name').strip(), 'lang': m.group('lang')})
    return out


def list_voices(say='say'):
    """The voices this machine's `say` reports."""
    try:
        proc = subprocess.run([say, '-v', '?'], stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE)
    except FileNotFoundError:
        raise EngraveError('say not found — the speech half needs macOS say')
    if proc.returncode != 0:
        raise EngraveError('say -v ? failed: %s'
                           % _tail(proc.stderr.decode('utf-8', 'replace')))
    return parse_voices(proc.stdout.decode('utf-8', 'replace'))


def validate_speech_text(text):
    if not isinstance(text, str) or not text.strip():
        raise EngraveError('the speech text is empty — there is nothing to say')
    if len(text) > MAX_SPEECH_CHARS:
        raise EngraveError(
            'the speech text is %d chars; the limit is %d'
            % (len(text), MAX_SPEECH_CHARS))
    return text.strip()


def plan_say_command(say, text_path, aiff_path, voice=None, rate=None):
    """The argv `say` is invoked with. The binary is ALWAYS argv[0]."""
    argv = [str(say)]
    if voice:
        argv += ['-v', str(voice)]
    if rate:
        argv += ['-r', str(int(rate))]
    argv += ['-o', str(aiff_path), '-f', str(text_path)]
    return argv


def plan_mp3_command(ffmpeg, aiff_path, mp3_path, bitrate='160k'):
    """The argv ffmpeg is invoked with to encode MP3. Binary first."""
    return [str(ffmpeg), '-y', '-v', 'error', '-i', str(aiff_path),
            '-vn', '-codec:a', 'libmp3lame', '-b:a', str(bitrate),
            str(mp3_path)]


def parse_volumedetect(text):
    """Pull (mean_db, max_db) out of ffmpeg volumedetect's stderr."""
    def grab(name):
        m = re.search(r'%s:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB' % name, text or '')
        if not m:
            return None
        try:
            return float(m.group(1))
        except ValueError:
            return None
    return grab('mean_volume'), grab('max_volume')


def parse_ffprobe(payload):
    """The fields we want out of ffprobe JSON."""
    fmt = payload.get('format') or {}
    streams = payload.get('streams') or []
    audio = next((s for s in streams if s.get('codec_type') == 'audio'), None)
    if audio is None:
        return None
    duration = fmt.get('duration')
    return {
        'format': fmt.get('format_name', ''),
        'codec': audio.get('codec_name', ''),
        'duration_s': round(float(duration), 3) if duration not in (None, 'N/A') else None,
        'sample_rate': int(audio['sample_rate']) if audio.get('sample_rate') else None,
        'channels': int(audio['channels']) if audio.get('channels') else None,
    }


def probe_audio(path, ffprobe='ffprobe'):
    """Measure an audio file with ffprobe. Raises when it has no audio."""
    if not os.path.exists(path):
        raise EngraveError('audio not found: %s' % path)
    argv = [ffprobe, '-v', 'error', '-show_entries',
            'format=format_name,duration:stream=codec_name,codec_type,sample_rate,channels',
            '-of', 'json', str(path)]
    try:
        raw = _run(argv, timeout=60)
    except EngraveError as err:
        if 'missing tool' in str(err):
            raise EngraveError('ffprobe not found — install ffmpeg and retry')
        raise
    payload = json.loads(raw.decode('utf-8', 'replace') or '{}')
    parsed = parse_ffprobe(payload)
    if parsed is None:
        raise EngraveError('%s carries no audio stream' % os.path.basename(str(path)))
    parsed['bytes'] = os.path.getsize(path)
    return parsed


def measure_level_db(path, ffmpeg='ffmpeg'):
    """(mean_db, max_db) over the decoded audio, via volumedetect."""
    argv = [ffmpeg, '-hide_banner', '-nostats', '-i', str(path),
            '-af', 'volumedetect', '-f', 'null', '-']
    try:
        proc = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        raise EngraveError('ffmpeg not found — install it and retry')
    mean_db, max_db = parse_volumedetect(proc.stderr.decode('utf-8', 'replace'))
    return mean_db, max_db


def validate_voice(voice, say='say'):
    """Refuse an unknown voice name ourselves — `say` does NOT refuse it.

    Measured: `say -v NoSuchVoice -o out.aiff "hi"` exits 0 and writes
    audio in the default voice. A typo'd voice would silently ship the
    wrong voice, so the name is checked against the installed list first.
    """
    if voice is None:
        return None
    names = {v['name'] for v in list_voices(say)}
    if voice not in names:
        raise EngraveError(
            'unknown voice %r — %d voices are installed; '
            "run `say -v '?'` for the list" % (voice, len(names)))
    return voice


def synthesize_speech(text, out_mp3, voice=None, rate=None,
                      say='say', ffmpeg='ffmpeg', ffprobe='ffprobe'):
    """Speak `text` and write an MP3 at `out_mp3`; verify it is one."""
    text = validate_speech_text(text)
    out_mp3 = str(out_mp3)
    if not out_mp3.lower().endswith('.mp3'):
        raise EngraveError('speech output must end in .mp3 (got %s)' % out_mp3)
    validate_voice(voice, say=say)
    out_dir = os.path.dirname(os.path.abspath(out_mp3))
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir, exist_ok=True)
    if os.path.exists(out_mp3):
        os.remove(out_mp3)

    with tempfile.TemporaryDirectory(prefix='dt-speak-') as tmp:
        text_path = os.path.join(tmp, 'speech.txt')
        aiff_path = os.path.join(tmp, 'speech.aiff')
        with open(text_path, 'w', encoding='utf-8') as fh:
            fh.write(text)
        _run(plan_say_command(say, text_path, aiff_path, voice=voice, rate=rate),
             timeout=300)
        if not os.path.exists(aiff_path) or os.path.getsize(aiff_path) < 64:
            raise EngraveError('say produced no audio for %d chars of text' % len(text))
        _run(plan_mp3_command(ffmpeg, aiff_path, out_mp3), timeout=300)

    if not os.path.exists(out_mp3) or os.path.getsize(out_mp3) < 128:
        raise EngraveError('ffmpeg produced no MP3 at %s' % out_mp3)
    info = probe_audio(out_mp3, ffprobe=ffprobe)
    if info['codec'] != 'mp3':
        raise EngraveError('output is %r, not mp3 (%s)' % (info['codec'], out_mp3))
    if not info['duration_s'] or info['duration_s'] <= 0.05:
        raise EngraveError('speech MP3 is empty (duration %r s)' % info['duration_s'])
    mean_db, max_db = measure_level_db(out_mp3, ffmpeg=ffmpeg)
    if mean_db is not None and mean_db < -50.0:
        raise EngraveError(
            'speech MP3 is silent (mean %.1f dB) — the text said nothing?' % mean_db)
    record = {
        'mp3': os.path.basename(out_mp3),
        'bytes': info['bytes'],
        'codec': info['codec'],
        'duration_s': info['duration_s'],
        'sample_rate': info['sample_rate'],
        'channels': info['channels'],
        'mean_db': round(mean_db, 2) if mean_db is not None else None,
        'max_db': round(max_db, 2) if max_db is not None else None,
        'voice': voice or None,
        'rate': int(rate) if rate else None,
        'chars': len(text),
    }
    return record


# --------------------------------------------------------------------------
# 7. The two pipelines and the manifest
# --------------------------------------------------------------------------
def engrave_media(media, out_dir, title=None, bpm=None, part_name='Melody',
                  mscore='mscore', ffmpeg='ffmpeg', ffprobe='ffprobe'):
    """Media -> <slug>.musicxml + <slug>.pdf. Returns the score record."""
    if not os.path.exists(media):
        raise EngraveError('media not found: %s' % media)
    stem = os.path.splitext(os.path.basename(str(media)))[0]
    title = title or stem
    base = slug(title)
    os.makedirs(out_dir, exist_ok=True)

    samples = decode_to_mono(media, ffmpeg=ffmpeg)
    notes = detect_notes(samples)
    if not notes:
        raise EngraveError(
            'no pitched notes found in %s — the media has no melody to engrave'
            % os.path.basename(str(media)))
    used_bpm = float(bpm) if bpm else estimate_bpm([n['start'] for n in notes])
    if not bpm:
        used_bpm = refine_bpm([n['start'] for n in notes], used_bpm)
    events = quantize_events(notes, used_bpm)
    if not events:
        raise EngraveError('the note track is empty after quantising')

    xml_text = build_musicxml(events, used_bpm, title=title, part_name=part_name)
    xml_path = os.path.join(out_dir, base + '.musicxml')
    with open(xml_path, 'w', encoding='utf-8') as fh:
        fh.write(xml_text)
    pdf_path = os.path.join(out_dir, base + '.pdf')
    pdf_probe = render_pdf(xml_path, pdf_path, mscore=mscore)

    media_seconds = round(len(samples) / float(SAMPLE_RATE), 2)
    return {
        'media': os.path.basename(str(media)),
        'media_seconds': media_seconds,
        'title': title,
        'bpm': round(used_bpm, 2),
        'notes': len(events),
        'detected_notes': len(notes),
        'musicxml': os.path.basename(xml_path),
        'musicxml_bytes': os.path.getsize(xml_path),
        'pdf': os.path.basename(pdf_path),
        'pdf_bytes': pdf_probe['bytes'],
        'pages': pdf_probe['pages'],
        'pdf_creator': pdf_probe['creator'],
        'midi': [ev['midi'] for ev in events],
    }


def build_talking_score(media, text, out_dir, title=None, voice=None, rate=None,
                        bpm=None, mscore='mscore', ffmpeg='ffmpeg',
                        ffprobe='ffprobe', say='say'):
    """Engrave the media AND speak the text into one folder + manifest.json."""
    if not os.path.exists(media):
        raise EngraveError('media not found: %s' % media)
    # Refuse a bad text or voice BEFORE engraving anything — a failed
    # build should not leave a score behind that a later step never used.
    validate_speech_text(text)
    validate_voice(voice, say=say)
    stem = os.path.splitext(os.path.basename(str(media)))[0]
    title = title or stem
    base = slug(title)
    os.makedirs(out_dir, exist_ok=True)

    score = engrave_media(media, out_dir, title=title, bpm=bpm, mscore=mscore,
                          ffmpeg=ffmpeg, ffprobe=ffprobe)
    mp3_path = os.path.join(out_dir, base + '.mp3')
    speech = synthesize_speech(text, mp3_path, voice=voice, rate=rate,
                               say=say, ffmpeg=ffmpeg, ffprobe=ffprobe)
    manifest = {
        'title': title,
        'media': score['media'],
        'score': score,
        'speech': speech,
        'created_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
    }
    manifest_path = os.path.join(out_dir, 'manifest.json')
    with open(manifest_path, 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, indent=2)
        fh.write('\n')
    manifest['manifest'] = os.path.basename(manifest_path)
    return manifest


# --------------------------------------------------------------------------
# 8. CLI
# --------------------------------------------------------------------------
def build_parser():
    p = argparse.ArgumentParser(
        prog='engrave',
        description='Engrave a media file to a music PDF and/or speak text to an MP3.')
    p.add_argument('media', help='audio or video file to transcribe and engrave')
    p.add_argument('--text', help='text to speak (creates the MP3 alongside the PDF)')
    p.add_argument('--text-file', help='read the speech text from a file')
    p.add_argument('--out', default='engrave-out', help='output directory (default: ./engrave-out)')
    p.add_argument('--title', help='work title (default: the media file name)')
    p.add_argument('--bpm', type=float, help='override the measured tempo')
    p.add_argument('--voice', help='say voice name (default: the system voice)')
    p.add_argument('--rate', type=int, help='say rate in words per minute')
    p.add_argument('--quiet', action='store_true', help='print only problems')
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    text = args.text
    if args.text_file:
        try:
            with open(args.text_file, 'r', encoding='utf-8') as fh:
                text = fh.read()
        except OSError as err:
            sys.stderr.write('engrave: cannot read %s: %s\n' % (args.text_file, err))
            return 2
    try:
        if text is not None:
            rec = build_talking_score(args.media, text, args.out, title=args.title,
                                      voice=args.voice, rate=args.rate, bpm=args.bpm)
            if not args.quiet:
                print('score: %s (%s notes, %.2f bpm, %d page(s))'
                      % (rec['score']['pdf'], rec['score']['notes'],
                         rec['score']['bpm'], rec['score']['pages']))
                print('speech: %s (%s, %.2f s, %s)'
                      % (rec['speech']['mp3'], rec['speech']['codec'],
                         rec['speech']['duration_s'], rec['speech']['voice'] or 'system voice'))
                print('manifest: %s' % os.path.join(args.out, 'manifest.json'))
        else:
            rec = engrave_media(args.media, args.out, title=args.title, bpm=args.bpm)
            if not args.quiet:
                print('score: %s (%s notes, %.2f bpm, %d page(s))'
                      % (os.path.join(args.out, rec['pdf']), rec['notes'],
                         rec['bpm'], rec['pages']))
        return 0
    except EngraveError as err:
        sys.stderr.write('engrave: %s\n' % err)
        return 1


if __name__ == '__main__':
    sys.exit(main())
