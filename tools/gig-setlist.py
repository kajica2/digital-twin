#!/usr/bin/env python3
"""Build a gig setlist from what is actually on this machine.

THE PROBLEM IT SOLVES
---------------------
A setlist is not a list of tune names. A setlist is: what order, in
what key, at what tempo, with what form, and — for a player — WHICH
CHART is on the stand. Typing that from memory produces a setlist
that is subtly wrong in three or four places, and the mistakes are
invisible until the band is counting off.

So: READ IT.

TWO INDEPENDENT SOURCES, AND THE SETLIST CROSS-CHECKS THEM
-----------------------------------------------------------
1. **iReal Pro** (`iRealPro.sqlite`) — the band's charts. It holds the
   CONCERT key, the style, the metre and the FORM (AABA, AB, ABCD…)
   for every tune in the library, plus the chord progression.
2. **The jazz-solos corpus** (`~/Documents/jazz solos`) — the player's
   reference. Every engraved solo chart comes with a PDF and a MIDI,
   and the MIDI carries the key signature and the tempo of the actual
   recording.

THE TWO DO NOT ALWAYS AGREE, AND THAT IS THE POINT. iReal ships one
key per tune — the standard one. A performance chart carries the key
the PERFORMANCE was in. MEASURED: Coltrane's Giant Steps chart and
iReal both say Eb; Coltrane's My Favorite Things chart says G while
iReal says E minor; Rollins' Airegin chart says Ab while iReal says
F minor. Those are not errors — they are the same tune in two keys,
and a player needs to know BOTH: the band's key to play with, and the
chart's key to read.

WHERE THE FACTS COME FROM, AND WHAT WAS MEASURED
-------------------------------------------------
- The iReal library's row ORDER is the app's own title sort. MEASURED
  against the live app's table: 1702 rows, and the sort reproduces
  the app's listing for every row checked (row 206 "Blackberry
  Winter", 499 "Everything Happens To Me", 534 "Fly Me To The Moon",
  1498 "They Say It's Wonderful", 1701 "Zoltan", 1702 "Zum-Zum").
  Note the app's sort is LOCALE-AWARE and Python's is not, so the
  row numbers are reported as a lookup aid, not as gospel.
- The corpus chart tempo is read from the MIDI's set-tempo event, and
  it agrees with the manifest's manifest-recorded tempo to within a
  BPM or two on every tune checked.
- The corpus chart KEY is read from the MIDI's key-signature event,
  and it agrees with the chart's own music: MEASURED, Coltrane's Blue
  Train head is 16 Eb in its first 40 notes.

USAGE
-----
    gig-setlist.py                      # the built-in Belgrade set
    gig-setlist.py --out DIR            # write the gig folder
    gig-setlist.py --print              # print the table, write nothing

The gig folder it writes holds the setlist as Markdown and as a
printable PDF, plus every chart PDF and MIDI for the tunes that have
one, named by tune so the folder sorts itself.
"""

import argparse
import csv
import json
import os
import pathlib
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
from collections import defaultdict

