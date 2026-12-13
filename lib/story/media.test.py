#!/usr/bin/env python3
"""Unit tests for lib/story/media.py.

Pure stdlib, no network, no model. The library's decisions — what a clip is
called, what the index records, what a duplicate is, which frames come out
— are the product, so they are pinned here rather than only observed.

    python3 lib/story/media.test.py

Exits 0 when every check passes, 1 otherwise.
"""

import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from media import (  # noqa: E402
    build_manifest,
    extract_audio,
    format_duration,
    parse_fraction,
    parse_probe,
    parse_decoded_seconds,
    parse_volume,
    audio_output_name,
    plan_audio_command,
    drift_ok,
    level_ok,
    render_list,
    slug,
    source_label,
    upsert_index,
    read_index,
    write_index,
    write_manifest,
)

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


def test_slug():
    print("slug — a name the filesystem and a shell can both carry")
    when = dt.date(2026, 11, 9)
    eq(slug('kisna-soba-ep1-ep2', when), 'kisna-soba-ep1-ep2-20261109',
       "the stem survives, the day is appended")
    eq(slug('Ne može biti to', when), 'ne-mo-e-biti-to-20261109',
       "spaces and non-ASCII become separators")
    eq(slug('UPPER_case', when), 'upper-case-20261109', "the name is lowercased")
    eq(slug('...', when), 'clip-20261109', "a name with nothing in it still gets one")
    eq(slug('a' * 100, when).startswith('a' * 60), True, "a long stem is cut to 60")
    eq(len(slug('a' * 100, when)), 60 + 9, "the cut stem plus the day")


def test_source_label():
    print("source label — the index does not name the filesystem")
    eq(source_label('/Users/someone/Movies/clip.mp4'), 'clip.mp4',
       "by default only the basename is recorded")
    eq(source_label('/Users/someone/Movies/clip.mp4', keep_abspath=True),
       '/Users/someone/Movies/clip.mp4', "the absolute path is available for debugging")
    check('/Users/' not in source_label('/Users/someone/Movies/clip.mp4'),
          "no home directory leaks into the default record")


def test_parse_fraction():
    print("fractions — a frame rate is a ratio")
    eq(parse_fraction('30/1'), 30.0, "30/1 is thirty")
    eq(parse_fraction('30000/1001'), 29.97002997002997, "a NTSC rate is not rounded away")
    eq(parse_fraction('0/0'), None, "a zero denominator is no rate")
    eq(parse_fraction(None), None, "no rate at all")
    eq(parse_fraction('30'), 30.0, "a bare number is a rate")


def test_parse_probe():
    print("the probe — an ffprobe payload becomes a record")
    payload = {
        'streams': [
            {'codec_type': 'video', 'codec_name': 'h264', 'width': 1920,
             'height': 1080, 'r_frame_rate': '30/1', 'nb_frames': '1800'},
            {'codec_type': 'audio', 'codec_name': 'aac',
             'sample_rate': '48000', 'channels': 2},
        ],
        'format': {'duration': '60.000000'},
    }
    record = parse_probe(payload)
    eq(record['duration_s'], 60.0, "the duration is seconds")
    eq(record['width'], 1920, "the width is read")
    eq(record['height'], 1080, "the height is read")
    eq(record['fps'], 30.0, "the frame rate is read")
    eq(record['v_codec'], 'h264', "the video codec is read")
    eq(record['frames'], 1800, "the frame count is read")
    eq(record['audio']['codec'], 'aac', "the audio codec is read")
    eq(record['audio']['sample_rate'], 48000, "the sample rate is read")
    eq(record['audio']['channels'], 2, "the channel count is read")

    silent = parse_probe({
        'streams': [{'codec_type': 'video', 'codec_name': 'h264', 'width': 640,
                     'height': 360, 'r_frame_rate': '25/1'}],
        'format': {'duration': '12.500000'},
    })
    eq(silent['audio'], None, "a clip with no sound has no audio record")
    eq(silent['frames'], None, "a container that does not count frames yields None")
    eq(silent['fps'], 25.0, "the frame rate is still read")

    empty = parse_probe({'streams': [], 'format': {}})
    eq(empty['duration_s'], None, "no duration yields None, not a crash")
    eq(empty['width'], None, "no width yields None")
    eq(empty['audio'], None, "no streams means no audio")


