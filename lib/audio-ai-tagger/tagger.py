#!/usr/bin/env python3
"""tagger.py — the digital_twin integration layer around Audio AI Tagger.

The upstream core (analyzer.py, tagging.py, metadata.py) is copied VERBATIM
from https://github.com/hb-studio-dev/Audio-AI-Tagger at commit
bd4b68b3038c64757ec334f141c9188317adb94b (MIT — see LICENSE).

What this file adds around it:

  * a cache keyed by the FILE'S CONTENT HASH (the upstream store is keyed by
    absolute path; every browser upload lands on a new temp path, so the
    upstream key would miss on every re-drop of the same file),
  * a deterministic fake model for tests and the browser e2e — no weights,
    no network, no ffmpeg decode — that still exercises the REAL tagging
    normalization and the REAL ID3 metadata writer,
  * one `tag_file()` entry point used by worker.py and by the CLI.

The source file is NEVER modified: metadata is written to a copy.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import analyzer  # noqa: E402  (light import: numpy/torch are lazy inside it)
import metadata  # noqa: E402
import tagging  # noqa: E402

WINDOW_SECONDS = 10.0
HOP_SECONDS = 5.0
DEFAULT_THRESHOLD = 0.08
DEFAULT_MAX_TAGS = 24
MAX_TAGS = 30
MODEL_ID = analyzer.MODEL_ID
SUPPORTED_EXTENSIONS = set(analyzer.SUPPORTED_EXTENSIONS)
UPSTREAM_COMMIT = "bd4b68b3038c64757ec334f141c9188317adb94b"

_FFMPEG_CACHE: Dict[str, Any] = {}


def analysis_parameters() -> Dict[str, Any]:
    """The upstream analysis parameters, with ffmpeg's version asked once."""
    if "params" not in _FFMPEG_CACHE:
        try:
            _FFMPEG_CACHE["params"] = analyzer.analysis_parameters(WINDOW_SECONDS, HOP_SECONDS)
        except Exception:
            # No ffmpeg on this machine: the fingerprint still works, the
            # real model will fail at decode with the upstream error.
            _FFMPEG_CACHE["params"] = {
                "window_seconds": WINDOW_SECONDS,
                "hop_seconds": HOP_SECONDS,
                "target_sample_rate": analyzer.TARGET_SR,
                "channel_mode": "mono",
                "aggregation": "max",
                "segment_padding": "zero",
                "analyzer_version": analyzer.ANALYZER_VERSION,
                "ffmpeg": "unknown",
            }
    return _FFMPEG_CACHE["params"]


def configure_data_dir(data_dir: Path | str) -> Path:
    """Point upstream's app-data lookups at OUR gitignored data directory.

    Without this, metadata.py would write backups into
    ~/Library/Application Support/Audio AI Tagger/. We also skip the
    upstream backup entirely: it exists to protect the user's library file,
    and we only ever write to an ephemeral copy we created ourselves.
    """
    path = Path(data_dir).expanduser().resolve()
    path.mkdir(parents=True, exist_ok=True)
    metadata.app_data_dir = lambda: path  # type: ignore[assignment]
    metadata._backup_before_metadata_write = lambda _path: None  # type: ignore[assignment]
    return path


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# the fake model — deterministic, no weights, no decode
# ---------------------------------------------------------------------------

FAKE_SCORES: List[tuple] = [
    ("Bird vocalization, bird call, bird song", 0.91),
    ("Music", 0.62),
    ("Speech", 0.13),
    ("Dog", 0.03),
]


class FakeModel:
    """Same surface as analyzer.AudioEventModel, deterministic scores.

    Scores mirror real AudioSet labels (including a compound label) so the
    upstream normalization and umbrella-tag rules run for real.
    """

    is_fake = True
    device = "fake"
    identity = {
        "framework": "fake",
        "architecture": "FakeAudioEventModel",
        "model_id": "digital-twin/fake-audioset",
        "requested_revision": "1",
        "model_release": "fake-1",
    }

    def __init__(self) -> None:
        self.calls = 0

    def infer(self, audio, sr: int = analyzer.TARGET_SR):
        return list(FAKE_SCORES)

    def analyze(self, path: Path) -> Dict[str, Any]:
        self.calls += 1
        size = path.stat().st_size if path.exists() else 0
        duration = float(min(3600.0, max(0.0, size / 16000.0)))
        return {
            "duration_sec": duration,
            "segment_count": 1,
            "aggregate_scores": {
                label: {"score": float(score), "peak_time_sec": 0.0}
                for label, score in FAKE_SCORES
            },
        }


