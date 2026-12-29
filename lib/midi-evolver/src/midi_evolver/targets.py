"""Which CCs the evolver drives.

Default = auto-discovery from Synesthesia's own MIDI mappings: every continuous
CC that Synesthesia maps for the device name ``IAC Driver Bus 1`` (the loopback
that the mididings → JACK → CoreMIDI output lands on). "Bang" style mappings
(buttons/triggers) are left out because the evolver is about smooth motion.

If the mappings file is missing, a sensible fallback list (the iPad layout's
continuous controls mirrored to IAC) is used.
"""

from __future__ import annotations

import json
import os
import re
from typing import Iterable, List, Optional, Tuple

from . import DEFAULT_DEVICE_NAME, DEFAULT_SYNESTHESIA_MAPPINGS

# Fallback: the continuous (non-bang) CCs of the mirrored iPad layout.
FALLBACK_TARGETS: List[Tuple[int, int]] = (
    [(0, cc) for cc in (1, 2, 3, 4)]
    + [(0, cc) for cc in range(21, 33)]
    + [(1, 11), (1, 23)]
)


def discover_targets(
    mappings_path: Optional[str] = None,
    device: str = DEFAULT_DEVICE_NAME,
    include_bangs: bool = False,
) -> Tuple[List[Tuple[int, int]], str]:
    """Return ``(targets, source_note)`` from Synesthesia's midi_mappings.json."""
    path = os.path.expanduser(mappings_path or DEFAULT_SYNESTHESIA_MAPPINGS)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception as exc:  # missing / unreadable → fallback
        return list(FALLBACK_TARGETS), f"fallback (no mappings at {path}: {exc})"

    seen = set()
    targets: List[Tuple[int, int]] = []
    for m in data.get("MIDI_MAPPINGS", []):
        msg = m.get("MSG", {})
        if msg.get("deviceName") != device or msg.get("msgType") != "cc":
            continue
        kind = (m.get("ACTION", {}).get("guiTips") or {}).get("type", "")
        if not include_bangs and kind in ("bang", "dropdown"):
            continue
        idx = (msg.get("ccData") or {}).get("ccIndex")
        if idx is None:
            continue
        pair = (int(msg.get("channel", 0)), int(idx))
        if pair not in seen:
            seen.add(pair)
            targets.append(pair)
    if not targets:
        return list(FALLBACK_TARGETS), f"fallback (device '{device}' has no continuous CC mappings in {path})"
    targets.sort()
    return targets, f"synesthesia midi_mappings.json ({len(targets)} continuous CCs for '{device}')"


def parse_targets(spec: str) -> List[Tuple[int, int]]:
    """Parse an explicit target spec: ``"0:1-4,0:21-32,1:11"``.

    Each item is ``channel:cc`` or ``channel:cc1-cc2``; channel and CC are
    MIDI numbers (channel 0..15, CC 0..127).
    """
    out: List[Tuple[int, int]] = []
    for item in spec.replace(" ", "").split(","):
        if not item:
            continue
        m = re.fullmatch(r"(\d+):(\d+)(?:-(\d+))?", item)
        if not m:
            raise ValueError(f"bad target '{item}' (expected ch:cc or ch:cc1-cc2)")
        ch = int(m.group(1))
        lo = int(m.group(2))
        hi = int(m.group(3)) if m.group(3) is not None else lo
        if not (0 <= ch <= 15) or not (0 <= lo <= 127) or not (0 <= hi <= 127) or hi < lo:
            raise ValueError(f"target '{item}' out of range")
        out.extend((ch, cc) for cc in range(lo, hi + 1))
    if not out:
        raise ValueError("empty target spec")
    return sorted(set(out))


def resolve_targets(
    spec: str = "auto",
    include_bangs: bool = False,
    mappings_path: Optional[str] = None,
    device: str = DEFAULT_DEVICE_NAME,
) -> Tuple[List[Tuple[int, int]], str]:
    """Resolve ``--targets``: 'auto' or an explicit spec."""
    if spec and spec.strip().lower() not in ("auto", ""):
        return parse_targets(spec), f"explicit spec ({spec})"
    return discover_targets(mappings_path=mappings_path, device=device, include_bangs=include_bangs)
