# Image → 3D — two routes

> `lib/tripo` — turn one 2D picture into a 3D model. One route is the
> cloud (Tripo), one is local and offline (OpenAI Shap-E).

---

## The two routes

| | **Tripo** (cloud) | **Shap-E** (local) |
|---|---|---|
| quality | high — the current state of the art | good, dated (2023) |
| needs an account | yes | no |
| needs a GPU | no (it is a server) | no — CPU is fine, slowly |
| needs the network | yes | no, after the first run |
| the picture leaves the machine | **yes** | no |
| cost | credits | free |

Both are installed. Both are wrapped by the same CLI shape.

## Why not TRELLIS, Hunyuan3D or Stable Fast3D

Those are the good local models, and they all need **CUDA and 16–24 GB of
VRAM**. This machine is an Apple Silicon Mac with **8 GB of RAM and no
NVIDIA GPU**, so they do not run here — not slowly, not at all. (TRELLIS
has no usable pip package either: `trellis-3d` on PyPI ships the
pure-Python tree without the CUDA extensions.)

Shap-E is the local model that fits: ~1 GB of weights, CPU-capable, no
account.

## Install

```bash
uv venv lib/tripo/.venv --python 3.12
uv pip install --python lib/tripo/.venv/bin/python -e lib/tripo
# the local route's weights + deps (the git install needs setup.py's list)
uv pip install --python lib/tripo/.venv/bin/python \
  "shap-e @ git+https://github.com/openai/shap-e" \
  filelock Pillow fire humanize requests tqdm matplotlib scikit-image \
  scipy numpy blobfile "clip @ git+https://github.com/openai/CLIP.git" \
  trimesh pyyaml
```

The Shap-E deps are NOT optional: a `pip install` from git installs the
package but skips `setup.py`'s `install_requires`, so `import shap_e` fails
on `yaml` and then on `blobfile`, one at a time.

## Use

```bash
# the cloud route
export TRIPO_API_KEY=...            # or write it to ~/.tripo-api-key
lib/tripo/.venv/bin/python -m tripo_twin.cli check
lib/tripo/.venv/bin/python -m tripo_twin.cli convert <image> --out model.glb

# the local route
lib/tripo/.venv/bin/python -m tripo_twin.shap_e --check
lib/tripo/.venv/bin/python -m tripo_twin.shap_e <image> --out model.ply
```

The local route also writes a `.glb` beside the `.ply` when `trimesh` is
present — a PLY is a point cloud with faces, and most viewers want a GLB.

## The key never travels on a command line

The Tripo key is read from `TRIPO_API_KEY` first and then
`~/.tripo-api-key` (mode 0600). Both resolve **outside** the repository,
which is the same rule the repo's secrets guard enforces for every other
credential (`lib/secrets-guard.test.js` checks that every cookie and key
path resolves outside the tree). A key on a command line lands in the
shell history and in `ps` output.

## A task id is not a model

The Tripo backend waits for the task, downloads the model, and then
**probes the file** — its size, and its GLB header — before reporting
success. `ok: true` means a real mesh is on disk, not that an id came
back. That distinction is the whole reason the wrapper exists: the
submitter pattern in this repo treats "a job id came back" as proof, and
for a paid API that is a promise, not a file.

## What each route actually needs

**Tripo** — an API key from the Tripo console. The key is read from the
environment or `~/.tripo-api-key`; the CLI refuses to run without one and
says so.

**Shap-E** — nothing but the weights, which download on the first run
(~1.78 GB, from `openaipublic.azureedge.net`). The cache lives at
`~/.cache/shap_e`.

### The cache bug worth knowing about

Shap-E's own `default_cache_dir()` is:

```python
os.path.join(os.path.abspath(os.getcwd()), "shap_e_model_cache")
```

It downloads the weights into **whatever directory the process happens
to be in**. Run the CLI from the repo root and a gigabyte of weights
lands in the repo root and shows up in `git status`. The wrapper passes
an explicit `cache_dir` to every loader, so the cache is
`~/.cache/shap_e` — and `.gitignore` covers the stray directory too, for
anyone who imports `shap_e` directly.

### The API that is not the API

The published README points at notebooks, and the package's top-level
namespace is empty: `from shap_e import sampling` fails. The real entry
points are:

```python
from shap_e.diffusion.sample import sample_latents
from shap_e.diffusion.gaussian_diffusion import diffusion_from_config
from shap_e.models.download import load_model, load_config
from shap_e.util.image_util import load_image
```

and the mesh comes out of the latent through the transmitter's renderer.
The upstream notebook helper `decode_latent_mesh` lives in
`shap_e.util.notebooks`, which imports **`ipywidgets`** at the top level
for its GIF widget — so importing it from a CLI drags a notebook
dependency in. The wrapper inlines the four lines of it and copies the
twenty-camera batch, so no notebook dependency is needed.

Also: there is **no `render_mesh`** in the current package. The older
release's name was renamed. Measured, not guessed.

## Files

| File | Purpose |
|---|---|
| `lib/tripo/pyproject.toml` | The package. `tripo3d>=1.0.0,<2.0.0` (MIT). |
| `lib/tripo/src/tripo_twin/core.py` | The cloud route: key, balance, convert, probe. |
| `lib/tripo/src/tripo_twin/cli.py` | `check` / `convert` / `balance`. |
| `lib/tripo/src/tripo_twin/shap_e.py` | The local route: offline, CPU, PLY + GLB. |
| `lib/tripo/.venv/` | The venv (gitignored). |

## Attribution

- **Tripo** — [github.com/Tripo-Developer/tripo-python-sdk](https://github.com/Tripo-Developer/tripo-python-sdk), MIT. API v3 (`https://openapi.tripo3d.ai/v3`).
- **Shap-E** — [github.com/openai/shap-e](https://github.com/openai/shap-e), MIT. Weights from `openaipublic.azureedge.net/main/shap-e/`.
- **CLIP** — [github.com/openai/CLIP](https://github.com/openai/CLIP), MIT (the transmitter's encoder).
