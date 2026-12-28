#!/usr/bin/env python3
"""Unit tests for lib/story/song_facts.py.

The published numbers are the product: a reader believes "40.3 dB of
range" because something measured it. So the measurement is pinned here,
on a synthetic signal with known properties, and the published facts are
checked against a real master wherever one is on this machine.

Pure local work — no network, no model, no Midjourney, no browser. The
one slow part is the live check, which measures the master of a 159-second
track.

    python3 lib/story/song_facts.test.py    # inside the lib/story venv

Exits 0 when every check passes, 1 otherwise.
"""

import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

from song_facts import (  # noqa: E402
    MEASURED_FACTS,
    TOLERANCE,
    check_format,
    compare,
    exit_code,
    load_masters,
    measure,
    published_facts,
    published_works,
    verify,
)

TOOL = os.path.join(HERE, 'song_facts.py')

_count = 0
_failures = []
_skipped = []


def check(cond, label):
    global _count
    _count += 1
    if cond:
        print('  \x1b[32mok\x1b[0m   %s' % label)
    else:
        print('  \x1b[31mFAIL\x1b[0m %s' % label)
        _failures.append(label)


def close(got, want, tol, label):
    check(abs(got - want) <= tol,
          '%s (got %s, want %s +/- %s)' % (label, round(got, 3), want, tol))


def skip(label):
    _skipped.append(label)
    print('  \x1b[33mSKIP\x1b[0m %s' % label)


def write_tone(path, seconds=2.0, sr=48000, freq=100.0, loud=0.5, quiet=0.005):
    """Two seconds of one tone — the first half loud, the second half quiet.

    A signal with a known spectral centroid (the tone), a known low-band
    share (all of it), and a known dynamic range (the two halves).
    """
    total = int(seconds * sr)
    half = total // 2
    buf = bytearray()
    for i in range(total):
        amp = loud if i < half else quiet
        v = amp * math.sin(2 * math.pi * freq * i / sr)
        buf += struct.pack('<h', int(max(-1.0, min(1.0, v)) * 32767))
    with wave.open(path, 'wb') as fh:
        fh.setnchannels(1)
        fh.setsampwidth(2)
        fh.setframerate(sr)
        fh.writeframes(bytes(buf))
    return path


def run_cli(args, env=None):
    e = dict(os.environ)
    if env:
        e.update(env)
    return subprocess.run([sys.executable, TOOL] + args,
                          capture_output=True, env=e, cwd=ROOT, timeout=900)


# ---------------------------------------------------------------------------
print('\n[song-facts: the definitions, on a signal whose answer is known]')
# ---------------------------------------------------------------------------
with tempfile.TemporaryDirectory() as tmp:
    tone = write_tone(os.path.join(tmp, 'tone.wav'))
    facts = measure(tone)

    close(facts['durationSec'], 2.0, 0.1, 'the duration is the file\'s own')
    close(facts['centroidHz'], 100.0, 5.0, 'the centroid is the tone\'s')
    check(facts['lowPct'] >= 99.0,
          'a tone at 100 Hz puts all of its energy below 250 Hz '
          '(got %s)' % facts['lowPct'])
    close(facts['rangeDb'], 40.0, 2.5,
          'the range is the loud half against the quiet tenth')
    check(facts['sampleRate'] == 48000, 'the sample rate is read')
    check(facts['lufs'] is not None and facts['truePeakDb'] is not None,
          'ffmpeg reports the loudness and the true peak')

# ---------------------------------------------------------------------------
print('\n[song-facts: the frequency axis matches the spectrum]')
# ---------------------------------------------------------------------------
# Asking librosa for a frequency array of a DIFFERENT length than the
# spectrum is the trap: the boolean mask then raises IndexError. The
# answer must not move either.
with tempfile.TemporaryDirectory() as tmp:
    tone = write_tone(os.path.join(tmp, 'tone.wav'))
    wide = measure(tone, n_fft=2048)
    close(wide['centroidHz'], facts['centroidHz'], 5.0,
          'the centroid survives a different window size')
    check(wide['centroidHz'] > 0, 'no IndexError from a mismatched axis')

# ---------------------------------------------------------------------------
print('\n[song-facts: the comparison, and the tolerances]')
# ---------------------------------------------------------------------------
rows = compare({'durationSec': 159.2, 'bpm': 117, 'centroidHz': 219,
                'lowPct': 87.0, 'rangeDb': 40.3},
               {'durationSec': 159.2, 'bpm': 117, 'centroidHz': 219,
                'lowPct': 87, 'rangeDb': 40.3})
check(len(rows) == len(MEASURED_FACTS),
      'every measured fact is compared (%d of %d)' % (len(rows), len(MEASURED_FACTS)))
check(all(r['verdict'] == 'match' for r in rows),
      'an identical measurement matches every fact')

# The AAC round-trip: the film's own audio moves the centroid by 2 Hz and
# the range by 0.1 dB. That is inside the tolerance and outside the noise.
rows = compare({'durationSec': 159.2, 'bpm': 117, 'centroidHz': 217,
                'lowPct': 87.0, 'rangeDb': 40.4},
               {'durationSec': 159.2, 'bpm': 117, 'centroidHz': 219,
                'lowPct': 87, 'rangeDb': 40.3})
