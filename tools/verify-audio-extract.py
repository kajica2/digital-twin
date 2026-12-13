#!/usr/bin/env python3
"""tools/verify-audio-extract.py — check extracted tracks against the disk.

THE WRITER IS NOT THE WITNESS.

`lib/story/media.py audio` writes a track and then measures it with its own
code. A bug in that accounting cannot hide from itself, so this script
re-probes every output from disk, with its OWN ffmpeg calls, and compares
what it finds against the manifest the writer left behind.

    python3 tools/verify-audio-extract.py <manifest.json> [--sources <dir>]

Checks, per record:
  1. the output file exists and is not empty
  2. it decodes, and it has an audio stream
  3. its DECODED length matches the manifest's
  4. its level matches the manifest's (so it is not silence)
  5. its channels and sample rate match the manifest's
  6. when the source is reachable, the source is still there and still
     the same length — the source must be untouched

Exit 0 when every check passes, 1 otherwise.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

# The level ffmpeg reports, and the time= stamps of the same run.
LEVEL_RE = re.compile(r'(mean|max)_volume:\s*(-?inf|[-+]?\d+(?:\.\d+)?)\s*dB', re.IGNORECASE)
TIME_RE = re.compile(r'time=\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)')


def probe(path):
    """The audio stream's own numbers, straight from ffprobe."""
    ffprobe = shutil.which('ffprobe')
    if not ffprobe:
        return None
    try:
        res = subprocess.run(
            [ffprobe, '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_name,sample_rate,channels',
             '-show_entries', 'format=duration', '-of', 'json', path],
            capture_output=True, timeout=120)
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    try:
        payload = json.loads(res.stdout.decode('utf8', 'replace'))
    except ValueError:
        return None
    streams = payload.get('streams') or []
    if not streams:
        return None
    stream = streams[0]
    return {
        'codec': stream.get('codec_name'),
        'sample_rate': int(stream.get('sample_rate') or 0),
        'channels': int(stream.get('channels') or 0),
        'header_seconds': float((payload.get('format') or {}).get('duration') or 0),
    }


def decode(path):
    """What the file DECODES to: its length, and its level. Measured here,
    not read from the manifest — this is the witness."""
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        return None
    try:
        res = subprocess.run(
            [ffmpeg, '-hide_banner', '-nostdin', '-i', path, '-map', '0:a:0',
             '-af', 'volumedetect', '-f', 'null', '-'],
            capture_output=True, timeout=1800)
    except (OSError, subprocess.SubprocessError):
        return None
    text = res.stderr.decode('utf8', 'replace')
    stamps = TIME_RE.findall(text)
    seconds = None
    if stamps:
        h, m, s = stamps[-1]
        value = int(h) * 3600 + int(m) * 60 + float(s)
        seconds = round(value, 3) if value > 0 else None
    level = {'mean': None, 'max': None}
    for kind, value in LEVEL_RE.findall(text):
        if value.lower() in ('inf', '+inf', '-inf'):
            continue
        try:
            level[kind] = float(value)  # type: ignore[assignment]
        except ValueError:
            continue
    return {'seconds': seconds, 'mean_db': level['mean'], 'max_db': level['max']}


def main():
    parser = argparse.ArgumentParser(description='check extracted tracks against the disk')
    parser.add_argument('manifest', help='the manifest the writer left behind')
    parser.add_argument('--sources', default=None,
                        help='where the source files live (default: beside the manifest)')
    parser.add_argument('--tolerance', type=float, default=1.0,
                        help='how far a length may drift, in seconds')
    args = parser.parse_args()

    if not os.path.exists(args.manifest):
        sys.stderr.write('no manifest at %s\n' % args.manifest)
        return 2
    payload = json.load(open(args.manifest))
    records = payload.get('records') or []
    out_dir = os.path.dirname(os.path.abspath(args.manifest))
    source_dir = args.sources or out_dir

    problems = []
    checked = 0
    drifts = []

    print('[verify-audio-extract] %d record(s) from %s' % (len(records), args.manifest))
    print('  %-44s %-10s %-8s %-8s %s' % ('output', 'decoded', 'manifest', 'drift', 'verdict'))

    for record in records:
        name = record.get('output') or '?'
        out_path = os.path.join(out_dir, name)
        checked += 1

        if not os.path.exists(out_path) or os.path.getsize(out_path) == 0:
            problems.append('%s: missing or empty' % name)
            print('  %-44s %-10s %-10s %-8s %s' % (name[:44], '-', '-', '-', 'MISSING'))
            continue

        stream = probe(out_path)
        if not stream:
            problems.append('%s: no audio stream' % name)
            print('  %-44s %-10s %-10s %-8s %s' % (name[:44], '-', '-', '-', 'NO STREAM'))
            continue

        measured = decode(out_path)
        if not measured or measured['seconds'] is None:
            problems.append('%s: does not decode' % name)
            print('  %-44s %-10s %-10s %-8s %s' % (name[:44], '-', '-', '-', 'NO DECODE'))
            continue

        claimed = record.get('seconds')
        drift = round(measured['seconds'] - claimed, 3) if claimed is not None else None
        if drift is not None:
            drifts.append(drift)

        verdict = 'ok'
        if drift is None or abs(drift) > args.tolerance:
            problems.append('%s: length %.3fs vs manifest %s' % (name, measured['seconds'], claimed))
            verdict = 'DRIFT'
        if measured['mean_db'] is None:
            problems.append('%s: silent' % name)
            verdict = 'SILENT'
        elif record.get('mean_db') is not None and abs(measured['mean_db'] - record['mean_db']) > 1.0:
            problems.append('%s: level %.1f dB vs manifest %s dB'
                            % (name, measured['mean_db'], record['mean_db']))
            verdict = 'LEVEL'
        if record.get('channels') is not None and stream['channels'] != record['channels']:
            problems.append('%s: %d channels vs manifest %s'
                            % (name, stream['channels'], record['channels']))
            verdict = 'CHANNELS'
        if record.get('sample_rate') is not None and stream['sample_rate'] != record['sample_rate']:
            problems.append('%s: %d Hz vs manifest %s'
                            % (name, stream['sample_rate'], record['sample_rate']))
            verdict = 'RATE'

        # The source must still be there, and still the same length.
        src_name = record.get('source')
        if src_name:
            src_path = os.path.join(source_dir, src_name)
            if os.path.exists(src_path):
                src_measured = decode(src_path)
                src_seconds = src_measured['seconds'] if src_measured else None
                claimed_src = record.get('source_seconds')
                if src_seconds is not None and claimed_src is not None:
                    src_drift = round(src_seconds - claimed_src, 3)
                    if abs(src_drift) > args.tolerance:
                        problems.append('%s: SOURCE changed (%.3fs vs %s)'
                                        % (src_name, src_seconds, claimed_src))
                        verdict = 'SOURCE'
            else:
                print('  note: the source %s is not beside the manifest — not checked' % src_name)

        print('  %-44s %-10.2f %-10s %-8s %s'
              % (name[:44], measured['seconds'],
                 ('%.2f' % claimed) if claimed is not None else '-',
                 ('%.3f' % drift) if drift is not None else '-', verdict))

    if drifts:
        drifts.sort()
        print('\n  drift vs the manifest: max %.3fs · median %.3fs · over one mp3 frame (26ms): %d/%d'
              % (abs(max(drifts, key=abs)), drifts[len(drifts) // 2],
                 len([d for d in drifts if abs(d) > 0.026]), len(drifts)))
    print('  %d record(s) checked · %d problem(s)' % (checked, len(problems)))
    for problem in problems:
        print('    - %s' % problem)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