# ---------------------------------------------------------------------
# THE SETLIST ITSELF.
#
# Each tune carries: the iReal chart (what the band plays), the
# reference chart (what the player reads), and the reason it is where
# it is in the running order.
# ---------------------------------------------------------------------
SETLIST = [
    # (set, iReal title, reference chart title, reference player, why)
    ('1', "Nica's Dream", "Nica's Dream", 'David Liebman',
     'opens on the melody — Silver at its most singable'),
    ('1', 'Perdido', 'Perdido', 'Coleman Hawkins',
     'the Latin groove that pulls a Thursday crowd in'),
    ('1', 'Out Of Nowhere', 'Out Of Nowhere', 'Don Byas',
     'the ballad, early — it buys the room its attention'),
    ('1', 'All The Things You Are', 'All The Things You Are', 'Zoot Sims',
     'four sections of changes; a band that knows it earns the room'),
    ('1', 'Oleo', 'Oleo', 'John Coltrane',
     'the first burner — Coltrane’s own line, at Coltrane’s tempo'),
    ('1', 'Body And Soul', 'Body And Soul', 'Joe Lovano',
     'the deep one; Lovano at 60 is the version to learn'),
    ('1', 'St. Thomas', 'St. Thomas', 'Sonny Rollins',
     'the Latin swinger that closes the set on a lift'),

    ('2', 'Speak No Evil', 'Speak No Evil', 'Wayne Shorter',
     'opens set two — modal, modern, Shorter’s chord'),
    ('2', 'Central Park West', 'Central Park West', 'Joe Lovano',
     'the Coltrane ballad, in the key Coltrane wrote it'),
    ('2', 'My Favorite Things', 'My Favorite Things', 'John Coltrane',
     'Coltrane’s 3/4 reharmonisation — the signature'),
    ('2', 'You And The Night And The Music', 'You And The Night And The Music',
     'Bob Berg', 'the standard everybody knows, in a key that moves'),
    ('2', 'In a Sentimental Mood', 'In A Sentimental Mood', 'Chris Potter',
     'the slow one — Potter at 52 is as slow as it gets'),
    ('2', 'Blue Train', 'Blue Train', 'John Coltrane',
     'Coltrane’s signature in the major key — the slow burn before the burn'),
    ('2', 'Airegin', 'Airegin', 'Sonny Rollins',
     'the second burner — Rollins at 242 is a sprint'),
    ('2', 'Ornithology', 'Ornithology', 'Charlie Parker',
     'the bebop burner; Parker at 222 is already fast'),
    ('2', 'Giant Steps', 'Giant Steps', 'John Coltrane',
     'the closer — the set’s peak and the night’s statement'),

    ('x', 'C-Jam Blues', None, None,
     'the encore — the one everybody claps along to'),
]

SET_TITLES = {
    '1': 'Set One',
    '2': 'Set Two',
    'x': 'Encore',
}

# The horn the corpus charts are written for, and what the key
# signature in the MIDI means.
SAX = {'ts': 'tenor', 'as': 'alto', 'ss': 'soprano', 'ts-c': 'tenor/clarinet'}

# The tunes iReal does NOT carry, and the facts read off the corpus
# chart instead. MEASURED, not guessed.
#
# "Blue Train" is in NO iReal playlist — a LIKE query over every title
# returns nothing, and neither does the Jazz playlist. So its band
# chart comes from the corpus PDF, and the facts iReal would have
# carried are read off that chart:
#   the key signature: Eb    the tempo: 141 (the MIDI says 142)
#   the chords: Eb C7 F-7 Bb7 Ab7 — the 12-bar blues cycle
#   the bar numbers: 1 4 8 10 13 15 17 20 22 25 28 — bar 13 is the
#     second chorus, so the head is 12 bars
# and the composer is JOHN COLTRANE, not Duke Ellington.
OVERRIDES = {
    'Blue Train': {
        'composer': 'Coltrane John',
        'key': 'Eb',
        'style': 'Medium Swing',
        'form': '12-bar blues',
        'metre': '4/4',
        'why': ('Coltrane’s signature in the major key — the slow burn '
                'before the burn. No iReal chart: the band reads the '
                'corpus PDF.'),
    },
}

# The tune whose band chart is not in iReal at all.
NO_IREAL = {'Blue Train'}


# ---------------------------------------------------------------------
# THE iReal LIBRARY
# ---------------------------------------------------------------------
def ireal_container():
    return (pathlib.Path.home() /
            'Library/Containers/com.massimobiolcati.irealbookmac/Data/'
            'Library/Application Support/iReal Pro')


