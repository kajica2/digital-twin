"""Render a QR matrix to a PNG, for the comparison harness.

Reads a matrix JSON (as written by tools/qr-extract.py) and writes a PNG
with a quiet zone, using Pillow — a completely independent renderer from
lib/twin-qr.test.js's hand-written one. Whatever this writes, macOS's
detector can read; so a matrix this renders but does not decode is a fault
in the MATRIX, not in the PNG.

    python3 tools/qr-render.py <matrix.json> <out.png> [scale]
"""
import json
import sys
from pathlib import Path

from PIL import Image


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: qr-render <matrix.json> <out.png> [scale]", file=sys.stderr)
        return 2
    data = json.loads(Path(sys.argv[1]).read_text())
    scale = int(sys.argv[3]) if len(sys.argv) > 3 else 6
    quiet = 4
    size = data["size"]
    dim = (size + quiet * 2) * scale
    img = Image.new("L", (dim, dim), 255)
    px = img.load()
    for r in range(size):
        for c in range(size):
            if data["modules"][r][c]:
                for dy in range(scale):
                    for dx in range(scale):
                        px[(c + quiet) * scale + dx, (r + quiet) * scale + dy] = 0
    img.save(sys.argv[2])
    print(f"wrote {sys.argv[2]} — {size}x{size} modules, scale {scale}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
