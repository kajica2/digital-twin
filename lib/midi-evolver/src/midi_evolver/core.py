"""Evolution core for the MIDI evolver — pure Python, no MIDI / IO dependencies.

The core owns a fixed set of *targets* (channel, CC pairs) and moves them with
smooth, band-limited signals. Five continuous controls shape that motion:

    complexity c ∈ [0, 1]
        how much of the machine is awake: the active fraction of targets grows
        from 25 % to 100 %, and each target's voice goes from a single sine to
        a three-harmonic stack.

    speed s ∈ [0, 1]
        how fast the patterns evolve (log-mapped base rate, 0.02 → 2.5 cycles/s).

    depth d ∈ [0, 1]
        amplitude of the swing around centre (0.5): ±0.04 (barely breathing)
        to ±0.47 (full 0..127 sweeps).

    chaos k ∈ [0, 1]
        coherence: 0 = every target rides the same slow wave (orderly),
        1 = each target on its own phase + harmonics + Ornstein–Uhlenbeck drift.

    glide g ∈ [0, 1]
        output smoothing time constant, 0.03 s (snappy) → 1.43 s (soft, laggy).

    bypass (bool)
        freeze: no phase advance, no smoothing, no messages. Releasing resumes
        exactly where it stopped, so there is never a jump.

Every continuous control is itself smoothed (first-order follower, τ = 350 ms) —
a sudden jump bends the motion instead of snapping it.

Everything is deterministic for a given seed: the same seed and the same control
timeline produce the same CC stream.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Iterable, List, Optional, Sequence, Tuple

TWO_PI = 2.0 * math.pi

# Glitch / snap actions — momentarily break the smooth evolution, always with
# eased attack + release and under the slew limiter (nothing ever jump-cuts):
#   snap     jump every target to a new random pose, hold a beat, ease back
#   jump     offset every target by a random ±0.4, ease back
#   stutter  freeze all values where they are for a moment, then resume
#   chop     soft 7 Hz gate: the motion is chopped to the centre and released
#   flicker  11 Hz eased tremolo between the value and its inverse (1 - v)
#   invert   mirror everything around 64 for a beat, then back
#   shuffle  swap the values across the targets (eased), then continue
#   crush    quantise to 5 coarse levels for a beat, then release to smooth
GLITCH_KINDS = ("snap", "jump", "stutter", "chop", "flicker", "invert", "shuffle", "crush")


def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else hi if x > hi else x


def smoothstep(x: float) -> float:
    x = clamp(x, 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


@dataclass
class TargetProfile:
    """Static per-target personality, drawn from the seed."""

    channel: int
    cc: int
    rank: float          # 0..1 — activation order as complexity rises
    k1: float            # fundamental harmonic (multiplier of the global phase)
    k2: float            # second harmonic
    k3: float            # third harmonic
    p1: float            # phases
    p2: float
    p3: float
    drift_tau: float     # seconds — correlation time of the drift noise

    # --- runtime state -------------------------------------------------
    value: float = 0.5   # smoothed 0..1 output
    noise: float = 0.0   # Ornstein–Uhlenbeck drift state (unit variance)
    last_sent: Optional[int] = None  # last 7-bit value emitted (None = never)


class EvolutionCore:
    """The generator. Call :meth:`step` at a fixed rate (e.g. 60 Hz)."""

    RATE_MIN = 0.02          # cycles / second at speed = 0
    RATE_MAX = 2.5           # cycles / second at speed = 1
    PARAM_TAU = 0.35         # s — follower time constant for the controls
    ACTIVATION_SPAN = 0.14   # width of the activation ramp in complexity units
    MIN_ACTIVE_FRACTION = 0.25  # fraction of targets alive even at complexity 0
    AMP_MIN = 0.04           # ± amplitude around 0.5 at depth = 0
    AMP_MAX = 0.47           # ± amplitude around 0.5 at depth = 1
    NOISE_GAIN = 0.30        # drift-noise contribution at chaos = 1
    GLIDE_TAU_MIN = 0.03     # s — output smoothing at glide = 0
    GLIDE_TAU_MAX = 1.43     # s — output smoothing at glide = 1
    MAX_DT = 0.25            # clamp for pathological dt (sleep / suspend)
    CENTER_HOLD = 0.9        # s — how long a "centre" action parks at 0.5
    CENTER_TAU = 0.12        # s — how fast the park blend moves
    SLEW_MAX_CC_PER_S = 480.0  # hard slew limit: ≤ 480 CC units/s (8 per 60 Hz tick) — always
    SLEW_MAX_STEP_CC = 8.0     # …and never more than 8 CC units in a single emitted message
    GLITCH_FAST_TAU = 0.07   # s — output smoothing while a glitch is active (snappier than glide)

    # glitch envelope: (duration s, attack s, release-start s) — all eased by smoothstep
    GLITCH_ENV = {
        "snap": (0.40, 0.04, 0.15),
        "jump": (0.40, 0.04, 0.15),
        "shuffle": (0.40, 0.04, 0.15),
        "invert": (0.70, 0.05, 0.35),
        "stutter": (0.55, 0.03, 0.35),
        "chop": (0.90, 0.03, 0.75),
        "flicker": (0.55, 0.03, 0.40),
        "crush": (0.90, 0.04, 0.65),
    }

    def __init__(
        self,
        targets: Sequence[Tuple[int, int]],
        seed: int = 1,
        complexity: float = 0.5,
        speed: float = 0.4,
        depth: float = 0.45,
        chaos: float = 0.3,
        glide: float = 0.5,
    ) -> None:
        if not targets:
            raise ValueError("EvolutionCore needs at least one (channel, cc) target")
        self._targets_in = [(int(ch), int(cc)) for ch, cc in targets]
        self.seed = int(seed)
        self.complexity = clamp(float(complexity), 0.0, 1.0)
        self.speed = clamp(float(speed), 0.0, 1.0)
        self.depth = clamp(float(depth), 0.0, 1.0)
        self.chaos = clamp(float(chaos), 0.0, 1.0)
        self.glide = clamp(float(glide), 0.0, 1.0)
        self._rng = random.Random(self.seed)
        self.theta = 0.0           # global phase in cycles (unwrapped)
        self.targets: List[TargetProfile] = self._build_targets(self._targets_in)
        self.ticks = 0
        self._center_at: Optional[float] = None   # monotonic time of a centre action
        self._center_blend = 0.0                 # 0 = evolve, 1 = parked at 0.5
        self._center_is_finished = True
        self._glitch: Optional[dict] = None      # {"kind", "t", "pose"} while a glitch runs
        self.glitches_fired = 0

    # ------------------------------------------------------------------ build
    def _build_targets(self, pairs: Iterable[Tuple[int, int]]) -> List[TargetProfile]:
        rng = self._rng
        uniq = sorted(set(pairs))
        profiles = []
        for ch, cc in uniq:
            profiles.append(
                TargetProfile(
                    channel=ch,
                    cc=cc,
                    rank=rng.random(),
                    k1=rng.uniform(0.65, 1.55),
                    k2=rng.uniform(1.9, 3.3),
                    k3=rng.uniform(3.2, 5.1),
                    p1=rng.uniform(0.0, TWO_PI),
                    p2=rng.uniform(0.0, TWO_PI),
                    p3=rng.uniform(0.0, TWO_PI),
                    drift_tau=rng.uniform(0.7, 2.2),
                )
            )
        profiles.sort(key=lambda p: p.rank)
        return profiles

    def reseed(self, seed: Optional[int] = None) -> int:
        """New personalities (phases / harmonics / ranks). Values stay continuous."""
        if seed is None:
            seed = random.SystemRandom().randint(1, 2**31 - 1)
        self.seed = int(seed)
        self._rng = random.Random(self.seed)
        old = {(t.channel, t.cc): t for t in self.targets}
        fresh = self._build_targets(list(old.keys()))
        for t in fresh:
            prev = old.get((t.channel, t.cc))
            if prev is not None:
                t.value = prev.value          # continue from where we are
                t.last_sent = prev.last_sent
        self.targets = fresh
        return self.seed

    # ------------------------------------------------------------------ maths
    @property
    def rate_hz(self) -> float:
        """Current base evolution rate (cycles/second) for the smoothed speed."""
        return self.RATE_MIN * (self.RATE_MAX / self.RATE_MIN) ** self.speed

    @property
    def active_fraction(self) -> float:
        """Fraction of the targets awake at the current (smoothed) complexity."""
        return self.MIN_ACTIVE_FRACTION + (1.0 - self.MIN_ACTIVE_FRACTION) * self.complexity

    @property
    def _ramp_fraction(self) -> float:
        """Ramp input: shifted so that complexity = 1 leaves every rank fully awake."""
        return self.MIN_ACTIVE_FRACTION + (1.0 + self.ACTIVATION_SPAN - self.MIN_ACTIVE_FRACTION) * self.complexity

    @property
    def amplitude(self) -> float:
        return self.AMP_MIN + (self.AMP_MAX - self.AMP_MIN) * self.depth

    def activation(self, profile: TargetProfile) -> float:
        """0..1 weight of a target at the current (smoothed) complexity."""
        if profile.rank <= 0.0:
            return 1.0
        return smoothstep((self._ramp_fraction - profile.rank) / self.ACTIVATION_SPAN)

    def output_tau(self) -> float:
        """Output smoothing time constant — follows the glide control."""
        return self.GLIDE_TAU_MIN + (self.GLIDE_TAU_MAX - self.GLIDE_TAU_MIN) * (self.glide ** 2)

    # ------------------------------------------------------------------ centre
    def center(self) -> None:
        """Park every target at 0.5 for a beat, then let the motion resume."""
        self._center_at = 0.0
        self._center_is_finished = False

    # ------------------------------------------------------------------ glitch
    def glitch(self, kind: str) -> str:
        """Fire a glitch/snap action (one of GLITCH_KINDS). A new one replaces the old."""
        kind = str(kind).lower()
        if kind not in GLITCH_KINDS:
            raise ValueError(f"unknown glitch '{kind}' (valid: {', '.join(GLITCH_KINDS)})")
        self._glitch = {"kind": kind, "t": 0.0, "pose": None}
        self.glitches_fired += 1
        return kind

    def glitch_state(self) -> Optional[dict]:
        g = self._glitch
        if g is None:
            return None
        dur = self.GLITCH_ENV[g["kind"]][0]
        return {"kind": g["kind"], "t": round(g["t"], 3), "duration": dur,
                "progress": round(clamp(g["t"] / dur, 0.0, 1.0), 3)}

    @staticmethod
    def _glitch_env(kind: str, t: float) -> float:
        """Eased envelope of a glitch: smoothstep attack, hold, smoothstep release."""
        dur, attack, release_start = EvolutionCore.GLITCH_ENV[kind]
        up = smoothstep(t / attack) if attack > 0 else 1.0
        down = 1.0 - smoothstep((t - release_start) / max(1e-6, dur - release_start))
        return up * down

    def _glitch_pose(self, kind: str) -> Optional[List[float]]:
        """Snapshot / random pose the glitch moves the targets towards (None: no pose)."""
        cur = [t.value for t in self.targets]
        rng = self._rng
        n = len(cur)
        if kind == "snap":
            return [rng.random() for _ in range(n)]
        if kind == "jump":
            return [clamp(v + rng.uniform(-0.4, 0.4), 0.02, 0.98) for v in cur]
        if kind == "invert":
            return [1.0 - v for v in cur]
        if kind == "stutter":
            return list(cur)
        if kind == "shuffle":
            if n < 2:
                return list(cur)
            perm = list(range(n))
            rng.shuffle(perm)
            if perm == list(range(n)):        # never the identity: rotate by one
                perm = perm[1:] + perm[:1]
            return [cur[p] for p in perm]
        return None                            # chop / flicker / crush work on the live goal

    @staticmethod
    def _glitch_goal(kind: str, goal: float, w: float, pose: Optional[float], t: float) -> float:
        """Apply the glitch to a target's goal. Always a blend — nothing is ever replaced outright."""
        if w <= 0.0:
            return goal
        if kind in ("snap", "jump", "invert", "stutter", "shuffle"):
            if pose is None:
                return goal
            return goal + (pose - goal) * w
        if kind == "chop":
            gate = 0.5 + 0.5 * math.tanh(8.0 * math.sin(TWO_PI * 7.0 * t))
            return goal + (0.5 - goal) * (w * gate)
        if kind == "flicker":
            m = 0.5 - 0.5 * math.cos(TWO_PI * 11.0 * t)      # eased 11 Hz tremolo
            return goal + ((1.0 - goal) - goal) * (w * m * 0.85)
        if kind == "crush":
            q = round(goal * 4.0) / 4.0                     # 5 coarse levels
            return goal + (q - goal) * w
        return goal

    # ------------------------------------------------------------------ step
    def step(
        self,
        dt: float,
        complexity: float,
        speed: float,
        bypass: bool = False,
        depth: float = 0.45,
        chaos: float = 0.3,
        glide: float = 0.5,
    ) -> List[Tuple[int, int, int]]:
        """Advance the engine by *dt* seconds.

        Returns the list of ``(channel, cc, value_7bit)`` that changed since the
        last call. While *bypass* is true nothing moves and nothing is returned.
        """
        if bypass:
            return []
        if dt <= 0.0:
            return []
        dt = min(float(dt), self.MAX_DT)

        # smooth the controls so slider jumps bend the motion
        a_param = 1.0 - math.exp(-dt / self.PARAM_TAU)
        self.complexity += (clamp(float(complexity), 0.0, 1.0) - self.complexity) * a_param
        self.speed += (clamp(float(speed), 0.0, 1.0) - self.speed) * a_param
        self.depth += (clamp(float(depth), 0.0, 1.0) - self.depth) * a_param
        self.chaos += (clamp(float(chaos), 0.0, 1.0) - self.chaos) * a_param
        self.glide += (clamp(float(glide), 0.0, 1.0) - self.glide) * a_param

        # centre action: blend the signal to zero (all values -> 0.5), hold, release
        c_goal = 0.0
        if self._center_at is not None and not self._center_is_finished:
            self._center_at += dt
            c_goal = 1.0 if self._center_at < self.CENTER_HOLD else 0.0
        if c_goal == 0.0 and self._center_blend < 1e-3:
            self._center_blend = 0.0
            if self._center_at is not None and not self._center_is_finished:
                self._center_is_finished = True
                self._center_at = None
        a_center = 1.0 - math.exp(-dt / self.CENTER_TAU)
        self._center_blend += (c_goal - self._center_blend) * a_center
        park = 1.0 - self._center_blend

        # active glitch: advance its clock, freeze the pose on first use, expire when done
        g = self._glitch
        if g is not None:
            g["t"] += dt
            if g["pose"] is None:
                g["pose"] = self._glitch_pose(g["kind"])
            if g["t"] >= self.GLITCH_ENV[g["kind"]][0]:
                self._glitch = None
                g = None

        rate = self.rate_hz
        self.theta += rate * dt
        self.ticks += 1

        c = self.complexity
        k = self.chaos
        ramp = self._ramp_fraction
        amp = self.amplitude
        # a glitch is snappier than the glide allows, but never faster than the slew limit
        tau_out = self.output_tau()
        if g is not None:
            tau_out = min(tau_out, self.GLITCH_FAST_TAU)
        a_out = 1.0 - math.exp(-dt / tau_out)
        # hard slew limit (value units per tick): rate-limited AND capped per emitted step,
        # so a late tick can never turn into a coarse jump — it just takes a few more ticks
        max_step = min(self.SLEW_MAX_CC_PER_S / 127.0 * dt, self.SLEW_MAX_STEP_CC / 127.0)
        common = math.sin(TWO_PI * self.theta)

        out: List[Tuple[int, int, int]] = []
        for idx, t in enumerate(self.targets):
            # three-harmonic voice, and its fundamental only (complexity blend)
            s1 = math.sin(TWO_PI * t.k1 * self.theta + t.p1)
            full = (
                0.62 * s1
                + 0.26 * math.sin(TWO_PI * t.k2 * self.theta + t.p2)
                + 0.12 * math.sin(TWO_PI * t.k3 * self.theta + t.p3)
            )
            voice = (1.0 - c) * s1 + c * full

            # chaos: one shared wave (0) <-> independent voices + drift (1)
            sig = (1.0 - k) * common + k * voice

            # slow drift noise (Ornstein–Uhlenbeck, unit stationary variance)
            t.noise += (
                -t.noise * dt / t.drift_tau
                + math.sqrt(2.0 * dt / t.drift_tau) * self._rng.gauss(0.0, 1.0)
            )
            sig += self.NOISE_GAIN * k * math.tanh(t.noise)

            sig = clamp(sig, -1.0, 1.0) * park
            w = self.activation(t)
            goal = 0.5 + w * amp * sig

            # glitch / snap modifier (eased blend toward a pose, centre, inverse or quantised goal)
            if g is not None:
                kind = g["kind"]
                env = self._glitch_env(kind, g["t"])
                pose_i = g["pose"][idx] if g["pose"] is not None and idx < len(g["pose"]) else None
                goal = self._glitch_goal(kind, goal, env, pose_i, g["t"])

            # exponential smoothing (glide) followed by the slew limiter: always smooth
            delta = (goal - t.value) * a_out
            if delta > max_step:
                delta = max_step
            elif delta < -max_step:
                delta = -max_step
            t.value = clamp(t.value + delta, 0.0, 1.0)

            val = int(round(t.value * 127.0))
            if val != t.last_sent:
                t.last_sent = val
                out.append((t.channel, t.cc, val))
        return out

    # ------------------------------------------------------------------ helpers
    def force_emit(self) -> List[Tuple[int, int, int]]:
        """Clear the change cache so the next step re-sends every target."""
        for t in self.targets:
            t.last_sent = None
        return []

    def values(self) -> List[Tuple[int, int, int]]:
        """Current 7-bit value of every target, sorted by (channel, cc) (no side effects)."""
        return sorted((t.channel, t.cc, int(round(t.value * 127.0))) for t in self.targets)

    def snapshot(self) -> dict:
        return {
            "complexity": round(self.complexity, 4),
            "speed": round(self.speed, 4),
            "depth": round(self.depth, 4),
            "chaos": round(self.chaos, 4),
            "glide": round(self.glide, 4),
            "rate_hz": round(self.rate_hz, 4),
            "active_fraction": round(self.active_fraction, 4),
            "amplitude": round(self.amplitude, 4),
            "output_tau_s": round(self.output_tau(), 4),
            "glitch": self.glitch_state(),
            "glitches_fired": self.glitches_fired,
            "targets": [{"ch": t.channel, "cc": t.cc, "value": int(round(t.value * 127.0)),
                         "weight": round(self.activation(t), 3), "rank": round(t.rank, 3)}
                        for t in self.targets],
            "ticks": self.ticks,
        }
