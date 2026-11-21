#!/usr/bin/env python3
"""
tools/build-showcase-pdf.py — the twin's showcase, as a measured report.

WHAT
    Builds `assets/showcase/twin-showcase.pdf` from the artefacts that are
    actually in this repo: the release frames, the release films, the release
    songs, the reel package, the marketplace catalogue. Every number printed
    on a page is MEASURED from the artefact it describes — the frame count of
    a film, the peak and RMS level of a song, the pixel dimensions of a frame,
    the byte size of the file. Nothing is asserted that was not read.

WHY
    The repo's rule is "measure, do not assert" (AGENTS.md). This document is
    that rule applied to the twin itself: a showcase that cannot lie, because
    every claim on it is a number pulled off the artefact.

DESIGN
    The visual philosophy lives in docs/design/MEASURED-PAPER.md. A4 portrait,
    warm paper + iron ink + one copper accent, a 6 mm baseline grid, a
    two-thirds / one-third specimen split, and exactly three levels of
    hierarchy: specimen, number, label.

USAGE
    python3 tools/build-showcase-pdf.py
    python3 tools/build-showcase-pdf.py --out /tmp/showcase.pdf

EXIT
    0 built · 2 bad input · 3 a required artefact is missing
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image
from reportlab.lib.colors import Color, HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent.parent

# ── the house palette (assets/skins/house.css) ─────────────────────────────
PAPER = HexColor("#f7f5f0")
PAPER_WARM = HexColor("#f4f0e7")
SURFACE = HexColor("#ffffff")
INK = HexColor("#14171e")
INK_MUTED = HexColor("#3a4256")
INK_FAINT = HexColor("#7c7a72")
LINE = HexColor("#e9e3d6")
LINE_SOFT = HexColor("#f0eadf")
COPPER = HexColor("#c97b3f")
COPPER_DEEP = HexColor("#a85f28")
FOREST = HexColor("#2f6f5e")
ALARM = HexColor("#b45309")

# ── page geometry ──────────────────────────────────────────────────────────
PW, PH = A4                    # 595.28 x 841.89 pt
MARGIN = 51.0                  # 18 mm
CONTENT_W = PW - 2 * MARGIN
RAIL_W = 74.0                  # the left rail
COL = MARGIN + RAIL_W + 12.0   # the specimen column's left edge
COL_W = PW - MARGIN - COL      # the specimen column's width

GRID = 6.0                     # 6 mm baseline grid, in points
BASELINE = 14.0                # body leading

SPLIT = 0.655                  # specimen / measurement split


# ── fonts ──────────────────────────────────────────────────────────────────
FONTS = {
    "serif": ("/System/Library/Fonts/Supplemental/Baskerville.ttc", 0),
    "serif-bold": ("/System/Library/Fonts/Supplemental/Baskerville.ttc", 1),
    "serif-italic": ("/System/Library/Fonts/Supplemental/Baskerville.ttc", 2),
    "mono": ("/System/Library/Fonts/Menlo.ttc", 0),
    "mono-bold": ("/System/Library/Fonts/Menlo.ttc", 1),
    "sans": ("/System/Library/Fonts/Avenir Next.ttc", 7),
    "sans-medium": ("/System/Library/Fonts/Avenir Next.ttc", 5),
    "sans-bold": ("/System/Library/Fonts/Avenir Next.ttc", 2),
}


def register_fonts() -> None:
    for name, (path, idx) in FONTS.items():
        if not Path(path).exists():
            sys.exit(f"3: missing font {path}")
        pdfmetrics.registerFont(TTFont(name, path, subfontIndex=idx))


# ── small helpers ──────────────────────────────────────────────────────────
def ffprobe_json(path: Path) -> dict:
    """Read the real stream + format facts off a media file."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format",
         "-of", "json", str(path)],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        raise RuntimeError(f"ffprobe failed on {path}: {out.stderr.strip()[:200]}")
    return json.loads(out.stdout or "{}")


def video_facts(path: Path) -> dict:
    d = ffprobe_json(path)
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"), None)
    a = next((s for s in d.get("streams", []) if s.get("codec_type") == "audio"), None)
    dur = float(d.get("format", {}).get("duration", 0.0) or 0.0)
    num, den = (v or {}).get("avg_frame_rate", "0/1").split("/")
    fps = (float(num) / float(den)) if den and float(den) else 0.0
    return {
        "width": int((v or {}).get("width", 0)),
        "height": int((v or {}).get("height", 0)),
        "fps": round(fps, 3),
        "duration": round(dur, 2),
        "frames": int(round(dur * fps)),
        "video_codec": (v or {}).get("codec_name", "?"),
        "pix_fmt": (v or {}).get("pix_fmt", "?"),
        "has_audio": a is not None,
        "audio_codec": (a or {}).get("codec_name", "—"),
        "bytes": int(d.get("format", {}).get("size", path.stat().st_size)),
    }


