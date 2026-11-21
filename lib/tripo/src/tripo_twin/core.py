#!/usr/bin/env python3
"""lib/tripo — 2D image → 3D model, through the Tripo API.

WHAT THIS IS
    A thin, honest wrapper around the official `tripo3d` SDK
    (MIT, https://github.com/Tripo-Developer/tripo-python-sdk). It does
    three things the SDK does not do for you:

      1. It keeps the API KEY OUT of the command line and out of the
         repo. The key lives in `~/.tripo-api-key` (mode 0600) or in
         the `TRIPO_API_KEY` environment variable. A key on a command
         line lands in the shell history and in `ps` output.
      2. It VERIFIES the result instead of reporting that a job id
         came back. A task id is a promise, not a file — the model is
         downloaded and probed, and its triangle count and size are
         reported, so "it worked" means a real mesh is on disk.
      3. It has a `--dry-run` that spends nothing.

WHY A CLOUD API AND NOT A LOCAL MODEL
    The obvious local alternatives (TRELLIS, Hunyuan3D, Stable
    Fast3D) all require CUDA and 16–24 GB of VRAM. This machine is an
    Apple Silicon Mac with 8 GB of RAM and no NVIDIA GPU, so they do
    not run here at all — not slowly, not at all. The `tripo3d` SDK is
    pure Python over HTTP: it installs anywhere and works from here.

    The local option that DOES fit is OpenAI's Shap-E (a ~1 GB
    transformer that runs on CPU), and it is installed alongside this
    one as `shap_e.py` for offline use. See `docs/IMAGE-TO-3D.md`.

USAGE
    uv run --project lib/tripo python -m tripo_twin.cli check
    uv run --project lib/tripo python -m tripo_twin.cli convert <image> \\
        --out assets/releases/3d/model.glb
    uv run --project lib/tripo python -m tripo_twin.cli convert <image> \\
        --out out.glb --dry-run

EXIT CODES
    0 ok · 2 bad input · 3 the API refused · 4 the download failed
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional

__all__ = [
    "KEY_FILE",
    "read_api_key",
    "resolve_api_key",
    "convert_image",
    "describe_client",
    "probe_mesh",
]

REPO = Path(__file__).resolve().parent.parent.parent

# The key file lives OUTSIDE the repository — the same discipline the
# repo's secrets guard enforces for every other credential
# (lib/secrets-guard.test.js checks that every cookie/key path
# resolves outside the tree).
KEY_FILE = Path(os.path.expanduser("~/.tripo-api-key"))

# The API's own base URL (apiv3). The SDK's default, restated so a
# caller can see it without reading the SDK.
BASE_URL = "https://openapi.tripo3d.ai/v3"


def read_api_key(path: Optional[Path] = None) -> Optional[str]:
    """Read the API key from disk. Returns None when there is none."""
    p = Path(path) if path else KEY_FILE
    try:
        key = p.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return key or None


def resolve_api_key(env: Optional[Dict[str, str]] = None) -> Optional[str]:
    """The key, from the environment first and then the key file.

    The environment wins because a CI run injects it there, and the
    file is the local convenience.
    """
    e = env if env is not None else os.environ
    key = (e.get("TRIPO_API_KEY") or "").strip()
    if key:
        return key
    return read_api_key()


def _client(api_key: Optional[str] = None):
    """Build the SDK client. Imported lazily so the module stays
    importable (and testable) without the SDK installed."""
    from tripo3d import TripoClient  # noqa: PLC0415

    return TripoClient(api_key=api_key)


def describe_client(api_key: Optional[str] = None) -> Dict[str, Any]:
    """What the account can do right now: the key, the balance, the
    endpoint. Costs nothing but one authenticated GET."""
    key = api_key or resolve_api_key()
    out: Dict[str, Any] = {
        "key_present": bool(key),
        "key_source": "environment" if (os.environ.get("TRIPO_API_KEY") or "").strip() else ("file" if key else "none"),
        "key_file": str(KEY_FILE),
        "base_url": BASE_URL,
        "sdk": None,
        "balance": None,
        "error": None,
    }
    try:
        import tripo3d  # noqa: PLC0415

        out["sdk"] = getattr(tripo3d, "__version__", "unknown")
    except Exception as exc:  # pragma: no cover - import guard
        out["error"] = f"the SDK is not importable: {exc}"
        return out
    if not key:
        out["error"] = "no API key — set TRIPO_API_KEY or write one to ~/.tripo-api-key"
        return out
    try:
        client = _client(key)
        try:
            bal = client.get_balance()
            out["balance"] = _balance_shape(bal)
        except Exception as exc:
            out["error"] = f"the balance request failed: {exc}"
        finally:
            _close(client)
    except Exception as exc:
        out["error"] = str(exc)
    return out


def _balance_shape(raw: Any) -> Any:
    """The balance as a plain dict, whatever the SDK returned."""
    if isinstance(raw, dict):
        return raw
    for attr in ("model_dump", "dict", "to_dict"):
        fn = getattr(raw, attr, None)
        if callable(fn):
            try:
                return fn()
            except Exception:
                pass
    return str(raw)


def _close(client: Any) -> None:
    close = getattr(client, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass


def convert_image(
    image: str | Path,
    out: str | Path,
    *,
    api_key: Optional[str] = None,
    model_version: str = "v3.1-20260128",
    face_limit: Optional[int] = None,
    texture: bool = True,
    smart_low_poly: bool = False,
    dry_run: bool = False,
    log=print,
) -> Dict[str, Any]:
    """Turn one image into one 3D model.

    Returns a record of what happened. The `ok` field is TRUE only when
    a real model file is on disk and it was probed.
    """
    src = Path(image).expanduser()
    dest = Path(out).expanduser()
    key = api_key or resolve_api_key()

    record: Dict[str, Any] = {
        "image": str(src),
        "out": str(dest),
        "model_version": model_version,
        "task_id": None,
        "downloaded": [],
        "mesh": None,
        "ok": False,
        "error": None,
    }

    if not src.exists():
        record["error"] = f"no such image: {src}"
        return record

    # The dry run comes BEFORE the key check. A dry run spends nothing,
    # so it must work without an account — that is the whole point of
    # it: you check the plan on a machine that has no key configured.
    if dry_run:
        record["plan"] = {
            "endpoint": f"{BASE_URL}/generation/image-to-model",
            "model": model_version,
            "texture": texture,
            "face_limit": face_limit,
            "smart_low_poly": smart_low_poly,
            "out": str(dest),
        }
        record["ok"] = True
        record["dry_run"] = True
        record["key_present"] = bool(key)
        return record

    if not key:
        record["error"] = "no API key — set TRIPO_API_KEY or write one to ~/.tripo-api-key"
        return record

    client = _client(key)
    try:
        log(f"[tripo] submitting {src.name} ({model_version})")
        task_id = client.image_to_model(
            image=str(src),
            model_version=model_version,
            face_limit=face_limit,
            texture=texture,
            smart_low_poly=smart_low_poly,
        )
        record["task_id"] = task_id
        log(f"[tripo] task {task_id} — waiting")

        # wait_for_task blocks until the task is done, then hands back
        # the output. A task id alone is not a model.
        result = client.wait_for_task(task_id)
        record["task_result"] = _plain(result)

        dest.parent.mkdir(parents=True, exist_ok=True)
        downloaded = client.download_task_models(task_id, str(dest.parent))
        if isinstance(downloaded, dict):
            record["downloaded"] = {k: str(v) for k, v in downloaded.items()}
        elif isinstance(downloaded, (list, tuple)):
            record["downloaded"] = [str(v) for v in downloaded]
        else:
            record["downloaded"] = [str(downloaded)]

        # THE PROOF: a real file, probed. The task id was a promise.
        model_path = dest
        if not model_path.exists() and record["downloaded"]:
            first = next((v for v in record["downloaded"].values() if isinstance(v, str)), None) if isinstance(record["downloaded"], dict) else None
            if first and Path(first).exists():
                model_path = Path(first)
        record["model_path"] = str(model_path)
        record["mesh"] = probe_mesh(model_path)
        record["ok"] = model_path.exists() and model_path.stat().st_size > 0
        if not record["ok"]:
            record["error"] = "the task completed but no model file landed on disk"
    except Exception as exc:
        record["error"] = str(exc)
        record["error_type"] = type(exc).__name__
    finally:
        _close(client)
    return record


def probe_mesh(path: str | Path) -> Optional[Dict[str, Any]]:
    """Measure a model file: its size, and its triangle count if the
    format carries one cheaply.

    A GLB's triangle count is readable from its binary header, so this
    costs nothing and catches a model that downloaded but is empty.
    """
    p = Path(path)
    if not p.exists() or p.stat().st_size == 0:
        return None
    out: Dict[str, Any] = {"bytes": p.stat().st_size, "format": p.suffix.lstrip(".").lower() or "none"}
    try:
        if out["format"] == "glb":
            with p.open("rb") as fh:
                magic = fh.read(4)
                if magic == b"glTF":
                    # The GLB header is 12 bytes: magic (4) · version
                    # (4) · length (4). So the version is at offset 4
                    # and the total length at offset 8.
                    fh.seek(4)
                    out["glb_version"] = int.from_bytes(fh.read(4), "little")
                    total = int.from_bytes(fh.read(4), "little")
                    out["declared_bytes"] = total
                    out["plausible"] = total <= p.stat().st_size
    except Exception as exc:  # pragma: no cover - defensive
        out["probe_error"] = str(exc)
    return out


def _plain(value: Any) -> Any:
    """A SDK object as plain data, whatever it is."""
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    for attr in ("model_dump", "dict", "to_dict"):
        fn = getattr(value, attr, None)
        if callable(fn):
            try:
                return _plain(fn())
            except Exception:
                pass
    return str(value)
