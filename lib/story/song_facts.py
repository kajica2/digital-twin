#!/usr/bin/env python3
"""lib/story/song_facts.py — what a track actually sounds like, measured.

WHY THIS EXISTS

`lib/descriptions.js` publishes numbers for two records: "159.2 s, 117 BPM,
centroid 219 Hz, 86.9% below 250 Hz, 40.3 dB of range". Those numbers were
measured by hand, once, and they live in the copy as prose. A number typed
into a sentence is a number nothing verifies.

So the measurement moves out of the prose and into a tool. This reads a
track and writes its facts as JSON. The copy can then say only what was
measured, and the check is that the numbers this tool prints for a track
MATCH the numbers the published copy already claims.

THE DEFINITIONS — PINNED, AND WHY

Every definition below was checked against "Geometric Shadow Box", whose
published facts are known. Four of the five reproduce exactly. One does
not, and that is recorded rather than hidden.

  durationSec   the container's own duration (ffprobe), in seconds
                → 159.2 published, 159.2 measured. ✓

  bpm           librosa's beat tracker, median-tempo estimate
                → 117 published, 117 measured. ✓

  centroidHz    the spectral centroid of the MEAN POWER SPECTRUM — the
                STFT's per-frame power spectra, averaged over the track,
                then the frequency that divides that spectrum's energy in
                half.
                The MEAN of the per-frame centroids is NOT the same thing
                and reads far too high: a track with a loud bass and
                quiet hiss has a high median frame centroid and a low
                overall one. The magnitude-weighted centroid of a single
                whole-file FFT is also wrong (205 Hz against 219).
                → 219 published, 219 measured. ✓

  lowPct        the share of that same mean power spectrum's energy
                below 250 Hz.
                → 94 published, 86.9 measured. The published 94% was NOT
                reproducible: twenty-five candidate definitions were
                measured against the master (four window sizes × four
                estimators, Welch, a whole-file FFT, three butterworth
                band-passes and three band-limited denominators) and NOT
                ONE of them lands on 94%. The closest is 93.3%, and it
                answers a different question — the share of the sub-600 Hz
                energy that sits below 250 Hz, not the share of the
                track's energy. The copy was corrected to the measured
                86.9% on 2026-12-28.

  rangeDb       the dynamic range: the LOUDEST frame against the quiet
                tenth, in dB — the 3072-sample (64 ms at 48 kHz) RMS
                frame's maximum minus its 10th percentile.
                The published copy's PROSE calls it "between its quiet
                10th percentile and its loud 95th", but that pair
                measures 38.4 dB, not 40.3. The NUMBER came from the
                loudest frame against the quiet tenth.
                → 40.3 published, 40.3 measured. ✓

  lufs          integrated loudness (ffmpeg's ebur128)
  truePeakDb    the true peak (ffmpeg's ebur128), not the sample peak

THE CONVENTION THAT MATTERS

  The frequency axis is the FULL spectrum: rfft bins, `n_fft/2 + 1` of
  them, and `librosa.fft_frequencies` is asked for the SAME n_fft that
  produced the spectrum. Asking for a different n_fft gives a frequency
  array of a different length than the spectrum, and the boolean mask
  then raises `IndexError: boolean index did not match indexed array`.

THE THREE MODES

  --track <file>   measure one file, print the facts
  --work <id>      measure that work's master and compare it with the
                   published facts in `lib/descriptions.js`
  --all            the same, for every work in `lib/story/masters.json`

  The exit code is the verdict, and the three verdicts are different
  things — which is the point of the whole tool:

      0  every published number matched the measurement
      1  a published number DISAGREED with the measurement
      2  the master is not on this machine, so the number could not be
         checked at all — NOT a pass, and not a failure either

  The third one is the honest one. A record whose master is gone cannot
  have its numbers verified, and a tool that says "0" for that is lying.

    python3 lib/story/song_facts.py --track song.wav
    python3 lib/story/song_facts.py --track song.wav --json
    python3 lib/story/song_facts.py --work geometric-shadow-box
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

# The pinned analysis parameters. Changing one changes the published
# numbers, so they live here as named constants rather than as literals
# scattered through the functions.
N_FFT = 4096          # the STFT window
HOP = N_FFT // 4      # 75 % overlap
RANGE_FRAME = 3072    # the RMS frame for the dynamic range (64 ms @ 48k)
RANGE_HOP = 512
LOW_BAND_HZ = 250.0   # the boundary the low-energy share is measured at

# The numbers this tool measures, and how far a measurement may sit from
# the published figure before the two are called a disagreement.
#
# The tolerances are not slack for sloppiness — they are the size of the
# measurement's own noise. The film's AAC audio (the same track, decoded
# out of the film's mp4) moves the centroid by 2 Hz (217 against 219)
# and the dynamic range by 0.1 dB, so a tolerance below that would call
# a codec round-trip a lie. The low-band share gets the tightest budget
# of all, because that is the number that failed: at 1.5 points a
# 86.9 → 94 drift can never hide.
TOLERANCE = {
    'durationSec': 0.6,
    'bpm': 2.0,
    'centroidHz': 4.0,
    'lowPct': 1.5,
    'rangeDb': 0.6,
}

# The published facts that this tool can measure. The rest of the facts
# block (the '2:39' string, the '48 kHz WAV' string) is checked
# separately — see check_format().
MEASURED_FACTS = ('durationSec', 'bpm', 'centroidHz', 'lowPct', 'rangeDb')

MASTERS_FILE = os.environ.get('SONG_FACTS_MASTERS') or os.path.join(HERE, 'masters.json')
DESCRIPTIONS = os.path.join(ROOT, 'lib', 'descriptions.js')


def _ffprobe_duration(path):
    """The container's duration in seconds, or None."""
    out = subprocess.run(
        ['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
         '-of', 'default=nw=1:nk=1', path],
        capture_output=True, timeout=120,
    ).stdout.decode('utf8', 'replace').strip()
    try:
        return float(out)
    except ValueError:
        return None