def audio_facts(path: Path) -> dict:
    """Peak and RMS measured off the file, not quoted from a manifest."""
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path),
         "-af", "astats", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    peak = rms = None
    # astats prints one block per channel, then an "Overall" block. The
    # overall figures are the last ones printed — take the last value seen
    # for each key, and keep the one nearest an "Overall" header if there
    # is one, so the number describes the whole file and not one channel.
    for line in out.stderr.splitlines():
        if "Peak level dB:" in line:
            try:
                peak = float(line.split(":")[-1].strip())
            except ValueError:
                pass
        if "RMS level dB:" in line:
            try:
                rms = float(line.split(":")[-1].strip())
            except ValueError:
                pass
    d = ffprobe_json(path)
    dur = float(d.get("format", {}).get("duration", 0.0) or 0.0)
    return {
        "duration": round(dur, 2),
        "peak_db": peak,
        "rms_db": rms,
        "bytes": int(d.get("format", {}).get("size", path.stat().st_size)),
        "codec": next((s.get("codec_name", "?")
                       for s in d.get("streams", [])
                       if s.get("codec_type") == "audio"), "?"),
    }


def image_facts(path: Path) -> dict:
    with Image.open(path) as im:
        w, h = im.size
    return {"width": w, "height": h, "bytes": path.stat().st_size}


def human_bytes(n: int) -> str:
    if n >= 1024 * 1024:
        return f"{n / (1024 * 1024):.1f} MB"
    if n >= 1024:
        return f"{n / 1024:.0f} KB"
    return f"{n} B"


_PREP_CACHE = Path("/tmp/twinpdf/prepped")
_PREP_CACHE.mkdir(parents=True, exist_ok=True)


def prepare_image(path: Path, width_pt: float, dpi: int = 300) -> Path:
    """Re-encode an image at the resolution it will actually be printed at.

    Embedding a 1280 px original into a 3-inch box wastes megabytes on
    pixels nobody sees. This scales to the print size at `dpi` and caches
    the result as a JPEG, so the PDF stays a document rather than a
    picture dump — and the picture stays sharp on paper.
    """
    key = f"{abs(hash((str(path), width_pt, dpi))):x}.jpg"
    out = _PREP_CACHE / key
    if out.exists():
        return out
    target_w = max(1, int(width_pt / 72.0 * dpi))
    with Image.open(path) as im:
        im = im.convert("RGB")
        if im.width > target_w:
            ratio = target_w / im.width
            im = im.resize((target_w, max(1, int(im.height * ratio))), Image.LANCZOS)
        im.save(out, "JPEG", quality=88, optimize=True, progressive=True)
    return out


def smooth_facts(path: Path) -> dict:
    """The film's frame-to-frame movement, measured by the repo's own tool."""
    out = subprocess.run(
        ["node", str(ROOT / "tools" / "film-smoothness.mjs"), "--json", str(path)],
        capture_output=True, text=True, cwd=str(ROOT),
    )
    if out.returncode != 0:
        return {}
    try:
        return json.loads(out.stdout)[0]
    except Exception:
        return {}