def load_model(device: str = "auto", fake: bool = False):
    if fake:
        return FakeModel()
    return analyzer.AudioEventModel(device=device)


# ---------------------------------------------------------------------------
# cache keyed by content hash
# ---------------------------------------------------------------------------

def load_cache(cache_path: Path) -> Dict[str, Any]:
    if not cache_path.exists():
        return {"schema": 1, "files": {}}
    try:
        data = json.loads(cache_path.read_text("utf-8"))
        if isinstance(data, dict) and isinstance(data.get("files"), dict):
            return data
    except Exception:
        pass
    return {"schema": 1, "files": {}}


def save_cache(cache_path: Path, cache: Dict[str, Any]) -> None:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache_path.with_suffix(cache_path.suffix + ".tmp")
    tmp.write_text(json.dumps(cache, ensure_ascii=False, separators=(",", ":")), "utf-8")
    os.replace(tmp, cache_path)


def fingerprint_for(identity: Dict[str, Any], fake: bool) -> str:
    if fake:
        params = {
            "window_seconds": WINDOW_SECONDS,
            "hop_seconds": HOP_SECONDS,
            "target_sample_rate": analyzer.TARGET_SR,
            "channel_mode": "mono",
            "aggregation": "max",
            "segment_padding": "zero",
            "analyzer_version": analyzer.ANALYZER_VERSION,
        }
    else:
        params = analysis_parameters()
    return analyzer.analysis_fingerprint(identity, params)


# ---------------------------------------------------------------------------
# the one entry point
# ---------------------------------------------------------------------------

def validate_settings(threshold: float, max_tags: int) -> None:
    if not isinstance(threshold, (int, float)) or isinstance(threshold, bool):
        raise ValueError("threshold must be a number")
    if not (0.0 < float(threshold) <= 1.0):
        raise ValueError("threshold must be greater than 0 and at most 1 (a fraction, e.g. 0.08)")
    if not isinstance(max_tags, int) or isinstance(max_tags, bool) or not (1 <= max_tags <= MAX_TAGS):
        raise ValueError(f"maxTags must be an integer between 1 and {MAX_TAGS}")


def tag_file(
    src: Path | str,
    output: Path | str,
    *,
    model=None,
    threshold: float = DEFAULT_THRESHOLD,
    max_tags: int = DEFAULT_MAX_TAGS,
    device: str = "auto",
    fake: bool = False,
    cache_path: Optional[Path | str] = None,
) -> Dict[str, Any]:
    """Analyze `src`, write tags into a COPY at `output`, return the report.

    The report's `decisions` are the upstream per-label decisions: every
    model label with its score, accepted flag and reason.
    """
    src = Path(src)
    output = Path(output)
    if not src.is_file():
        raise FileNotFoundError(f"input file not found: {src}")
    if src.suffix.lower() not in SUPPORTED_EXTENSIONS:
        raise ValueError(f"unsupported audio format: {src.suffix or '(no extension)'}")
    validate_settings(threshold, max_tags)
    threshold = float(threshold)

    if model is None:
        model = load_model(device=device, fake=fake)
    is_fake = bool(fake or getattr(model, "is_fake", False))
    identity = dict(getattr(model, "identity", {}))
    fp = fingerprint_for(identity, is_fake)

    cache_file = Path(cache_path) if cache_path else None
    cache = load_cache(cache_file) if cache_file else {"schema": 1, "files": {}}
    digest = file_sha256(src)
    entry = cache["files"].get(digest)
    reused = bool(entry and entry.get("fingerprint") == fp and isinstance(entry.get("analysis"), dict))

    if reused:
        analysis = entry["analysis"]
    else:
        if is_fake:
            analysis = model.analyze(src)
        else:
            analysis = analyzer.analyze_file(model, src, WINDOW_SECONDS, HOP_SECONDS)
        analysis = {
            "duration_sec": float(analysis.get("duration_sec", 0.0)),
            "segment_count": int(analysis.get("segment_count", 0)),
            "aggregate_scores": analysis.get("aggregate_scores", {}),
        }
        if cache_file:
            cache["files"][digest] = {
                "fingerprint": fp,
                "model": identity,
                "analysis": analysis,
                "cached_at": __import__("time").strftime("%Y-%m-%dT%H:%M:%SZ", __import__("time").gmtime()),
            }
            save_cache(cache_file, cache)

    result = tagging.apply_tagging({"results": analysis}, threshold, max_tags)

    output.parent.mkdir(parents=True, exist_ok=True)
    if src.resolve() != output.resolve():
        shutil.copy2(src, output)

    metadata_field = metadata.write_searchable_metadata(output, result["tags"])

    return {
        "name": src.name,
        "durationSec": analysis["duration_sec"],
        "segmentCount": analysis["segment_count"],
        "tags": result["tags"],
        "decisions": result["decisions"],
        "threshold": threshold,
        "maxTags": max_tags,
        "normalizationVersion": result["normalization_version"],
        "field": metadata_field,
        "reused": reused,
        "model": {
            "id": identity.get("model_id", ""),
            "release": identity.get("model_release", ""),
            "fake": is_fake,
        },
    }


