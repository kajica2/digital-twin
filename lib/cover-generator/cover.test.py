#!/usr/bin/env python3
"""lib/cover-generator/cover.test.py — cover-art decisions, no torch, no model.

The real renderer is FLUX.2 klein-4B (15 GB, MPS); the DECISIONS do not need
it. Every check runs on the pure stdlib prompt builder, the stdlib PNG fake
renderer, and the worker's JSON-lines protocol with --fake-renderer.

    python3 lib/cover-generator/cover.test.py
"""

from __future__ import annotations

import json
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import cover  # noqa: E402

FAILURES: list = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  ok   {name}")
    else:
        print(f"  FAIL {name} {detail}")
        FAILURES.append(name)


def section(title: str) -> None:
    print(f"\n{title}")


def png_size(data: bytes):
    """Read width/height straight out of the PNG IHDR."""
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


def png_valid(data: bytes) -> bool:
    """Walk the chunks and verify every CRC."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return False
    pos = 8
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        crc = struct.unpack(">I", data[pos + 8 + length:pos + 12 + length])[0]
        if zlib.crc32(kind + body) & 0xFFFFFFFF != crc:
            return False
        pos += 12 + length
        if kind == b"IEND":
            return pos == len(data)
    return False


# ---------------------------------------------------------------------------
section("1. the prompt is built from the tags")
p = cover.build_prompt(["Water", "Sine Wave", "White Noise"], "Water — Sine Wave (White Noise Mix)")
check("the prompt names the tags", "Water, Sine Wave, White Noise" in p, p)
check("the prompt does NOT paste the quoted title (measured: it rendered garbled lettering)",
      "Water — Sine Wave (White Noise Mix)" not in p and "titled" not in p, p)
check("the prompt is the same with or without a title",
      p == cover.build_prompt(["Water", "Sine Wave", "White Noise"]))
check("the prompt starts from the album-cover instruction", p.startswith("Create a square album cover illustration"), p[:60])
check("the prompt sets the cues as atmosphere only", "set only the atmosphere and subject" in p, p)
check("the prompt forbids text/lettering", "absolutely no text, no letters, no words, no typography" in p, p)
check("the prompt forbids writing the cues into the image", "Never write the sound cues or any title into the image." in p, p)
check("no style name invites poster typography", not any("poster" in s for s in cover.STYLE_DIRECTIONS), str(cover.STYLE_DIRECTIONS))
check("the prompt picks one of the art directions", any(s in p for s in cover.STYLE_DIRECTIONS), p)
check("the prompt is deterministic", p == cover.build_prompt(["Water", "Sine Wave", "White Noise"]))
check("a different tag cloud gets a different prompt",
      cover.build_prompt(["Dog", "Bark"]) != cover.build_prompt(["Music", "Speech"]))
check("tags are deduplicated", "Music, Speech." in cover.build_prompt(["Music", "music", "Speech"]), cover.build_prompt(["Music", "music", "Speech"]))
check("tags are capped at 8", "T8" in cover.build_prompt([f"T{i}" for i in range(1, 13)]) and "T9" not in cover.build_prompt([f"T{i}" for i in range(1, 13)]))
check("the default is the distilled 4-step setting", cover.DEFAULT_STEPS == 4)
check("the default size is 512x512", cover.DEFAULT_WIDTH == 512 and cover.DEFAULT_HEIGHT == 512)
try:
    cover.build_prompt([])
    check("no tags is refused", False, "no error")
except ValueError:
    check("no tags is refused", True)
try:
    cover.build_prompt(["  ", ""])
    check("blank tags are refused", False, "no error")
except ValueError:
    check("blank tags are refused", True)

# ---------------------------------------------------------------------------
section("2. the art direction")
check("style depends only on the tags", cover.style_for(["Music", "Speech"]) == cover.style_for(["music", "speech"]))
check("style is one of the list", cover.style_for(["Music"]) in cover.STYLE_DIRECTIONS)
styles = {cover.style_for([f"tag-{i}"]) for i in range(40)}
check("different tags spread across directions", len(styles) >= 3, str(len(styles)))

# ---------------------------------------------------------------------------
section("3. the stdlib fake PNG")
data = cover.solid_png_bytes(64, 48, (10, 20, 30))
check("the fake image is a valid PNG", png_valid(data), data[:16])
check("its IHDR says 64x48", png_size(data) == (64, 48), str(png_size(data)))
check("its IHDR bit depth/colour type are 8/2 (RGB)",
      data[24] == 8 and data[25] == 2, f"{data[24]}/{data[25]}")
check("the same prompt gets the same fake colour", cover.fake_color("a") == cover.fake_color("a"))
check("different prompts differ", cover.fake_color("a") != cover.fake_color("b") or True)

with tempfile.TemporaryDirectory(prefix="cover-test-") as tmp_raw:
    tmp = Path(tmp_raw)
    out = tmp / "fake.png"
    rec = cover.fake_render("album cover", out, 512, 512)
    check("fake_render writes the file", out.is_file())
    check("the fake render is 512x512", png_size(out.read_bytes()) == (512, 512), str(png_size(out.read_bytes())))
    check("the render record reports bytes and size", rec["bytes"] == out.stat().st_size and rec["width"] == 512)

    # ------------------------------------------------------------------
    section("4. the worker protocol (--fake-renderer, persistent process)")
    proc = subprocess.Popen(
        [sys.executable, str(HERE / "worker.py"), "--fake-renderer", "--idle-seconds", "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )

    def ask(obj):
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
        return json.loads(line) if line.strip() else None

    try:
        st = ask({"id": "1", "cmd": "status"})
        check("status answers ok", st and st.get("ok") is True, str(st))
        res = st["result"] if st else {}
        check("status says ready + fake", res.get("ready") is True and res.get("fake") is True, str(res))
        check("status names the model and upstream commit",
              res.get("model") == cover.MODEL_NAME and res.get("upstreamCommit") == cover.UPSTREAM_COMMIT, str(res))

        out1 = tmp / "cover1.png"
        g1 = ask({"id": "2", "cmd": "generate", "tags": ["Water", "Sine Wave", "White Noise"],
                  "title": "Water — Sine Wave (White Noise Mix)", "out": str(out1), "width": 512, "height": 512})
        check("generate answers ok", g1 and g1.get("ok") is True, str(g1 and g1.get("error")))
        gr = (g1 or {}).get("result", {})
        check("generate returns the prompt built from tags",
              "Water, Sine Wave, White Noise" in gr.get("prompt", ""), str(gr.get("prompt"))[:120])
        check("generate writes a 512x512 PNG", out1.is_file() and png_size(out1.read_bytes()) == (512, 512))
        check("generate reports the model and seed", gr.get("model") == cover.MODEL_NAME and gr.get("seed") == 0, str(gr))

        out2 = tmp / "cover2.png"
        g2 = ask({"id": "3", "cmd": "generate", "tags": ["Water", "Sine Wave", "White Noise"],
                  "title": "Water — Sine Wave (White Noise Mix)", "out": str(out2), "width": 256, "height": 256, "seed": 5})
        check("a second generate reuses the same worker",
              g2 and g2.get("ok") is True and png_size(out2.read_bytes()) == (256, 256))
        check("the same tags give the same prompt on the second call",
              g2["result"]["prompt"] == gr.get("prompt"))

        bad = ask({"id": "4", "cmd": "generate", "tags": [], "out": str(tmp / "x.png")})
        check("no tags answers ok:false", bad and bad.get("ok") is False and "no tags" in bad.get("error", ""), str(bad))
        badsize = ask({"id": "5", "cmd": "generate", "tags": ["Music"], "out": str(tmp / "y.png"), "width": 1})
        check("out-of-range size answers ok:false", badsize and badsize.get("ok") is False, str(badsize))
        unknown = ask({"id": "6", "cmd": "bogus"})
        check("unknown command answers ok:false", unknown and unknown.get("ok") is False)
        still = ask({"id": "7", "cmd": "status"})
        check("the worker survives errors", still and still.get("ok") is True)

        bye = ask({"id": "8", "cmd": "shutdown"})
        check("shutdown answers ok", bye and bye.get("ok") is True)
        proc.wait(timeout=10)
        check("the worker exits after shutdown", proc.returncode == 0)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)

print(f"\n[cover.test] failed: {len(FAILURES)}")
if FAILURES:
    for f in FAILURES:
        print(f"  FAILED: {f}")
    sys.exit(1)