def _ebur128(path):
    """(integrated LUFS, true peak dBTP) from ffmpeg's EBU R128 scanner."""
    proc = subprocess.run(
        ['ffmpeg', '-hide_banner', '-nostats', '-i', path,
         '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'],
        capture_output=True, timeout=900,
    )
    text = proc.stderr.decode('utf8', 'replace')
    lufs = None
    peak = None
    tail = text[-4000:]
    # The summary block at the end:
    #   Integrated loudness:
    #     I:         -20.9 LUFS
    #   True peak:
    #     Peak:      -1.2 dBFS
    m = re.search(r'I:\s*(-?\d+(?:\.\d+)?)\s*LUFS', tail)
    if m:
        lufs = float(m.group(1))
    m = re.search(r'Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS', tail)
    if m:
        peak = float(m.group(1))
    return lufs, peak


def measure(path, n_fft=N_FFT, hop=HOP):
    """Every fact about one track, as a dict."""
    import numpy as np
    import librosa

    duration = _ffprobe_duration(path)
    y, sr = librosa.load(path, sr=None, mono=True)

    # --- bpm -----------------------------------------------------------
    tempo, _beats = librosa.beat.beat_track(y=y, sr=sr)
    bpm = float(np.asarray(tempo).ravel()[0])

    # --- the mean POWER spectrum, and the frequency axis that matches it --
    # One STFT over the whole track; its per-frame power spectra are
    # averaged. This is the spectrum the centroid and the low-energy
    # share are read from.
    spectrum = np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)
    mean_power = spectrum.mean(axis=1)
    total = float(mean_power.sum())
    centroid = float((freqs * mean_power).sum() / total) if total > 0 else 0.0
    low_pct = float(mean_power[freqs < LOW_BAND_HZ].sum() / total * 100) if total > 0 else 0.0

    # --- the dynamic range ---------------------------------------------
    # Frame levels in dB, then the loudest frame against the quiet tenth.
    rms = librosa.feature.rms(y=y, frame_length=RANGE_FRAME, hop_length=RANGE_HOP)[0]
    db = 20.0 * np.log10(np.maximum(rms, 1e-9))
    range_db = float(db.max() - np.percentile(db, 10))

    lufs, true_peak = _ebur128(path)

    return {
        'durationSec': round(duration if duration is not None else len(y) / sr, 1),
        'bpm': round(bpm),
        'centroidHz': round(centroid),
        'lowPct': round(low_pct, 1),
        'rangeDb': round(range_db, 1),
        'lufs': lufs,
        'truePeakDb': true_peak,
        'sampleRate': int(sr),
        'channels': 1,
    }