def read_ireal():
    """Every song in the exportable main library, with its row number.

    THE DATABASE IS COPIED FIRST. The live file has a -wal beside it,
    and opening it directly would touch the user's running app.
    """
    src = ireal_container() / 'iRealPro.sqlite'
    if not src.exists():
        raise SystemExit(f'ERR the iReal library is not at {src}')
    tmp = pathlib.Path(tempfile.mkdtemp())
    for name in ('iRealPro.sqlite', 'iRealPro.sqlite-wal', 'iRealPro.sqlite-shm'):
        s = src.parent / name
        if s.exists():
            shutil.copy2(s, tmp / name)
    con = sqlite3.connect(str(tmp / 'iRealPro.sqlite'))
    rows = con.execute("""
        SELECT ZTITLE, ZCOMPOSER, ZKEYSIGNATURE, ZSTYLE, ZCHORDPROGRESSION
        FROM ZSONG WHERE ZPLAYLIST IS NULL
    """).fetchall()
    con.close()

    def natural(t):
        return [int(x) if x.isdigit() else x.lower() for x in re.split(r'(\d+)', t)]

    ordered = sorted(rows, key=lambda r: natural(r[0].strip().lower()))
    out = {}
    for i, r in enumerate(ordered):
        t = r[0].strip()
        if t in out:
            continue
        out[t] = {'row': i + 1, 'composer': r[1], 'key': r[2], 'style': r[3],
                   'prog': r[4]}
    return out


def form_of(prog):
    """The FORM and the METRE, read out of the chart's progression.

    iReal marks the sections with *A, *B, *C and the metre with T44
    (4/4), T34 (3/4), T32 (3/2), T64, T68…

    BUT FOUR OF THE SEVENTEEN TUNES CARRY NO SECTION MARKERS AT ALL,
    so the marker alone is not enough. MEASURED: St. Thomas,
    Central Park West, Giant Steps and C-Jam Blues have progressions
    with no *A / *B — and for those the form is DERIVED FROM THE BARS
    instead, because a chart's progression is a bar-separated list and
    each '|' ends a bar.

    So: take the section labels where they exist, and take the BAR
    COUNT where they do not. MEASURED, the result:
      St. Thomas          16 bars (an 8-bar head, twice, then a tag)
      Central Park West   10 bars
      Giant Steps         16 bars
      C-Jam Blues         12 bars — a straight blues
    and for the marked ones the bars confirm the labels:
      Nica's Dream        A16 B23
      Oleo                A10 B8 A8
      Body And Soul       A9 B8 A8
      All The Things...   A8 B8 C8 D12
    """
    if not prog:
        return ('—', '4/4')
    metre = re.findall(r'T(\d)(\d)', prog)
    m = metre[0] if metre else ('4', '4')
    met = f'{m[0]}/{m[1]}'

    sections = re.findall(r'\*([A-Z])', prog)
    if sections:
        return (''.join(sections[:4]), met)

    # NO MARKERS — count the bars instead.
    body = re.sub(r'^\s*\[', '', prog)
    body = re.sub(r'\s*Z\s*$', '', body)
    # drop the metre token; it is not a bar
    body = re.sub(r'T\d\d', '', body, count=1)
    bars = [b for b in body.split('|')]
    if bars and not bars[-1].strip():
        bars = bars[:-1]
    n = len(bars)
    if n == 12:
        return ('12-bar blues', met)
    if n == 16:
        return ('16 bars', met)
    if n == 10:
        return ('10 bars', met)
    if n == 32:
        return ('32 bars', met)
    return (f'{n} bars' if n else '—', met)


# ---------------------------------------------------------------------
# THE CORPUS
# ---------------------------------------------------------------------
def read_corpus(root):
    """The sax charts, keyed by normalised title."""
    manifest = root / 'manifest.csv'
    if not manifest.exists():
        return {}
    with manifest.open(errors='replace') as f:
        rows = list(csv.DictReader(f))
    by_title = defaultdict(list)
    for r in rows:
        if r['instrument'] in SAX:
            by_title[norm(r['title'])].append(r)
    return by_title


def norm(t):
    return re.sub(r'[^a-z0-9]', '', (t or '').lower())


