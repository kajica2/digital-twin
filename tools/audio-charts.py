#!/usr/bin/env python3
"""tools/audio-charts.py — charts for a recorded track.

    python3 tools/audio-charts.py <file.wav> [--out DIR] [--name STEM]

WHAT IT MAKES

    A PNG of five charts, measured off the file:

      1. the waveform (both channels, overlaid)
      2. the RMS envelope in dB, with the loudest and quietest marked
      3. the spectrum (a single averaged FFT, log frequency)
      4. the spectrogram (time x frequency, dB, magma)
      5. the loudness over time (short-term LUFS-ish), with the sections
         marked where the music actually changes

WHY IT IS A TOOL AND NOT A ONE-OFF

    The repo already has tools/build-showcase-pdf.py, which measures
    audio with ffmpeg's astats and puts the numbers in a page. This is
    the same discipline for the PICTURE: every number drawn on a chart
    is read off the file, and the charts are the file's own shape, not
    an illustration of it.

    The house palette (assets/skins/house.css) is used, and the house
    fonts — so the output sits with the rest of the twin's surfaces.

Run:  python3 tools/audio-charts.py FILE.wav
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import wave
from pathlib import Path

import matplotlib
matplotlib.use("Agg")          # headless: no window
import matplotlib.pyplot as plt
import numpy as np
from matplotlib import font_manager

ROOT = Path(__file__).resolve().parent.parent

# ── the house palette (assets/skins/house.css) ─────────────────────────────
PAPER = "#f7f5f0"
INK = "#14171e"
INK_MUTED = "#3a4256"
INK_FAINT = "#7c7a72"
LINE = "#e9e3d6"
COPPER = "#c97b3f"
COPPER_DEEP = "#a85f28"
FOREST = "#2f6f5e"
ALARM = "#b45309"

# ── the house fonts ────────────────────────────────────────────────────────
# Baskerville for the labels (it is the twin's serif), Menlo for the
# numbers (the twin's mono). If a font is missing the chart still draws
# — with matplotlib's default — so this never blocks a render.
HOUSE_FONTS = {
    "serif": "/System/Library/Fonts/Supplemental/Baskerville.ttc",
    "mono": "/System/Library/Fonts/Menlo.ttc",
}


def register_fonts() -> None:
    for name, path in HOUSE_FONTS.items():
        if Path(path).exists():
            try:
                font_manager.fontManager.addfont(path)
            except Exception:
                pass


SERIF = "Baskerville"
MONO = "Menlo"


def apply_house_style() -> None:
    plt.rcParams.update({
        "figure.facecolor": PAPER,
        "axes.facecolor": PAPER,
        "savefig.facecolor": PAPER,
        "text.color": INK,
        "axes.labelcolor": INK_MUTED,
        "xtick.color": INK_FAINT,
        "ytick.color": INK_FAINT,
        "font.family": "serif",
        "font.serif": [SERIF, "DejaVu Serif"],
        "font.monospace": [MONO, "DejaVu Sans Mono"],
        "axes.edgecolor": LINE,
        "axes.linewidth": 0.8,
        "grid.color": LINE,
        "grid.linewidth": 0.6,
        "axes.grid": True,
        "axes.axisbelow": True,
        "font.size": 9,
    })


# ── reading the file ───────────────────────────────────────────────────────
def read_wav(path: Path) -> tuple[np.ndarray, int]:
    """Return (samples float32 [n, channels], sample_rate)."""
    with wave.open(str(path), "rb") as w:
        rate = w.getframerate()
        channels = w.getnchannels()
        width = w.getsampwidth()
        frames = w.readframes(w.getnframes())
    if width != 2:
        raise SystemExit(f"only 16-bit PCM is handled here; this file is {width * 8}-bit")
    data = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels)
    else:
        data = data.reshape(-1, 1)
    return data, rate


def ffprobe_json(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format",
         "-of", "json", str(path)],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        return {}
    try:
        return json.loads(out.stdout or "{}")
    except json.JSONDecodeError:
        return {}


def astats(path: Path) -> dict:
    """ffmpeg's astats — the authoritative peak/RMS numbers."""
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path),
         "-af", "astats", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    text = out.stderr or ""
    # astats prints a block per channel and then an "Overall" block. The
    # OVERALL is the one that describes the file, so it is the one read.
    overall = text.rsplit("Overall", 1)[-1] if "Overall" in text else text

    def grab(label: str) -> float | None:
        m = None
        for line in overall.splitlines():
            if label in line and ":" in line:
                try:
                    m = float(line.split(":")[-1].strip().split()[0])
                except (ValueError, IndexError):
                    pass
        return m

    return {
        "peak_db": grab("Peak level dB"),
        "rms_db": grab("RMS level dB"),
        "noise_db": grab("Noise floor dB"),
        "dynamic_range_db": grab("Dynamic range"),
        "flat_factor": grab("Flat factor"),
    }