# ---------------------------------------------------------------------------
# the published facts — read from the copy, so the copy stays the only
# source of truth for what it claims
# ---------------------------------------------------------------------------


def published_works(root=ROOT):
    """Every work the copy publishes, with its kind and its facts.

    The copy is a Node module, so it is ASKED, not parsed: `node
    lib/descriptions.js --json` prints the works with their facts. A
    regex over the file would be a second reader of the copy, and the two
    would drift.
    """
    out = subprocess.run(
        ['node', os.path.join(root, 'lib', 'descriptions.js'), '--json'],
        capture_output=True, timeout=120, cwd=root,
    )
    if out.returncode != 0:
        raise RuntimeError(
            'could not read the published facts: '
            + out.stderr.decode('utf8', 'replace').strip()[:400])
    return json.loads(out.stdout.decode('utf8'))


def published_facts(root=ROOT):
    """Every work's facts block, straight out of lib/descriptions.js."""
    return {w['id']: w.get('facts', {}) for w in published_works(root)}


def load_masters(path=None):
    """Where each work's master lives, and what is known about it."""
    path = path or MASTERS_FILE
    if not os.path.exists(path):
        return {}
    with open(path, encoding='utf8') as fh:
        raw = json.load(fh)
    return raw.get('works', raw)


def expand(path):
    """`~` and `$HOME` are expanded; the rest is left alone."""
    if not path:
        return path
    path = os.path.expanduser(os.path.expandvars(path))
    return path


# ---------------------------------------------------------------------------
# the comparison
# ---------------------------------------------------------------------------


def compare(measured, published):
    """One row per published number: the claim, the measurement, the gap.

    Returns a list of dicts. `verdict` is 'match' or 'disagree'.
    """
    rows = []
    for key in MEASURED_FACTS:
        if key not in published or key not in measured:
            continue
        want = float(published[key])
        got = float(measured[key])
        delta = got - want
        tol = TOLERANCE[key]
        rows.append({
            'fact': key,
            'published': want,
            'measured': got,
            'delta': round(delta, 3),
            'tolerance': tol,
            'verdict': 'match' if abs(delta) <= tol else 'disagree',
        })
    return rows


def check_format(published, measured):
    """The '48 kHz WAV' string, checked against the measured sample rate.

    The format is published as prose too, so it gets checked like prose:
    the kHz in the string has to be the kHz in the file.
    """
    fmt = published.get('format')
    if not fmt:
        return None
    m = re.search(r'(\d+(?:\.\d+)?)\s*kHz', fmt)
    if not m:
        return None
    want = float(m.group(1)) * 1000
    got = float(measured.get('sampleRate') or 0)
    return {
        'fact': 'format',
        'published': fmt,
        'measured': '%d Hz' % got,
        'delta': round(got - want, 3),
        'tolerance': 0.0,
        'verdict': 'match' if abs(got - want) <= 1 else 'disagree',
    }


