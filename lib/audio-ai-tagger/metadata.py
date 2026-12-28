#!/usr/bin/env python3
"""
Audio AI Tagger

- Recursively scans an audio library.
- Uses an AudioSet-trained AST model to detect sound events in short windows.
- Aggregates detections across the entire file so brief events can still become tags.
- Writes searchable `AI_TAGS:` metadata to WAV, AIFF, MP3, FLAC, M4A/MP4, OGG/OPUS and AAC without re-encoding audio.
- Preserves the original description and manages only the `AI_TAGS:` suffix.
- Keeps a local JSON cache so unchanged files are not analyzed again.

The AI runs locally after the model is downloaded once.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import queue
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from analysis_store import app_data_dir

APP_NAME = "Audio AI Tagger"
LEGACY_APP_NAMES = {"Soundly AI Tagger"}
MODEL_ID = "MIT/ast-finetuned-audioset-10-10-0.4593"
TARGET_SR = 16000
AI_MARKER = "AI_TAGS:"
CACHE_FILENAME = ".audio_ai_tagger_cache.json"
SUPPORTED_EXTENSIONS = {".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".mp4", ".aac", ".ogg", ".opus"}

# Friendly umbrella tags. The exact AudioSet labels are also retained, so searches
# such as "Bird vocalization" or "Water" continue to work.
CANONICAL_RULES: List[Tuple[re.Pattern, Sequence[str]]] = [
    (re.compile(r"bird|chirp|tweet|squawk|crow|caw|owl|pigeon|dove|gull|duck|goose|chicken|rooster", re.I), ("bird", "birdsong")),
    (re.compile(r"water|stream|river|ocean|sea|waves?|splash|drip|pour|rain|waterfall", re.I), ("water",)),
    (re.compile(r"rain|thunder|storm", re.I), ("rain", "weather")),
    (re.compile(r"wind|rustl", re.I), ("wind",)),
    (re.compile(r"insect|cricket|mosquito|fly|bee|wasp", re.I), ("insect",)),
    (re.compile(r"speech|conversation|narration|whisper|shout|yell|scream|child|baby|laughter|crying", re.I), ("human",)),
    (re.compile(r"footstep|walk|run", re.I), ("footsteps",)),
    (re.compile(r"car|vehicle|truck|bus|motorcycle|engine|traffic|train|rail|aircraft|airplane|helicopter|boat|ship", re.I), ("vehicle",)),
    (re.compile(r"dog|bark|cat|meow|animal|livestock|horse|cow|sheep|goat|pig", re.I), ("animal",)),
    (re.compile(r"door|knock|slam|drawer|cupboard", re.I), ("door",)),
    (re.compile(r"music|musical instrument|guitar|piano|drum|percussion|violin|saxophone|flute|singing", re.I), ("music",)),
    (re.compile(r"fire|crackle", re.I), ("fire",)),
]


def clean_label(label: str) -> str:
    label = re.sub(r"\s+", " ", label.strip())
    # Normalize legacy semicolons to commas; final serialization uses comma + space.
    return label.replace(";", ",")


def canonical_tags(labels: Iterable[str]) -> List[str]:
    out: List[str] = []
    seen = set()
    for label in labels:
        for pattern, tags in CANONICAL_RULES:
            if pattern.search(label):
                for tag in tags:
                    if tag.lower() not in seen:
                        seen.add(tag.lower())
                        out.append(tag)
    return out


def tags_to_description(existing: str, tags: Sequence[str]) -> str:
    """Replace our previous AI_TAGS block while preserving user metadata."""
    existing = existing.replace("\x00", "").strip()
    # Remove a previous managed AI_TAGS section if present.
    existing = re.sub(r"(?:\s*\|\s*)?AI_TAGS:\s*.*$", "", existing, flags=re.I).strip()
    ai = f"{AI_MARKER} " + ", ".join(tags)
    if existing:
        return f"{existing} | {ai}"
    return ai


def parse_riff_chunks(data: bytes) -> Tuple[bytes, List[Tuple[bytes, bytes]]]:
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("Not a standard RIFF/WAVE file")
    form = data[8:12]
    chunks: List[Tuple[bytes, bytes]] = []
    pos = 12
    while pos + 8 <= len(data):
        chunk_id = data[pos:pos+4]
        size = struct.unpack_from("<I", data, pos + 4)[0]
        start = pos + 8
        end = start + size
        if end > len(data):
            raise ValueError("Corrupt RIFF chunk size")
        payload = data[start:end]
        chunks.append((chunk_id, payload))
        pos = end + (size & 1)
    return form, chunks


def decode_bext_description(payload: bytes) -> str:
    if len(payload) < 256:
        return ""
    raw = payload[:256].split(b"\x00", 1)[0]
    return raw.decode("utf-8", errors="replace").strip()


def build_bext_payload(description: str, old_payload: Optional[bytes] = None) -> bytes:
    desc = description.encode("utf-8", errors="replace")
    # BEXT Description is fixed 256 bytes. Keep complete UTF-8 sequences only.
    if len(desc) > 255:
        desc = desc[:255]
        while True:
            try:
                desc.decode("utf-8")
                break
            except UnicodeDecodeError:
                desc = desc[:-1]
    desc_field = desc + b"\x00" * (256 - len(desc))

    if old_payload is not None and len(old_payload) >= 602:
        return desc_field + old_payload[256:]

    # Minimal BEXT v0 payload (602 bytes), sufficient for Description indexing.
    # 256 Description, 32 Originator, 32 OriginatorReference, 10 OriginationDate,
    # 8 OriginationTime, 8 TimeReference, 2 Version, 64 UMID, 190 Reserved.
    return (
        desc_field
        + b"\x00" * 32
        + b"\x00" * 32
        + b"\x00" * 10
        + b"\x00" * 8
        + b"\x00" * 8
        + struct.pack("<H", 0)
        + b"\x00" * 64
        + b"\x00" * 190
    )


def write_riff_chunks(path: Path, form: bytes, chunks: Sequence[Tuple[bytes, bytes]]) -> None:
    body = bytearray(form)
    for chunk_id, payload in chunks:
        body.extend(chunk_id)
        body.extend(struct.pack("<I", len(payload)))
        body.extend(payload)
        if len(payload) & 1:
            body.extend(b"\x00")
    out = b"RIFF" + struct.pack("<I", len(body)) + bytes(body)

    tmp = path.with_name(path.name + ".aitag.tmp")
    with open(tmp, "wb") as f:
        f.write(out)
        f.flush()
        os.fsync(f.fileno())
    # Preserve permissions/timestamps as much as practical, then atomically replace.
    st = path.stat()
    os.chmod(tmp, st.st_mode)
    os.replace(tmp, path)
    try:
        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
    except OSError:
        pass


def read_bext_description(path: Path) -> str:
    data = path.read_bytes()
    _, chunks = parse_riff_chunks(data)
    for cid, payload in chunks:
        if cid == b"bext":
            return decode_bext_description(payload)
    return ""


def write_bext_description(path: Path, description: str) -> None:
    data = path.read_bytes()
    form, chunks = parse_riff_chunks(data)

    new_chunks: List[Tuple[bytes, bytes]] = []
    replaced = False
    for cid, payload in chunks:
        if cid == b"bext" and not replaced:
            new_chunks.append((cid, build_bext_payload(description, payload)))
            replaced = True
        else:
            new_chunks.append((cid, payload))

    if not replaced:
        # Put metadata near the front, but keep fmt as the first audio-format chunk.
        insert_at = 1 if new_chunks and new_chunks[0][0] == b"fmt " else 0
        new_chunks.insert(insert_at, (b"bext", build_bext_payload(description)))

    _backup_before_metadata_write(path)
    write_riff_chunks(path, form, new_chunks)




def _backup_before_metadata_write(path: Path) -> Path:
    """Create one automatic backup in the app data directory, never beside the audio file."""
    import hashlib
    resolved = str(path.expanduser().resolve())
    path_id = hashlib.sha256(resolved.encode("utf-8")).hexdigest()[:20]
    backup_dir = app_data_dir() / "backups" / path_id
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup_path = backup_dir / path.name
    if not backup_path.exists():
        shutil.copy2(path, backup_path)
        meta = backup_dir / "source_path.txt"
        meta.write_text(resolved, "utf-8")
    return backup_path


def _managed_text(existing_values: Sequence[str], tags: Sequence[str]) -> List[str]:
    """Preserve user values and replace only values managed by this app."""
    kept = []
    for value in existing_values:
        text = str(value).replace("\x00", "").strip()
        if text and not re.match(r"^AI_TAGS:\s*", text, flags=re.I):
            kept.append(text)
    kept.append(f"{AI_MARKER} " + ", ".join(tags))
    return kept


def write_nonwav_metadata(path: Path, tags: Sequence[str]) -> str:
    """
    Write AI_TAGS to a format-appropriate embedded metadata field without
    re-encoding the audio stream. Returns a short description of the field used.

    We deliberately keep the AI data in a dedicated comment/description value
    where possible, so existing title/artist/album metadata is untouched.
    """
    ext = path.suffix.lower()
    _backup_before_metadata_write(path)

    if ext in {".mp3", ".aac"}:
        from mutagen.id3 import ID3, ID3NoHeaderError, COMM, TXXX
        try:
            id3 = ID3(path)
        except ID3NoHeaderError:
            id3 = ID3()
        # Remove only frames created by this app.
        for key in list(id3.keys()):
            frame = id3.get(key)
            if isinstance(frame, COMM) and getattr(frame, "desc", "") in ({APP_NAME} | LEGACY_APP_NAMES):
                del id3[key]
            elif isinstance(frame, TXXX) and getattr(frame, "desc", "") == "AI_TAGS":
                del id3[key]
        value = ", ".join(tags)
        id3.add(COMM(encoding=3, lang="eng", desc=APP_NAME, text=[f"{AI_MARKER} {value}"]))
        id3.add(TXXX(encoding=3, desc="AI_TAGS", text=[value]))
        id3.save(path, v2_version=3)
        return "ID3 COMM + TXXX"

    if ext in {".aif", ".aiff"}:
        from mutagen.aiff import AIFF
        from mutagen.id3 import COMM, TXXX
        audio = AIFF(path)
        if audio.tags is None:
            audio.add_tags()
        for key in list(audio.tags.keys()):
            frame = audio.tags.get(key)
            if isinstance(frame, COMM) and getattr(frame, "desc", "") in ({APP_NAME} | LEGACY_APP_NAMES):
                del audio.tags[key]
            elif isinstance(frame, TXXX) and getattr(frame, "desc", "") == "AI_TAGS":
                del audio.tags[key]
        value = ", ".join(tags)
        audio.tags.add(COMM(encoding=3, lang="eng", desc=APP_NAME, text=[f"{AI_MARKER} {value}"]))
        audio.tags.add(TXXX(encoding=3, desc="AI_TAGS", text=[value]))
        audio.save()
        return "AIFF ID3 COMM + TXXX"

    if ext == ".flac":
        from mutagen.flac import FLAC
        audio = FLAC(path)
        value = f"{AI_MARKER} " + ", ".join(tags)
        audio["COMMENT"] = _managed_text(audio.get("COMMENT", []), tags)
        # DESCRIPTION is commonly indexed by sound-library software. Preserve
        # non-AI values here as well and add a managed searchable value.
        audio["DESCRIPTION"] = _managed_text(audio.get("DESCRIPTION", []), tags)
        audio["AI_TAGS"] = [", ".join(tags)]
        audio.save()
        return "FLAC Vorbis COMMENT + DESCRIPTION + AI_TAGS"

    if ext in {".ogg", ".opus"}:
        import mutagen
        audio = mutagen.File(path)
        if audio is None:
            raise RuntimeError("Mutagen could not open this OGG/OPUS file")
        if audio.tags is None:
            audio.add_tags()
        audio["COMMENT"] = _managed_text(audio.get("COMMENT", []), tags)
        audio["DESCRIPTION"] = _managed_text(audio.get("DESCRIPTION", []), tags)
        audio["AI_TAGS"] = [", ".join(tags)]
        audio.save()
        return "Vorbis COMMENT + DESCRIPTION + AI_TAGS"

    if ext in {".m4a", ".mp4"}:
        from mutagen.mp4 import MP4
        audio = MP4(path)
        if audio.tags is None:
            audio.add_tags()
        comments = [str(x) for x in audio.tags.get("\xa9cmt", [])]
        audio.tags["\xa9cmt"] = _managed_text(comments, tags)
        # A free-form field gives us an explicit machine-readable AI_TAGS value
        # while the normal iTunes comment maximizes compatibility with audio-library software.
        audio.tags["----:com.apple.iTunes:AI_TAGS"] = [", ".join(tags).encode("utf-8")]
        audio.save()
        return "MP4/M4A comment (©cmt) + AI_TAGS"

    raise RuntimeError(f"Embedded metadata writing is not implemented for {ext or 'this format'}")


def write_searchable_metadata(path: Path, tags: Sequence[str]) -> str:
    """Dispatch metadata writing by container format. No audio re-encoding."""
    ext = path.suffix.lower()
    if ext in {".wav", ".wave"}:
        existing = read_bext_description(path)
        new_desc = tags_to_description(existing, tags)
        write_bext_description(path, new_desc)
        return "WAV BEXT Description"
    return write_nonwav_metadata(path, tags)