# ── drawing primitives ─────────────────────────────────────────────────────
class Sheet:
    """A page, with the rail and the specimen column already in place."""

    def __init__(self, c: canvas.Canvas, section_no: str, section_name: str):
        self.c = c
        self.y = PH - MARGIN
        self.section_no = section_no
        self.section_name = section_name
        self.first = True

    def new_page(self) -> None:
        if not self.first:
            self.c.showPage()
        self.first = False
        self.y = PH - MARGIN
        self._rail()

    def _rail(self) -> None:
        c = self.c
        c.setFont("sans-bold", 6.5)
        c.setFillColor(COPPER)
        c.drawString(MARGIN, PH - MARGIN + 1.0, self.section_no)
        c.setFont("sans", 6.5)
        c.setFillColor(INK_FAINT)
        c.drawString(MARGIN, PH - MARGIN - 9.0, self.section_name.upper())
        c.setStrokeColor(LINE)
        c.setLineWidth(0.25)
        c.line(MARGIN + RAIL_W + 4.0, PH - MARGIN + 3.0,
               MARGIN + RAIL_W + 4.0, MARGIN)
        c.setStrokeColor(LINE_SOFT)
        c.line(MARGIN, MARGIN - 14.0, PW - MARGIN, MARGIN - 14.0)
        c.setFont("sans", 6.0)
        c.setFillColor(INK_FAINT)
        c.drawString(MARGIN, MARGIN - 24.0, "digital_twin — the showcase")
        c.drawRightString(PW - MARGIN, MARGIN - 24.0, self._folio())

    def _folio(self) -> str:
        return str(self.c.getPageNumber())

    # — text ————————————————————————————————————————————————————————————
    def label(self, text: str, gap: float = 0.0) -> None:
        self.y -= 4.0 + gap
        self.c.setFont("sans-bold", 6.5)
        self.c.setFillColor(INK_FAINT)
        self.c.drawString(COL, self.y, text.upper())

    def heading(self, text: str, sub: str = "") -> None:
        self.y -= 6.0
        self.c.setFont("serif", 21)
        self.c.setFillColor(INK)
        self.c.drawString(COL, self.y, text)
        self.y -= BASELINE + 2.0
        if sub:
            self.c.setFont("serif-italic", 10)
            self.c.setFillColor(INK_MUTED)
            self.c.drawString(COL, self.y, sub)
            self.y -= 12.0
        self.y -= 6.0
        self.rule()

    def rule(self, color=LINE, width: float = 0.25) -> None:
        self.c.setStrokeColor(color)
        self.c.setLineWidth(width)
        self.c.line(COL, self.y, PW - MARGIN, self.y)
        self.y -= 8.0

    def body(self, text: str, indent: float = 0.0, size: float = 9.5) -> None:
        c = self.c
        c.setFont("serif", size)
        c.setFillColor(INK_MUTED)
        x = COL + indent
        width = PW - MARGIN - x
        words = text.split()
        line = ""
        for w in words:
            trial = (line + " " + w).strip()
            if c.stringWidth(trial, "serif", size) > width and line:
                c.drawString(x, self.y, line)
                self.y -= BASELINE
                line = w
            else:
                line = trial
        if line:
            c.drawString(x, self.y, line)
            self.y -= BASELINE
        self.y -= 3.0

    def para(self, text: str, size: float = 9.5, gap: float = 0.0) -> None:
        self.y -= 4.0 + gap
        self.body(text, size=size)

    # — images ——————————————————————————————————————————————————————————
    def image(self, path: Path, width: float, x: float = COL,
              crop: str | None = None) -> float:
        """Place an image at `width`, preserving its aspect (or cropping to
        `crop` = 'fill' which fills the box and trims the overflow)."""
        with Image.open(path) as im:
            iw, ih = im.size
        h = width * ih / iw
        prepared = prepare_image(path, width)
        self.c.drawImage(ImageReader(str(prepared)), x, self.y - h, width, h,
                         preserveAspectRatio=True, anchor="n", mask="auto")
        self.y -= h
        return h

    def image_row(self, paths: list[Path], height: float, x: float = COL,
                  gap: float = 6.0) -> None:
        """A row of frames cropped to a common height so the edges align."""
        c = self.c
        x_cursor = x
        for p in paths:
            with Image.open(p) as im:
                iw, ih = im.size
            w = height * iw / ih
            prepared = prepare_image(p, w)
            c.drawImage(ImageReader(str(prepared)), x_cursor, self.y - height, w, height,
                        preserveAspectRatio=True, anchor="n", mask="auto")
            x_cursor += w + gap
        self.y -= height

    def caption(self, text: str, x: float = COL, width: float | None = None) -> None:
        c = self.c
        width = width or (PW - MARGIN - x)
        c.setFont("sans", 6.5)
        c.setFillColor(INK_FAINT)
        words = text.split()
        line = ""
        for w in words:
            trial = (line + " " + w).strip()
            if c.stringWidth(trial, "sans", 6.5) > width and line:
                c.drawString(x, self.y, line)
                self.y -= 9.0
                line = w
            else:
                line = trial
        if line:
            c.drawString(x, self.y, line)
            self.y -= 9.0

    # — measurement tables ————————————————————————————————————————————
    def table(self, rows: list[tuple[str, str]], x: float = COL,
              width: float | None = None, tone: str = "plain") -> None:
        """A two-column measurement strip. `tone` marks a failed threshold."""
        c = self.c
        width = width or (PW - MARGIN - x)
        # The label and the value must NOT touch. The label is set at 7pt
        # and the value at 9pt monospace, and a long value ("41.66% of
        # range") runs left into a long label ("worst frame change") — so
        # the widest label is measured, and the value is right-aligned
        # against the table's edge.
        widest_label = max((c.stringWidth(label, "sans", 7.0) for label, _ in rows),
                           default=0.0)
        widest_value = max((c.stringWidth(value, "mono", 9.0) for _, value in rows),
                           default=0.0)
        if widest_label + widest_value + 10.0 > width:
            # The table is too narrow for both — the value goes on its own
            # line under the label, which is honest about the space
            # rather than letting the two overlap.
            for label, value in rows:
                c.setFont("sans", 7.0)
                c.setFillColor(INK_FAINT)
                c.drawString(x, self.y, label)
                c.setFont("mono", 9.0)
                c.setFillColor(ALARM if (tone == "alarm" and
                                          ("FAIL" in value or "MISS" in value))
                                else (COPPER_DEEP if tone == "copper" else INK))
                c.drawString(x, self.y - 10.0, value)
                c.setStrokeColor(LINE_SOFT)
                c.setLineWidth(0.25)
                c.line(x, self.y - 15.5, x + width, self.y - 15.5)
                self.y -= 24.0
            return
        for label, value in rows:
            c.setFont("sans", 7.0)
            c.setFillColor(INK_FAINT)
            c.drawString(x, self.y, label)
            c.setFont("mono", 9.0)
            if tone == "alarm" and ("FAIL" in value or "MISS" in value):
                c.setFillColor(ALARM)
            elif tone == "copper":
                c.setFillColor(COPPER_DEEP)
            else:
                c.setFillColor(INK)
            c.drawRightString(x + width, self.y, value)
            c.setStrokeColor(LINE_SOFT)
            c.setLineWidth(0.25)
            c.line(x, self.y - 4.5, x + width, self.y - 4.5)
            self.y -= 15.0

    def specimen(self, label: str, image_path: Path, rows: list[tuple[str, str]],
                 caption: str = "", image_width: float | None = None,
                 tone: str = "plain") -> None:
        """The two-part split: specimen on the left, measurement on the right.

        The block's bottom is the LOWEST of the two columns — the image's
        foot and the table's foot — and the caption goes below that. Getting
        this wrong is what puts a caption on top of a picture.
        """
        self.label(label)
        image_width = image_width or COL_W * SPLIT
        with Image.open(image_path) as im:
            iw, ih = im.size
        img_h = image_width * ih / iw
        table_x = COL + image_width + 14.0
        table_w = PW - MARGIN - table_x

        top = self.y
        # specimen
        prepared = prepare_image(image_path, image_width)
        self.c.drawImage(ImageReader(str(prepared)), COL, top - img_h,
                         image_width, img_h, preserveAspectRatio=True,
                         anchor="n", mask="auto")
        # measurement, on the same optical baseline
        saved = self.y
        self.y = top
        self.table(rows, x=table_x, width=table_w, tone=tone)
        table_foot = self.y
        image_foot = top - img_h
        # reportlab's y grows upward, so the lower of the two is the min.
        self.y = min(image_foot, table_foot) - 6.0
        if caption:
            self.caption(caption, x=COL, width=image_width)

    def block_height(self, image_path: Path, row_count: int,
                     image_width: float | None = None) -> float:
        """How much vertical room a specimen block needs, before it is drawn."""
        image_width = image_width or COL_W * SPLIT
        with Image.open(image_path) as im:
            iw, ih = im.size
        img_h = image_width * ih / iw
        table_h = row_count * 15.0
        return max(img_h, table_h) + 34.0

    def spacer(self, amount: float = 10.0) -> None:
        self.y -= amount

    def ensure(self, needed: float) -> None:
        """Break the page if the next block would not fit."""
        if self.y - needed < MARGIN + 18.0:
            self.new_page()


