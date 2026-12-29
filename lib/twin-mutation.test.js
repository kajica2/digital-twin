// lib/twin-mutation.test.js — the mutation algorithm (lib/twin-mutation.js), pure Node.
// Run: node lib/twin-mutation.test.js
'use strict';
const path = require('node:path');
const TM = require(path.join(__dirname, 'twin-mutation.js'));

let passed = 0, failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ✓ ${name}${detail ? ' — ' + detail : ''}`); }
    else { failed++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

console.log('\n[twin-mutation.test]');

// ---- breath: forward → a little back → even more forward → a little back → exhale
const b0 = TM.breath(0), b22 = TM.breath(0.22), b36 = TM.breath(0.36), b60 = TM.breath(0.60), b74 = TM.breath(0.74),
      b90 = TM.breath(0.90), b99 = TM.breath(0.99), b21 = TM.breath(0.21), b15 = TM.breath(0.15);
check('breath starts at 0', near(b0, 0));
check('breath goes forward to ~0.62', near(b22, 0.62, 0.01) && b15 > 0.2 && b22 > b15, `b(0.22)=${b22.toFixed(3)}`);
check('then a little back (0.62 → 0.50)', near(b36, 0.50, 0.01) && b36 < b22, `b(0.36)=${b36.toFixed(3)}`);
check('then even more forward (0.50 → 1.00)', near(b60, 1.0, 0.01) && b60 > b22, `b(0.60)=${b60.toFixed(3)}`);
check('then a little back again (1.00 → 0.88)', near(b74, 0.88, 0.01) && b74 < b60, `b(0.74)=${b74.toFixed(3)}`);
check('settles to full (0.88 → 1.00)', near(b90, 1.0, 0.01) && b90 > b74, `b(0.90)=${b90.toFixed(3)}`);
check('soft exhale releases toward 0', b99 < 0.1, `b(0.99)=${b99.toFixed(3)}`);
check('net forward: the first peak is below the full breath', b22 < b60);
check('breath is periodic (u+1 ≈ u) and continuous across the wrap', near(TM.breath(0.4 + 3), TM.breath(0.4), 1e-9) && near(TM.breath(0.999), TM.breath(0.0), 0.03));
check('breath stays within 0..1 on a dense sweep', Array.from({ length: 400 }, (_, i) => TM.breath(i / 400)).every((v) => v >= 0 && v <= 1));

// ---- refresh-proportionate mutation
check('refresh rate at gust 0 is 0.4 Hz', near(TM.refreshPerSecond(0), 0.4, 1e-9));
check('refresh rate at gust 1 is 9.4 Hz', near(TM.refreshPerSecond(1), 9.4, 1e-9));
check('refresh rate is ∝ gust² (monotone, 1 is ~23× 0)', TM.refreshPerSecond(1) / TM.refreshPerSecond(0) > 20 && TM.refreshPerSecond(0.5) < TM.refreshPerSecond(0.8));
check('refresh probability scales with dt', near(TM.refreshProbability(1, 0.05), 0.47, 0.01));
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const maxStepAt = (I) => { let m = 0; for (let i = 0; i < 400; i++) m = Math.max(m, Math.abs(TM.mutateStep(0.5, I, rnd) - 0.5)); return m; };
check('mutation step size is ∝ gust (gust 1 ≫ gust 0.2)', maxStepAt(1) > maxStepAt(0.2) * 3, `${maxStepAt(1).toFixed(2)} vs ${maxStepAt(0.2).toFixed(2)}`);
check('mutation step at gust 0 is 0 (no mutation when calm)', TM.mutateStep(0.5, 0, rnd) === 0.5);
check('mutation poses stay within 0..1', Array.from({ length: 200 }, () => TM.mutateStep(rnd(), 1, rnd)).every((v) => v >= 0 && v <= 1));

// simulation: refresh count at high gust ≫ low gust
function sim(I) { const ch = [{ pose: 0.5, flash: 0 }]; let n = 0; for (let i = 0; i < 2000; i++) n += TM.applyMutations(ch, I, 0.05, rnd); return { n, ch }; }
const lo = sim(0.1), hi = sim(1.0);
check('applyMutations refreshes far more often at high gust', hi.n > lo.n * 4, `${lo.n} vs ${hi.n} refreshes / 100 s`);
check('applyMutations sets flash on refresh and decays it', hi.ch[0].flash >= 0 && hi.ch[0].flash <= 1 && hi.ch[0].pose >= 0 && hi.ch[0].pose <= 1);

// ---- roles
const grow = [0, 0.25, 0.5, 0.75, 1].map((b) => TM.roleValue('grow', b, 1));
check('role grow rises with the breath', grow.every((v, i) => i === 0 || v > grow[i - 1]) && near(grow[0], 0.12) && near(grow[4], 1));
const post = [0, 0.1, 0.2, 0.34, 0.5, 0.8, 0.95].map((b) => TM.roleValue('posterize', b, 1));
check('role posterize quantises to 4 steps (0, ⅓, ⅔, 1)', post.every((v) => [0, 1 / 3, 2 / 3, 1].some((s) => near(v, s, 1e-9))), post.map((v) => v.toFixed(2)).join(','));
const tr = [0, 0.25, 0.5, 0.75, 1].map((b) => TM.roleValue('transparency', b, 1));
check('role transparency falls as the breath rises (loses transparency)', tr.every((v, i) => i === 0 || v < tr[i - 1]) && near(tr[0], 1) && near(tr[4], 0.1));
const outLo = TM.roleValue('outline', 0.5, 1, 0), outHi = TM.roleValue('outline', 0.5, 1, 1);
check('role outline pulses with the edge signal (0 → ~0.08, edge → 1)', near(outLo, 0.08, 0.01) && near(outHi, 1, 0.01));
check('outline edge is high on the fast swing and low at the turning points', TM.breathEdge(0.48) > 0.9 && TM.breathEdge(0.2) < 0.2 && TM.breathEdge(0.86) < 0.25, `edge(0.48)=${TM.breathEdge(0.48).toFixed(2)} edge(0.2)=${TM.breathEdge(0.2).toFixed(2)} edge(0.86)=${TM.breathEdge(0.86).toFixed(2)}`);
check('ROLES lists the 5 roles', TM.ROLES.join(',') === 'free,grow,posterize,outline,transparency');

// ---- field & frames
const fr = TM.frameFor([0.3, 0.8, -0.5]);
check('frameFor gives an orthonormal frame', near(Math.hypot(...fr.wind), 1, 1e-6) && near(Math.hypot(...fr.side), 1, 1e-6) && near(fr.wind[0] * fr.side[0] + fr.wind[1] * fr.side[1] + fr.wind[2] * fr.side[2], 0, 1e-6));
const pts = TM.fieldPoints(5);
check('fieldPoints: 5 distinct unit points', pts.length === 5 && pts.every((p) => near(Math.hypot(...p), 1, 1e-6)) && new Set(pts.map((p) => p.join(','))).size === 5);
const sp = TM.spherePoint(rnd);
check('spherePoint is on the unit sphere', near(Math.hypot(...sp), 1, 1e-6));
let worst = 0;
for (let i = 0; i < 500; i++) worst = Math.max(worst, Math.abs(TM.fieldAt(pts[i % 5], fr, (i % 11) / 10, i * 0.13)));
check('fieldAt stays bounded in [-1, 1]', worst <= 1 + 1e-9, `max |f| = ${worst.toFixed(3)}`);
check('fieldAt changes with the wind direction (3D, not 2D)', Math.abs(TM.fieldAt([0.4, 0.3, 0.86], TM.frameFor([1, 0, 0]), 0.8, 3) - TM.fieldAt([0.4, 0.3, 0.86], TM.frameFor([0, 1, 0]), 0.8, 3)) > 0.05);

// ---- mediator: full step, channels + roles, programmatic use
const M = TM.createMediator({ rnd: rnd });
M.addChannel(0, 21, 'grow'); M.addChannel(0, 22, 'posterize'); M.addChannel(0, 23, 'outline'); M.addChannel(0, 24, 'free');
let last = null, ccSeen = 0, muts = 0;
for (let i = 0; i < 400; i++) {
    last = M.step(0.05, { intensity: i < 200 ? 0.05 : 0.9, wind: fr.wind, phase: i * 0.05, rain: true });
    ccSeen += last.cc.length; muts = last.mutations;
}
check('mediator.step returns the 5 params in 0..1', TM.PARAMS.every((k) => typeof last.params[k] === 'number' && last.params[k] >= 0 && last.params[k] <= 1));
check('mediator emits CC changes for the media channels', ccSeen > 20 && last.cc.every((c) => c.value >= 0 && c.value <= 127 && c.cc >= 21), `${ccSeen} CC changes`);
check('mediator counts refresh-proportionate mutations', muts > 5, `${muts} mutations`);
check('mediator tracks dimension (1..4) from gust', last.dim >= 3 && TM.dimOf(0) === 1 && TM.dimOf(1) === 4);
check('mediator role channels carry their role', M.channels.map((c) => c.role).join(',') === 'grow,posterize,outline,free');
check('paramsFromField: calm → low speed / high glide; gust → high speed / low glide',
    TM.paramsFromField([0.5, 0.5, 0.5, 0.5, 0.5], 0).speed < 0.2 && TM.paramsFromField([0.5, 0.5, 0.5, 0.5, 0.5], 1).speed > 0.7 &&
    TM.paramsFromField([0.5, 0.5, 0.5, 0.5, 0.5], 0).glide > 0.95 && TM.paramsFromField([0.5, 0.5, 0.5, 0.5, 0.5], 1).glide < 0.25);

console.log(`\n[twin-mutation.test] passed: ${passed}, failed: ${failed}`);
if (failed) process.exit(1);