def test_index_round_trip():
    print("the index — a record survives the round trip")
    tmp = tempfile.mkdtemp(prefix='dt-media-test-')
    try:
        index = os.path.join(tmp, 'index.jsonl')
        record = {'file': 'clip-20261109.mp4', 'sha256': 'abc', 'bytes': 10,
                  'duration_s': 1.0, 'width': 2, 'height': 3}
        write_index([record], index)
        loaded = read_index(index)
        eq(len(loaded), 1, "one record comes back")
        eq(loaded[0]['file'], 'clip-20261109.mp4', "the name survives")
        eq(loaded[0]['sha256'], 'abc', "the hash survives")

        # A second record for the same name REPLACES the first — an index
        # that grows a line per re-ingest is an index nobody can read.
        upsert_index(dict(record, bytes=99), index)
        eq(len(read_index(index)), 1, "re-ingesting the same name replaces its record")
        eq(read_index(index)[0]['bytes'], 99, "the newer record wins")

        upsert_index({'file': 'other-20261109.mp4', 'sha256': 'def'}, index)
        eq(len(read_index(index)), 2, "a different name is a new record")

        # A torn line must not take the whole index down with it.
        with open(index, 'a') as handle:
            handle.write('{not json\n')
        eq(len(read_index(index)), 2, "an unreadable line is skipped, not fatal")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_duration_format():
    print("duration — minutes and seconds")
    eq(format_duration(60.0), '1:00', "a minute")
    eq(format_duration(48.0), '0:48', "under a minute")
    eq(format_duration(3600.0), '60:00', "an hour")
    eq(format_duration(None), '-', "an unknown duration")


def test_render_list():
    print("the shelf — a table, or the sentence that says it is empty")
    eq(render_list([]), 'the library is empty', "an empty shelf says so")
    rows = [{'file': 'clip.mp4', 'duration': '1:00', 'shape': '1920x1080',
             'fps': 30.0, 'codec': 'h264', 'sound': 'no', 'size_mb': 1.2,
             'source': 'clip.mp4'}]
    rendered = render_list(rows)
    check('clip.mp4' in rendered, "the clip's name is in the table")
    check('1920x1080' in rendered, "the shape is in the table")
    check('h264' in rendered, "the codec is in the table")


def test_manifest_redaction():
    print("the manifest — the shelf, redacted for the browser")
    # A record as the index holds it: the absolute source path is there
    # when --keep-abspath was used, and the file path is library-relative.
    records = [{
        'name': 'relay-20261109.mp4',
        'file': 'relay-20261109.mp4',
        'source': '/Users/someone/Movies/relay-20261109.mp4',
        'duration_s': 6.0,
        'width': 1080,
        'height': 1920,
        'fps': 30.0,
        'v_codec': 'h264',
        'audio': True,
        'bytes': 12345678,
        'sha256': 'a' * 64,
    }]
    manifest = build_manifest(records)
    text = json.dumps(manifest)

    check('/Users/' not in text,
          "the manifest carries no absolute home path")
    check('source' not in manifest['clips'][0],
          "the source path is not in the clip record at all")
    eq(manifest['clips'][0]['name'], 'relay-20261109.mp4',
       "the clip keeps its name")
    eq(manifest['clips'][0]['width'], 1080, "the width survives")
    eq(manifest['clips'][0]['duration_s'], 6.0, "the duration survives")
    check('generatedAt' in manifest, "the manifest says when it was written")

    # A path smuggled into the name is stripped to its basename.
    sneaky = build_manifest([{'name': '/Users/someone/Movies/secret.mp4',
                               'file': '/Users/someone/Movies/secret.mp4'}])
    check('/Users/' not in json.dumps(sneaky),
          "a path in the name is stripped to its basename")
    eq(sneaky['clips'][0]['name'], 'secret.mp4',
       "the basename is what survives")

    # An empty library is an empty manifest, not an error.
    empty = build_manifest([])
    eq(len(empty['clips']), 0, "an empty shelf makes an empty manifest")

    # And the file is written atomically, like the index.
    tmp = tempfile.mkdtemp()
    try:
        out = os.path.join(tmp, 'nested', 'manifest.json')
        written = write_manifest(records, out)
        check(os.path.exists(out), "the manifest file is written")
        on_disk = json.loads(open(out).read())
        eq(len(on_disk['clips']), 1, "the written manifest has the clip")
        check('/Users/' not in open(out).read(),
              "the written file carries no absolute path")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_audio_output_name():
    print("audio — the name a track gets")
    eq(audio_output_name('/Users/someone/Movies/clip.mov'), 'clip.mp3',
       "the source's own name, with the audio extension")
    eq(audio_output_name('Movie on 7. 8. 2026. at 19.44.mov'),
       'Movie on 7. 8. 2026. at 19.44.mp3',
       "the spaces and dots of the source are kept")
    eq(audio_output_name('/x/a/b.mov', 'wav'), 'b.wav', "wav is wav")
    # The pairing the reel watcher looks for: basename + audio extension.
    eq(audio_output_name('/x/Movie.mov'), audio_output_name('/x/Movie.mp4').replace('.mp4', '.mov').replace('Movie.mov', 'Movie.mp3'),
       "the same source name pairs with the same track name")


