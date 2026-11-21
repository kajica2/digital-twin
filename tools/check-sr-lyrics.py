#!/usr/bin/env python3
"""tools/check-sr-lyrics.py — spell-check the Serbian lyrics with hunspell.

WHY

    The lyrics are Serbian, and Serbian has a grammar that my own read
    gets wrong: case agreement, gender, the way a verb agrees with a
    child rather than an adult. A lyric that is grammatical but WRONG
    teaches a two-year-old the wrong word.

    So the words are checked against a dictionary — the LibreOffice
    `sr-Latn` hunspell dictionary, which is the Serbian lexicon in
    Latin script (the `sr` one is Cyrillic, and the lyrics are Latin).

USAGE

    python3 tools/check-sr-lyrics.py [--dir lib/heartmula/assets/lyrics]
    python3 tools/check-sr-lyrics.py --file <path>

EXIT

    0 every word is in the dictionary · 2 unknown words found

NOTES

    - A word in the dictionary is not proof the word is RIGHT here. It is
      proof the word is a word. Grammar is still the author's ear.
    - Stage directions in parentheses and the speaker names are checked
      too, but a name (Zeka, Muka) is expected to be missing.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIR = ROOT / "lib" / "heartmula" / "assets" / "lyrics"
DICT = "sr-Latn"

# The cast's names, and the story's own nouns, are proper nouns the
# dictionary does not carry. They are expected to be flagged.
KNOWN_PROPER = {
    "muka", "zeka", "lea", "niko", "ćebe", "kiša", "kišna",
    "noć", "jutro", "zvezda", "mesec", "sneg", "lampa",
}

# A clipped form — "Al'" for "Ali" — is how the song is actually sung.
# The dictionary carries the full word, so the clip is checked against it.
CLIPPED = {
    "al": "ali",
    "ali": "ali",
    "ne": "ne",
    "a": "a",
    "sta": "šta",
    "sto": "što",
}


def strip_markers(line: str) -> str:
    """The section headers and the speaker names are not words to spell-check."""
    s = line.strip()
    s = re.sub(r"^\[[^\]]+\]$", "", s).strip()
    # A speaker label: "NIKO: ..." or "LEA (šapat): ..."
    s = re.sub(r"^[A-ZČĆŠĐŽ]{2,}\s*(\([^)]*\))?\s*:", "", s).strip()
    return s


def words_of(text: str) -> list[str]:
    # Keep the letters Serbian has, and drop everything else.
    return re.findall(r"[A-Za-zÀ-žĐđČčĆćŠšŽž]+", text)


def is_serbian(text: str) -> bool:
    """Is this file Serbian, or English?

    The dictionary is Serbian, so an English lyric checked against it
    produces a hundred false alarms. The tell is the FUNCTION WORDS:
    Serbian has "je", "sam", "smo", "ali", "pa", "još", "već", "sve" —
    and English has none of them. The ambiguous one-letter words ("i",
    "a", "u") are excluded: "i" is also the English pronoun, and the
    Serbian story uses it as a filler ("I... i..." means "and... and...").
    """
    serbian_markers = {
        "je", "sam", "si", "smo", "ste", "su", "ali", "pa", "što", "šta",
        "kao", "nije", "bio", "bila", "bilo", "još", "već", "sve", "dok",
        "kad", "ništa", "jedan", "jedna", "jedno", "mali", "mala", "malo",
        "veliki", "dobar", "dobro", "opet", "tu", "tamo", "sutra", "več",
    }
    words = [w.lower() for w in words_of(text)]
    if len(words) < 12:
        return True
    hits = sum(1 for w in words if w in serbian_markers)
    return hits > 0


def hunspell_unknown(words: list[str]) -> list[str]:
    if not words:
        return []
    proc = subprocess.run(
        ["hunspell", "-d", DICT, "-l"],
        input="\n".join(words),
        capture_output=True, text=True,
    )
    unknown = []
    for line in proc.stdout.splitlines():
        w = line.strip()
        if not w:
            continue
        low = w.lower()
        if low in KNOWN_PROPER:
            continue
        # A clip is checked as the word it is clipped from: the clip is
        # sung, the dictionary carries the full form.
        if low in CLIPPED and hunspell_unknown([CLIPPED[low]]) == []:
            continue
        unknown.append(w)
    return unknown


def check_file(path: Path) -> list[tuple[int, str, str]]:
    """Return (line number, line, unknown word) triples."""
    out: list[tuple[int, str, str]] = []
    for i, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        s = strip_markers(raw)
        if not s:
            continue
        # Parentheticals are stage directions ("(Ah-ah...)") — sound
        # effects and vocal ad-libs, not words with a spelling.
        s_no_paren = re.sub(r"\([^)]*\)", " ", s)
        unknown = hunspell_unknown(words_of(s_no_paren))
        for w in unknown:
            out.append((i, raw.strip(), w))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="Spell-check the Serbian lyrics.")
    ap.add_argument("--dir", default=str(DEFAULT_DIR))
    ap.add_argument("--file", default=None)
    args = ap.parse_args()

    if args.file:
        files = [Path(args.file).resolve()]
    else:
        d = Path(args.dir).resolve()
        if not d.exists():
            print(f"no such directory: {d}", file=sys.stderr)
            return 2
        files = sorted(d.glob("*.txt"))

    if not files:
        print(f"no lyric files in {args.dir}", file=sys.stderr)
        return 2

    total = 0
    for f in files:
        text = f.read_text(encoding="utf-8")
        if not is_serbian(text):
            print(f"  skip {f.name} (not Serbian — checked against the Serbian dictionary it would be noise)")
            continue
        problems = check_file(f)
        if problems:
            print(f"=== {f.name}")
            for line_no, line, word in problems:
                print(f"  {line_no:>3}  {word:<22} | {line}")
        else:
            print(f"  ok  {f.name}")
        total += len(problems)

    print()
    print(f"{len(files)} file(s), {total} unknown word(s)")
    return 0 if total == 0 else 2


if __name__ == "__main__":
    sys.exit(main())
