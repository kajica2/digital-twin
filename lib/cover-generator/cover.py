#!/usr/bin/env python3
"""lib/cover-generator/cover.py — album-cover art from a track's tags.

Adapted from Pushkar1853/Cover-Generator (Apache-2.0, commit
3478a60bb2d1626549b08eb6d57ff71cc69a9862 — see LICENSE and README.md).

Upstream pipeline:  audio -> Whisper lyrics -> BART summary -> GPT-2 image
prompt -> Stable Diffusion (diffusers 0.11.1 / SD 1.5).

Here the input is the TAG CLOUD the Audio AI Tagger wrote to the file:
  1. tags -> build_prompt(tags, title): the "prompt from summary" stage,
     made deterministic (no GPT-2 download, no network) and tag-driven.
  2. prompt -> CoverRenderer (FLUX.2 klein-4B on Apple MPS/CPU), the
     repo's already-installed local image generator
     (lib/flux2-renderer), instead of the outdated SD 1.5 stack.
  3. the PNG is embedded into the tagged MP3 as ID3 APIC by
     lib/audio-ai-tagger (tagger.embed_cover), never touching the audio.

This module's prompt builder and fake renderer are PURE STDLIB so the tests
need no torch, no model weights and no network.
"""

from __future__ import annotations

import hashlib
import os
import struct
import time
import zlib
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

UPSTREAM_COMMIT = "3478a60bb2d1626549b08eb6d57ff71cc69a9862"
UPSTREAM_REPO = "https://github.com/Pushkar1853/Cover-Generator"

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
DEFAULT_MODEL_DIR = REPO / "assets" / "flux2" / "FLUX.2-klein-4B"
MODEL_NAME = "FLUX.2-klein-4B"

DEFAULT_WIDTH = 512
DEFAULT_HEIGHT = 512
# FLUX.2 klein is a step-wise distilled model (diffusers prints that guidance
# is ignored for it); 4 steps and 6 steps were both measured at ~76-78 s
# warm on MPS and produced near-identical images — the VAE/prompt encode
# dominates, not the denoise loop.
DEFAULT_STEPS = 4
DEFAULT_GUIDANCE = 3.5
DEFAULT_SEED = 0
MAX_TAGS = 8

# One art direction is picked deterministically from the tag cloud (so the
# same tags always get the same look, and different tag clouds differ).
STYLE_DIRECTIONS = [
    "dreamlike analogue collage",
    "bold minimalist geometric abstraction",
    "lush painterly landscape",
    "grainy 35mm film photograph",
    "surreal gouache illustration",
    "neon-lit night scene",
    "vintage screen-print texture",
    "soft pastel dreamscape",
]


def clean_tags(tags: Iterable[Any]) -> List[str]:
    clean: List[str] = []
    seen = set()
    for raw in tags or []:
        s = " ".join(str(raw).split())
        if not s:
            continue
        key = s.casefold()
        if key in seen:
            continue
        seen.add(key)
        clean.append(s)
    return clean


def style_for(tags: Iterable[Any]) -> str:
    clean = clean_tags(tags)
    key = "|".join(t.casefold() for t in clean)
    idx = int(hashlib.sha256(key.encode("utf-8")).hexdigest(), 16) % len(STYLE_DIRECTIONS)
    return STYLE_DIRECTIONS[idx]


def build_prompt(tags: Iterable[Any], title: str = "") -> str:
    """Turn the tag cloud into an album-cover image prompt.

    Deterministic: same tags -> same prompt. Raises ValueError when there are
    no tags at all — nothing to draw a cover from (the caller reports that
    instead of generating a generic image).

    The title is intentionally NOT pasted into the prompt, and the wording is
    tuned against lettering — MEASURED with the real FLUX.2 klein model:
      * quoting the album-track title drew the title as garbled lettering
        ("WATER — SINE WAVE (WHITE NOGAN MIX)");
      * genre tags + "vintage screen-print poster" drew garbled genre lettering
        ("ELECTLNIc DANCE MESIC", "HOUSE MESIC");
      * this wording ("sound cues set only the atmosphere and subject", "never
        write the sound cues or any title into the image", style named
        "screen-print texture" not "poster") produced a clean, text-free cover
        for the same genre tags.
    """
    clean = clean_tags(tags)
    if not clean:
        raise ValueError("no tags — nothing to draw a cover from")
    used = clean[:MAX_TAGS]
    style = style_for(used)
    return (
        f"Create a square album cover illustration. Let these sound cues set only the atmosphere and subject: {', '.join(used)}. "
        f"Art direction: {style}. "
        "One strong focal image, balanced composition, rich texture, cinematic lighting, "
        "studio-quality album artwork. "
        "The picture must contain absolutely no text, no letters, no words, no typography, "
        "no titles, no labels, no logo, no signature, no watermark, no border. "
        "Never write the sound cues or any title into the image."
    )