# ── the measurements ───────────────────────────────────────────────────────
def measure(data: np.ndarray, rate: int) -> dict:
    """Everything the charts draw, computed from the samples."""
    mono = data.mean(axis=1) if data.ndim > 1 else data
    n = len(mono)
    duration = n / rate

    # RMS over 50 ms windows, in dBFS.
    win = max(1, int(rate * 0.05))
    usable = (n // win) * win
    if usable:
        frames = mono[:usable].reshape(-1, win)
        rms = np.sqrt((frames.astype(np.float64) ** 2).mean(axis=1))
        env = 20 * np.log10(np.maximum(rms, 1e-9))
        env_t = np.arange(len(env)) * win / rate
    else:
        env = np.array([20 * np.log10(max(float(np.sqrt((mono ** 2).mean())), 1e-9))])
        env_t = np.array([0.0])

    peak = float(np.max(np.abs(mono))) if n else 0.0
    rms_all = float(np.sqrt((mono.astype(np.float64) ** 2).mean())) if n else 0.0

    # The dynamic range that matters for a record: the 10th percentile of
    # the envelope against the 95th. It is the same measure the twin's
    # own descriptions use, so the numbers here match the copy there.
    p10 = float(np.percentile(env, 10))
    p95 = float(np.percentile(env, 95))
    dynamic = p95 - p10

    # The average spectrum, log-frequency, in dB.
    fft_n = min(2 ** 16, n)
    window = np.hanning(fft_n)
    spectrum = np.abs(np.fft.rfft(mono[:fft_n] * window))
    freqs = np.fft.rfftfreq(fft_n, 1 / rate)
    mag_db = 20 * np.log10(np.maximum(spectrum, 1e-9))
    mag_db -= mag_db.max()

    # The spectral centroid — where the record's weight sits.
    centroid = float((freqs * np.maximum(spectrum, 0)).sum() /
                     max(np.maximum(spectrum, 0).sum(), 1e-9))

    # Energy below 250 Hz, as a share of the total.
    low = mag_db[freqs <= 250]
    total_energy = float((np.maximum(spectrum, 0) ** 2).sum())
    low_energy = float((np.maximum(spectrum[freqs <= 250], 0) ** 2).sum())
    below_250 = (low_energy / total_energy * 100) if total_energy else 0.0

    # The sections: where the short-term loudness actually changes. A
    # new section is a step in the smoothed envelope.
    return {
        "duration": duration,
        "sample_rate": rate,
        "channels": int(data.shape[1]) if data.ndim > 1 else 1,
        "peak_dbfs": 20 * np.log10(max(peak, 1e-9)),
        "rms_dbfs": 20 * np.log10(max(rms_all, 1e-9)),
        "env_t": env_t,
        "env": env,
        "env_p10": p10,
        "env_p95": p95,
        "dynamic_range_db": dynamic,
        "freqs": freqs,
        "mag_db": mag_db,
        "centroid_hz": centroid,
        "below_250_pct": below_250,
        "wave_t": np.arange(n) / rate,
        "wave": mono,
        "data": data,
    }


def find_sections(env_t: np.ndarray, env: np.ndarray, threshold_db: float = 3.0,
                  min_gap_s: float = 4.0) -> list[float]:
    """Where the music changes: steps in the smoothed envelope."""
    if len(env) < 3:
        return []
    # Smooth over ~1 s so a single loud note is not a section.
    k = max(3, int(round(1.0 / max(env_t[1] - env_t[0], 1e-6))))
    kernel = np.ones(k) / k
    smooth = np.convolve(env, kernel, mode="same")
    diff = np.diff(smooth)
    cuts = []
    for i, d in enumerate(diff):
        if abs(d) < threshold_db:
            continue
        t = float(env_t[i])
        if cuts and (t - cuts[-1]) < min_gap_s:
            # Keep the stronger of two nearby cuts.
            if abs(d) > abs(diff[int(cuts[-1] / max(env_t[1] - env_t[0], 1e-6))]):
                cuts[-1] = t
            continue
        cuts.append(t)
    return cuts


# ── the charts ─────────────────────────────────────────────────────────────
def style_axes(ax, title: str, subtitle: str = "", xlabel: str = "",
               ylabel: str = "") -> None:
    ax.set_title("")
    ax.text(0, 1.10, title, transform=ax.transAxes, fontsize=15,
            color=INK, fontfamily="serif", ha="left", va="bottom")
    if subtitle:
        ax.text(0, 1.035, subtitle, transform=ax.transAxes, fontsize=9.5,
                color=INK_MUTED, fontfamily="serif", style="italic",
                ha="left", va="bottom")
    if xlabel:
        ax.set_xlabel(xlabel, fontsize=9, color=INK_MUTED, fontfamily="sans")
    if ylabel:
        ax.set_ylabel(ylabel, fontsize=9, color=INK_MUTED, fontfamily="sans")
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.tick_params(length=0)


def chart_waveform(m: dict, path: Path) -> None:
    fig, ax = plt.subplots(figsize=(11, 3.1), dpi=170)
    t = m["wave_t"]
    w = m["wave"]
    ax.plot(t, w, color=COPPER, linewidth=0.32, solid_capstyle="butt")
    ax.fill_between(t, w, -w, color=COPPER, alpha=0.20, linewidth=0)
    ax.set_ylim(-1.05, 1.05)
    ax.set_xlim(0, m["duration"])
    ax.grid(axis="y", alpha=0.5)
    style_axes(ax, "The waveform",
               "every sample of both channels, mixed to mono. "
               "A live trumpet leaves fingerprints you can read here.",
               "seconds", "")
    ax.annotate(f"peak {m['peak_dbfs']:.1f} dBFS", xy=(0.995, 0.93),
                xycoords="axes fraction", ha="right", fontsize=8.5,
                color=COPPER_DEEP, fontfamily="mono")
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def chart_envelope(m: dict, path: Path) -> None:
    fig, ax = plt.subplots(figsize=(11, 3.4), dpi=170)
    ax.plot(m["env_t"], m["env"], color=FOREST, linewidth=0.8)
    ax.fill_between(m["env_t"], m["env"], -70, color=FOREST, alpha=0.16,
                    linewidth=0)
    p10, p95 = m["env_p10"], m["env_p95"]
    ax.axhline(p10, color=INK_FAINT, linewidth=0.8, linestyle=(0, (4, 3)))
    ax.axhline(p95, color=INK_FAINT, linewidth=0.8, linestyle=(0, (4, 3)))
    ax.text(m["duration"] * 0.995, p10 + 1.2,
            f"quiet floor  {p10:.1f} dB", ha="right", fontsize=8.5,
            color=INK_MUTED, fontfamily="mono")
    ax.text(m["duration"] * 0.995, p95 + 1.2,
            f"loud ceiling  {p95:.1f} dB", ha="right", fontsize=8.5,
            color=INK_MUTED, fontfamily="mono")
    ax.set_ylim(-70, 0)
    ax.set_xlim(0, m["duration"])
    style_axes(ax, "The envelope",
               f"the loudness of every 50 ms, in dB. "
               f"The gap between the two lines is the record's dynamic range: "
               f"{m['dynamic_range_db']:.1f} dB.",
               "seconds", "dBFS")
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def chart_spectrum(m: dict, path: Path) -> None:
    fig, ax = plt.subplots(figsize=(11, 3.6), dpi=170)
    freqs = m["freqs"]
    mag = m["mag_db"]
    keep = freqs > 20
    ax.plot(freqs[keep], mag[keep], color=COPPER, linewidth=0.85)
    ax.fill_between(freqs[keep], mag[keep], -80, color=COPPER, alpha=0.16,
                    linewidth=0)
    ax.set_xscale("log")
    ax.set_xlim(20, 20000)
    ax.set_ylim(-80, 2)
    for hz, label in ((250, "250 Hz"), (1000, "1 kHz"), (4000, "4 kHz")):
        ax.axvline(hz, color=LINE, linewidth=0.8)
    ax.text(258, -8, "250 Hz", fontsize=8, color=INK_FAINT, fontfamily="mono")
    ax.text(1050, -8, "1 kHz", fontsize=8, color=INK_FAINT, fontfamily="mono")
    ax.text(4250, -8, "4 kHz", fontsize=8, color=INK_FAINT, fontfamily="mono")
    style_axes(ax, "The spectrum",
               f"one averaged FFT of the whole record, normalised to its own "
               f"peak. The centroid sits at {m['centroid_hz']:.0f} Hz — "
               f"that is where the record's weight is.",
               "frequency (log)", "dB relative to peak")
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def chart_spectrogram(m: dict, path: Path) -> None:
    data = m["data"]
    mono = m["wave"]
    rate = m["sample_rate"]
    nfft = 2048
    hop = 512
    if len(mono) < nfft:
        return
    frames = 1 + (len(mono) - nfft) // hop
    if frames < 2:
        return
    win = np.hanning(nfft)
    stride = mono[::hop][:frames]
    view = np.lib.stride_tricks.sliding_window_view(stride, nfft)[:frames]
    spec = np.abs(np.fft.rfft(view * win, axis=1)).T
    freqs = np.fft.rfftfreq(nfft, 1 / rate)
    db = 20 * np.log10(np.maximum(spec, 1e-9))
    db -= db.max()

    fig, ax = plt.subplots(figsize=(11, 3.9), dpi=170)
    extent = [0, m["duration"], 0, 20000]
    ax.imshow(db, aspect="auto", origin="lower", extent=extent,
              cmap="magma", vmin=-90, vmax=0, interpolation="nearest")
    ax.set_yscale("symlog", linthresh=200)
    ax.set_yticks([100, 1000, 10000])
    ax.set_yticklabels(["100 Hz", "1 kHz", "10 kHz"])
    ax.grid(alpha=0.25, color="#ffffff", linewidth=0.4)
    style_axes(ax, "The spectrogram",
               "every moment against every frequency. The bright lines are "
               "the notes; the dark gaps between them are the breath.",
               "seconds", "")
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def chart_sections(m: dict, sections: list[float], path: Path) -> None:
    fig, ax = plt.subplots(figsize=(11, 3.2), dpi=170)
    ax.plot(m["env_t"], m["env"], color=INK_MUTED, linewidth=0.7)
    for i, t in enumerate(sections):
        ax.axvline(t, color=COPPER_DEEP, linewidth=1.1, alpha=0.85)
        ax.text(t + 1.2, ax.get_ylim()[1] * 0.92, f"{i + 1}",
                fontsize=8.5, color=COPPER_DEEP, fontfamily="mono")
    style_axes(ax, "The sections",
               f"{len(sections)} points where the music actually changes — "
               f"each one a step in the smoothed envelope, not a guess "
               f"from a filename.",
               "seconds", "dBFS")
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


# ── the report ─────────────────────────────────────────────────────────────
def write_manifest(m: dict, stats: dict, sections: list[float],
                   out_dir: Path, stem: str, source: Path) -> Path:
    """The numbers, as JSON — so the charts can be checked, not trusted."""
    manifest = {
        "source": source.name,
        "source_bytes": source.stat().st_size,
        "stem": stem,
        "duration_s": round(m["duration"], 3),
        "sample_rate": m["sample_rate"],
        "channels": m["channels"],
        "peak_dbfs": round(m["peak_dbfs"], 2),
        "rms_dbfs": round(m["rms_dbfs"], 2),
        "dynamic_range_db": round(m["dynamic_range_db"], 2),
        "env_p10_db": round(m["env_p10"], 2),
        "env_p95_db": round(m["env_p95"], 2),
        "spectral_centroid_hz": round(m["centroid_hz"], 1),
        "energy_below_250hz_pct": round(m["below_250_pct"], 2),
        "sections": [round(t, 2) for t in sections],
        "ffmpeg_astats": {k: (round(v, 2) if isinstance(v, float) else v)
                          for k, v in stats.items()},
        "charts": [
            "01-waveform.png",
            "02-envelope.png",
            "03-spectrum.png",
            "04-spectrogram.png",
            "05-sections.png",
        ],
    }
    path = out_dir / f"{stem}-manifest.json"
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", type=Path, help="the WAV (or any PCM file)")
    ap.add_argument("--out", type=Path, default=None,
                    help="where the charts go (default: next to the file)")
    ap.add_argument("--name", type=str, default=None,
                    help="the stem for the output files")
    args = ap.parse_args()

    source = args.file.expanduser()
    if not source.exists():
        print(f"no such file: {source}", file=sys.stderr)
        return 1

    stem = args.name or source.stem
    out_dir = (args.out or source.parent).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)

    register_fonts()
    apply_house_style()

    data, rate = read_wav(source)
    m = measure(data, rate)
    stats = astats(source)
    sections = find_sections(m["env_t"], m["env"])

    chart_waveform(m, out_dir / f"{stem}-01-waveform.png")
    chart_envelope(m, out_dir / f"{stem}-02-envelope.png")
    chart_spectrum(m, out_dir / f"{stem}-03-spectrum.png")
    chart_spectrogram(m, out_dir / f"{stem}-04-spectrogram.png")
    chart_sections(m, sections, out_dir / f"{stem}-05-sections.png")
    manifest = write_manifest(m, stats, sections, out_dir, stem, source)

    print(f"charts -> {out_dir}")
    for name in (f"{stem}-01-waveform.png", f"{stem}-02-envelope.png",
                 f"{stem}-03-spectrum.png", f"{stem}-04-spectrogram.png",
                 f"{stem}-05-sections.png"):
        p = out_dir / name
        print(f"  {name}  {p.stat().st_size:,} bytes")
    print(f"  {manifest.name}  {manifest.stat().st_size:,} bytes")
    print()
    print(f"duration          {m['duration']:.1f} s")
    print(f"peak              {m['peak_dbfs']:.2f} dBFS")
    print(f"rms               {m['rms_dbfs']:.2f} dBFS")
    print(f"dynamic range     {m['dynamic_range_db']:.1f} dB "
          f"(p10 {m['env_p10']:.1f} / p95 {m['env_p95']:.1f})")
    print(f"centroid          {m['centroid_hz']:.0f} Hz")
    print(f"below 250 Hz      {m['below_250_pct']:.1f}% of the energy")
    print(f"sections          {len(sections)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
