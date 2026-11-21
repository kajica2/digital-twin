#!/usr/bin/env node
'use strict';
// tools/film-smoothness.mjs — MEASURE a film's frame-to-frame movement.
//
// WHY
//
// The repo's rule is "measure, do not assert" (AGENTS.md). A film
// either has a jump in it or it does not, and the only honest answer
// is a number: how far does the picture move from one frame to the
// next, and how much does the worst step stand out from the rest?
//
// The metric is the mean absolute difference between consecutive
// frames, on a downscaled grayscale copy of the picture. It is
// deliberately crude — it does not know what a "good" transition is.
// It only knows how big the biggest step is RELATIVE to the typical
// one, and that ratio is what separates a dissolve from a hard cut.
//
//   hard cut    → the median step is ~0 (the picture is static
//                 between cuts) and the cut frames spike to a huge
//                 value — so max ÷ median is enormous.
//   dissolve    → every frame differs a little, so the median is
//                 healthy and the biggest step is only a few times
//                 it.
//
// Read it as: "the worst moment in this film is N× more violent than
// a normal moment".
//
// USAGE
//
//   node tools/film-smoothness.mjs <film.mp4> [more.mp4 ...]
//   node tools/film-smoothness.mjs --json <film.mp4>
//
// OPTIONS
//
//   --width <n>    the width the film is scaled to (default 160)
//   --json         machine-readable output
//
// EXIT: 0 measured · 2 bad input · 3 ffmpeg missing

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const ARGV = process.argv.slice(2);
const argVal = (name, fallback) => {
    const i = ARGV.indexOf(name);
    return (i !== -1 && ARGV[i + 1] && !ARGV[i + 1].startsWith('--')) ? ARGV[i + 1] : fallback;
};
const JSON_OUT = ARGV.includes('--json');
const WIDTH = parseInt(argVal('--width', '160'), 10);
const FILMS = ARGV.filter((a, i) => !a.startsWith('--') && !(i > 0 && ARGV[i - 1] === '--width'));

function log(m) { process.stdout.write(`[smoothness] ${m}\n`); }
function warn(m) { process.stderr.write(`[smoothness] ${m}\n`); }

if (!FILMS.length) {
    warn('usage: film-smoothness.mjs [--width <n>] [--json] <film.mp4> [more.mp4 ...]');
    process.exit(2);
}

try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
    warn('ffmpeg is not on PATH — this tool measures with it');
    process.exit(3);
}

/**
 * The mean absolute difference between consecutive frames.
 *
 * ffmpeg emits a downscaled grayscale rawvideo stream on stdout; this
 * reads it frame by frame and compares each to the one before it.
 * The frame size must be known up front, so the width is fixed and the
 * height is derived from the film's own dimensions.
 */
function steps(file) {
    // Ask ffmpeg for the real dimensions first — the scaled height has
    // to be a whole number of pixels or the raw frame size is wrong.
    const probe = execFileSync('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-of', 'csv=p=0:s=x',
        file,
    ], { encoding: 'utf8' }).trim().split('\n')[0];
    const [fw, fh] = probe.split('x').map(Number);
    if (!fw || !fh) throw new Error(`could not read the dimensions of ${file}`);

    // Scale so the WIDTH is exactly what was asked for, and round the
    // height to an even number (yuv420p needs it).
    const height = Math.round((fh / fw) * WIDTH / 2) * 2;

    const raw = execFileSync('ffmpeg', [
        '-v', 'error',
        '-i', file,
        '-vf', `scale=${WIDTH}:${height}:flags=bilinear,format=gray`,
        '-f', 'rawvideo',
        '-',
    ], { maxBuffer: 1024 * 1024 * 1024 });

    const frameBytes = WIDTH * height;
    const frames = Math.floor(raw.length / frameBytes);
    if (frames < 2) throw new Error(`${file} has fewer than two readable frames`);

    const out = [];
    for (let i = 1; i < frames; i++) {
        const a = raw.subarray((i - 1) * frameBytes, i * frameBytes);
        const b = raw.subarray(i * frameBytes, (i + 1) * frameBytes);
        let sum = 0;
        for (let p = 0; p < frameBytes; p++) sum += Math.abs(a[p] - b[p]);
        out.push(sum / frameBytes);
    }
    return { steps: out, frames, width: WIDTH, height, duration: frames / 30 };
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function measure(file) {
    const { steps: s, frames, width, height } = steps(file);
    const sorted = [...s].sort((x, y) => x - y);
    const median = percentile(sorted, 50);
    const p99 = percentile(sorted, 99);
    const max = sorted[sorted.length - 1];
    // A median of ~0 means the film is static between cuts, so the
    // ratio explodes. That IS the finding — but the number becomes
    // meaningless, so it is reported alongside a floor.
    const ratio = median > 0.0001 ? max / median : null;
    // The typical MOVING step — the median of the steps that are above
    // one percent of the worst one. This is what a dissolve looks like
    // moment to moment, and it is the honest denominator for "how much
    // worse is the worst moment than a normal one".
    //
    // The max ÷ median ratio alone is sensitive to how much of the film
    // is dissolve: a film that dissolves for 40% of its length puts the
    // median in the static region and reports a scary ratio for a
    // perfectly smooth film. So the ratio is reported TOGETHER with
    // these two, and the comparison that means anything is between
    // films measured at the same settings.
    const floor = max * 0.01;
    const moving = s.filter(v => v > floor).sort((x, y) => x - y);
    return {
        film: file,
        frames,
        scale: `${width}x${height}`,
        movingSteps: s.length,
        median: Number(median.toFixed(4)),
        p99: Number(p99.toFixed(4)),
        max: Number(max.toFixed(4)),
        maxOverMedian: ratio === null ? null : Number(ratio.toFixed(2)),
        // How many of the film's steps are MOVING at all — the steps
        // that are not the picture sitting still.
        activeSteps: moving.length,
        medianMoving: moving.length ? Number(percentile(moving, 50).toFixed(4)) : 0,
        maxOverMedianMoving: moving.length && percentile(moving, 50) > 0.0001
            ? Number((max / percentile(moving, 50)).toFixed(2))
            : null,
        // The steps above a tenth of the worst one — the moments that
        // would read as a jump to an eye.
        jumpSteps: s.filter(v => v > max * 0.1).length,
    };
}

const results = [];
for (const f of FILMS) {
    if (!existsSync(f)) { warn(`no such file: ${f}`); process.exit(2); }
    try {
        const r = measure(f);
        results.push(r);
        if (!JSON_OUT) {
            log(`${f}`);
            log(`  frames      ${r.frames}  (measured at ${r.scale})`);
            log(`  moving steps ${r.movingSteps}`);
            log(`  median      ${r.median}`);
            log(`  p99         ${r.p99}`);
            log(`  max         ${r.max}`);
            log(`  max ÷ median ${r.maxOverMedian === null ? 'n/a (the picture is static between cuts)' : r.maxOverMedian + '×'}`);
            log(`  active      ${r.activeSteps} moving step(s), median ${r.medianMoving}`);
            log(`  max ÷ moving median ${r.maxOverMedianMoving === null ? 'n/a' : r.maxOverMedianMoving + '×'}`);
            log(`  jumps       ${r.jumpSteps} step(s) above a tenth of the worst`);
        }
    } catch (err) {
        warn(`${f}: ${err.message}`);
        process.exit(3);
    }
}

if (JSON_OUT) {
    process.stdout.write(JSON.stringify(results, null, 2) + '\n');
}
