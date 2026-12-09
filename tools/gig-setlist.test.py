#!/usr/bin/env python3
"""Tests for tools/gig-setlist.py — the MIDI reader and the form reader.

Pure stdlib, no network, no model, no iReal app. MEASURED 2026-12-07:
every assertion here passes.

WHY THESE TWO FUNCTIONS NEED TESTS
----------------------------------
Both are parsers of a FORMAT, and both had a bug that only a test
would have caught:

  - The MIDI reader read the header body from byte 10 instead of byte
    8, the meta-event LENGTH as a fixed 4-byte int instead of a
    variable-length quantity, the sysex length the same way, and the
    3-byte tempo payload as a 4-byte int. Four separate format
    misunderstandings, and the symptom was always the same: "no key
    signature, no tempo" — which looks like an absent feature rather
    than a broken parser.

  - The form reader trusted the section markers alone. Four of the
    seventeen tunes carry NO markers at all, so they read as "—" —
    which looks like missing data rather than a chart written without
    labels.

A parser that reports "nothing here" when the file is full of
information is the most expensive kind of bug, because nothing looks
broken.
"""

import os
import pathlib
import struct
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import importlib.util

_spec = importlib.util.spec_from_file_location(
    'gigsetlist', pathlib.Path(__file__).resolve().parent / 'gig-setlist.py')
gig = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gig)

PASSED = 0
FAILED = []


def check(cond, msg):
    global PASSED
    if cond:
        print(f'  ✓ {msg}')
        PASSED += 1
    else:
        print(f'  ✗ {msg}')
        FAILED.append(msg)


# ---------------------------------------------------------------------
# A MIDI BUILDER — so the tests do not depend on the corpus being there
# ---------------------------------------------------------------------
def build_midi(tracks, division=192):
    """A SMF 1 file from a list of raw track byte strings."""
    out = b'MThd' + struct.pack('>IHHH', 6, 1, len(tracks), division)
    for t in tracks:
        out += b'MTrk' + struct.pack('>I', len(t)) + t
    return out


def meta(type_byte, payload):
    """A meta event. The length is a VARIABLE-LENGTH QUANTITY."""
    n = len(payload)
    vl = bytes([n]) if n < 128 else bytes([0x80 | (n >> 7), n & 0x7F])
    return b'\x00\xFF' + bytes([type_byte]) + vl + payload


def tempo_event(bpm):
    us = int(round(60_000_000 / bpm))
    return meta(0x51, bytes([(us >> 16) & 0xFF, (us >> 8) & 0xFF, us & 0xFF]))


def keysig_event(sharps, minor=0):
    return meta(0x59, bytes([sharps & 0xFF, minor]))


def note_on(pitch, velocity=100):
    return b'\x00\x90' + bytes([pitch & 0x7F, velocity])


def write_midi(name, data):
    d = pathlib.Path(tempfile.mkdtemp())
    p = d / name
    p.write_bytes(data)
    return p


print('\n[midi-key-tempo] the MIDI reader')


def test_tempo():
    p = write_midi('t.mid', build_midi([tempo_event(120) + note_on(60)]))
    key, bpm = gig.midi_key_tempo(p)
    check(abs(bpm - 120) < 0.01, f'the tempo reads back ({bpm})')
    check(key is None, 'no key signature is reported when there is none')


def test_major_keys():
    # The circle of fifths: C G D A E B F# C# going up, and
    # F Bb Eb Ab Db Gb Cb going DOWN. A flat key is a NEGATIVE count,
    # and the mapping is NOT a modulo — wrapping a list with % 15
    # spells a Db signature as Gb.
    for sharps, want in [(0, 'C'), (1, 'G'), (2, 'D'), (3, 'A'), (4, 'E'),
                         (5, 'B'), (6, 'F#'), (7, 'C#'),
                         (-1, 'F'), (-2, 'Bb'), (-3, 'Eb'), (-4, 'Ab'),
                         (-5, 'Db'), (-6, 'Gb'), (-7, 'Cb')]:
        p = write_midi(f'k{sharps}.mid',
                       build_midi([keysig_event(sharps) + note_on(60)]))
        key, _ = gig.midi_key_tempo(p)
        check(key == want, f'the key signature {sharps:+d} reads as {want} '
                          f'(got {key})')


def test_minor_keys():
    for sharps, want in [(0, 'Am'), (-1, 'Dm'), (-2, 'Gm'), (-3, 'Cm'),
                         (-4, 'Fm'), (-5, 'Bbm'), (-6, 'Ebm'), (-7, 'Abm')]:
        p = write_midi(f'm{sharps}.mid',
                       build_midi([keysig_event(sharps, 1) + note_on(60)]))
        key, _ = gig.midi_key_tempo(p)
        check(key == want, f'the minor key {sharps:+d} reads as {want} '
                          f'(got {key})')


def test_multi_track():
    """The meta events can live in a LATER track than the first one."""
    p = write_midi('multi.mid', build_midi([
        note_on(60),                       # track 0: notes only
        tempo_event(140) + keysig_event(-3),   # track 1: the meta
    ]))
    key, bpm = gig.midi_key_tempo(p)
    check(abs(bpm - 140) < 0.01, 'the tempo is found in a later track')
    check(key == 'Eb', 'the key is found in a later track')


def test_long_meta_length():
    """A meta payload LONGER THAN 127 BYTES needs a two-byte varlen."""
    payload = b'x' * 300
    p = write_midi('long.mid', build_midi([
        meta(0x01, payload) + tempo_event(100) + note_on(60)]))
    key, bpm = gig.midi_key_tempo(p)
    check(abs(bpm - 100) < 0.01, 'the tempo survives a long meta payload')


