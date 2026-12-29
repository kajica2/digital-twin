"""Shared parameter store for the evolver.

Five continuous controls + bypass:

    complexity, speed, depth, chaos, glide   0..1
    bypass                                   bool

Thread-safe: HTTP threads, the OSC listener, the CoreMIDI input thread and the
60 Hz ticker all touch it. Every change is tagged with the source that made it
(``http`` / ``osc`` / ``midi`` / ``state``) so the dashboard can show what is
driving the engine.
"""

from __future__ import annotations

import json
import os
import random
import threading
import time
from typing import Any, Dict, Optional

from . import (
    ALL_PARAMS,
    CONTINUOUS_PARAMS,
    DEFAULTS,
    PRESETS,
)

PARAM_NAMES = ALL_PARAMS


def norm01(value: Any, scale_127: bool = True) -> float:
    """Normalise a slider value to 0..1.

    Accepts 0..1 floats, and (when *scale_127*) 0..127 numbers (MIDI style).
    """
    if isinstance(value, str):
        value = value.strip()
        try:
            v = float(value)
        except ValueError:
            if value.lower() in ("on", "true", "yes", "bypass"):
                return 1.0
            if value.lower() in ("off", "false", "no"):
                return 0.0
            raise ValueError(f"not a number: {value!r}")
    else:
        v = float(value)
    if scale_127 and v > 1.0:
        v = v / 127.0
    return max(0.0, min(1.0, v))


def norm_bool(value: Any) -> bool:
    """Normalise a toggle value: 0/1, 0..127, bool, 'on'/'off', 'true'/'false'."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "on", "yes", "bypass", "enabled")
    v = float(value)
    if v > 1.0:          # 0..127 style
        v = v / 127.0
    return v >= 0.5


class ControlState:
    """Holds the controls + bookkeeping. All access goes through a lock."""

    def __init__(
        self,
        complexity: float = DEFAULTS["complexity"],
        speed: float = DEFAULTS["speed"],
        depth: float = DEFAULTS["depth"],
        chaos: float = DEFAULTS["chaos"],
        glide: float = DEFAULTS["glide"],
        bypass: bool = DEFAULTS["bypass"],
        state_path: Optional[str] = None,
    ) -> None:
        self._lock = threading.RLock()
        self._values: Dict[str, float] = {
            "complexity": norm01(complexity),
            "speed": norm01(speed),
            "depth": norm01(depth),
            "chaos": norm01(chaos),
            "glide": norm01(glide),
        }
        self._bypass = bool(bypass)
        self.preset: Optional[int] = None
        self.state_path = os.path.expanduser(state_path) if state_path else None
        self.sources: Dict[str, int] = {"http": 0, "osc": 0, "midi": 0, "state": 0}
        self.last_input: Optional[Dict[str, Any]] = None
        self.changed_count = 0
        if self.state_path:
            self._load()

    # ------------------------------------------------------------------ io
    def _load(self) -> None:
        try:
            with open(self.state_path, "r", encoding="utf-8") as fh:
                d = json.load(fh)
            for k in CONTINUOUS_PARAMS:
                if k in d:
                    self._values[k] = norm01(d[k])
            self._bypass = bool(d.get("bypass", self._bypass))
            self.preset = d.get("preset")
            self.sources["state"] = 1
        except FileNotFoundError:
            pass
        except Exception:
            pass  # corrupt state file — ignore, defaults win

    def save(self) -> None:
        if not self.state_path:
            return
        try:
            os.makedirs(os.path.dirname(self.state_path), exist_ok=True)
            tmp = self.state_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(self.raw(), fh)
            os.replace(tmp, self.state_path)
        except Exception:
            pass

    # ------------------------------------------------------------------ read
    def raw(self) -> Dict[str, Any]:
        with self._lock:
            d: Dict[str, Any] = dict(self._values)
            d["bypass"] = self._bypass
            d["preset"] = self.preset
            return d

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            d: Dict[str, Any] = dict(self._values)
            d["bypass"] = self._bypass
            d["preset"] = self.preset
            d["sources"] = dict(self.sources)
            d["last_input"] = dict(self.last_input) if self.last_input else None
            d["changed_count"] = self.changed_count
            return d

    # ------------------------------------------------------------------ write
    def _apply_locked(self, updates: Dict[str, Any], source: str) -> Dict[str, Any]:
        changed: Dict[str, Any] = {}
        for key, value in updates.items():
            if key not in PARAM_NAMES or value is None:
                continue
            if key == "bypass":
                new = norm_bool(value)
                if new != self._bypass:
                    changed[key] = new
                    self._bypass = new
            else:
                new = norm01(value)
                cur = self._values[key]
                if abs(new - cur) > 1e-6:
                    changed[key] = new
                    self._values[key] = new
        if changed:
            if any(k in CONTINUOUS_PARAMS for k in changed):
                self.preset = None
            self.sources[source] = self.sources.get(source, 0) + 1
            self.changed_count += 1
            self.last_input = {"source": source, "at": time.time(), "changed": changed}
            self.save()
        return changed

    def apply(self, updates: Dict[str, Any], source: str = "http") -> Dict[str, Any]:
        """Apply a partial update; returns the keys whose value changed."""
        if not isinstance(updates, dict):
            raise ValueError("updates must be a dict")
        with self._lock:
            return self._apply_locked(updates, source)

    def apply_preset(self, number: int, source: str = "http") -> Dict[str, Any]:
        n = int(number)
        if n not in PRESETS:
            raise ValueError(f"unknown preset {number} (valid: {sorted(PRESETS)})")
        p = PRESETS[n]
        updates = {k: p[k] for k in CONTINUOUS_PARAMS}
        with self._lock:
            changed = self._apply_locked(updates, source)
            self.preset = n
            self.last_input = {"source": source, "at": time.time(),
                               "changed": changed, "preset": n, "name": p["name"]}
            self.save()
            return changed

    def note_action(self, action: str, source: str = "http") -> None:
        """Record a one-shot action (reseed / center / randomize) for the dashboard."""
        with self._lock:
            self.sources[source] = self.sources.get(source, 0) + 1
            self.changed_count += 1
            self.last_input = {"source": source, "at": time.time(), "action": action}
            self.save()

    def randomize(self, source: str = "http") -> Dict[str, Any]:
        """Jump to a random point in parameter space (still smoothed by the core)."""
        rng = random.SystemRandom()
        updates = {
            "complexity": round(rng.uniform(0.15, 0.95), 3),
            "speed": round(rng.uniform(0.1, 0.9), 3),
            "depth": round(rng.uniform(0.2, 0.9), 3),
            "chaos": round(rng.uniform(0.0, 0.95), 3),
            "glide": round(rng.uniform(0.1, 0.9), 3),
        }
        with self._lock:
            changed = self._apply_locked(updates, source)
            self.last_input = {"source": source, "at": time.time(), "changed": changed, "action": "randomize"}
            self.save()
            return changed

    def reset(self, source: str = "http") -> None:
        with self._lock:
            self._apply_locked({k: DEFAULTS[k] for k in PARAM_NAMES}, source=source)
            self.preset = None
            self.save()
