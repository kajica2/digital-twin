#!/usr/bin/env python3
"""Read the KEY and the TEMPO out of a MIDI file — the two numbers a
jazz chart needs and a filename never carries.

WHY THIS EXISTS
---------------
The jazz-solos corpus ships a MIDI with every engraved chart, and the
manifest records the tempo MEASURED OFF A PERFORMANCE. The KEY, though,
is not in the manifest — and for a gig it matters as much as the tempo:
it decides whether the player is reading in concert pitch or in a
transposed horn part, and it is what the band calls out.

So read it from the file. A MIDI carries both:
  - the tempo in a set-tempo meta event (FF 51 03 tttttt), in
    microseconds per quarter note
  - the key signature in a key-signature meta event (FF 59 02 sf mi),
    where sf is the sharps/flats as a signed byte and mi says major (0)
    or minor (1)

Pure stdlib. Usage:

    midi-key-tempo.py FILE.mid [FILE.mid ...]
"""

import struct
import sys


def read_varlen(data, i):
    """A MIDI variable-length quantity. Returns (value, next_index)."""
    value = 0
    while True:
        b = data[i]
        i += 1
        value = (value << 7) | (b & 0x7F)
        if not b & 0x80:
            return value, i


def parse(path):
    with open(path, 'rb') as f:
        data = f.read()
    if data[:4] != b'MThd':
        raise ValueError('not a MIDI file')
    # THE HEADER: 'MThd' (4) + length (4) + format (2) + ntrks (2) +
    # division (2). So the body starts at byte 8 — reading the format
    # from byte 10 is the classic off-by-two, and it makes the track
    # count and the division nonsense. MEASURED: the corpus files
    # report format=1, 1 track, division=840 that way, and 840 tracks
    # with a division of 19796 the wrong way.
    fmt, ntrk, division = struct.unpack('>HHH', data[8:14])

    tempo_us = None          # microseconds per quarter note
    key = None               # (sharps, is_minor)

    # THE CHUNKS START AT BYTE 14 — right after the 14-byte header.
    i = 14
    for _ in range(ntrk):
        if i + 8 > len(data) or data[i:i + 4] != b'MTrk':
            break
        length = struct.unpack('>I', data[i + 4:i + 8])[0]
        track = data[i + 8:i + 8 + length]
        i += 8 + length

        j = 0
        running = None
        while j < len(track):
            try:
                delta, j = read_varlen(track, j)
            except IndexError:
                break
            status = track[j]
            if status == 0xFF:          # meta
                if j + 2 > len(track):
                    break
                mtype = track[j + 1]
                # THE META LENGTH IS A VARIABLE-LENGTH QUANTITY, not a
                # fixed 4-byte int. Reading it as an int swallows the
                # next four bytes of the payload, so the length comes
                # out as a huge number and every meta event is skipped
                # — which is why the tempo and the key signature both
                # read as absent.
                try:
                    mlen, j = read_varlen(track, j + 2)
                except IndexError:
                    break
                payload = track[j:j + mlen]
                j += mlen
                if mtype == 0x51 and tempo_us is None and len(payload) == 3:
                    # THE SET-TEMPO PAYLOAD IS THREE BYTES — but
                    # struct.unpack('>I', ...) wants four. Padding on
                    # the left is the standard trick, and skipping the
                    # event instead loses the tempo entirely.
                    tempo_us = struct.unpack('>I', b'\x00' + payload)[0]
                elif mtype == 0x59 and key is None and len(payload) >= 2:
                    sf = payload[0]
                    if sf > 127:
                        sf -= 256
                    key = (sf, payload[1])
                elif mtype == 0x2F:
                    break
            elif status in (0xF0, 0xF7):   # sysex
                # THE SYSEX LENGTH IS A VARIABLE-LENGTH QUANTITY TOO.
                try:
                    slen, j = read_varlen(track, j + 1)
                except IndexError:
                    break
                j += slen
            else:
                if status & 0x80:
                    running = status
                    j += 1
                elif running is None:
                    j += 1
                    continue
                else:
                    status = running
                hi = status & 0xF0
                j += 1 if hi in (0xC0, 0xD0) else 2
        # DO NOT STOP AT THE FIRST NOTE. The meta events can live in a
        # later track than the first one — scanning every track is what
        # finds them.

    bpm = None
    if tempo_us:
        bpm = 60_000_000.0 / tempo_us

    name = None
    if key is not None:
        sharps, minor = key
        # THE KEY SIGNATURE'S SHARPS FIELD IS A SIGNED COUNT: negative
        # means FLATS. And the mapping is NOT a modulo — the circle of
        # fifths runs C G D A E B F# C# going UP and F Bb Eb Ab Db Gb Cb
        # going DOWN. Wrapping it with `% 15` lands a flat key on the
        # WRONG note: MEASURED, a Db signature came back as 'Gb'.
        # A dict is the honest representation.
        MAJOR = {0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B',
                 6: 'F#', 7: 'C#',
                 -1: 'F', -2: 'Bb', -3: 'Eb', -4: 'Ab', -5: 'Db',
                 -6: 'Gb', -7: 'Cb'}
        MINOR = {0: 'A', 1: 'E', 2: 'B', 3: 'F#', 4: 'C#', 5: 'G#',
                 6: 'D#', 7: 'A#',
                 -1: 'D', -2: 'G', -3: 'C', -4: 'F', -5: 'Bb',
                 -6: 'Eb', -7: 'Ab'}
        table = MINOR if minor else MAJOR
        name = table.get(sharps, f'({sharps:+d} sharps)')
        if minor and sharps in table:
            name += 'm'
    return {'format': fmt, 'tracks': ntrk, 'division': division,
            'bpm': bpm, 'key': name, 'sharps': key[0] if key else None,
            'minor': bool(key[1]) if key else None}


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    for path in sys.argv[1:]:
        try:
            info = parse(path)
        except Exception as exc:                # noqa: BLE001
            print(f'  {path}: ERROR {exc}')
            continue
        bpm = f"{info['bpm']:.1f} BPM" if info['bpm'] else 'no tempo'
        key = info['key'] or 'no key signature'
        print(f"  {path.split('/')[-1]:<52} {key:<6} {bpm:>12}  "
              f"({info['tracks']} tracks, division {info['division']})")
    return 0


if __name__ == '__main__':
    sys.exit(main())