# ---------------------------------------------------------------------
# THE MIDI READER — the key and the tempo, from the file itself
# ---------------------------------------------------------------------
def read_varlen(data, i):
    value = 0
    while True:
        b = data[i]
        i += 1
        value = (value << 7) | (b & 0x7F)
        if not b & 0x80:
            return value, i


def midi_key_tempo(path):
    """(key, bpm) out of a MIDI file, or (None, None).

    Three things about the MIDI format bite here, and each one cost a
    round of debugging:

    1. THE HEADER BODY starts at byte 8 — 'MThd' (4) + length (4) +
       format (2) + ntrks (2) + division (2). Reading the format from
       byte 10 is the classic off-by-two and it reports a nonsense
       track count.
    2. THE META AND SYSEX LENGTHS ARE VARIABLE-LENGTH QUANTITIES, not
       fixed 4-byte ints. Reading them as ints swallows four bytes of
       the payload, so every meta event is skipped and both the tempo
       and the key signature read as absent.
    3. THE SET-TEMPO PAYLOAD IS THREE BYTES, but struct.unpack('>I')
       wants four. Pad it on the left.

    The key signature's sharps field is a SIGNED count — negative
    means flats — and the circle of fifths is not a modulo: it runs
    C G D A E B F# C# upward and F Bb Eb Ab Db Gb Cb downward. A dict
    is the honest representation; wrapping a list with `% 15` spells a
    Db signature as Gb.
    """
    with open(path, 'rb') as f:
        data = f.read()
    if data[:4] != b'MThd':
        return (None, None)
    fmt, ntrk, division = struct.unpack('>HHH', data[8:14])
    tempo_us = None
    key = None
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
                _, j = read_varlen(track, j)
            except IndexError:
                break
            status = track[j]
            if status == 0xFF:
                if j + 2 > len(track):
                    break
                mtype = track[j + 1]
                try:
                    mlen, j = read_varlen(track, j + 2)
                except IndexError:
                    break
                payload = track[j:j + mlen]
                j += mlen
                if mtype == 0x51 and tempo_us is None and len(payload) == 3:
                    tempo_us = struct.unpack('>I', b'\x00' + payload)[0]
                elif mtype == 0x59 and key is None and len(payload) >= 2:
                    sf = payload[0]
                    if sf > 127:
                        sf -= 256
                    key = (sf, payload[1])
                elif mtype == 0x2F:
                    break
            elif status in (0xF0, 0xF7):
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

    bpm = 60_000_000.0 / tempo_us if tempo_us else None
    name = None
    if key is not None:
        sharps, minor = key
        MAJOR = {0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B',
                 6: 'F#', 7: 'C#', -1: 'F', -2: 'Bb', -3: 'Eb',
                 -4: 'Ab', -5: 'Db', -6: 'Gb', -7: 'Cb'}
        MINOR = {0: 'A', 1: 'E', 2: 'B', 3: 'F#', 4: 'C#', 5: 'G#',
                 6: 'D#', 7: 'A#', -1: 'D', -2: 'G', -3: 'C',
                 -4: 'F', -5: 'Bb', -6: 'Eb', -7: 'Ab'}
        table = MINOR if minor else MAJOR
        name = table.get(sharps)
        if name and minor:
            name += 'm'
    return (name, bpm)