def test_plan_audio_command():
    print("audio — the ffmpeg argument list")
    args = plan_audio_command('ffmpeg', 'in.mov', 'out.mp3')
    eq(args[0], 'ffmpeg', "the binary comes first — a plan that omits it spawns a flag")
    check('-map' in args and '0:a:0' in args,
          "the audio stream is mapped explicitly")
    check('-vn' in args, "the picture is left out")
    check('libmp3lame' in args, "mp3 is encoded with libmp3lame")
    check(args[-1] == 'out.mp3', "the output is the last argument")
    check(args.index('-i') < args.index('-map'),
          "the input comes before the map")
    wav = plan_audio_command('ffmpeg', 'in.mov', 'out.wav', 'wav')
    check('pcm_s16le' in wav, "wav is PCM")
    check('libmp3lame' not in wav, "wav is not an mp3")
    try:
        plan_audio_command('ffmpeg', 'in.mov', 'out.flac', 'flac')
        check(False, "an unknown format is refused")
    except ValueError:
        check(True, "an unknown format is refused")


def test_parse_volume():
    print("audio — the level ffmpeg reports")
    text = ('[Parsed_volumedetect_0 @ 0x1] mean_volume: -17.8 dB\n'
            '[Parsed_volumedetect_0 @ 0x1] max_volume: 0.0 dB\n')
    vol = parse_volume(text)
    eq(vol['mean'], -17.8, "the mean level is read")
    eq(vol['max'], 0.0, "the peak level is read")
    # Silence reports -inf, which is NOT zero.
    silent = parse_volume('[Parsed_volumedetect_0 @ 0x1] mean_volume: -inf dB\n')
    eq(silent['mean'], None, "silence is None, not 0.0")
    eq(parse_volume('')['mean'], None, "no output at all is None")
    eq(parse_volume(None)['max'], None, "None text is None")


def test_parse_decoded_seconds():
    print("audio — the length ffmpeg decoded to")
    text = ('frame= 100 time=00:00:05.00 bitrate= 1.0kbits/s\n'
            'frame= 200 time=00:01:05.50 bitrate= 1.0kbits/s\n')
    eq(parse_decoded_seconds(text), 65.5, "the LAST stamp is the end of the stream")
    eq(parse_decoded_seconds('frame=1 time=00:00:02.25'), 2.25, "one stamp is enough")
    eq(parse_decoded_seconds('no stamps here'), None, "no stamp measures nothing")
    eq(parse_decoded_seconds(''), None, "an empty log measures nothing")
    eq(parse_decoded_seconds('time=01:00:00.00'), 3600.0, "an hour is 3600 seconds")


