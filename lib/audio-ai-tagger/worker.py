#!/usr/bin/env python3
"""worker.py — the persistent tagger process the Node server talks to.

One JSON object per line on stdin, one JSON object per line on stdout:

    -> {"id":"1","cmd":"status"}
    <- {"id":"1","ok":true,"result":{...}}

    -> {"id":"2","cmd":"tag","path":"/...","output":"/...","threshold":0.08,"maxTags":24}
    <- {"id":"2","ok":true,"result":{...}}

    -> {"id":"3","cmd":"zip","output":"/...","entries":[{"src":"/...","name":"a.mp3"}]}
    <- {"id":"3","ok":true,"result":{"count":1,"bytes":1234}}

    -> {"id":"4","cmd":"shutdown"}
    <- {"id":"4","ok":true}

The AST model is loaded ONCE per worker and reused for every file in the
batch — that is the whole reason this is a long-lived process instead of a
command per file. It exits after an idle period so the memory is returned.

stdout carries the protocol and nothing else. anything the libraries print
goes to stderr (the Node client keeps the tail for error messages).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import traceback
import zipfile
from pathlib import Path
from typing import Any, Dict, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import tagger  # noqa: E402


class Worker:
    def __init__(self, *, fake: bool, device: str, data_dir: Path) -> None:
        self.fake = fake
        self.device = device
        self.data_dir = tagger.configure_data_dir(data_dir)
        self.cache_path = self.data_dir / "cache.json"
        self._model = None
        self._model_lock = threading.Lock()

    def model(self):
        if self._model is None:
            with self._model_lock:
                if self._model is None:
                    self._model = tagger.load_model(device=self.device, fake=self.fake)
        return self._model

    # -- commands -----------------------------------------------------------

    def status(self) -> Dict[str, Any]:
        cached = True if self.fake else model_cached()
        return {
            "ready": True,
            "fake": self.fake,
            "modelId": tagger.MODEL_ID,
            "modelCached": cached,
            "device": "fake" if self.fake else self.device,
            "upstreamCommit": tagger.UPSTREAM_COMMIT,
            "dataDir": str(self.data_dir),
            "pid": os.getpid(),
        }

    def tag(self, req: Dict[str, Any]) -> Dict[str, Any]:
        src = Path(str(req.get("path", "")))
        output = Path(str(req.get("output", "")))
        if not str(src) or not src.is_file():
            raise ValueError("input file not found")
        if not str(output):
            raise ValueError("output path is required")
        threshold = req.get("threshold", tagger.DEFAULT_THRESHOLD)
        max_tags = req.get("maxTags", tagger.DEFAULT_MAX_TAGS)
        if isinstance(threshold, bool) or not isinstance(threshold, (int, float)):
            raise ValueError("threshold must be a number")
        if isinstance(max_tags, bool) or not isinstance(max_tags, int):
            # JSON numbers like 24 arrive as int; accept a float that is whole.
            if isinstance(max_tags, float) and max_tags.is_integer():
                max_tags = int(max_tags)
            else:
                raise ValueError("maxTags must be an integer")
        report = tagger.tag_file(
            src,
            output,
            model=self.model(),
            threshold=float(threshold),
            max_tags=max_tags,
            device=self.device,
            fake=self.fake,
            cache_path=self.cache_path,
        )
        report["outputBytes"] = output.stat().st_size
        return report

    def embed_cover(self, req: Dict[str, Any]) -> Dict[str, Any]:
        audio = Path(str(req.get("audio", "")))
        image = Path(str(req.get("image", "")))
        if not str(audio) or not audio.is_file():
            raise ValueError("audio file not found")
        if not str(image) or not image.is_file():
            raise ValueError("cover image not found")
        mime = str(req.get("mime") or "image/png")
        return tagger.embed_cover(audio, image, mime=mime)

    def zip(self, req: Dict[str, Any]) -> Dict[str, Any]:
        output = Path(str(req.get("output", "")))
        entries = req.get("entries") or []
        if not str(output) or not isinstance(entries, list) or not entries:
            raise ValueError("output and at least one entry are required")
        output.parent.mkdir(parents=True, exist_ok=True)
        used = set()
        count = 0
        # Audio is already compressed; ZIP_STORED is fast and lossless, and it
        # keeps the bytes of every tagged file identical to the single download.
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as zf:
            for entry in entries:
                src = Path(str(entry.get("src", "")))
                name = Path(str(entry.get("name") or src.name)).name or src.name
                if not src.is_file():
                    raise FileNotFoundError(f"file to zip is missing: {name}")
                arc = name
                stem, dot, ext = name.rpartition(".")
                i = 2
                while arc in used:
                    arc = f"{stem}-{i}{dot}{ext}" if dot else f"{name}-{i}"
                    i += 1
                used.add(arc)
                zf.write(src, arcname=arc)
                count += 1
        return {"count": count, "bytes": output.stat().st_size}


WEIGHT_FILES = ("model.safetensors", "pytorch_model.bin")


def model_cached() -> bool:
    """Are the model WEIGHTS already in the local Hugging Face cache?

    Checking config.json is not enough: transformers writes the small config
    files first and then downloads the ~350 MB weights, so config-present
    would claim "model ready" in the middle of the first download.
    """
    try:
        from huggingface_hub import try_to_load_from_cache

        for filename in WEIGHT_FILES:
            hit = try_to_load_from_cache(tagger.MODEL_ID, filename)
            if isinstance(hit, str) and os.path.exists(hit):
                return True
        # If the hub library answered for config but not for weights, the
        # weights are not there. Only fall back to a directory scan when the
        # library itself could not answer.
        try:
            from huggingface_hub import try_to_load_from_cache as _probe

            probe = _probe(tagger.MODEL_ID, "config.json")
            if isinstance(probe, str):
                return False
        except Exception:
            pass
    except Exception:
        pass
    hub = Path(os.environ.get("HF_HUB_CACHE") or os.environ.get("HUGGINGFACE_HUB_CACHE") or (Path(os.environ.get("HF_HOME") or (Path.home() / ".cache" / "huggingface")) / "hub"))
    slug = "models--" + tagger.MODEL_ID.replace("/", "--")
    snaps = hub / slug / "snapshots"
    if snaps.is_dir():
        for snap in snaps.iterdir():
            for filename in WEIGHT_FILES:
                target = snap / filename
                if target.exists() and target.stat().st_size > 0:
                    return True
    return False


def _write(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(description="Audio AI Tagger worker (JSON lines over stdio).")
    parser.add_argument("--fake-model", action="store_true", help="deterministic fake model — no weights, no decode")
    parser.add_argument("--device", default="auto", help="auto | mps | cuda | cpu")
    parser.add_argument("--data-dir", default="", help="cache directory (default data/audio-tagger)")
    parser.add_argument("--idle-seconds", type=float, default=None, help="exit after this many idle seconds (0 disables)")
    args = parser.parse_args(argv)

    root = HERE.parents[1]
    data_dir = Path(args.data_dir) if args.data_dir else Path(os.environ.get("AUDIO_TAGGER_DATA_DIR") or (root / "data" / "audio-tagger"))
    idle_seconds = args.idle_seconds
    if idle_seconds is None:
        try:
            idle_seconds = float(os.environ.get("AUDIO_TAGGER_IDLE_SECONDS", "900"))
        except ValueError:
            idle_seconds = 900.0

    worker = Worker(fake=args.fake_model, device=args.device, data_dir=data_dir)

    state = {"last": time.time(), "busy": False}

    def idle_watch() -> None:
        while True:
            time.sleep(min(5.0, max(0.2, idle_seconds / 4.0)) if idle_seconds else 5.0)
            if idle_seconds and not state["busy"] and (time.time() - state["last"]) > idle_seconds:
                # Nothing in flight and nobody has spoken for a while: hand
                # the model's memory back to the machine and let the Node
                # client respawn us on the next command.
                try:
                    sys.stderr.write("worker: idle timeout, exiting\n")
                    sys.stderr.flush()
                except Exception:
                    pass
                os._exit(0)

    if idle_seconds and idle_seconds > 0:
        threading.Thread(target=idle_watch, daemon=True).start()

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        state["last"] = time.time()
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd")
            state["busy"] = True
            if cmd == "status":
                result = worker.status()
            elif cmd == "tag":
                result = worker.tag(req)
            elif cmd == "embed-cover":
                result = worker.embed_cover(req)
            elif cmd == "zip":
                result = worker.zip(req)
            elif cmd == "shutdown":
                _write({"id": req_id, "ok": True, "result": {"stopping": True}})
                return 0
            else:
                raise ValueError(f"unknown command: {cmd}")
            _write({"id": req_id, "ok": True, "result": result})
        except Exception as exc:  # noqa: BLE001 — every failure is a response
            _write({
                "id": req_id,
                "ok": False,
                "error": str(exc) or exc.__class__.__name__,
                "detail": traceback.format_exc(limit=4),
            })
        finally:
            state["busy"] = False
            state["last"] = time.time()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