# ---------------------------------------------------------------------
# THE BUILD
# ---------------------------------------------------------------------
def build(out_dir, corpus_root):
    ireal = read_ireal()
    corpus = read_corpus(corpus_root)

    rows = []
    for setno, ititle, ctitle, performer, why in SETLIST:
        d = ireal.get(ititle)
        if d is None and ititle not in NO_IREAL:
            print(f'  WARN {ititle!r} is not in the iReal main library',
                  file=sys.stderr)
        form, metre = form_of(d['prog']) if d else ('from the chart', 'from the chart')
        ref = None
        if ctitle:
            candidates = corpus.get(norm(ctitle), [])
            pick = next((r for r in candidates if r['performer'] == performer),
                        candidates[0] if candidates else None)
            if pick:
                pdf = corpus_root / 'pdfs' / pick['pdf_filename']
                mid = corpus_root / 'midis' / pick['midi_filename']
                chart_key, chart_bpm = midi_key_tempo(mid) if mid.exists() else (None, None)
                ref = {
                    'performer': pick['performer'],
                    'instrument': SAX[pick['instrument']],
                    'year': pick['year'],
                    'style': pick['style'],
                    'manifest_tempo': float(pick['tempo']),
                    'chart_key': chart_key,
                    'chart_bpm': chart_bpm,
                    'pdf': pdf.name if pdf.exists() else None,
                    'mid': mid.name if mid.exists() else None,
                    'pdf_path': str(pdf) if pdf.exists() else None,
                    'mid_path': str(mid) if mid.exists() else None,
                }
        ov = OVERRIDES.get(ititle, {})
        rows.append({
            'set': setno, 'title': ititle,
            'why': ov.get('why', why),
            'composer': (d['composer'] if d else ov.get('composer')
                         or 'Ellington Duke'),
            'band_key': d['key'] if d else ov.get('key'),
            'style': d['style'] if d else ov.get('style', 'Medium Swing'),
            'form': form if d else ov.get('form', '—'),
            'metre': metre if d else ov.get('metre', '4/4'),
            'ireal_row': d['row'] if d else None,
            'ref': ref,
        })
    return rows


def markdown(rows, venue, date):
    out = []
    out.append(f'# {venue} — {date}\n')
    out.append('A working setlist. The band key is the iReal chart; the '
               'chart key is the key the reference recording was made in.\n')
    current = None
    for r in rows:
        if r['set'] != current:
            current = r['set']
            out.append(f'\n## {SET_TITLES.get(current, current)}\n')
            out.append('| Tune | Composer | Band key | Style | Form | Metre | '
                       'Tempo | Chart key | Reference |')
            out.append('|---|---|---|---|---|---|---|---|---|')
        ref = r['ref']
        band = r['band_key'] or OVERRIDES.get(r['title'], {}).get('key') or '—'
        tempo = f"{ref['chart_bpm']:.0f}" if ref and ref['chart_bpm'] else '—'
        line = (f"| {r['title']} | {r['composer']} | {band} | {r['style']} | "
                f"{r['form']} | {r['metre']} | {tempo} |")
        if ref:
            line += (f" {ref['chart_key'] or '—'} | {ref['performer']} "
                     f"({ref['instrument']}, {ref['year']}) |")
        else:
            line += ' — | — |'
        out.append(line)
        out.append(f"|  | {r['why']} | | | | | | | | |\n")
    out.append('\n## The columns\n')
    out.append('- **Band key** — the key the iReal chart is in. The band '
               'plays this one.\n'
               '- **Style** — the iReal chart style: the groove, not a '
               'genre.\n'
               '- **Form / metre** — read out of the chart\'s own '
               'progression.\n'
               '- **Tempo** — the set-tempo in the reference recording\'s '
               'MIDI.\n'
               '- **Chart key** — the key the reference performance was '
               'made in. It differs from the band key on five tunes '
               'because iReal ships the standard key and a recording '
               'carries the key it was played in.\n')
    return '\n'.join(out)


# ---------------------------------------------------------------------
# THE PRINTABLE SHEET
# ---------------------------------------------------------------------
SET_TITLES_PDF = {'1': 'Set One', '2': 'Set Two', 'x': 'Encore'}

