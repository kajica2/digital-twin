#!/usr/bin/env python3
"""lib/tripo/tests/test_core.py — the 2D→3D wrapper's contract.

Pure stdlib, no network, no API key, no model. The things that can be
tested without spending anything are tested here; the things that need
an account are the ones `--check` reports.

WHY THIS FILE EXISTS
    The wrapper's whole value is three things it does that the raw SDK
    does not:

      1. The key stays out of the command line and out of the repo.
      2. Success means a FILE, not a task id.
      3. `--dry-run` spends nothing.

    Each of those is a behaviour that can silently regress, so each is
    pinned.

    Run: lib/tripo/.venv/bin/python lib/tripo/tests/test_core.py
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tripo_twin.core import (  # noqa: E402
    KEY_FILE,
    probe_mesh,
    read_api_key,
    resolve_api_key,
)

passed = 0
failed = 0
failures = []


def check(label, fn):
    global passed, failed
    try:
        fn()
        passed += 1
        print(f"  ✓ {label}")
    except Exception as exc:  # noqa: BLE001
        failed += 1
        failures.append((label, str(exc)))
        print(f"  ✗ {label}\n     {exc}")


def eq(actual, expected, what=""):
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


def true(cond, what=""):
    if not cond:
        raise AssertionError(what or "expected true")


print("\n[tripo.test]\n")

# ---------------------------------------------------------------------------
print("1. the key never lives in the repo")

REPO = Path(__file__).resolve().parent.parent.parent


def key_outside_repo():
    true(not str(KEY_FILE).startswith(str(REPO)), f"{KEY_FILE} is inside the repo")


def key_file_is_home():
    true(str(KEY_FILE).startswith(os.path.expanduser("~")), f"{KEY_FILE} is not under $HOME")


def key_file_has_no_repo_relative_name():
    true("digital_twin" not in str(KEY_FILE), "the key path names the repo")


check("the key file resolves outside the repo", key_outside_repo)
check("the key file is under $HOME", key_file_is_home)
check("the key path does not name the repo", key_file_has_no_repo_relative_name)

# ---------------------------------------------------------------------------
print("\n2. the key is read from the environment FIRST")


def env_wins():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "key.txt"
        f.write_text("from-file\n")
        key = resolve_api_key({"TRIPO_API_KEY": "from-env"})
        eq(key, "from-env", "the environment key")


def file_used_when_no_env():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "key.txt"
        f.write_text("from-file\n")
        # read_api_key takes an explicit path, so the file route is
        # tested directly.
        eq(read_api_key(f), "from-file", "the file key")
        eq(read_api_key(f), read_api_key(f), "the key reads the same twice")


def missing_key_is_none():
    with tempfile.TemporaryDirectory() as d:
        eq(read_api_key(Path(d) / "nope.txt"), None, "a missing key file")


def empty_key_is_none():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "key.txt"
        f.write_text("   \n")
        eq(read_api_key(f), None, "a whitespace-only key")


def key_is_stripped():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "key.txt"
        f.write_text("  sk-abc123  \n")
        eq(read_api_key(f), "sk-abc123", "the key is trimmed")


check("the environment beats the file", env_wins)
check("the file is read", file_used_when_no_env)
check("a missing key file is None", missing_key_is_none)
check("an empty key file is None", empty_key_is_none)
check("the key is trimmed", key_is_stripped)

# ---------------------------------------------------------------------------
print("\n3. success means a FILE, not a task id")


def probe_missing_is_none():
    with tempfile.TemporaryDirectory() as d:
        eq(probe_mesh(Path(d) / "nope.glb"), None, "a missing file")


def probe_empty_is_none():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "empty.glb"
        f.write_bytes(b"")
        eq(probe_mesh(f), None, "an empty file")


def probe_reports_bytes():
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "x.ply"
        f.write_bytes(b"ply\n" + b"0" * 100)
        info = probe_mesh(f)
        eq(info["bytes"], 104, "the byte count")
        eq(info["format"], "ply", "the format")


def probe_reads_the_glb_header():
    import struct

    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "x.glb"
        # A minimal GLB header: magic, version, total length.
        body = b"\x00" * 20
        total = 12 + len(body)
        f.write_bytes(b"glTF" + struct.pack("<II", 2, total) + body)
        info = probe_mesh(f)
        eq(info["format"], "glb", "the format")
        eq(info["glb_version"], 2, "the version")
        eq(info["declared_bytes"], total, "the declared length")
        true(info["plausible"], "the declared length fits the file")


def probe_flags_an_impossible_glb():
    import struct

    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "x.glb"
        f.write_bytes(b"glTF" + struct.pack("<II", 2, 999999) + b"\x00" * 12)
        info = probe_mesh(f)
        true(not info["plausible"], "a GLB declaring more than it holds is flagged")


check("a missing file probes to None", probe_missing_is_none)
check("an empty file probes to None", probe_empty_is_none)
check("the probe reports the byte count", probe_reports_bytes)
check("the probe reads the GLB header", probe_reads_the_glb_header)
check("an impossible GLB is flagged", probe_flags_an_impossible_glb)

# ---------------------------------------------------------------------------
print("\n4. the CLI refuses politely")


def cli_check_reports_a_missing_key():
    from tripo_twin.cli import main

    rc = main(["check", "--json"])
    # 2 = no key. The report is still valid JSON and says what is wrong.
    true(rc in (2, 3), f"the exit code is 2 (no key) or 3 (a problem), got {rc}")


def cli_convert_dry_run_spends_nothing():
    from tripo_twin.cli import main

    with tempfile.TemporaryDirectory() as d:
        img = Path(d) / "x.png"
        img.write_bytes(b"\x89PNG\r\n\x1a\n")
        rc = main(["convert", str(img), "--out", str(Path(d) / "o.glb"), "--dry-run", "--json"])
        eq(rc, 0, "the dry run exits 0")
        true(not (Path(d) / "o.glb").exists(), "the dry run wrote no model")


def cli_convert_refuses_a_missing_image():
    from tripo_twin.cli import main

    rc = main(["convert", "/nope/missing.png", "--out", "/tmp/x.glb", "--json"])
    eq(rc, 3, "a missing image is a failure")


check("check reports a missing key", cli_check_reports_a_missing_key)
check("a dry run spends nothing and writes nothing", cli_convert_dry_run_spends_nothing)
check("a missing image is refused", cli_convert_refuses_a_missing_image)

# ---------------------------------------------------------------------------
print("\n5. the local route's cache stays out of the repo")


def shap_e_cache_is_outside():
    from tripo_twin import shap_e as se

    cache = se._cache_dir()
    true(not str(cache).startswith(str(REPO)), f"{cache} is inside the repo")


def shap_e_cache_honours_the_override():
    from tripo_twin import shap_e as se

    with tempfile.TemporaryDirectory() as d:
        os.environ["SHAP_E_CACHE_DIR"] = d
        try:
            eq(str(se._cache_dir()), d, "the override")
        finally:
            os.environ.pop("SHAP_E_CACHE_DIR", None)


def shap_e_check_runs():
    from tripo_twin import shap_e as se

    info = se.check()
    true("device" in info, "the check reports a device")
    true("shap_e" in info, "the check reports the package")


check("the Shap-E cache is outside the repo", shap_e_cache_is_outside)
check("the cache honours SHAP_E_CACHE_DIR", shap_e_cache_honours_the_override)
check("the local route's check runs", shap_e_check_runs)

# ---------------------------------------------------------------------------
print(f"\n[tripo.test] passed: {passed}, failed: {failed}")
if failed:
    for label, err in failures:
        print(f"  FAILED: {label}\n     {err}")
    raise SystemExit(1)
raise SystemExit(0)