# ---------------------------------------------------------------------------
# fake renderer — a real PNG, written with stdlib only (tests, e2e, offline)
# ---------------------------------------------------------------------------

def _png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def solid_png_bytes(width: int, height: int, rgb: tuple) -> bytes:
    width = max(1, int(width))
    height = max(1, int(height))
    r, g, b = [max(0, min(255, int(c))) for c in (rgb + (0, 0, 0))[:3]]
    row = b"\x00" + bytes([r, g, b]) * width
    raw = row * height
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, 9))
        + _png_chunk(b"IEND", b"")
    )


def fake_color(prompt: str) -> tuple:
    h = hashlib.sha256(str(prompt).encode("utf-8")).digest()
    return (40 + h[0] % 180, 40 + h[1] % 180, 40 + h[2] % 180)


def fake_render(prompt: str, out: Path | str, width: int, height: int) -> Dict[str, Any]:
    out_path = Path(out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    data = solid_png_bytes(width, height, fake_color(prompt))
    out_path.write_bytes(data)
    return {"out": str(out_path.resolve()), "width": int(width), "height": int(height), "bytes": len(data)}


# ---------------------------------------------------------------------------
# the real renderer — FLUX.2 klein-4B via diffusers (lazy torch import)
# ---------------------------------------------------------------------------

def resolve_model_dir(model_dir: Optional[str] = None) -> Path:
    raw = model_dir or os.environ.get("FLUX2_MODEL_PATH") or str(DEFAULT_MODEL_DIR)
    return Path(raw).expanduser().resolve()


def model_present(model_dir: Path) -> bool:
    return (model_dir / "model_index.json").is_file() and (model_dir / "transformer").is_dir()


def pick_device() -> str:
    import torch

    if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class CoverRenderer:
    """Loads FLUX.2 klein-4B once and renders many square covers."""

    def __init__(self, model_dir: Optional[str] = None) -> None:
        self.model_dir = resolve_model_dir(model_dir)
        self.pipe = None
        self.device: Optional[str] = None
        self.load_seconds: Optional[float] = None

    @property
    def loaded(self) -> bool:
        return self.pipe is not None

    def load(self) -> None:
        if self.pipe is not None:
            return
        if not model_present(self.model_dir):
            raise FileNotFoundError(
                f"FLUX.2 model dir not found: {self.model_dir} — expected model_index.json + transformer/"
            )
        t0 = time.time()
        import torch
        from diffusers import Flux2KleinPipeline

        self.device = pick_device()
        if self.device == "mps":
            try:
                torch.mps.empty_cache()
            except Exception:
                pass
        # fp16 is the dtype the repo's flux2 renderer uses on Metal.
        self.pipe = Flux2KleinPipeline.from_pretrained(str(self.model_dir), torch_dtype=torch.float16).to(self.device)
        try:
            self.pipe.enable_attention_slicing()
        except Exception:
            pass
        self.load_seconds = time.time() - t0

    def render(
        self,
        prompt: str,
        out: Path | str,
        *,
        width: int = DEFAULT_WIDTH,
        height: int = DEFAULT_HEIGHT,
        steps: int = DEFAULT_STEPS,
        seed: int = DEFAULT_SEED,
        guidance: float = DEFAULT_GUIDANCE,
    ) -> Dict[str, Any]:
        self.load()
        import torch

        t0 = time.time()
        # FLUX wants dimensions on the /16 grid; round to the nearest 16.
        w = max(64, int(round(int(width) / 16.0)) * 16)
        h = max(64, int(round(int(height) / 16.0)) * 16)
        gen = torch.Generator(device="cpu").manual_seed(int(seed))
        img = self.pipe(
            prompt=prompt,
            height=h,
            width=w,
            num_inference_steps=max(1, int(steps)),
            guidance_scale=float(guidance),
            num_images_per_prompt=1,
            generator=gen,
        ).images[0]
        out_path = Path(out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        img.save(out_path)
        actual_w, actual_h = img.size
        return {
            "out": str(out_path.resolve()),
            "width": int(actual_w),
            "height": int(actual_h),
            "requestedWidth": int(width),
            "requestedHeight": int(height),
            "resized": (actual_w, actual_h) != (int(width), int(height)),
            "seconds": round(time.time() - t0, 2),
            "device": self.device,
            "bytes": out_path.stat().st_size,
        }