# ---------------------------------------------------------------------------
# CLI — tag files from the terminal, writing copies next to them
# ---------------------------------------------------------------------------

def main(argv: Optional[List[str]] = None) -> int:
    if argv is None:
        argv = sys.argv[1:]
    # Accept an optional leading `tag` verb so both `tagger.py tag a.mp3` and
    # `tagger.py a.mp3` work.
    if argv and argv[0] == "tag":
        argv = argv[1:]
    parser = argparse.ArgumentParser(description="Tag audio files with Audio AI Tagger (writes copies).")
    parser.add_argument("files", nargs="+", help="audio files to tag")
    parser.add_argument("--output-dir", default="", help="directory for tagged copies (default: beside each input as <name>-tagged)")
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD, help="confidence threshold, fraction (default 0.08)")
    parser.add_argument("--max-tags", type=int, default=DEFAULT_MAX_TAGS, help="maximum tags per file (default 24)")
    parser.add_argument("--device", default="auto", help="auto | mps | cuda | cpu")
    parser.add_argument("--fake-model", action="store_true", help="use the deterministic fake model (tests)")
    parser.add_argument("--data-dir", default="", help="cache/backup directory (default data/audio-tagger)")
    parser.add_argument("--json", action="store_true", help="print the report as JSON")
    args = parser.parse_args(argv)

    root = HERE.parents[1]
    data_dir = Path(args.data_dir) if args.data_dir else Path(os.environ.get("AUDIO_TAGGER_DATA_DIR") or (root / "data" / "audio-tagger"))
    configure_data_dir(data_dir)
    cache_path = data_dir / "cache.json"

    model = load_model(device=args.device, fake=args.fake_model) if not args.fake_model else None
    failures = 0
    reports = []
    for raw in args.files:
        src = Path(raw).expanduser()
        if args.output_dir:
            output = Path(args.output_dir).expanduser() / src.name
        else:
            output = src.with_name(f"{src.stem}-tagged{src.suffix}")
        try:
            report = tag_file(
                src,
                output,
                model=(FakeModel() if args.fake_model else model),
                threshold=args.threshold,
                max_tags=args.max_tags,
                device=args.device,
                fake=args.fake_model,
                cache_path=cache_path,
            )
            report["output"] = str(output)
            reports.append(report)
            if not args.json:
                print(f"{src.name}: {', '.join(report['tags']) or '(no tags)'}  ->  {output}")
        except Exception as exc:  # noqa: BLE001 — CLI reports and continues
            failures += 1
            reports.append({"name": src.name, "error": str(exc)})
            if not args.json:
                print(f"{src.name}: ERROR {exc}", file=sys.stderr)
    if args.json:
        print(json.dumps(reports, ensure_ascii=False, indent=2))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
