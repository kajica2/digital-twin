"""Extract the module matrix from a QR PNG produced by another implementation.

The point is comparison: a from-scratch encoder is only trustworthy if its
output matches an independent one, module for module. So this reads a PNG
that macOS's Core Image produced and writes its grid to JSON, and the
comparison script diffs it against lib/twin-qr.js.

    python3 tools/qr-extract.py <png> <out.json>
"""
import json
import sys
from pathlib import Path

from PIL import Image


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: qr-extract <png> <out.json>", file=sys.stderr)
        return 2
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    img = Image.open(src).convert("L")
    w, h = img.size
    px = img.load()

    # The module size: the shortest run of dark pixels along a row.
    def dark(x, y):
        return px[x, y] < 128

    # Find the bounding box of the dark pixels.
    xs = [x for y in range(h) for x in range(w) if dark(x, y)]
    ys = [y for x in range(w) for y in range(h) if dark(x, y)]
    if not xs:
        print("no dark pixels", file=sys.stderr)
        return 1
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)

    # Count the dark runs along the middle row of the top-left finder to get
    # the module pitch: a finder is 7 modules wide.
    row = min_y + 1
    run = 0
    pitch = None
    x = min_x
    while x <= max_x:
        if dark(x, row):
            run += 1
        else:
            if run and run < 7 * 3:
                # The first run is one module wide (the finder's outer ring is
                # a single dark module), so the pitch is that run.
                if pitch is None:
                    pitch = run
                else:
                    pitch = min(pitch, run)
            run = 0
        x += 1
    if pitch is None:
        pitch = 1

    size = (max_x - min_x) // pitch + 1
    modules = []
    for r in range(size):
        row_bits = []
        for c in range(size):
            x = min_x + c * pitch + pitch // 2
            y = min_y + r * pitch + pitch // 2
            row_bits.append(1 if dark(x, y) else 0)
        modules.append(row_bits)

    dst.write_text(json.dumps({"size": size, "modules": modules}, indent=1))
    print(f"{size}x{size} matrix (pitch {pitch}px) -> {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
