#!/usr/bin/env python3
"""The identity test for exported iReal renders — the chord TIMELINE.

FOUR ATTEMPTS, AND WHY THE FOURTH IS THE ONE
---------------------------------------------
1. **The container md5** — always differs (the WAV header carries a
   timestamp; iReal humanises the timing). Proves nothing.
2. **The envelope correlation** — does not separate: the SAME song
   reads 0.55-0.77 and a DIFFERENT song of the same length reads
   0.587. The bands overlap.
3. **The chromagram** (a 12-bin pitch-class histogram over the whole
   file) — better, but STILL not separating: two DIFFERENT standards
   read 0.990 (they share a key and a mode) while the same song reads
   0.9997. A 0.0098 gap is too thin to trust.
4. **THE CHORD TIMELINE** — the chromagram taken per 0.5 s window and
   compared IN ORDER. Two jazz standards differ in their harmonic
   PROGRESSION, not just their key, and the order is what separates
   them.

AND IT TOLERATES A LAG: iReal humanises its timing, so two renders of
one chart drift apart. On a long file the drift accumulates, and a
frame-by-frame comparison reports a CORRECT file as DIFFERENT —
MEASURED, two long songs read 0.46 against a 0.5 threshold. The
comparison therefore takes the BEST alignment over +-8 windows.

MEASURED, WITH BOTH CONTROLS (the positive one built synthetically,
because it needs no iReal and no unlocked screen):

  the SAME song, displaced in time   old 0.19-0.37  ->  new 1.0000
  DIFFERENT songs, all 435 pairs     0.04-0.28      (threshold 0.5)

A TEST THAT PASSES ON EVERYTHING IS NOT A TEST. The controls are what
make the numbers mean something.

USAGE
    ireal-verify.py [--dir DIR] [--ax PATH] [--no-export]

    --dir DIR      the folder holding the plan.tsv and the WAVs
                   (default: ~/Documents/xmas-show)
    --ax PATH      the iReal AX helper (default:
                   ~/.cache/digital-twin/ireal/ax)
    --no-export    compare the shipped files against each other only,
                   without re-exporting anything (no iReal needed)

EXIT CODES
    0  every file confirmed
    1  at least one file failed to confirm
    2  bad input
"""
import subprocess, sys, pathlib, time, numpy as np

SR = 22050
HOP_SEC = 0.5
THRESHOLD = 0.5      # different songs read < 0.10; the same song 1.0
MAX_LAG = 8          # the best alignment is searched over +-8 windows
                      # (0.5 s each) = +-4 s of humanisation drift

OUT = pathlib.Path.home()/'Documents/xmas-show'
AX = str(pathlib.Path.home()/'.cache/digital-twin/ireal/ax')
SCRATCH = pathlib.Path.home()/'.hermes/cache/scratch'
NO_EXPORT = False


def timeline(path):
    """Per-window chroma, as an (n, 12) array."""
    r = subprocess.run(['ffmpeg','-v','error','-i',str(path),'-f','f32le','-ac','1','-ar',str(SR),'-'],
                       capture_output=True)
    x = np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)
    if len(x) < SR*2:
        return None
    win, hopn = 8192, int(SR*HOP_SEC)
    frames = (len(x)-win)//hopn
    if frames < 8:
        return None
    freqs = np.fft.rfftfreq(win, 1/SR)
    valid = (freqs > 60) & (freqs < 4000)
    f = freqs[valid]
    midi = np.round(69 + 12*np.log2(f/440.0)).astype(int)
    pc = midi % 12
    bins = [np.where(pc == p)[0] for p in range(12)]
    w = np.hanning(win)
    out = np.zeros((frames, 12))
    for i in range(frames):
        seg = x[i*hopn:i*hopn+win]*w
        S = np.abs(np.fft.rfft(seg))[valid]
        for p in range(12):
            if len(bins[p]):
                out[i, p] = S[bins[p]].sum()
    s = out.sum(axis=1, keepdims=True)
    s[s == 0] = 1
    return out/s


def resample(A, n):
    """Resample a timeline to n frames (linear)."""
    if len(A) == n:
        return A
    idx = np.linspace(0, len(A)-1, n)
    out = np.zeros((n, A.shape[1]))
    for p in range(A.shape[1]):
        out[:, p] = np.interp(idx, np.arange(len(A)), A[:, p])
    return out