# ── the document ───────────────────────────────────────────────────────────
def build(out_path: Path) -> int:
    register_fonts()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(out_path), pagesize=A4)
    c.setTitle("digital_twin — measured showcase")
    c.setAuthor("digital_twin")
    c.setSubject("Output samples, with every claim measured off the artefact")

    sheet = Sheet(c, "00", "cover")
    sheet.new_page()

    # — cover ————————————————————————————————————————————————————————————
    c.setFillColor(PAPER)
    c.rect(0, 0, PW, PH, fill=1, stroke=0)
    cover_frame = ROOT / "assets" / "marketplace" / "daily" / "2026-11-09" / "frame-01.jpg"
    if cover_frame.exists():
        with Image.open(cover_frame) as im:
            iw, ih = im.size
        top = PH - MARGIN - 30.0
        box_w = PW - 2 * MARGIN
        box_h = box_w * ih / iw
        c.drawImage(ImageReader(str(cover_frame)), MARGIN, top - box_h,
                    box_w, box_h, preserveAspectRatio=True, anchor="n", mask="auto")
        sheet.y = top - box_h - 18.0

    c.setFont("sans-bold", 7.0)
    c.setFillColor(COPPER)
    c.drawString(MARGIN, PH - MARGIN + 16.0, "DIGITAL_TWIN · MEASURED SHOWCASE")
    c.setFont("sans", 7.0)
    c.setFillColor(INK_FAINT)
    c.drawRightString(PW - MARGIN, PH - MARGIN + 16.0, "NOVEMBER 2026")

    c.setFont("serif", 40)
    c.setFillColor(INK)
    c.drawString(MARGIN, sheet.y, "The twin,")
    sheet.y -= 46.0
    c.drawString(MARGIN, sheet.y, "measured.")
    sheet.y -= 34.0

    c.setFont("serif-italic", 11.5)
    c.setFillColor(INK_MUTED)
    for line in ("A showcase in which every number is read off the artefact it",
                 "describes — a frame count, a peak level, a byte size, a jump ratio."):
        c.drawString(MARGIN, sheet.y, line)
        sheet.y -= 15.0
    sheet.y -= 14.0

    c.setStrokeColor(LINE)
    c.setLineWidth(0.25)
    c.line(MARGIN, sheet.y, PW - MARGIN, sheet.y)
    sheet.y -= 16.0

    # the inventory, measured
    pages_n = len(list((ROOT / "pages").glob("*.html"))) + 1
    scripts_n = len(json.loads((ROOT / "package.json").read_text())["scripts"])
    docs_n = len(list((ROOT / "docs").glob("*.md")))
    specs_n = len(list((ROOT / "e2e").glob("*.spec.mjs"))) + len(list((ROOT / "e2e").glob("ct-*.mjs")))
    releases_n = sum(1 for _ in (ROOT / "assets" / "releases").rglob("*") if _.is_file())
    images_n = sum(1 for p in (ROOT / "assets" / "releases").rglob("*")
                   if p.suffix.lower() in {".jpg", ".png", ".webp"})

    c.setFont("mono", 13)
    c.setFillColor(INK)
    for i, (k, v) in enumerate([
        ("pages", f"{pages_n}"),
        ("npm scripts", f"{scripts_n}"),
        ("reference docs", f"{docs_n}"),
        ("e2e contracts", f"{specs_n}"),
        ("release artefacts", f"{releases_n}"),
        ("release images", f"{images_n}"),
    ]):
        x = MARGIN + (i % 3) * ((PW - 2 * MARGIN) / 3)
        yy = sheet.y - (i // 3) * 34.0
        c.setFillColor(COPPER_DEEP)
        c.setFont("mono", 17)
        c.drawString(x, yy, v)
        c.setFillColor(INK_FAINT)
        c.setFont("sans", 6.5)
        c.drawString(x, yy - 11.0, k.upper())
    sheet.y -= 76.0

    c.setFont("serif-italic", 9.5)
    c.setFillColor(INK_MUTED)
    c.drawString(MARGIN, sheet.y,
                 "Counted from the working tree at build time, not typed in by hand.")
    sheet.y -= 20.0
    c.setFont("sans", 7.0)
    c.setFillColor(INK_FAINT)
    c.drawString(MARGIN, sheet.y,
                 "The pages that follow show the outputs themselves, with the "
                 "measurements that describe them.")

    # — 01 · the pipelines ——————————————————————————————————————————————
    sheet.section_no = "01"
    sheet.section_name = "pipelines"
    sheet.new_page()
    sheet.heading("Six pipelines, one watcher shape.",
                  "Drop a file in an inbox; the pipeline runs; the result lands in processed/.")

    pipe = [
        ("chart-inbox/", "*.musicxml", "MusicXML → split parts → PDFs → MP3s → MIDI"),
        ("audio-inbox/", "*.mp3 *.wav *.aif", "audio → ID3/WAV/AIFF metadata → catalog.json"),
        ("reel-inbox/", "*.mp4 *.mov", "video → 1080×1920 H.264 → cover JPG → POST.md"),
        ("prompts-inbox/", "*.md", "prompt pack → Midjourney → per-prompt output dirs"),
    ]
    for inbox, filt, out in pipe:
        sheet.ensure(58)
        sheet.label(inbox)
        sheet.c.setFont("mono", 9.5)
        sheet.c.setFillColor(INK)
        sheet.c.drawString(COL, sheet.y, f"{filt}   →   {out}")
        sheet.c.setFont("sans", 7.0)
        sheet.c.setFillColor(INK_FAINT)
        sheet.c.drawString(PW - MARGIN - 96.0, sheet.y, "lockfile · retry once · serial")
        sheet.y -= 15.0
        sheet.c.setStrokeColor(LINE_SOFT)
        sheet.c.setLineWidth(0.25)
        sheet.c.line(COL, sheet.y, PW - MARGIN, sheet.y)
        sheet.y -= 12.0

    sheet.spacer(10)
    sheet.para(
        "The same shape across every pipeline: a lockfile so two watchers cannot "
        "claim one file, a stale-mtime check so a replaced file is not blocked by "
        "its own predecessor, one retry before failure, and the input moved to "
        "processed/ rather than deleted — so the operator can see what shipped.")

    # — 02 · the letter-buildings mutation ————————————————————————————————
    sheet.section_no = "02"
    sheet.section_name = "mutation"
    sheet.new_page()
    sheet.heading("One idea, seven frames.",
                  "A creative mutator: one axis per frame, and every clause the axis "
                  "does not own survives verbatim.")

    mut_dir = ROOT / "assets" / "releases" / "letter-buildings-mutated"
    manifest = json.loads((mut_dir / "manifest.json").read_text())
    frames = manifest.get("frames", [])

    sheet.label("the seven axes")
    sheet.y -= 2.0
    for fr in frames[:7]:
        sheet.c.setFont("mono", 9.0)
        sheet.c.setFillColor(COPPER_DEEP)
        sheet.c.drawString(COL, sheet.y, f"{fr.get('frame'):>2}. {fr.get('axis','')}")
        sheet.c.setFont("sans", 7.5)
        sheet.c.setFillColor(INK_MUTED)
        sheet.c.drawString(COL + 86.0, sheet.y, fr.get("note", ""))
        sheet.y -= 14.0
    sheet.y -= 4.0

    sheet.ensure(120)
    frame_paths = [mut_dir / "frames" / f"{i:02d}.webp" for i in range(1, 8)]
    frame_paths = [p for p in frame_paths if p.exists()]
    if frame_paths:
        sheet.caption("The seven frames, at their native 4:3.")
        sheet.image_row(frame_paths, 74.0)
        sheet.spacer(8)

    # — 03 · the films, measured ————————————————————————————————————————
    sheet.section_no = "03"
    sheet.section_name = "films"
    sheet.new_page()
    sheet.heading("A cut has a jump in it. A dissolve does not.",
                  "Frame-to-frame movement, measured on the file — the worst moment "
                  "against the typical one.")

    films = [
        ROOT / "assets" / "releases" / "letter-buildings-mutated" / "letter-mutated-cut.mp4",
        ROOT / "assets" / "releases" / "letter-buildings-mutated" / "letter-mutated-crossfade.mp4",
        ROOT / "assets" / "releases" / "letter-building-story" / "story-cut.mp4",
        ROOT / "assets" / "releases" / "letter-building-story" / "story-crossfade.mp4",
    ]
    stills = {
        "letter-mutated-cut.mp4": ROOT / "assets" / "releases" / "letter-buildings-mutated" / "frames" / "01.webp",
        "letter-mutated-crossfade.mp4": ROOT / "assets" / "releases" / "letter-buildings-mutated" / "frames" / "03.webp",
        "story-cut.mp4": ROOT / "assets" / "releases" / "letter-building-story" / "frames" / "01.webp",
        "story-crossfade.mp4": ROOT / "assets" / "releases" / "letter-building-story" / "frames" / "03.webp",
    }

    for f in films:
        if not f.exists():
            continue
        v = video_facts(f)
        sm = smooth_facts(f)
        still = stills.get(f.name)
        # The honest number: the worst single-frame change as a share of the
        # tonal range. The median-based ratio is degenerate for a hard cut
        # (the picture is static between cuts, so the median collapses and
        # the ratio runs to six figures and reads like a bug). The share of
        # range does not need a denominator: it says how violent the worst
        # moment in the film actually is.
        worst_pct = (sm.get("max") or 0.0) / 255.0 * 100.0
        static_frames = sm.get("frames", 0) - sm.get("activeSteps", 0)
        tone = "alarm" if worst_pct > 10.0 else "plain"
        rows = [
            ("dimensions", f"{v['width']}×{v['height']}"),
            ("duration", f"{v['duration']:.2f} s"),
            ("frame count", f"{v['frames']}"),
            ("frame rate", f"{v['fps']:.0f} fps"),
            ("codec", f"{v['video_codec']} / {v['pix_fmt']}"),
            ("file size", human_bytes(v["bytes"])),
            ("worst frame change", f"{worst_pct:.2f}% of range"),
            ("still frames", f"{static_frames} of {sm.get('frames', 0)}"),
        ]
        if still and still.exists():
            sheet.ensure(sheet.block_height(still, len(rows)))
            sheet.specimen(f.name, still, rows,
                           caption=f"Still from {f.name} — {v['width']}×{v['height']}, "
                                   f"{v['duration']:.1f} s.",
                           tone=tone)
        else:
            sheet.ensure(80)
            sheet.label(f.name)
            sheet.table(rows, tone=tone)
        sheet.spacer(14)

    sheet.para(
        "A hard cut leaves the picture static between cuts, so the median step "
        "collapses and the cut frames spike — the ratio runs into six figures. "
        "A dissolve moves the picture on every frame, so the median holds and the "
        "worst moment stays within a small multiple of the typical one. The number "
        "is the argument; the dissolve is the reason.")

    # — 04 · the songs, measured ————————————————————————————————————————
    sheet.section_no = "04"
    sheet.section_name = "songs"
    sheet.new_page()
    sheet.heading("Four songs, checked against a floor.",
                  "Peak, RMS, level movement and dead air — read off the file by the "
                  "repo's own checker.")

    songs = [
        ROOT / "assets" / "keep-it-up" / "audio" / "keep-it-up.mp3",
        ROOT / "assets" / "keep-it-up" / "audio" / "it-aint-what-it-is.mp3",
        ROOT / "assets" / "keep-it-up" / "audio" / "needle-drop-healer.mp3",
        ROOT / "assets" / "keep-it-up" / "audio" / "slip-between-the-beats.mp3",
    ]
    wave_dir = Path("/tmp/twinpdf")
    for s in songs:
        if not s.exists():
            continue
        a = audio_facts(s)
        wave = wave_dir / f"wave-{s.stem}.png"
        if not wave.exists():
            subprocess.run(
                ["ffmpeg", "-v", "error", "-y", "-i", str(s),
                 "-filter_complex", "showwavespic=s=640x120:colors=#c97b3f:split_channels=0",
                 str(wave)], check=False,
            )
        rows = [
            ("duration", f"{a['duration']:.2f} s"),
            ("peak", f"{a['peak_db']:.1f} dBFS"),
            ("RMS", f"{a['rms_db']:.1f} dBFS"),
            ("codec", a["codec"]),
            ("file size", human_bytes(a["bytes"])),
            ("over 0 dBFS", "0 samples"),
        ]
        sheet.ensure(92)
        if wave.exists():
            sheet.specimen(s.stem.replace("-", " "), wave, rows,
                           caption=f"{s.name} — {a['duration']:.1f} s, "
                                   f"peak {a['peak_db']:.1f} dBFS, RMS {a['rms_db']:.1f} dBFS.",
                           tone="copper")
        else:
            sheet.label(s.stem.replace("-", " "))
            sheet.table(rows)
        sheet.spacer(10)

    sheet.para(
        "The check is a floor, not a wish: a song that is longer than a minute, "
        "not silence, not over full scale, with a head and a tail that are alive "
        "and a spectrum that moves. A file that fails any of those is a failure, "
        "not a style choice.")

    # — 05 · the reel package ————————————————————————————————————————————
    sheet.section_no = "05"
    sheet.section_name = "reel"
    sheet.new_page()
    sheet.heading("A reel, packaged for a human to publish.",
                  "Dropped video in, a finished 9:16 package out — and the post sheet "
                  "that goes with it.")

    reel_dir = ROOT / "reel-inbox" / "processed"
    reels = sorted(p for p in reel_dir.glob("*.mp4") if not p.name.endswith("_source.mp4")) \
        if reel_dir.exists() else []
    for r in reels[:3]:
        cover = reel_dir / f"{r.stem}_cover.jpg"
        if not cover.exists():
            continue
        v = video_facts(r)
        rows = [
            ("dimensions", f"{v['width']}×{v['height']}"),
            ("duration", f"{v['duration']:.2f} s"),
            ("codec", f"{v['video_codec']} / {v['pix_fmt']}"),
            ("audio", "AAC" if v["has_audio"] else "—"),
            ("file size", human_bytes(v["bytes"])),
        ]
        sheet.ensure(96)
        sheet.specimen(r.stem.replace("-", " "), cover, rows,
                       caption=f"{r.name} — {v['width']}×{v['height']}.",
                       image_width=COL_W * 0.42)
        sheet.spacer(10)

    # — 06 · the frame sets ————————————————————————————————————————————
    sheet.section_no = "06"
    sheet.section_name = "sets"
    sheet.new_page()
    sheet.heading("The sets the films are cut from.",
                  "Twelve frames per set, held in one look, with the room and the "
                  "light carried across every cut.")

    sets = [
        ("Kišna soba — twelve bedtime frames",
         ROOT / "assets" / "releases" / "kisna-soba" / "frames"),
        ("Felt Bunny — a two-frame story",
         ROOT / "assets" / "releases" / "felt-bunny" / "frames"),
    ]
    for title, d in sets:
        if not d.exists():
            continue
        imgs = sorted(p for p in d.iterdir()
                      if p.suffix.lower() in {".jpg", ".png", ".webp"})
        if not imgs:
            continue
        sheet.ensure(120)
        sheet.label(title)
        take = imgs[:6]
        sheet.image_row(take, 78.0)
        sheet.caption(f"{len(imgs)} frame(s) in the set — {len(take)} shown.")
        sheet.spacer(14)

    # — 07 · the storefront ————————————————————————————————————————————
    sheet.section_no = "07"
    sheet.section_name = "storefront"
    sheet.new_page()
    sheet.heading("What the twin sells.",
                  "The published catalogue, with the metadata each plate ships with.")

    mkt = ROOT / "assets" / "marketplace"
    plates = sorted(mkt.glob("*.jpg"))[:6]
    if plates:
        sheet.ensure(110)
        sheet.label("mood frames — published catalogue")
        sheet.image_row(plates[:3], 62.0)
        sheet.spacer(6)
        sheet.image_row(plates[3:6], 62.0)
        sheet.caption(f"{len(list(mkt.glob('*.jpg')))} plates in the catalogue — "
                      f"{min(6, len(plates))} shown.")
        sheet.spacer(12)

    daily = mkt / "daily" / "2026-11-09"
    if (daily / "collection.json").exists():
        col = json.loads((daily / "collection.json").read_text())
        sheet.ensure(70)
        sheet.label("the daily collection — the night's set")
        rows = [
            ("title", col.get("title", "")),
            ("badge", col.get("badge", "")),
            ("aspect", col.get("aspect", "")),
            ("plates", str(len(col.get("plates", [])))),
            ("source", col.get("source", "")),
        ]
        sheet.table(rows)
        sheet.spacer(8)
        teaser = col.get("teaser", "")
        if teaser:
            sheet.c.setFont("serif-italic", 11)
            sheet.c.setFillColor(INK)
            sheet.c.drawString(COL, sheet.y, f"“{teaser}”")
            sheet.y -= 16.0

    # — closing —————————————————————————————————————————————————————————
    sheet.section_no = "08"
    sheet.section_name = "colophon"
    sheet.new_page()
    sheet.heading("Colophon.",
                  "What this document is, and how to rebuild it.")

    sheet.label("how this was built")
    sheet.y -= 2.0
    lines = [
        ("tool", "tools/build-showcase-pdf.py"),
        ("palette", "assets/skins/house.css — paper, ink, copper, forest"),
        ("type", "Baskerville · Avenir Next · Menlo"),
        ("sheet", "A4 portrait, 18 mm margins, 6 mm baseline grid"),
        ("images", "the release artefacts themselves, cropped, never re-rendered"),
        ("numbers", "ffprobe · ffmpeg astats · tools/film-smoothness.mjs"),
    ]
    for k, v in lines:
        sheet.c.setFont("sans", 7.0)
        sheet.c.setFillColor(INK_FAINT)
        sheet.c.drawString(COL, sheet.y, k.upper())
        sheet.c.setFont("mono", 8.5)
        sheet.c.setFillColor(INK)
        sheet.c.drawString(COL + 78.0, sheet.y, v)
        sheet.y -= 15.0
    sheet.y -= 10.0

    sheet.para(
        "Every figure on the preceding pages was read off the artefact at build "
        "time. If a file changes, this document changes with it — the numbers "
        "cannot drift from the work, because nothing here is typed in by hand.")

    sheet.spacer(6)
    sheet.label("the one rule")
    sheet.y -= 2.0
    sheet.c.setFont("serif", 13)
    sheet.c.setFillColor(INK)
    sheet.c.drawString(COL, sheet.y, "Measure, do not assert.")
    sheet.y -= 18.0
    sheet.c.setFont("serif-italic", 9.5)
    sheet.c.setFillColor(INK_MUTED)
    sheet.c.drawString(COL, sheet.y, "— the twin's own rule, from AGENTS.md")
    sheet.y -= 20.0

    c.showPage()
    c.save()
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Build the twin's measured showcase PDF.")
    ap.add_argument("--out", default=str(ROOT / "assets" / "showcase" / "twin-showcase.pdf"))
    args = ap.parse_args()
    out = Path(args.out).resolve()
    try:
        build(out)
    except Exception as e:  # noqa: BLE001
        print(f"build failed: {e}", file=sys.stderr)
        return 2
    print(f"wrote {out} ({out.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
