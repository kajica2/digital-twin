/* twin-mutation.js — the Twin mutation algorithm, programmatic & reusable.
 *
 * The breathing field + refresh-proportionate mutation used by Twin Mobile's
 * weather mediator. Works in the browser (window.TwinMutation) and in Node
 * (require('./lib/twin-mutation.js')) so the same algorithm can be applied to
 * anything programmatically: channels, CC streams, audio params, visuals.
 *
 *   TwinMutation.breath(u)                 the lungs: inhale (fill to 0.62), a tiny recoil
 *                                          (0.55), fill to full (1.0), hold expanded, then a
 *                                          long exhale/contract to 0 and rest. 0..1, period 1,
 *                                          smoothstep-eased (C1 continuous through the wrap).
 *   TwinMutation.refreshPerSecond(I)       refresh rate (Hz) of the mutation at gust I:
 *                                          0.4 + 9·I²  — ∝ gust²
 *   TwinMutation.refreshProbability(I,dt)  probability of one refresh in dt seconds
 *   TwinMutation.mutateStep(pose, I, rnd)  one mutation step: pose ± (0.15..0.70)·I, clamped 0..1
 *                                          — the step size is ∝ gust
 *   TwinMutation.applyMutations(channels, I, dt, rnd)
 *                                          run one tick of refresh-proportionate mutation
 *                                          over [{pose, flash, ...}]; returns how many refreshed
 *   TwinMutation.roleValue(role, b, I, edge)
 *                                          shape a look role: free | grow | posterize |
 *                                          outline | transparency   (b = breath 0..1,
 *                                          edge = |breath(u+0.035) − breath(u)|·12, clamped)
 *   TwinMutation.fieldAt(point, frame, I, phase)   bipolar 3D field sample (breath layers)
 *   TwinMutation.frameFor(wind)            orthonormal frame {wind, side, up} for a wind vector
 *   TwinMutation.spherePoint(rnd)          a random point on the unit sphere
 *   TwinMutation.createMediator(opts)      stateful mediator: 5 param positions + media
 *                                          channels; .step(dt, {intensity, wind, phase}) →
 *                                          {params:{complexity,speed,depth,chaos,glide},
 *                                           cc:[{channel,cc,value}], mutations}
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.TwinMutation = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var TWO_PI = Math.PI * 2;
    var ROLES = ['free', 'grow', 'posterize', 'outline', 'transparency'];
    var PARAMS = ['complexity', 'speed', 'depth', 'chaos', 'glide'];

    function clamp01(v) { v = Number(v); return !isFinite(v) ? 0 : (v < 0 ? 0 : v > 1 ? 1 : v); }
    function smooth(t) { t = clamp01(t); return t * t * (3 - 2 * t); }
    function norm3(v) { var m = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); return m > 1e-6 ? [v[0] / m, v[1] / m, v[2] / m] : [0, 0, 1]; }
    function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
    function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

    // ---- the breathing waveform: lungs, expanding and contracting --------------------
    //   inhale  0.00..0.18  fill to 0.62        (expand)
    //   recoil  0.18..0.25  a tiny settle 0.55  (the ribs give a little)
    //   inhale  0.25..0.40  fill to 1.00        (expand to full)   → inhale = 40 % of the cycle
    //   hold    0.40..0.46  stay at 1.00        (lungs full)
    //   exhale  0.46..0.92  contract to 0.00    (46 % — longer and slower than the inhale)
    //   rest    0.92..1.00  stay at 0.00        (empty, pause before the next breath)
    function breath(u) {
        var x = u - Math.floor(u);
        function sm(a, b, t) { return a + (b - a) * smooth(t); }
        if (x < 0.18) return sm(0.00, 0.62, x / 0.18);              // inhale — the lungs fill
        if (x < 0.25) return sm(0.62, 0.55, (x - 0.18) / 0.07);      // a tiny recoil
        if (x < 0.40) return sm(0.55, 1.00, (x - 0.25) / 0.15);      // fill to full — expanded
        if (x < 0.46) return 1.00;                                   // hold — lungs full
        if (x < 0.92) return sm(1.00, 0.00, (x - 0.46) / 0.46);      // exhale — contract (longer, slower than the inhale)
        return 0.00;                                                 // rest — empty before the next breath
    }

    // ---- refresh-proportionate mutation --------------------------------------------
    function refreshPerSecond(I) { var i = clamp01(I); return 0.4 + 9.0 * i * i; }       // ∝ gust²
    function refreshProbability(I, dt) { return Math.max(0, Math.min(1, refreshPerSecond(I) * dt)); }
    function mutateStep(pose, I, rnd) {
        rnd = rnd || Math.random;
        var i = clamp01(I);
        var step = (rnd() * 2 - 1) * (0.15 + 0.55 * rnd()) * i;                              // ∝ gust
        return clamp01(clamp01(pose) + step);
    }
    function applyMutations(channels, I, dt, rnd) {
        rnd = rnd || Math.random;
        var p = refreshProbability(I, dt), n = 0;
        (channels || []).forEach(function (c) {
            if (I > 0.02 && rnd() < p) {
                c.pose = mutateStep(typeof c.pose === 'number' ? c.pose : 0.5, I, rnd);
                c.flash = 1; n += 1;
            }
            c.flash = (c.flash || 0) * Math.exp(-dt * 6);
        });
        return n;
    }

    // ---- look roles -------------------------------------------------------------------
    function roleValue(role, b, I, edge) {
        b = clamp01(b); I = clamp01(I);
        if (role === 'grow') return clamp01(0.12 + 0.88 * b);
        if (role === 'posterize') return Math.min(1, Math.round(b * 3) / 3);
        if (role === 'outline') return clamp01(0.08 + 0.92 * clamp01(edge == null ? 0 : edge));
        if (role === 'transparency') return clamp01(1 - 0.9 * b);
        return 0.5;
    }
    function breathEdge(u) { return Math.min(1, Math.abs(breath(u + 0.035) - breath(u)) * 12); }

    // ---- the 3D field -----------------------------------------------------------------
    function frameFor(wind) {
        var w = norm3(wind || [0, 0, 1]);
        var side = cross3(w, [0, 1, 0]);
        if (Math.abs(side[0]) + Math.abs(side[1]) + Math.abs(side[2]) < 1e-3) side = [1, 0, 0];
        side = norm3(side);
        return { wind: w, side: side, up: norm3(cross3(side, w)) };
    }
    function fieldAt(point, frame, I, phase) {
        var i = clamp01(I);
        var a1 = dot3(point, frame.wind), a2 = dot3(point, frame.side), a3 = dot3(point, frame.up);
        var b1 = breath(0.9 * a1 + phase * 0.55) * 2 - 1;
        var b2 = breath(1.3 * a2 - phase * 0.90 + 0.31) * 2 - 1;
        var b3 = breath(1.9 * a3 + phase * 1.35 + 0.62) * 2 - 1;
        var den = 0.55 + 0.32 * i + 0.16 * i * i;
        return (0.55 * b1 + 0.32 * i * b2 + 0.16 * i * i * b3) / den;
    }
    function spherePoint(rnd) {
        rnd = rnd || Math.random;
        var z = rnd() * 2 - 1, a = rnd() * TWO_PI, r = Math.sqrt(1 - z * z);
        return [Math.cos(a) * r, z, Math.sin(a) * r];
    }
    function fieldPoints(n) {
        var out = [], ga = Math.PI * (3 - Math.sqrt(5));
        for (var i = 0; i < n; i++) {
            var y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), th = ga * i;
            out.push([Math.cos(th) * r, y, Math.sin(th) * r]);
        }
        return out;
    }

    // param mapping: the five evolver controls from the field samples + gust intensity
    function paramsFromField(vals, I) {
        var i = clamp01(I);
        return {
            complexity: clamp01(vals[0] * (0.45 + 0.55 * i) + 0.05),
            speed: clamp01((0.10 + 0.82 * i) * (0.70 + 0.30 * vals[1])),
            depth: clamp01(vals[2] * (0.35 + 0.65 * i)),
            chaos: clamp01(vals[3] * (0.20 + 0.80 * i) + 0.18 * i * i),
            glide: clamp01(1.0 - 0.80 * i),
        };
    }
    function dimOf(I) { return 1 + (I > 0.12 ? 1 : 0) + (I > 0.45 ? 1 : 0) + (I > 0.70 ? 1 : 0); }

    // ---- the stateful mediator (used by Twin Mobile; also usable from Node) -------------
    function createMediator(opts) {
        opts = opts || {};
        var rnd = opts.rnd || Math.random;
        var M = {
            points: fieldPoints(5), channels: [], mutations: 0, frame: frameFor([0, 0, 1]),
            rain: [0, 0, 0, 0, 0], out: { complexity: 0.5, speed: 0.2, depth: 0.3, chaos: 0.1, glide: 0.9 },
            addChannel: function (ch, cc, role) {
                var c = { ch: ch | 0, cc: cc & 127, role: ROLES.indexOf(role) >= 0 ? role : 'free',
                          pos: spherePoint(rnd), phase0: rnd(), pose: 0.5, flash: 0, value: 0.5, lastSent: -1 };
                M.channels.push(c); return c;
            },
            step: function (dt, input) {
                var I = clamp01(input && input.intensity || 0);
                var phase = (input && input.phase) || 0;
                var frame = frameFor((input && input.wind) || [0, 0, 1]);
                var amp = 0.30 + 0.70 * I, vals = [];
                for (var i = 0; i < 5; i++) {
                    var f = fieldAt(M.points[i], frame, I, phase);
                    if (input && input.rain) {
                        if (rnd() < (0.01 + 0.30 * I * I)) M.rain[i] = Math.min(1, M.rain[i] + 0.6 + 0.4 * rnd());
                        M.rain[i] *= Math.exp(-dt * 10);
                    }
                    vals.push(clamp01(0.5 + 0.5 * amp * f + (input && input.rain ? M.rain[i] * 0.22 * I : 0)));
                }
                M.out = paramsFromField(vals, I);
                M.mutations += applyMutations(M.channels, I, dt, rnd);
                var cc = [];
                M.channels.forEach(function (c) {
                    var wave = 0.5 + 0.5 * (0.30 + 0.70 * I) * fieldAt(c.pos, frame, I, phase);
                    var base = (c.role !== 'free')
                        ? roleValue(c.role, breath(0.9 * dot3(c.pos, frame.wind) + phase * 0.55 + c.phase0), I,
                                    breathEdge(0.9 * dot3(c.pos, frame.wind) + phase * 0.55 + c.phase0))
                        : wave;
                    var k = Math.min(0.85, 0.15 + 0.60 * I);
                    c.value = clamp01(base * (1 - k) + c.pose * k);
                    var v7 = Math.round(c.value * 127);
                    if (v7 !== c.lastSent) { c.lastSent = v7; cc.push({ channel: c.ch, cc: c.cc, value: v7 }); }
                });
                return { params: M.out, cc: cc, mutations: M.mutations, dim: dimOf(I) };
            },
        };
        return M;
    }

    return {
        ROLES: ROLES, PARAMS: PARAMS, TWO_PI: TWO_PI,
        clamp01: clamp01, breath: breath, breathEdge: breathEdge,
        refreshPerSecond: refreshPerSecond, refreshProbability: refreshProbability,
        mutateStep: mutateStep, applyMutations: applyMutations, roleValue: roleValue,
        frameFor: frameFor, fieldAt: fieldAt, spherePoint: spherePoint, fieldPoints: fieldPoints,
        paramsFromField: paramsFromField, dimOf: dimOf, createMediator: createMediator,
    };
});