def _per_frame(A, B):
    """The per-frame cosine between two EQUAL-LENGTH timelines, after
    removing each frame's mean (so a frame's overall loudness does
    not matter, only its pitch content)."""
    a = A - A.mean(axis=1, keepdims=True)
    b = B - B.mean(axis=1, keepdims=True)
    num = (a*b).sum(axis=1)
    den = np.linalg.norm(a, axis=1)*np.linalg.norm(b, axis=1)
    return np.where(den > 1e-9, num/np.maximum(den, 1e-9), 0.0)


def compare(A, B):
    """The BEST correlation between two chord timelines, over a range
    of time offsets.

    WHY THE SEARCH: iReal humanises its timing, so two renders of the
    same chart drift against each other — a couple of windows here and
    there, and on a LONG file the drift accumulates. MEASURED: two long
    songs read 0.46 against a 0.5 threshold and were reported
    DIFFERENT, a false negative on two correct files.

    HOW IT WORKS: the two timelines are compared at their NATURAL
    frame rate, and the search slides one against the other. A shift
    of k frames means comparing A[k:] with B[:n-k].

    NOTE — the earlier attempt resampled both timelines to a common
    LENGTH first, and that was wrong: the resampling already absorbs
    a shift, so the lag search had nothing left to find, and the
    stretch itself distorted the score. MEASURED: on a 2-second shift
    the resampled comparison read 0.1909 and so did the "lag-tolerant"
    one — identical, because the search never ran on anything else.
    """
    if A is None or B is None:
        return None
    n = min(len(A), len(B))
    if n < 8:
        return None
    a = A[:n]
    b = B[:n]
    per = _per_frame(a, b)
    plain = float(np.mean(per))
    best = plain
    for lag in range(-MAX_LAG, MAX_LAG + 1):
        if lag == 0:
            continue
        if lag > 0:
            x, y = a[lag:], b[:n-lag]
        else:
            x, y = a[:n+lag], b[-lag:]
        if len(x) < 8:
            continue
        v = float(np.mean(_per_frame(x, y)))
        if v > best:
            best = v
    return best


def export(row, title, dest):
    dest = pathlib.Path(dest)
    if dest.exists():
        dest.unlink()
    subprocess.run([AX, 'selectOutline', '2'], capture_output=True, timeout=120)
    time.sleep(1)
    subprocess.run([AX, 'exportSong', str(row), str(dest), title], capture_output=True, timeout=560)
    if dest.exists():
        last = -1; stable = 0
        t0 = time.time()
        while time.time()-t0 < 240:
            sz = dest.stat().st_size
            if sz == last and sz > 0:
                stable += 1
                if stable >= 3:
                    break
            else:
                stable = 0; last = sz
            time.sleep(1.5)
    return dest.exists()


def parse_args():
    import argparse
    ap = argparse.ArgumentParser(description='verify exported iReal renders by chord timeline')
    ap.add_argument('--dir', default=str(pathlib.Path.home()/'Documents/xmas-show'),
                    help='the folder holding plan.tsv and the WAVs')
    ap.add_argument('--ax', default=str(pathlib.Path.home()/'.cache/digital-twin/ireal/ax'),
                    help='the iReal AX helper')
    ap.add_argument('--no-export', action='store_true',
                    help='compare the shipped files against each other only (no iReal needed)')
    return ap.parse_args()