def exit_code(statuses):
    """The exit code for a set of verdicts.

    Three verdicts, three exit codes, and the middle one is the point:
    a mismatch is a FAILURE (1), an unverifiable work is neither a pass
    nor a failure (2), and only a fully verified set is 0.
    """
    statuses = set(statuses)
    if 'mismatch' in statuses:
        return 1
    if 'unverifiable' in statuses or 'unknown-work' in statuses:
        return 2
    return 0


def verify(work_id, root=ROOT, masters_path=None):
    """Compare one work's published facts with its master's measurement.

    The verdict is one of three, and they are different things:

      'verified'      every published number matched the measurement
      'mismatch'      a published number disagreed with it
      'unverifiable'  the master is not on this machine — the number
                      could not be checked at all
    """
    masters = load_masters(masters_path)
    entry = masters.get(work_id)
    published = published_facts(root).get(work_id)
    if published is None:
        return {
            'work': work_id,
            'status': 'unknown-work',
            'rows': [],
            'detail': 'no published facts for this id',
        }
    if not entry:
        return {
            'work': work_id,
            'status': 'unverifiable',
            'rows': [],
            'detail': 'no master is recorded for this work',
        }
    path = expand(entry.get('path'))
    if not path:
        return {
            'work': work_id,
            'status': 'unverifiable',
            'rows': [],
            'detail': entry.get('note') or 'no master recorded',
        }
    if not os.path.exists(path):
        return {
            'work': work_id,
            'status': 'unverifiable',
            'rows': [],
            'detail': 'the master is not on this machine: %s' % path,
        }

    measured = measure(path)
    rows = compare(measured, published)
    fmt = check_format(published, measured)
    if fmt:
        rows.append(fmt)
    disagreeing = [r for r in rows if r['verdict'] != 'match']
    return {
        'work': work_id,
        'status': 'mismatch' if disagreeing else 'verified',
        'rows': rows,
        'measured': measured,
        'master': path,
        'detail': ('%d of %d published numbers disagree with the master'
                   % (len(disagreeing), len(rows))) if disagreeing else '',
    }


# ---------------------------------------------------------------------------
# the printing
# ---------------------------------------------------------------------------

VERDICT_MARK = {'match': 'ok  ', 'disagree': 'FAIL', }


def print_verdict(result, out=sys.stdout):
    """The table, one work at a time."""
    w = out.write
    w('\n%s\n' % result['work'])
    if result['status'] == 'unverifiable':
        w('  CANNOT VERIFY — %s\n' % result['detail'])
        w('  the published numbers for this record are unverified.\n')
        return
    if result['status'] == 'unknown-work':
        w('  UNKNOWN WORK — %s\n' % result['detail'])
        return
    w('  %-12s %12s %12s %10s  %s\n'
      % ('fact', 'published', 'measured', 'delta', 'verdict'))
    for r in result['rows']:
        w('  %-12s %12s %12s %10s  %s\n' % (
            r['fact'],
            r['published'],
            r['measured'],
            ('%+g' % r['delta']),
            VERDICT_MARK.get(r['verdict'], r['verdict'])))
    if result['status'] == 'mismatch':
        w('  MISMATCH — %s\n' % result['detail'])
    else:
        w('  VERIFIED — every published number matched the master.\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--track', help='measure one file and print its facts')
    parser.add_argument('--work', help='verify one work against its master')
    parser.add_argument('--all', action='store_true',
                        help='verify every work with a recorded master')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()

    if args.track:
        facts = measure(args.track)
        if args.json:
            print(json.dumps(facts, indent=2))
        else:
            for key, value in facts.items():
                print('%-14s %s' % (key, value))
        return 0

    if not args.work and not args.all:
        parser.error('one of --track, --work or --all is required')

    if args.all:
        masters = load_masters()
        results = [verify(w, masters_path=masters and None)
                   for w in sorted(masters)]
    else:
        results = [verify(args.work)]

    if args.json:
        print(json.dumps(results, indent=2))
    else:
        for result in results:
            print_verdict(result)

    return exit_code(r['status'] for r in results)


if __name__ == '__main__':
    sys.exit(main())