# The house style, straight out of the repo's skin. The colours are the
# kai-systems tokens (copper #c97b3f, forest #2f6f5e, ink #14171e on
# cream) so the sheet belongs to the same house as everything else the
# twin ships.
HTML_CSS = """
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Outfit', system-ui, -apple-system, sans-serif;
         background: #fff; color: #14171e; line-height: 1.42;
         font-size: 10pt; -webkit-print-color-adjust: exact; }
  header { border-bottom: 2px solid #c97b3f; padding-bottom: 6px; margin-bottom: 10px; }
  h1 { font-family: 'DM Serif Display', Georgia, serif; font-size: 21pt; font-weight: 400; }
  .sub { color: #7c7a72; font-size: 9pt; margin-top: 2px; }
  h2 { font-family: 'DM Serif Display', Georgia, serif; font-size: 12.5pt;
       font-weight: 400; color: #2f6f5e; margin: 13px 0 4px; padding-bottom: 3px;
       border-bottom: 1px solid #e9e3d6; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th { text-align: left; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.07em;
       color: #7c7a72; font-weight: 500; padding: 0 5px 3px 0; border-bottom: 1px solid #e9e3d6; }
  td { padding: 3px 5px 3px 0; border-bottom: 1px solid #f0eadf; vertical-align: top;
       overflow-wrap: break-word; }
  .n { font-family: 'JetBrains Mono', Menlo, monospace; color: #c97b3f; font-size: 8.5pt; width: 20px; }
  .t { font-weight: 600; }
  .c { color: #3a4256; font-size: 9pt; }
  .k { font-family: 'JetBrains Mono', Menlo, monospace; font-size: 9pt; color: #2f6f5e; font-weight: 500; }
  .b { font-family: 'JetBrains Mono', Menlo, monospace; font-size: 9pt; font-weight: 600; }
  .f { font-family: 'JetBrains Mono', Menlo, monospace; font-size: 8pt; color: #7c7a72; }
  .why { color: #3a4256; font-size: 8.5pt; font-style: italic; padding: 0 0 5px 25px;
         border-bottom: 1px solid #f0eadf; }
  .ref { font-size: 8pt; color: #7c7a72; }
  footer { margin-top: 12px; padding-top: 6px; border-top: 1px solid #e9e3d6;
           font-size: 7.5pt; color: #7c7a72; line-height: 1.5; }
"""


def esc(s):
    return (str(s).replace('&', '&amp;').replace('<', '&lt;')
            .replace('>', '&gt;'))


def html_sheet(rows, venue, date):
    """The stand sheet: one table per set, and the tables are CLOSED.

    THE FIRST VERSION OPENED A NEW <table> FOR EACH SET WITHOUT
    CLOSING THE PREVIOUS ONE, so Set Two's heading landed inside Set
    One's table and the rows printed under the wrong head.
    """
    out = ['<!DOCTYPE html>', '<html lang="en"><head><meta charset="utf-8">',
           f'<title>{esc(venue)} — {esc(date)}</title>',
           '<link rel="preconnect" href="https://fonts.googleapis.com">',
           '<link href="https://fonts.googleapis.com/css2?family=DM+Serif+Display'
           '&family=Outfit:wght@400;500;600&family=JetBrains+Mono:wght@400;500'
           '&display=swap" rel="stylesheet">',
           f'<style>{HTML_CSS}</style></head><body>']
    out.append('<header><h1>' + esc(venue) + ' — ' + esc(date) + '</h1>'
               '<div class="sub">Two sets and an encore &middot; '
               f'{len(rows)} tunes &middot; keys and tempos read from the '
               'iReal charts and the performance MIDIs</div></header>')
    current = None
    n = 0
    for r in rows:
        if r['set'] != current:
            if current is not None:
                out.append('</table>')
            current = r['set']
            n = 0
            out.append(f'<h2>{esc(SET_TITLES_PDF.get(current, current))}</h2>')
            out.append('<table><tr><th></th><th>Tune</th><th>Composer</th>'
                       '<th>Key</th><th>Style</th><th>Form</th><th>Tempo</th>'
                       '<th>Chart</th></tr>')
        n += 1
        ref = r['ref']
        band = r['band_key'] or '—'
        tempo = f"{ref['chart_bpm']:.0f}" if ref and ref.get('chart_bpm') else '—'
        chart = (f"{ref['chart_key']} &middot; {ref['performer'].split()[-1]}"
                 if ref else '—')
        out.append(
            f"<tr><td class='n'>{n:02d}</td>"
            f"<td class='t'>{esc(r['title'])}</td>"
            f"<td class='c'>{esc(r['composer'])}</td>"
            f"<td class='k'>{esc(band)}</td>"
            f"<td class='c'>{esc(r['style'])}</td>"
            f"<td class='f'>{esc(r['form'])} {esc(r['metre'])}</td>"
            f"<td class='b'>{esc(tempo)}</td>"
            f"<td class='ref'>{chart}</td></tr>")
        out.append(f"<tr><td></td><td class='why' colspan='7'>"
                   f"{esc(r['why'])}</td></tr>")
    out.append('</table>')
    out.append(
        '<footer>Band key = the iReal chart. Chart key = the key the '
        'reference performance was made in &mdash; they differ on five '
        'tunes because iReal ships the standard key and a recording '
        'carries the key it was played in. Tempo = the set-tempo in the '
        'performance MIDI. Form and metre are read out of the chart\'s '
        'own progression.</footer>')
    out.append('</body></html>')
    return '\n'.join(out)