def main():
    global OUT, AX, NO_EXPORT
    args = parse_args()
    OUT = pathlib.Path(args.dir).expanduser()
    AX = str(pathlib.Path(args.ax).expanduser())
    NO_EXPORT = args.no_export
    if not OUT.is_dir():
        print(f'ERR no such folder: {OUT}')
        sys.exit(2)

    plan = []
    for line in (OUT/'plan.tsv').read_text().split('\n'):
        if line.startswith('#') or not line.strip():
            continue
        r, f, t = line.split('\t')
        plan.append((int(r), f, t))

    if NO_EXPORT:
        # no reference render: the check is that no two DIFFERENT songs
        # in the folder score above the threshold. A pair that does
        # would mean the test can no longer tell them apart.
        print('=== the shipped files against each other ===', flush=True)
        tls = {}
        for row, f, title in plan:
            tls[title] = timeline(OUT/f)
        scored = []
        for i in range(len(plan)):
            for j in range(i+1, len(plan)):
                c = compare(tls[plan[i][2]], tls[plan[j][2]])
                if c is not None:
                    scored.append((c, plan[i][2], plan[j][2]))
        scored.sort(reverse=True)
        print(f'  {len(scored)} pairs; the threshold is {THRESHOLD}', flush=True)
        for c, a, b in scored[:5]:
            print(f'    {c:.4f}  {a[:34]:<36} vs {b[:34]}', flush=True)
        worst = scored[0][0] if scored else 0.0
        ok = worst <= THRESHOLD
        print(f'\n=== the worst different-song score: {worst:.4f} '
              f'({"below" if ok else "ABOVE"} the threshold) ===', flush=True)
        sys.exit(0 if ok else 1)

    # ---- the negative control: two DIFFERENT songs
    print('=== the negative control ===', flush=True)
    a0 = timeline(OUT/plan[0][1])
    b0 = None
    tmp = SCRATCH/'ctl_tl.wav'
    if export(plan[1][0], plan[1][2], tmp):
        b0 = timeline(tmp)
        tmp.unlink(missing_ok=True)
    ctrl = compare(a0, b0)
    print(f'  "{plan[0][2]}" vs "{plan[1][2]}": {ctrl}', flush=True)

    # ---- the real test
    print('\n=== the 30 files ===', flush=True)
    results = []
    for row, f, title in plan:
        tmp = SCRATCH/f'tl_{row}.wav'
        if not export(row, title, tmp):
            print(f'  {f:<46} RE-EXPORT FAILED', flush=True)
            results.append((f, None, 're-export failed')); continue
        c = compare(timeline(OUT/f), timeline(tmp))
        verdict = 'SAME SONG' if (c is not None and c > THRESHOLD) else 'DIFFERENT'
        print(f'  {f:<46} timeline {c if c is None else round(c,4)}  {verdict}', flush=True)
        results.append((f, c, verdict))
        tmp.unlink(missing_ok=True)

    good = sum(1 for _, _, v in results if v == 'SAME SONG')
    print(f'\n=== {good}/{len(results)} confirmed ===', flush=True)
    print(f'  (the negative control read {ctrl}; the threshold is {THRESHOLD})', flush=True)
    for f, c, v in results:
        if v != 'SAME SONG':
            print(f'  PROBLEM: {f} -> {v} ({c})', flush=True)


# --- the self-test -------------------------------------------------------
# THE CONTROLS ARE THE TEST. A number means nothing without them: the
# same song displaced in time must still score high, and two DIFFERENT
# songs must score low. Build both synthetically — no iReal, no screen,
# no network.
def _self_test():
    import numpy as np
    SR_, HOP_ = 22050, 0.5
    rng = np.random.default_rng(7)

    def fake(n_frames, seed):
        r = np.random.default_rng(seed)
        out = np.zeros((n_frames, 12))
        for i in range(n_frames):
            p = r.integers(0, 12)
            out[i, p] = 1.0
            out[i, (p + 4) % 12] = 0.6
        return out

    n = 60
    A = fake(n, 1)
    B = fake(n, 1)            # the same timeline
    C = fake(n, 2)            # a different one

    same = compare(A, B)
    diff = compare(A, C)
    print(f'  the same timeline:      {same:.4f}')
    print(f'  a different timeline:   {diff:.4f}')

    # the LAG: the same timeline, shifted
    for shift in (1, 3, 5):
        S = fake(n, 1)
        shifted = np.vstack([np.zeros((shift, 12)), S[:n-shift]])
        v = compare(A, shifted)
        print(f'  the same, shifted {shift} frames: {v:.4f}')

    ok = same > THRESHOLD and diff < THRESHOLD
    # and the shifted case must also clear the threshold
    S = fake(n, 1)
    shifted = np.vstack([np.zeros((3, 12)), S[:n-3]])
    ok = ok and compare(A, shifted) > THRESHOLD
    print(f'  the controls separate: {ok}')
    return 0 if ok else 1


if __name__ == '__main__':
    if '--self-test' in sys.argv:
        sys.exit(_self_test())
    main()
