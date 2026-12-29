#!/usr/bin/env python3
"""Unit tests for the MIDI evolver core, controls and OSC codec.

Pure stdlib — no MIDI / network needed. Works with any Python 3.9+:

    python3 lib/midi-evolver/tests/test_core.py
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))

from midi_evolver.controls import ControlState, norm01, norm_bool  # noqa: E402
from midi_evolver.core import EvolutionCore, clamp  # noqa: E402
from midi_evolver.osc import ACTION_ADDRESSES, encode_osc, encode_osc_float, encode_osc_int, parse_osc  # noqa: E402
from midi_evolver import DEFAULT_CC_CHANNEL, DEFAULT_CC_GLITCH_BASE, DEFAULTS, GLITCH_KINDS, PRESETS  # noqa: E402
from midi_evolver.targets import FALLBACK_TARGETS, parse_targets  # noqa: E402

TARGETS = [(0, 21), (0, 22), (0, 23), (0, 24), (1, 11)]


def run(core, seconds, dt=1 / 60.0, **kw):
    """Run the core and collect (t, [(ch, cc, val), ...]) events."""
    events = []
    t = 0.0
    for _ in range(int(round(seconds / dt))):
        changed = core.step(dt, **kw)
        t += dt
        for ch, cc, val in changed:
            events.append((t, ch, cc, val))
    return events


def per_target(events):
    out = {}
    for t, ch, cc, val in events:
        out.setdefault((ch, cc), []).append(val)
    return out


class CoreTests(unittest.TestCase):
    def test_requires_targets(self):
        with self.assertRaises(ValueError):
            EvolutionCore([])

    def test_deterministic_for_seed(self):
        kw = dict(complexity=0.7, speed=0.6, depth=0.5, chaos=0.5, glide=0.4)
        a = EvolutionCore(TARGETS, seed=123)
        b = EvolutionCore(TARGETS, seed=123)
        self.assertEqual(run(a, 2.0, **kw), run(b, 2.0, **kw))
        c = EvolutionCore(TARGETS, seed=124)
        self.assertNotEqual(run(a, 2.0, **kw), run(c, 2.0, **kw))

    def test_first_step_emits_every_target(self):
        core = EvolutionCore(TARGETS, seed=1)
        changed = core.step(1 / 60, complexity=0.5, speed=0.4)
        self.assertEqual({(ch, cc) for ch, cc, _ in changed}, set(TARGETS))

    def test_values_stay_in_midi_range(self):
        core = EvolutionCore(TARGETS, seed=9)
        for _t, _ch, _cc, val in run(core, 3.0, complexity=1.0, speed=1.0, depth=1.0, chaos=1.0, glide=0.0):
            self.assertGreaterEqual(val, 0)
            self.assertLessEqual(val, 127)

    def test_bypass_freezes(self):
        core = EvolutionCore(TARGETS, seed=1)
        run(core, 0.5, complexity=0.8, speed=0.8)
        before = core.values()
        theta = core.theta
        changed = core.step(1 / 60, complexity=0.8, speed=0.8, bypass=True)
        self.assertEqual(changed, [])
        self.assertEqual(core.values(), before)
        self.assertEqual(core.theta, theta)
        # and it resumes
        after = run(core, 0.5, complexity=0.8, speed=0.8)
        self.assertTrue(after)
        self.assertGreater(core.theta, theta)

    def test_smooth_output(self):
        """Consecutive CC values change by small steps (no jumps)."""
        core = EvolutionCore(TARGETS, seed=3, glide=0.5, speed=0.4)
        events = run(core, 4.0, complexity=0.5, speed=0.4, depth=0.6, chaos=0.4, glide=0.5)
        by = per_target(events)
        max_step = 0
        for vals in by.values():
            for a, b in zip(vals, vals[1:]):
                max_step = max(max_step, abs(b - a))
        self.assertLessEqual(max_step, 4, f"max step {max_step} is too coarse for a smooth stream")
        # and it does move a decent amount over 4 s
        spans = [max(v) - min(v) for v in by.values() if len(v) > 2]
        self.assertTrue(spans and max(spans) > 10)

    def test_speed_controls_rate(self):
        slow = EvolutionCore(TARGETS, seed=5)
        fast = EvolutionCore(TARGETS, seed=5)
        run(slow, 0.6, complexity=0.6, speed=0.05)
        run(fast, 0.6, complexity=0.6, speed=0.05)
        ev_slow = run(slow, 4.0, complexity=0.6, speed=0.05, chaos=0.3)
        ev_fast = run(fast, 4.0, complexity=0.6, speed=0.9, chaos=0.3)
        self.assertGreater(fast.rate_hz, slow.rate_hz * 10)
        self.assertGreater(len(ev_fast), len(ev_slow) * 2)
        self.assertGreater(fast.theta, slow.theta * 5)

    def test_complexity_controls_how_much_moves(self):
        lo = EvolutionCore(TARGETS, seed=7)
        hi = EvolutionCore(TARGETS, seed=7)
        run(lo, 0.6, complexity=0.05, speed=0.5)
        run(hi, 0.6, complexity=0.9, speed=0.5)
        ev_lo = run(lo, 4.0, complexity=0.05, speed=0.5, depth=0.6)
        ev_hi = run(hi, 4.0, complexity=0.9, speed=0.5, depth=0.6)
        moving_lo = len({(ch, cc) for _t, ch, cc, _v in ev_lo})
        moving_hi = len({(ch, cc) for _t, ch, cc, _v in ev_hi})
        self.assertLess(lo.active_fraction, 0.35)
        self.assertGreater(hi.active_fraction, 0.9)
        self.assertGreater(moving_hi, moving_lo)
        self.assertLessEqual(moving_lo, 3)

    def test_depth_controls_amplitude(self):
        shallow = EvolutionCore(TARGETS, seed=11)
        deep = EvolutionCore(TARGETS, seed=11)
        run(shallow, 0.6, complexity=1.0, speed=0.6, depth=0.05, chaos=0.0)
        run(deep, 0.6, complexity=1.0, speed=0.6, depth=1.0, chaos=0.0)
        ev_s = run(shallow, 4.0, complexity=1.0, speed=0.6, depth=0.05, chaos=0.0)
        ev_d = run(deep, 4.0, complexity=1.0, speed=0.6, depth=1.0, chaos=0.0)
        vals_s = [v for _t, _c, _cc, v in ev_s]
        vals_d = [v for _t, _c, _cc, v in ev_d]
        span_s = max(vals_s) - min(vals_s)
        span_d = max(vals_d) - min(vals_d)
        self.assertLess(span_s, 20)
        self.assertGreater(span_d, 50)
        self.assertLess(span_s * 3, span_d)
        self.assertLess(shallow.amplitude, deep.amplitude)

    def test_chaos_controls_coherence(self):
        coherent = EvolutionCore(TARGETS, seed=13)
        chaotic = EvolutionCore(TARGETS, seed=13)
        run(coherent, 0.6, complexity=1.0, speed=0.5, chaos=0.0)
        run(chaotic, 0.6, complexity=1.0, speed=0.5, chaos=1.0)
        run(coherent, 2.0, complexity=1.0, speed=0.5, chaos=0.0)
        run(chaotic, 2.0, complexity=1.0, speed=0.5, chaos=1.0)
        spread_c = max(v for _c, _cc, v in coherent.values()) - min(v for _c, _cc, v in coherent.values())
        spread_x = max(v for _c, _cc, v in chaotic.values()) - min(v for _c, _cc, v in chaotic.values())
        self.assertLessEqual(spread_c, 1, "chaos=0 → all active targets ride the same wave")
        self.assertGreater(spread_x, 8, "chaos=1 → targets drift apart")

    def test_glide_controls_smoothness(self):
        snappy = EvolutionCore(TARGETS, seed=17)
        lazy = EvolutionCore(TARGETS, seed=17)
        run(snappy, 0.6, complexity=0.8, speed=0.7, glide=0.0)
        run(lazy, 0.6, complexity=0.8, speed=0.7, glide=1.0)
        ev_s = run(snappy, 3.0, complexity=0.8, speed=0.7, glide=0.0)
        ev_l = run(lazy, 3.0, complexity=0.8, speed=0.7, glide=1.0)
        step_s = max(abs(b - a) for vals in per_target(ev_s).values() for a, b in zip(vals, vals[1:]))
        step_l = max(abs(b - a) for vals in per_target(ev_l).values() for a, b in zip(vals, vals[1:]))
        self.assertLess(snappy.output_tau(), 0.05)
        self.assertGreater(lazy.output_tau(), 1.0)
        self.assertGreater(step_s, step_l)

    def test_center_parks_then_resumes(self):
        core = EvolutionCore(TARGETS, seed=19, complexity=0.9, speed=0.5, depth=0.8)
        run(core, 1.5, complexity=0.9, speed=0.5, depth=0.8)
        core.center()
        run(core, 1.0, complexity=0.9, speed=0.5, depth=0.8)
        parked = [v for _c, _cc, v in core.values()]
        self.assertTrue(all(abs(v - 63.5) <= 2.5 for v in parked), parked)
        events = run(core, 3.0, complexity=0.9, speed=0.5, depth=0.8)
        self.assertTrue(events, "motion resumes after the centre hold")
        later = [v for _c, _cc, v in core.values()]
        self.assertGreater(max(later) - min(later), 4)

    def test_reseed_keeps_values_continuous(self):
        core = EvolutionCore(TARGETS, seed=21)
        run(core, 1.0, complexity=0.8, speed=0.6, depth=0.6)
        before = core.values()
        seed = core.reseed()
        self.assertNotEqual(seed, 21)
        self.assertEqual(len(core.targets), len(TARGETS))
        self.assertEqual(core.values(), before)

    def test_snapshot_shape(self):
        core = EvolutionCore(TARGETS, seed=2)
        snap = core.snapshot()
        for k in ("complexity", "speed", "depth", "chaos", "glide", "rate_hz", "active_fraction", "targets"):
            self.assertIn(k, snap)
        self.assertEqual(len(snap["targets"]), len(TARGETS))


class GlitchTests(unittest.TestCase):
    KW = dict(complexity=0.85, speed=0.5, depth=0.7, chaos=0.5, glide=0.5)
    DT = 1.0 / 60.0

    def _warm(self, seed=31):
        core = EvolutionCore(TARGETS, seed=seed)
        for _ in range(60):
            core.step(self.DT, **self.KW)
        return core

    def _trace(self, core, seconds):
        """Step tick by tick → (list of {(ch,cc): value}, max per-tick step)."""
        frames = []
        prev = {(ch, cc): v for ch, cc, v in core.values()}
        max_step = 0
        for _ in range(int(round(seconds / self.DT))):
            core.step(self.DT, **self.KW)
            cur = {(ch, cc): v for ch, cc, v in core.values()}
            for k, v in cur.items():
                max_step = max(max_step, abs(v - prev[k]))
            frames.append(cur)
            prev = cur
        return frames, max_step

    def test_eight_glitch_kinds(self):
        self.assertEqual(len(GLITCH_KINDS), 8)
        self.assertEqual(set(GLITCH_KINDS),
                         {"snap", "jump", "stutter", "chop", "flicker", "invert", "shuffle", "crush"})
        self.assertEqual(len(set(DEFAULT_CC_GLITCH_BASE + i for i in range(len(GLITCH_KINDS)))), 8)

    def test_unknown_glitch_raises(self):
        core = EvolutionCore(TARGETS, seed=1)
        with self.assertRaises(ValueError):
            core.glitch("explode")

    def test_glitch_is_always_smooth_and_expires(self):
        """Every glitch: eased (≤ slew limit per tick), bounded, and over within ~1 s."""
        for kind in GLITCH_KINDS:
            core = self._warm()
            core.glitch(kind)
            self.assertEqual(core.glitch_state()["kind"], kind)
            frames, max_step = self._trace(core, 1.2)
            self.assertLessEqual(max_step, 9, f"{kind}: per-tick step {max_step} exceeds the slew limit")
            self.assertIsNone(core.glitch_state(), f"{kind}: still active after 1.2 s")
            self.assertEqual(core.glitches_fired, 1)

    def test_glitch_starts_eased_not_instant(self):
        """The first tick of a snap moves ≤ the slew limit — no jump cut."""
        core = self._warm()
        before = {(ch, cc): v for ch, cc, v in core.values()}
        core.glitch("snap")
        core.step(self.DT, **self.KW)
        after = {(ch, cc): v for ch, cc, v in core.values()}
        first_step = max(abs(after[k] - before[k]) for k in before)
        self.assertLessEqual(first_step, 9)
        frames, _ = self._trace(core, 0.4)
        moved = max(abs(frames[-1][k] - before[k]) for k in before)
        self.assertGreater(moved, 10, "a snap should actually move things (eased over its envelope)")

    def test_every_glitch_changes_the_stream(self):
        for kind in GLITCH_KINDS:
            ctrl = self._warm()
            test = self._warm()
            test.glitch(kind)
            f_ctrl, _ = self._trace(ctrl, 1.0)
            f_test, _ = self._trace(test, 1.0)
            dev = max(abs(f_test[i][k] - f_ctrl[i][k]) for i in range(len(f_ctrl)) for k in f_ctrl[i])
            self.assertGreater(dev, 6, f"{kind} had no audible effect (max deviation {dev})")

    def test_stutter_holds_then_returns(self):
        core = self._warm()
        snap = {(ch, cc): v for ch, cc, v in core.values()}
        core.glitch("stutter")
        frames, _ = self._trace(core, 0.30)          # inside the hold window
        held = max(abs(frames[-1][k] - snap[k]) for k in snap)
        self.assertLessEqual(held, 4, "stutter should hold the snapshot values")
        self.assertIsNotNone(core.glitch_state())
        self._trace(core, 0.40)                      # release
        self.assertIsNone(core.glitch_state())

    def test_invert_mirrors_around_centre(self):
        # chaos 0 + complexity 1 → all targets share the same value, so the mirror is checkable
        kw = dict(complexity=1.0, speed=0.3, depth=0.8, chaos=0.0, glide=0.2)
        core = EvolutionCore(TARGETS, seed=7)
        for _ in range(90):
            core.step(self.DT, **kw)
        before = {v for _c, _cc, v in core.values()}
        self.assertEqual(len(before), 1, "shared wave: all values equal")
        v0 = before.pop()
        core.glitch("invert")
        for _ in range(int(0.35 / self.DT)):
            core.step(self.DT, **kw)
        mid = sorted({v for _c, _cc, v in core.values()})
        self.assertLessEqual(max(abs(v - (127 - v0)) for v in mid), 6, f"invert: {mid} vs {127 - v0}")

    def test_shuffle_permutes_without_identity(self):
        core = EvolutionCore(TARGETS, seed=3)
        vals = [0.1, 0.3, 0.5, 0.7, 0.9]
        for t, v in zip(core.targets, vals):
            t.value = v
        pose = core._glitch_pose("shuffle")
        self.assertEqual(sorted(pose), sorted(vals))
        self.assertNotEqual(pose, vals, "shuffle must not be the identity")

    def test_osc_action_addresses_cover_glitches(self):
        for kind in GLITCH_KINDS:
            self.assertEqual(ACTION_ADDRESSES.get("/evolver/glitch/" + kind), ("glitch", kind))
        self.assertEqual(ACTION_ADDRESSES.get("/evolver/glitch"), ("glitch", None))


class ControlStateTests(unittest.TestCase):
    def test_normalisers(self):
        self.assertEqual(norm01(64), 64 / 127)
        self.assertEqual(norm01(127), 1.0)
        self.assertEqual(norm01(0.5), 0.5)
        self.assertEqual(norm01(2.0), 2 / 127)       # > 1 is read as a 0..127 value
        self.assertEqual(norm01(-1), 0.0)
        self.assertEqual(norm01(200), 1.0)
        self.assertEqual(norm01("0.25"), 0.25)
        self.assertTrue(norm_bool(127))
        self.assertTrue(norm_bool("on"))
        self.assertFalse(norm_bool(0))
        self.assertFalse(norm_bool(63))
        self.assertTrue(norm_bool(64))

    def test_apply_tracks_source_and_changes(self):
        st = ControlState()
        self.assertEqual(st.raw()["complexity"], DEFAULTS["complexity"])
        changed = st.apply({"complexity": 0.9}, source="osc")
        self.assertEqual(changed, {"complexity": 0.9})
        self.assertEqual(st.apply({"complexity": 0.9}, source="osc"), {})
        self.assertEqual(st.sources["osc"], 1)
        self.assertEqual(st.last_input["source"], "osc")

    def test_preset_sets_all_continuous_params(self):
        st = ControlState()
        p = PRESETS[3]
        st.apply_preset(3, source="midi")
        raw = st.raw()
        for k in ("complexity", "speed", "depth", "chaos", "glide"):
            self.assertAlmostEqual(raw[k], p[k], places=5)
        self.assertEqual(raw["preset"], 3)
        self.assertEqual(st.snapshot()["preset"], 3)
        # moving a slider clears the preset tag
        st.apply({"speed": 0.11}, source="http")
        self.assertIsNone(st.raw()["preset"])

    def test_unknown_preset_raises(self):
        with self.assertRaises(ValueError):
            ControlState().apply_preset(99)

    def test_randomize_and_reset(self):
        st = ControlState()
        st.randomize(source="osc")
        self.assertEqual(st.last_input["action"], "randomize")
        st.reset(source="osc")
        self.assertEqual(st.raw()["complexity"], DEFAULTS["complexity"])
        self.assertIsNone(st.raw()["preset"])

    def test_state_file_persists(self):
        import tempfile
        path = os.path.join(tempfile.mkdtemp(), "state.json")
        st = ControlState(state_path=path)
        st.apply({"complexity": 0.77, "bypass": True}, source="http")
        again = ControlState(state_path=path)
        self.assertAlmostEqual(again.raw()["complexity"], 0.77, places=5)
        self.assertTrue(again.raw()["bypass"])

    def test_cc_channel_is_16th(self):
        self.assertEqual(DEFAULT_CC_CHANNEL, 15)  # 0-based → MIDI channel 16


class OscAndTargetsTests(unittest.TestCase):
    def test_osc_roundtrip_float(self):
        addr, args = parse_osc(encode_osc_float("/evolver/speed", 0.375))
        self.assertEqual(addr, "/evolver/speed")
        self.assertEqual(args[0][0], "f")
        self.assertAlmostEqual(args[0][1], 0.375, places=6)

    def test_osc_roundtrip_int(self):
        addr, args = parse_osc(encode_osc_int("/evolver/bypass", 1))
        self.assertEqual((addr, args[0]), ("/evolver/bypass", ("i", 1)))

    def test_osc_roundtrip_string(self):
        addr, args = parse_osc(encode_osc("/evolver/state", '{"ok":true}'))
        self.assertEqual(args[0], ("s", '{"ok":true}'))

    def test_parse_targets_spec(self):
        self.assertEqual(parse_targets("0:1-3, 1:11"), [(0, 1), (0, 2), (0, 3), (1, 11)])
        with self.assertRaises(ValueError):
            parse_targets("nope")
        with self.assertRaises(ValueError):
            parse_targets("0:1-200")

    def test_fallback_targets_are_continuous_ccs_only(self):
        self.assertIn((0, 21), FALLBACK_TARGETS)
        self.assertIn((1, 23), FALLBACK_TARGETS)
        self.assertEqual(len(set(FALLBACK_TARGETS)), len(FALLBACK_TARGETS))
        # no bang CCs (5,6,8,9,11,12,13,16 on channel 0) in the fallback set
        for bang_cc in (5, 6, 8, 9, 11, 12, 13, 16):
            self.assertNotIn((0, bang_cc), FALLBACK_TARGETS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