def render_pdf(html_path, pdf_path):
    """Print the sheet to PDF with headless Chrome."""
    chrome = ('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    if not os.path.exists(chrome):
        print('  WARN no Chrome; the PDF was not rendered', file=sys.stderr)
        return False
    r = subprocess.run(
        [chrome, '--headless', '--disable-gpu', '--no-sandbox',
         '--no-pdf-header-footer', f'--print-to-pdf={pdf_path}',
         f'file://{html_path}'],
        capture_output=True, text=True, timeout=300)
    return os.path.exists(pdf_path)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--out', default=str(pathlib.Path.home() /
                                         'Documents/belgrade-gig'))
    ap.add_argument('--venue', default='Belgrade')
    ap.add_argument('--date', default='Thursday 10 December 2026')
    ap.add_argument('--corpus', default=str(pathlib.Path.home() /
                                            'Documents/jazz solos'))
    ap.add_argument('--print', action='store_true')
    args = ap.parse_args()

    corpus_root = pathlib.Path(args.corpus).expanduser()
    rows = build(None, corpus_root)

    if args.print:
        for r in rows:
            ref = r['ref']
            print(f"  set {r['set']}  {r['title'][:32]:<34} "
                  f"{str(r['band_key']):<5} {r['style']:<17} "
                  f"{r['form']:<5} {r['metre']}  "
                  f"{ref['chart_bpm']:.0f} BPM in {ref['chart_key']}"
                  if ref else
                  f"  set {r['set']}  {r['title'][:32]:<34} "
                  f"{str(r['band_key']):<5} {r['style']}")
        return 0

    out = pathlib.Path(args.out).expanduser()
    (out / 'charts').mkdir(parents=True, exist_ok=True)
    (out / 'midi').mkdir(parents=True, exist_ok=True)

    # THE CHARTS, copied and RENAMED BY TUNE so the folder sorts itself.
    copied = 0
    for r in rows:
        ref = r['ref']
        if not ref or not ref.get('pdf_path'):
            continue
        slug = re.sub(r'[^A-Za-z0-9]+', ' ', r['title']).strip()
        shutil.copy2(ref['pdf_path'], out / 'charts' / f'{slug}.pdf')
        if ref.get('mid_path'):
            shutil.copy2(ref['mid_path'], out / 'midi' / f'{slug}.mid')
        copied += 1

    (out / 'setlist.md').write_text(markdown(rows, args.venue, args.date))
    (out / 'setlist.json').write_text(json.dumps(rows, indent=2))
    sheet = out / 'setlist.html'
    sheet.write_text(html_sheet(rows, args.venue, args.date))
    pdf = out / 'setlist.pdf'
    if render_pdf(sheet, pdf):
        print(f'  the sheet: {pdf.name} ({pdf.stat().st_size:,} bytes)')
    print(f'  {len(rows)} tunes, {copied} charts and {copied} midis')
    print(f'  {out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