def test_sysex():
    """A sysex event's length is a varlen too, and it must be skipped."""
    sysex = b'\x00\xF0\x03\x7E\x7F\xF7'      # 3 bytes of payload
    p = write_midi('sysex.mid', build_midi([
        sysex + tempo_event(90) + note_on(60)]))
    key, bpm = gig.midi_key_tempo(p)
    check(abs(bpm - 90) < 0.01, 'the tempo survives a sysex event')


def test_not_a_midi():
    p = write_midi('bad.mid', b'not a midi file at all')
    key, bpm = gig.midi_key_tempo(p)
    check(key is None and bpm is None, 'a non-MIDI file returns nothing, '
                                       'not an exception')


def test_real_corpus():
    """The corpus MIDI files themselves — the real input."""
    root = pathlib.Path.home() / 'Documents/jazz solos' / 'midis'
    sample = root / 'JohnColtrane_GiantSteps-1_FINAL.mid'
    if not sample.exists():
        print('  (the corpus is not on this machine — skipped)')
        return
    key, bpm = gig.midi_key_tempo(sample)
    check(key == 'Eb', f'Giant Steps reads as Eb (got {key})')
    check(bpm is not None and 285 < bpm < 295,
          f'Giant Steps reads near 290 BPM (got {bpm})')
    bt = root / 'JohnColtrane_BlueTrain_FINAL.mid'
    if bt.exists():
        k2, b2 = gig.midi_key_tempo(bt)
        check(k2 == 'Eb', f'Blue Train reads as Eb (got {k2})')


for fn in (test_tempo, test_major_keys, test_minor_keys, test_multi_track,
           test_long_meta_length, test_sysex, test_not_a_midi,
           test_real_corpus):
    fn()


print('\n[form_of] the form reader')

# The section markers, when the chart has them.
form, metre = gig.form_of('[*AT44C^7 F7 |D-7 G7 |C-7 ][*BA-7 D7 |G7 C7 |F7  ]')
check(form == 'AB', f'the section markers give AB (got {form})')
check(metre == '4/4', f'the metre reads 4/4 (got {metre})')

# Four of the seventeen tunes carry NO markers, so the form comes from
# the bar count. MEASURED on the real charts.
CASES = [
    ('[T44C^7 F7 |E-7 A7 |D-7 G7 |C6   |C^7 F7 |E-7 A7 |D-7 G7 |C6   '
     '|Eh7   |A7b9   |D-7   |G7   |C^7 C7/E |F^7 F#o7 |G7   |C6   Z',
     '16 bars', 'St. Thomas'),
    ('[T44B^7   E-7 A7 |D^7   Bb-7 Eb7 |Ab^7   G-7 C7 |F^7   C#-7 F#7 '
     '|B^7   E-7 A7 |D^7   C#-7 F#7 |B^7       |C#-7/B       |B^7       '
     '|C#-7/B   C#-7 F#7 Z',
     '10 bars', 'Central Park West'),
    ('[T44C7   | x  | x  | x  |F7   | x  |C7   | x  |G7   | x  |C7   '
     '| x  Z',
     '12-bar blues', 'C-Jam Blues'),
    ('[T44C^7 F7 |E-7 A7 |D-7 G7 |C6   |C^7 F7 |E-7 A7 |D-7 G7 |C6   '
     '|Eh7   |A7b9   |D-7   |G7   |C^7 C7/E |F^7 F#o7 |G7   |C6   Z',
     '16 bars', 'St. Thomas (again)'),
]
for prog, want, label in CASES:
    got, _ = gig.form_of(prog)
    check(got == want, f'{label} reads as {want} (got {got})')

# The 3/4 metre.
form, metre = gig.form_of('[*AT34E-7 |A-7 |D-7 |G-7 |C6 |E-7  ]')
check(metre == '3/4', f'a 3/4 chart reads as 3/4 (got {metre})')

# Nothing at all.
form, metre = gig.form_of(None)
check(form == '—', f'an absent progression reads as a dash (got {form})')


print('\n[the setlist itself]')
check(len(gig.SETLIST) == 17, f'the setlist has 17 tunes (got {len(gig.SETLIST)})')
sets = [s for s, *_ in gig.SETLIST]
check(sets.count('1') == 7, f'set one has 7 tunes (got {sets.count("1")})')
check(sets.count('2') == 9, f'set two has 9 tunes (got {sets.count("2")})')
check(sets.count('x') == 1, f'there is 1 encore (got {sets.count("x")})')
# No tune appears twice.
titles = [t for _, t, *_ in gig.SETLIST]
check(len(titles) == len(set(titles)), 'no tune is in the setlist twice')
# Every tune has a reason.
check(all(w for *_, w in gig.SETLIST), 'every tune says why it is there')
# Blue Train's override is complete, since iReal does not carry it.
bt = gig.OVERRIDES.get('Blue Train')
check(bt is not None, 'Blue Train has an override')
if bt:
    for field in ('composer', 'key', 'form', 'metre', 'style', 'why'):
        check(field in bt, f"Blue Train's override carries {field}")
    check(bt['composer'] == 'Coltrane John',
          'Blue Train is credited to Coltrane, not Ellington')


print(f'\n[gig-setlist.test] passed: {PASSED}, failed: {len(FAILED)}')
if FAILED:
    for f in FAILED:
        print(f'  FAILED: {f}')
sys.exit(1 if FAILED else 0)