check(all(r['verdict'] == 'match' for r in rows),
      "the film's AAC audio is inside the tolerance")

# The number that failed: 94 published against 86.9 measured.
rows = compare({'lowPct': 86.9}, {'lowPct': 94})
check(rows[0]['verdict'] == 'disagree',
      'the 94% against 86.9% is a disagreement, not a rounding')

# The tolerance must not be so wide that a real drift hides.
check(TOLERANCE['lowPct'] <= 2.0,
      'the low-band tolerance stays tight enough to catch 87 against 94')
check(TOLERANCE['centroidHz'] >= 2.5,
      'the centroid tolerance absorbs a codec round-trip (2 Hz)')

# ---------------------------------------------------------------------------
print('\n[song-facts: the published format string]')
# ---------------------------------------------------------------------------
fmt = check_format({'format': '48 kHz WAV'}, {'sampleRate': 48000})
check(fmt['verdict'] == 'match', "a 48 kHz file matches '48 kHz WAV'")
fmt = check_format({'format': '44 kHz WAV'}, {'sampleRate': 48000})
check(fmt['verdict'] == 'disagree', "a 48 kHz file does not match '44 kHz WAV'")

# ---------------------------------------------------------------------------
print('\n[song-facts: every published number has a master, or says why not]')
# ---------------------------------------------------------------------------
masters = load_masters()
music_works = [
    w for w in published_works(ROOT)
    if w.get('kind') == 'music' and w.get('facts')
]
check(len(music_works) > 0, 'the copy publishes measured facts at all')

for work in music_works:
    wid = work['id']
    check(wid in masters,
          'the work %r is in masters.json — a published number is never '
          'unverifiable by silence' % wid)
    facts = work.get('facts') or {}
    missing = [k for k in MEASURED_FACTS if k not in facts]
    check(not missing,
          'the work %r publishes every fact the tool measures%s'
          % (wid, '' if not missing else ' — missing ' + ', '.join(missing)))

for work, entry in masters.items():
    has_path = bool((entry.get('path') or '').strip())
    has_note = bool((entry.get('note') or '').strip())
    check(has_path or has_note,
          'the work %r has a master or an explanation' % work)
    if not has_path:
        check(has_note,
              'the work %r says why its master is missing' % work)

# ---------------------------------------------------------------------------
print('\n[song-facts: the masters that are here, checked against the copy]')
# ---------------------------------------------------------------------------
for work in sorted(masters):
    entry = masters[work]
    path = os.path.expanduser(os.path.expandvars(entry.get('path') or ''))
    if not path or not os.path.exists(path):
        skip('the master of %r is not on this machine — its published '
             'numbers stay unverified' % work)
        continue
    result = verify(work, ROOT)
    if result['status'] == 'unverifiable':
        check(False, 'the master of %r was found but not measured' % work)
        continue
    for r in result['rows']:
        check(r['verdict'] == 'match',
              '%s: %s published %s, measured %s'
              % (work, r['fact'], r['published'], r['measured']))

# ---------------------------------------------------------------------------
print('\n[song-facts: the three verdicts are three things]')
# ---------------------------------------------------------------------------
check(exit_code(['verified']) == 0, 'verified exits 0')
check(exit_code(['mismatch']) == 1, 'a mismatch exits 1')
check(exit_code(['unverifiable']) == 2,
      'unverifiable exits 2 — not a pass, and not a failure either')
check(exit_code(['verified', 'unverifiable']) == 2,
      'an unverifiable work is not hidden by a verified one')

with tempfile.TemporaryDirectory() as tmp:
    # a masters file with no master at all
    empty = os.path.join(tmp, 'masters.json')
    with open(empty, 'w', encoding='utf8') as fh:
        json.dump({'works': {'find-your-flow': {'path': None, 'note': 'gone'}}}, fh)
    proc = run_cli(['--work', 'find-your-flow'], {'SONG_FACTS_MASTERS': empty})
    check(proc.returncode == 2,
          'the CLI exits 2 when the master is missing (got %s)'
          % proc.returncode)
    check(b'CANNOT VERIFY' in proc.stdout,
          "the CLI says CANNOT VERIFY, not 'ok'")

    # a master that disagrees with the published copy
    tone = write_tone(os.path.join(tmp, 'tone.wav'))
    wrong = os.path.join(tmp, 'wrong.json')
    with open(wrong, 'w', encoding='utf8') as fh:
        json.dump({'works': {'find-your-flow': {'path': tone}}}, fh)
    proc = run_cli(['--work', 'find-your-flow'], {'SONG_FACTS_MASTERS': wrong})
    check(proc.returncode == 1,
          'the CLI exits 1 when a published number disagrees (got %s)'
          % proc.returncode)
    check(b'MISMATCH' in proc.stdout, 'the CLI says MISMATCH')

# ---------------------------------------------------------------------------
print('\n[song-facts: %d checks, %d failed, %d skipped'
      % (_count, len(_failures), len(_skipped)))
# ---------------------------------------------------------------------------
if _failures:
    for f in _failures:
        print('  FAILED: %s' % f)
    sys.exit(1)
sys.exit(0)
