#!/usr/bin/env python3
"""lib/tripo — the LOCAL route: OpenAI Shap-E, offline, on CPU.

WHAT THIS IS
    The offline half of the 2D→3D story. Tripo (see `core.py`) is a
    cloud API — good quality, no local GPU, but it needs an account and
    it sends the picture away. Shap-E is the opposite: a ~1 GB
    transformer that runs on CPU, so a picture never leaves the
    machine.

WHY IT MATTERS HERE
    The obvious local alternatives (TRELLIS, Hunyuan3D, Stable Fast3D)
    need CUDA and 16–24 GB of VRAM. This machine is an Apple Silicon Mac
    with 8 GB of RAM, so they do not run at all. Shap-E does — slowly,
    but it does, and it needs no key and no network.

THE API, AS IT ACTUALLY IS
    Shap-E's public README points at notebooks, and the package's
    top-level namespace is EMPTY — `from shap_e import sampling` fails.
    The real entry points are:

        shap_e.diffusion.sample.sample_latents
        shap_e.diffusion.gaussian_diffusion.diffusion_from_config
        shap_e.models.download.load_model / load_config
        shap_e.util.image_util.load_image
        shap_e.rendering.mesh.render_mesh

    So this module owns that knowledge in one place, and the CLI does
    not have to know any of it.

USAGE
    python -m tripo_twin.shap_e <image> --out out.glb [--steps 64]

EXIT CODES
    0 ok · 2 bad input · 3 the model could not run
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional

__all__ = ["shap_e_available", "image_to_mesh", "check"]

REPO = Path(__file__).resolve().parent.parent.parent

# The weights land in the Hugging Face cache. Shap-E's checkpoint is
# ~1 GB — the "transmitter" is a CLIP ViT-L/14 encoder and the
# "image300M" is the diffusion model.
CHECKPOINT_HINT = "openai/shap-e"

# The cache directory, OUTSIDE the repository.
#
# Shap-E's own `default_cache_dir()` is `os.path.join(os.getcwd(),
# "shap_e_model_cache")` — it downloads the ~1 GB checkpoint into
# whatever directory the process happens to be in. Run the CLI from the
# repo root and it litters the repo root with a gigabyte of weights
# that then show up in `git status`.
#
# So the wrapper sets SHAP_E_CACHE_DIR before the download module is
# imported, and the cache lives with the other model caches.
def _cache_dir() -> Path:
    override = os.environ.get("SHAP_E_CACHE_DIR")
    if override:
        return Path(override).expanduser()
    return Path(os.path.expanduser("~/.cache/shap_e"))


def _configure_cache() -> Path:
    """Point shap-e's downloader at a cache outside the repo.

    Must run BEFORE `shap_e.models.download` is imported — that module
    reads the environment at import time.
    """
    cache = _cache_dir()
    cache.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("SHAP_E_CACHE_DIR", str(cache))
    return cache


def shap_e_available() -> bool:
    """Is the package importable at all?"""
    try:
        import shap_e.diffusion.sample  # noqa: F401, PLC0415

        return True
    except Exception:
        return False


def check() -> Dict[str, Any]:
    """What the local route can do: the package, torch, the device, the
    weights. Costs nothing but an import."""
    out: Dict[str, Any] = {
        "route": "local (Shap-E)",
        "shap_e": False,
        "torch": None,
        "mps": False,
        "device": "cpu",
        "weights_present": False,
        "error": None,
    }
    try:
        import torch  # noqa: PLC0415

        out["torch"] = torch.__version__
        out["mps"] = bool(getattr(torch.backends, "mps", None) and torch.backends.mps.is_available())
    except Exception as exc:
        out["error"] = f"torch is not importable: {exc}"
        return out
    if not shap_e_available():
        out["error"] = "shap-e is not installed in this venv"
        return out
    out["shap_e"] = True
    # The device: CUDA if there is one, else CPU. Shap-E's own notebook
    # picks `cuda if available else cpu`, and its kernels are written
    # for CUDA — so on a Mac it is CPU, not MPS.
    try:
        import torch  # noqa: PLC0415

        out["device"] = "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        pass
    # The weights are only present if the cache has them. Not a
    # failure — they download on first use.
    #
    # THE CACHE IS SHAP-E'S OWN, NOT HUGGING FACE'S. This looked in
    # ~/.cache/huggingface/hub and reported "weights_present: false"
    # while the 1.78 GB transmitter sat in the cache directory the
    # wrapper actually points at. Shap-E downloads from
    # openaipublic.azureedge.net into its OWN cache dir — the
    # `shap_e_model_cache` folder — so the Hugging Face cache is the
    # wrong place to look and never holds these files.
    #
    # So the check looks where the weights ACTUALLY land, and reports
    # WHICH ones it found rather than a bare boolean: the transmitter
    # and the diffusion model are separate downloads, and having one
    # is not having the other.
    cache = _cache_dir()
    out["cache"] = str(cache)
    present = []
    for name in ("transmitter.pt", "image_cond.pt", "transmitter_config.yaml", "diffusion_config.yaml"):
        p = cache / name
        if p.exists() and p.stat().st_size > 0:
            present.append(f"{name} ({p.stat().st_size // (1024 * 1024)} MB)")
    out["weights_present"] = bool(present)
    out["weights"] = present
    return out


def image_to_mesh(
    image: str | Path,
    out: str | Path,
    *,
    batch_size: int = 1,
    guidance_scale: float = 3.0,
    karras_steps: int = 64,
    render_size: int = 256,
    device: Optional[str] = None,
    log=print,
) -> Dict[str, Any]:
    """One image → one mesh file.

    The mesh is written as a PLY (Shap-E's own output format) and, when
    `trimesh` is available, ALSO as a GLB — because a PLY is a point
    cloud with faces, and most tools want a GLB.
    """
    src = Path(image).expanduser()
    dest = Path(out).expanduser()
    record: Dict[str, Any] = {
        "route": "local (Shap-E)",
        "image": str(src),
        "out": str(dest),
        "files": [],
        "mesh": None,
        "ok": False,
        "error": None,
    }

    if not src.exists():
        record["error"] = f"no such image: {src}"
        return record

    try:
        import torch  # noqa: PLC0415
        from shap_e.diffusion.gaussian_diffusion import diffusion_from_config  # noqa: PLC0415
        from shap_e.diffusion.sample import sample_latents  # noqa: PLC0415
        from shap_e.models.download import load_config, load_model  # noqa: PLC0415
        from shap_e.util.image_util import load_image  # noqa: PLC0415
    except Exception as exc:
        record["error"] = f"shap-e is not importable: {exc}"
        return record

    # The weights go to a cache OUTSIDE the repo. Shap-E's own default
    # is `os.getcwd()/shap_e_model_cache`, which litters whatever
    # directory the process was started in — run from the repo root and
    # a gigabyte of weights lands in the repo root and shows up in
    # `git status`.
    cache = _configure_cache()
    record["cache"] = str(cache)

    dev = device or ("cuda" if torch.cuda.is_available() else "cpu")
    record["device"] = dev
    try:
        log(f"[shap-e] loading the models on {dev} (first run downloads ~1 GB to {cache})")
        xm = load_model("transmitter", device=dev, cache_dir=str(cache))
        model = load_model("image300M", device=dev, cache_dir=str(cache))
        diffusion = diffusion_from_config(load_config("diffusion", cache_dir=str(cache)))

        # Shap-E wants the object on a TRANSPARENT background — the
        # notebook says so explicitly. A white background is read as
        # part of the object.
        log("[shap-e] loading the image")
        img = load_image(str(src))

        log(f"[shap-e] sampling ({batch_size} × {karras_steps} steps) — this is slow on CPU")
        latents = sample_latents(
            batch_size=batch_size,
            model=model,
            diffusion=diffusion,
            guidance_scale=guidance_scale,
            model_kwargs=dict(images=[img] * batch_size),
            progress=True,
            clip_denoised=True,
            use_fp16=(dev == "cuda"),
            use_karras=True,
            karras_steps=karras_steps,
            sigma_min=1e-3,
            sigma_max=160,
            s_churn=0,
        )

        # The mesh comes out of the LATENT, through the transmitter's
        # renderer.
        #
        # NOT via `shap_e.util.notebooks.decode_latent_mesh` — that
        # module imports `ipywidgets` at the top level, for the GIF
        # widget, so importing it for its mesh function pulls a
        # notebook dependency into a CLI. The function is four lines,
        # so it is inlined here and the dependency stays out.
        #
        # (Also: there is no `render_mesh` in the current package — the
        # older release's name was renamed. Measured, not guessed.)
        log("[shap-e] decoding the mesh")
        from shap_e.models.transmitter.base import Transmitter  # noqa: PLC0415
        from shap_e.util.collections import AttrDict  # noqa: PLC0415

        # The camera batch is copied from shap_e.util.notebooks rather
        # than imported from it — that module pulls `ipywidgets` in at
        # the top level for the GIF widget, and a CLI should not need
        # a notebook dependency. The body is unchanged: twenty cameras
        # panning around the object.
        import numpy as np  # noqa: PLC0415
        from shap_e.models.nn.camera import (  # noqa: PLC0415
            DifferentiableCameraBatch,
            DifferentiableProjectiveCamera,
        )

        def _pan_cameras(size: int, device):
            origins, xs, ys, zs = [], [], [], []
            for theta in np.linspace(0, 2 * np.pi, num=20):
                z = np.array([np.sin(theta), np.cos(theta), -0.5])
                z /= np.sqrt(np.sum(z**2))
                origins.append(-z * 4)
                x = np.array([np.cos(theta), -np.sin(theta), 0.0])
                xs.append(x)
                ys.append(np.cross(z, x))
                zs.append(z)
            return DifferentiableCameraBatch(
                shape=(1, len(xs)),
                flat_camera=DifferentiableProjectiveCamera(
                    origin=torch.from_numpy(np.stack(origins, axis=0)).float().to(device),
                    x=torch.from_numpy(np.stack(xs, axis=0)).float().to(device),
                    y=torch.from_numpy(np.stack(ys, axis=0)).float().to(device),
                    z=torch.from_numpy(np.stack(zs, axis=0)).float().to(device),
                    width=size,
                    height=size,
                    x_fov=0.7,
                    y_fov=0.7,
                ),
            )

        cameras = _pan_cameras(2, latents[0].device)
        encoder = xm.encoder if isinstance(xm, Transmitter) else xm
        decoded = xm.renderer.render_views(
            AttrDict(cameras=cameras),
            params=encoder.bottleneck_to_params(latents[0][None]),
            options=AttrDict(rendering_mode="stf", render_with_direction=False),
        )
        torch_mesh = decoded.raw_meshes[0]

        dest.parent.mkdir(parents=True, exist_ok=True)
        # The torch mesh carries vertices and faces as tensors; the
        # PLY writer wants numpy.
        verts = torch_mesh.verts.detach().cpu().numpy()
        faces = torch_mesh.faces.detach().cpu().numpy()
        if faces.ndim == 3:
            faces = faces[0]
        record["mesh"] = {"vertices": int(len(verts)), "faces": int(len(faces))}

        # Shap-E's own PLY writer.
        from shap_e.rendering.ply_util import write_ply  # noqa: PLC0415

        write_ply(dest, verts, faces)
        record["files"].append(str(dest))

        # A GLB too, when trimesh can do it — it is the format every
        # viewer takes.
        try:
            import trimesh  # noqa: PLC0415

            tm = trimesh.Trimesh(vertices=verts, faces=faces, process=False)
            glb = dest.with_suffix(".glb")
            tm.export(str(glb), file_type="glb")
            record["files"].append(str(glb))
            record["mesh"]["glb"] = str(glb)
            record["mesh"]["bounds"] = [[float(v) for v in row] for row in tm.bounds]
        except Exception as exc:
            record["glb_error"] = str(exc)

        record["ok"] = dest.exists() and dest.stat().st_size > 0
    except Exception as exc:
        record["error"] = str(exc)
        record["error_type"] = type(exc).__name__
    return record


def main(argv=None) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="shap-e", description="2D image → 3D mesh, locally and offline (OpenAI Shap-E)")
    p.add_argument("image", nargs="?", help="the source image")
    p.add_argument("--out", default="out.ply", help="where the mesh lands (default: out.ply)")
    p.add_argument("--steps", type=int, default=64, help="the diffusion steps (default: 64)")
    p.add_argument("--batch-size", type=int, default=1, help="how many variations (default: 1)")
    p.add_argument("--guidance", type=float, default=3.0, help="the guidance scale (default: 3.0)")
    p.add_argument("--render-size", type=int, default=256, help="the mesh resolution (default: 256)")
    p.add_argument("--check", action="store_true", help="report what the local route can do")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    args = p.parse_args(argv)

    if args.check:
        info = check()
        print(json.dumps(info, indent=2, default=str))
        return 0 if info["shap_e"] else 2

    if not args.image:
        p.print_help()
        return 2

    record = image_to_mesh(
        args.image,
        args.out,
        batch_size=args.batch_size,
        guidance_scale=args.guidance,
        karras_steps=args.steps,
        render_size=args.render_size,
    )
    print(json.dumps(record, indent=2, default=str))
    return 0 if record.get("ok") else 3


if __name__ == "__main__":
    raise SystemExit(main())
