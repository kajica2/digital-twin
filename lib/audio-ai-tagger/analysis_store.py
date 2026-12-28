from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import time
from pathlib import Path
from typing import Any, Dict, Optional

SCHEMA_VERSION = 3
APP_NAME = "Audio AI Tagger"
APP_VERSION = "1.0.0"
LEGACY_APP_NAMES = ("Soundly AI Tagger",)
RESULTS_FILENAME = "analysis.json"


def utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def canonical_hash(obj: Any) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def app_data_dir() -> Path:
    """Return the per-user application data directory without touching audio libraries.

    macOS:   ~/Library/Application Support/Audio AI Tagger
    Windows: %LOCALAPPDATA%/Audio AI Tagger
    Linux:   $XDG_DATA_HOME/Audio AI Tagger or ~/.local/share/Audio AI Tagger

    On first use after upgrading from the former project name, existing app data
    is copied into the new directory so cached analysis and backups remain usable.
    """
    system = platform.system()
    home = Path.home()
    if system == "Darwin":
        base = home / "Library" / "Application Support"
    elif system == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", home / ".local" / "share"))
    path = base / APP_NAME

    # One-time, non-destructive migration from the former project name. Copying
    # rather than moving keeps the old installation rollback-safe.
    if not path.exists():
        for legacy_name in LEGACY_APP_NAMES:
            legacy = base / legacy_name
            if legacy.exists() and legacy.is_dir():
                try:
                    shutil.copytree(legacy, path)
                except Exception:
                    # Failure to migrate must never prevent the app from starting.
                    pass
                break

    path.mkdir(parents=True, exist_ok=True)
    return path


def results_path() -> Path:
    return app_data_dir() / RESULTS_FILENAME


def new_store() -> Dict[str, Any]:
    now = utc_now()
    return {
        "schema_version": SCHEMA_VERSION,
        "app": {"name": APP_NAME, "version": APP_VERSION, "created_at": now, "updated_at": now},
        "files": {},
    }


def load_store() -> Dict[str, Any]:
    path = results_path()
    if not path.exists():
        return new_store()
    try:
        data = json.loads(path.read_text("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("root is not an object")
        data.setdefault("schema_version", SCHEMA_VERSION)
        data.setdefault("app", {})
        data["app"]["name"] = APP_NAME
        data["app"]["version"] = APP_VERSION
        data["app"].setdefault("created_at", utc_now())
        data.setdefault("files", {})
        return data
    except Exception as exc:
        raise RuntimeError(f"Could not read analysis database {path}: {exc}") from exc


def save_store(data: Dict[str, Any]) -> Path:
    data["schema_version"] = SCHEMA_VERSION
    data.setdefault("app", {})["name"] = APP_NAME
    data["app"]["version"] = APP_VERSION
    data["app"]["updated_at"] = utc_now()
    path = results_path()
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=False), "utf-8")
    os.replace(tmp, path)
    return path



def clear_store() -> Path:
    """Delete all saved analysis history while keeping the app data location intact."""
    return save_store(new_store())

def path_key(path: Path) -> str:
    """Absolute normalized path is the identity key.

    Deliberately do NOT track moved audio files by hash. If a file path changes,
    it becomes a new entry and will be analyzed again, as requested.
    """
    return str(path.expanduser().resolve())


def fast_signature(path: Path) -> Dict[str, int]:
    st = path.stat()
    return {"size": st.st_size, "mtime_ns": st.st_mtime_ns}


def sha256_file(path: Path, block: int = 8 * 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(block)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def ensure_file_identity(entry: Optional[Dict[str, Any]], path: Path) -> tuple[Dict[str, Any], bool]:
    """Return file_info and whether content at this exact path changed."""
    sig = fast_signature(path)
    if entry:
        old = entry.get("file_info", {})
        if old.get("size") == sig["size"] and old.get("mtime_ns") == sig["mtime_ns"] and old.get("sha256"):
            return dict(old), False
    digest = sha256_file(path)
    changed = not entry or entry.get("file_info", {}).get("sha256") != digest
    return {**sig, "sha256": digest}, changed


def find_analysis(entry: Dict[str, Any], fingerprint: str) -> Optional[Dict[str, Any]]:
    for analysis in reversed(entry.get("analyses", [])):
        if analysis.get("analysis_fingerprint") == fingerprint:
            return analysis
    return None
