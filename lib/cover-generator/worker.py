#!/usr/bin/env python3
"""worker.py — persistent cover-art worker (JSON lines over stdio).

Run with the flux2 renderer's venv (it has torch + diffusers + Pillow):

    lib/flux2-renderer/.venv/bin/python lib/cover-generator/worker.py

Protocol (one JSON object per line, same framing as the audio tagger):
    -> {"id":"1","cmd":"status"}
    <- {"id":"1","ok":true,"result":{"ready":true,"modelPresent":true,...}}
    -> {"id":"2","cmd":"generate","tags":["Water","Sine Wave"],"title":"Water — Sine Wave",
        "out":"/.../cover.png","width":512,"height":512,"steps":12,"seed":0}
    <- {"id":"2","ok":true,"result":{"out":"...","prompt":"...","width":512,...}}
    -> {"id":"3","cmd":"shutdown"}

The FLUX.2 klein-4B pipeline is loaded ONCE per worker (the load takes tens
of seconds); every cover after that reuses it. Exits after an idle period.

--fake-renderer writes a real solid-colour PNG with stdlib only — no torch,
no weights, no model load. The tests and the browser e2e use that path.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Dict, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import cover  # noqa: E402  (stdlib only at import time)


class Worker:
    def __init__(self, *, fake: bool, model_dir: Optional[str]) -> None:
        self.fake = fake
        self.model_dir = cover.resolve_model_dir(model_dir)
        self.renderer: Optional[cover.CoverRenderer] = None
        self._lock = threading.Lock()

    def _ensure_renderer(self) -> cover.CoverRenderer:
        if self.renderer is None:
            with self._lock:
                if self.renderer is None:
                    r = cover.CoverRenderer(str(self.model_dir))
                    r.load()  # fail the request, not a later one, if the model is broken
                    self.renderer = r
        return self.renderer

    def status(self) -> Dict[str, Any]:
        present = True if self.fake else cover.model_present(self.model_dir)
        device = "fake" if self.fake else None
        if not self.fake and self.renderer is not None:
            device = self.renderer.device
        return {
            "ready": True,
            "fake": self.fake,
            "model": cover.MODEL_NAME,
            "modelDir": str(self.model_dir),
            "modelPresent": present,
            "device": device,
            "upstreamCommit": cover.UPSTREAM_COMMIT,
            "pid": os.getpid(),
        }

    def generate(self, req: Dict[str, Any]) -> Dict[str, Any]:
        tags = req.get("tags")
        if not isinstance(tags, list):
            raise ValueError("tags must be a list")
        title = str(req.get("title") or "")
        prompt = cover.build_prompt(tags, title) if req.get("prompt") is None else str(req.get("prompt"))
        out = str(req.get("out") or "")
        if not out:
            raise ValueError("out path is required")
        width = int(req.get("width", cover.DEFAULT_WIDTH))
        height = int(req.get("height", cover.DEFAULT_HEIGHT))
        steps = int(req.get("steps", cover.DEFAULT_STEPS))
        seed = int(req.get("seed", cover.DEFAULT_SEED))
        guidance = float(req.get("guidance", cover.DEFAULT_GUIDANCE))
        if not (64 <= width <= 2048 and 64 <= height <= 2048):
            raise ValueError("width/height must be between 64 and 2048")
        if not (1 <= steps <= 100):
            raise ValueError("steps must be between 1 and 100")
        t0 = time.time()
        if self.fake:
            if not cover.clean_tags(tags) and req.get("prompt") is None:
                # build_prompt above already raised for the tags path.
                raise ValueError("no tags — nothing to draw a cover from")
            rendered = cover.fake_render(prompt, out, width, height)
            rendered.update({"device": "fake", "seconds": round(time.time() - t0, 3)})
        else:
            if not cover.model_present(self.model_dir):
                raise FileNotFoundError(
                    f"FLUX.2 model dir not found: {self.model_dir} — set FLUX2_MODEL_PATH or install the model"
                )
            renderer = self._ensure_renderer()
            rendered = renderer.render(prompt, out, width=width, height=height, steps=steps, seed=seed, guidance=guidance)
        rendered.update(
            {
                "prompt": prompt,
                "seed": seed,
                "steps": steps,
                "guidance": guidance,
                "model": cover.MODEL_NAME,
                "fake": self.fake,
                "loadSeconds": round(self.renderer.load_seconds or 0.0, 2) if self.renderer else 0.0,
            }
        )
        return rendered


def _write(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(description="Cover-generator worker (JSON lines over stdio).")
    parser.add_argument("--fake-renderer", action="store_true", help="stdlib PNG fake — no torch, no weights")
    parser.add_argument("--model-dir", default="", help="FLUX.2 model directory (default assets/flux2/FLUX.2-klein-4B)")
    parser.add_argument("--idle-seconds", type=float, default=None, help="exit after this many idle seconds (0 disables)")
    args = parser.parse_args(argv)

    idle_seconds = args.idle_seconds
    if idle_seconds is None:
        try:
            idle_seconds = float(os.environ.get("AUDIO_COVER_IDLE_SECONDS", "900"))
        except ValueError:
            idle_seconds = 900.0

    worker = Worker(fake=args.fake_renderer, model_dir=args.model_dir or None)
    state = {"last": time.time(), "busy": False}

    def idle_watch() -> None:
        step = min(5.0, max(0.2, idle_seconds / 4.0)) if idle_seconds else 5.0
        while True:
            time.sleep(step)
            if idle_seconds and not state["busy"] and (time.time() - state["last"]) > idle_seconds:
                # Release the 15 GB model's memory; Node respawns on demand.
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
            elif cmd == "generate":
                result = worker.generate(req)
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