def test_drift_and_level():
    print("audio — what counts as the same sound")
    check(drift_ok(129.5, 129.5), "the same length is the same")
    check(drift_ok(129.5, 129.2), "a third of a second of drift is rounding")
    check(not drift_ok(129.5, 160.0), "thirty seconds of drift is a failure")
    check(not drift_ok(None, 129.5), "an unmeasured track is not a match")
    check(not drift_ok(129.5, None), "a source of unknown length is not a match")
    check(level_ok(-17.8, -17.9), "the same level is the same")
    check(level_ok(-17.8, -18.2), "half a dB of difference is nothing")
    check(not level_ok(-17.8, -30.0), "twelve decibels of difference is a failure")
    check(not level_ok(None, -17.8), "an unmeasured level is not a match")
    check(not level_ok(-17.8, None), "a source of unknown level is not a match")


def test_audio_end_to_end():
    print("audio — the whole verb, against a real file")
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        print("  \033[33mskip\033[0m  no ffmpeg on PATH — the extraction is not exercised")
        return
    tmp = tempfile.mkdtemp(prefix='dt-media-audio-')
    try:
        # A real movie with real sound: three seconds of tone in a video.
        movie = os.path.join(tmp, 'Movie on 7. 8. 2026. at 19.44.mov')
        made = subprocess.run([
            ffmpeg, '-hide_banner', '-v', 'error', '-y',
            '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=30',
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', movie,
        ], capture_output=True, timeout=120)
        if made.returncode != 0 or not os.path.exists(movie):
            print("  \033[33mskip\033[0m  could not make the fixture — the extraction is not exercised")
            return

        out_dir = os.path.join(tmp, 'audio')
        summary = extract_audio([movie, movie], out_dir, manifest_path=None)
        eq(summary['written'], 1, "the movie's sound was extracted")
        eq(summary['failed'], 0, "nothing failed")
        eq(summary['skipped'], 1, "the file listed twice is one file")
        eq(len(summary['records']), 1, "one measurement was recorded")

        track = os.path.join(out_dir, 'Movie on 7. 8. 2026. at 19.44.mp3')
        check(os.path.exists(track), "the track was written")
        check(os.path.getsize(track) > 0, "the track is not empty")

        record = summary['records'][0]
        check(record['seconds'] is not None, "the track's length was measured")
        check(abs(record['seconds'] - 3.0) < 0.5,
              "the track is three seconds long (got %s)" % record['seconds'])
        check(record['drift_s'] is not None and abs(record['drift_s']) <= 1.0,
              "the track and its source are the same length (drift %s)" % record['drift_s'])
        eq(record['channels'], 1, "the tone was mono, so the track is mono")
        eq(record['codec'], 'mp3', "the track is an mp3")
        check(record['mean_db'] is not None and record['mean_db'] > -60,
              "the track is not silent (mean %s dB)" % record['mean_db'])

        # The source is untouched.
        check(os.path.exists(movie), "the source still exists")
        check(os.path.getsize(movie) > 0, "the source is not emptied")

        # A file with no sound is REPORTED, not dropped in silence.
        still = os.path.join(tmp, 'Photo on 18. 8. 2026. at 09.05 #6.jpg')
        made_jpg = subprocess.run([
            ffmpeg, '-hide_banner', '-v', 'error', '-y',
            '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240', '-frames:v', '1', still,
        ], capture_output=True, timeout=60)
        if made_jpg.returncode == 0 and os.path.exists(still):
            quiet = extract_audio([still], out_dir)
            eq(quiet['written'], 0, "a still yields no audio")
            eq(quiet['skipped'], 1, "a still is skipped, not failed")
            check(any('no audio stream' in row[2] for row in quiet['rows']),
                  "the still is reported by name")

        # A file that is not there at all is a failure, not a silent skip.
        missing = extract_audio([os.path.join(tmp, 'nope.mov')], out_dir)
        eq(missing['failed'], 1, "a missing file fails")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    for test in (test_slug, test_source_label, test_parse_fraction,
                 test_parse_probe, test_index_round_trip, test_duration_format,
                 test_render_list, test_manifest_redaction,
                 test_audio_output_name, test_plan_audio_command,
                 test_parse_volume, test_parse_decoded_seconds,
                 test_drift_and_level, test_audio_end_to_end):
        test()
    print()
    if _failures:
        print("%d FAILED of %d checks:" % (len(_failures), _count))
        for label in _failures:
            print("  - %s" % label)
        return 1
    print("all %d checks passed" % _count)
    return 0


if __name__ == '__main__':
    sys.exit(main())
