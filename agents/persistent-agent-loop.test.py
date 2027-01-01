#!/usr/bin/env python3
"""
agents/persistent-agent-loop.test.py — tests for the served-dashboard hook.

The feature under test: `run` refreshes the SERVED dashboard (the page
`pages/cognitive-twin.html` iframes) on pause/exit, and every
DASHBOARD_REFRESH_EVERY iterations while it works, so the human view
stops going stale. The rule with teeth: discovery walks UP from the
state file, never the CWD, so a throwaway run in a scratch dir must
write NOTHING — no stray `pages/` tree, no litter.

Pure stdlib, no network, no model. Uses the built-in demo model.

    python3 agents/persistent-agent-loop.test.py
"""

from __future__ import annotations

import importlib.util
import io
import os
import shutil
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODULE = HERE / "persistent-agent-loop.py"

# the filename carries a hyphen, so import it by path
_spec = importlib.util.spec_from_file_location("persistent_agent_loop", MODULE)
pal = importlib.util.module_from_spec(_spec)
# py3.9 dataclasses resolve type hints through sys.modules[cls.__module__],
# so the module has to be registered before it executes
sys.modules["persistent_agent_loop"] = pal
_spec.loader.exec_module(pal)

passed = 0
failed = 0
failures = []


def assert_eq(label, actual, expected):
    global passed, failed
    if actual == expected:
        passed += 1
        print(f"  \u2713 {label}")
    else:
        failed += 1
        failures.append((label, expected, actual))
        print(f"  \u2717 {label}")
        print(f"      expected: {expected!r}")
        print(f"      got:      {actual!r}")


def assert_true(label, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  \u2713 {label}")
    else:
        failed += 1
        failures.append((label, "true", f"false  {detail}".rstrip()))
        print(f"  \u2717 {label}")
        if detail:
            print(f"      {detail}")


TMP = Path(tempfile.mkdtemp(prefix="agent-loop-test-"))
PLACEHOLDER = "<!-- placeholder marker -->"
print("\n[agent-loop.test]\n")


def fake_repo(name="repo"):
    """A repo-shaped temp dir with the served dashboard in place."""
    root = TMP / name
    (root / ".agent").mkdir(parents=True, exist_ok=True)
    (root / "pages").mkdir(parents=True, exist_ok=True)
    (root / "pages" / "agent-dashboard.html").write_text(PLACEHOLDER, encoding="utf-8")
    return root


def served(root):
    return (root / "pages" / "agent-dashboard.html").read_text(encoding="utf-8")


def run_loop(argv):
    """Run the CLI in-process; returns (exit_code, stdout_text)."""
    buf = io.StringIO()
    with redirect_stdout(buf):
        try:
            code = pal.main(argv)
        except SystemExit as exc:          # argparse usage errors
            code = exc.code or 0
    return code, buf.getvalue()


# ---------------------------------------------------------------------------
print("1. discovery walks up from the state file, not the CWD")
root = fake_repo("disc")
state = root / ".agent" / "state.json"
state.write_text("{}", encoding="utf-8")
assert_eq("finds pages/ next to .agent/",
          pal.find_served_dashboard(state), root / "pages" / "agent-dashboard.html")

deep = root / "runs" / "one"
deep.mkdir(parents=True, exist_ok=True)
deep_state = deep / "state.json"
deep_state.write_text("{}", encoding="utf-8")
assert_eq("finds it from a nested state file",
          pal.find_served_dashboard(deep_state), root / "pages" / "agent-dashboard.html")

scratch = TMP / "scratch" / ".agent"
scratch.mkdir(parents=True, exist_ok=True)
scratch_state = scratch / "state.json"
scratch_state.write_text("{}", encoding="utf-8")
assert_eq("scratch dir with no served page -> None",
          pal.find_served_dashboard(scratch_state), None)

# relative state path: discovery must still work off the state file
cwd = os.getcwd()
try:
    os.chdir(str(root))
    assert_eq("relative .agent/state.json resolves from the state file's own tree",
              pal.find_served_dashboard(Path(".agent/state.json")),
              Path("pages/agent-dashboard.html"))
finally:
    os.chdir(cwd)

# ---------------------------------------------------------------------------
print("\n2. render_dashboard")
st = pal.State.new("ship <the> & thing", ["step one", "step two"])
st.memory["key"] = "value"
st.log_event("note", "hello")
doc = pal.render_dashboard(st)
assert_true("renders the goal", "ship &lt;the&gt; &amp; thing" in doc)
assert_true("HTML-escapes the goal (no raw angle brackets)",
            "ship <the>" not in doc)
assert_true("renders plan rows", "step one" in doc and "step two" in doc)
assert_true("renders memory", "key" in doc and "value" in doc)
assert_true("renders journal entries", "hello" in doc)
assert_true("renders status badge", "running" in doc)

st.plan[0].status = "done"
assert_true("reflects step state changes", "done" in pal.render_dashboard(st))

# ---------------------------------------------------------------------------
print("\n3. write_dashboard creates parents and writes atomically")
out = TMP / "deep" / "nested" / "view.html"
pal.write_dashboard(st, out)
assert_true("creates missing parent dirs", out.exists())
assert_true("writes the rendered doc", "ship" in out.read_text(encoding="utf-8"))
leftovers = [p for p in out.parent.iterdir() if p.name.startswith(".agent-tmp-")]
assert_eq("no temp files left behind", leftovers, [])

# ---------------------------------------------------------------------------
print("\n4. refresh_dashboard is total (never raises, returns the target)")
explicit = TMP / "explicit.html"
assert_eq("explicit out -> that path",
          pal.refresh_dashboard(st, scratch_state, explicit), explicit)
assert_true("explicit out was written", explicit.exists())

assert_eq("no target, no out -> None (writes nothing)",
          pal.refresh_dashboard(st, scratch_state, None), None)
assert_eq("scratch dir still has no pages/ tree",
          (TMP / "scratch" / "pages").exists(), False)

# an unwritable target must not raise
blocker = TMP / "blocker"
blocker.write_text("i am a file, not a directory", encoding="utf-8")
with redirect_stdout(io.StringIO()):          # the failure line is expected here
    unwritable = pal.refresh_dashboard(st, scratch_state, blocker / "sub" / "x.html")
assert_eq("unwritable target -> None, no exception", unwritable, None)

# ---------------------------------------------------------------------------
print("\n5. run() auto-refreshes the served dashboard on exit")
repo = fake_repo("auto")
rc, out_txt = run_loop(["run", "--goal", "demo goal", "--plan", "one step",
                        "--state", str(repo / ".agent" / "state.json")])
assert_eq("run finishes (demo model)", rc, 0)
text = served(repo)
assert_true("served dashboard rewritten with live goal",
            "demo goal" in text, text[:60])
assert_true("placeholder replaced", PLACEHOLDER not in text)
assert_true("run does not clobber the local .agent/dashboard.html",
            not (repo / ".agent" / "dashboard.html").exists())
assert_true("reports the refresh", "served dashboard refreshed" in out_txt, out_txt)

# ---------------------------------------------------------------------------
print("\n6. --no-dashboard leaves the served page alone")
repo = fake_repo("quiet")
rc, _ = run_loop(["run", "--goal", "second goal", "--plan", "a step",
                  "--state", str(repo / ".agent" / "state.json"), "--no-dashboard"])
assert_eq("run still finishes", rc, 0)
assert_eq("--no-dashboard preserves the file", served(repo), PLACEHOLDER)

# ---------------------------------------------------------------------------
print("\n7. --dashboard-out targets a path discovery would never find")
repo = fake_repo("explicit-run")
target = TMP / "nowhere" / "live.html"
rc, out_txt = run_loop(["run", "--goal", "third goal", "--plan", "a step",
                        "--state", str(repo / ".agent" / "state.json"),
                        "--dashboard-out", str(target)])
assert_eq("run finishes", rc, 0)
assert_true("explicit target written", target.exists())
assert_true("explicit target has the goal", "third goal" in target.read_text(encoding="utf-8"))
assert_eq("discovered page untouched", served(repo), PLACEHOLDER)

# ---------------------------------------------------------------------------
print("\n8. the in-loop periodic refresh fires (not just the exit refresh)")
repo = fake_repo("periodic")
calls = []
real_refresh = pal.refresh_dashboard


def counting_refresh(st_, path_, out_=None):
    calls.append(st_.iteration)
    return real_refresh(st_, path_, out_)


pal.refresh_dashboard = counting_refresh
try:
    rc, _ = run_loop(["run", "--goal", "long goal",
                      "--plan", ";;".join(f"step {i}" for i in range(1, 7)),
                      "--state", str(repo / ".agent" / "state.json")])
finally:
    pal.refresh_dashboard = real_refresh

assert_eq("run finishes", rc, 0)
assert_true(f"refreshed more than once ({len(calls)} calls)", len(calls) >= 2,
            str(len(calls)))
assert_true("a periodic refresh happened mid-run (iteration < final)",
            any(i < max(calls) for i in calls), str(calls))

# ---------------------------------------------------------------------------
print("\n9. the explicit dashboard command still works")
repo = fake_repo("cmd")
pal.State.new("cmd goal", ["x"]).save(repo / ".agent" / "state.json")
rc, out_txt = run_loop(["dashboard", "--state", str(repo / ".agent" / "state.json"),
                        "--out", str(TMP / "cmd-out" / "d.html")])
assert_eq("dashboard exits 0", rc, 0)
assert_true("wrote the requested file", (TMP / "cmd-out" / "d.html").exists())
assert_true("says what it wrote", "wrote" in out_txt, out_txt)

rc, _ = run_loop(["dashboard", "--state", str(TMP / "absent" / "state.json")])
assert_eq("missing state -> exit 1", rc, 1)

# ---------------------------------------------------------------------------
print("\n9b. reset clears the stale served dashboard")
repo = fake_repo("reset")
_old = pal.State.new("old goal that must go", ["a step"])
_old.status = "done"
_old.save(repo / ".agent" / "state.json")
pal.write_dashboard(_old, repo / "pages" / "agent-dashboard.html")
assert_true("dashboard shows the old goal before reset",
            "old goal that must go" in served(repo))
rc, out_txt = run_loop(["reset", "--state", str(repo / ".agent" / "state.json")])
assert_eq("reset exits 0", rc, 0)
assert_true("the state file is gone", not (repo / ".agent" / "state.json").exists())
assert_true("the served dashboard no longer claims the old run",
            "old goal that must go" not in served(repo))
assert_true("the served dashboard says there is no active run",
            "no active run" in served(repo))
assert_true("reset reports it cleared the served dashboard",
            "cleared served dashboard" in out_txt, out_txt)

# ---------------------------------------------------------------------------
try:
    shutil.rmtree(TMP, ignore_errors=True)
except Exception:
    pass


# ---------------------------------------------------------------------------
# 10. the exec envelope: the one verb that touches the machine
# ---------------------------------------------------------------------------
print("\n10. the exec envelope")

assert_true("a declared npm script is allowed",
            pal.check_command("npm run test:twin-handoff")[0] is not None)
assert_true("a read-only git command is allowed",
            pal.check_command("git log --oneline -3")[0] is not None)
assert_true("git commit is refused",
            "read-only" in pal.check_command("git commit -m nope")[1])
assert_true("npm install is refused",
            pal.check_command("npm install")[0] is None)
assert_true("a binary off the allowlist is refused",
            pal.check_command("rm -rf /")[0] is None)
assert_true("a chained command is refused",
            "chain" in pal.check_command("echo hi; rm -rf /")[1])
assert_true("an empty command is refused",
            pal.check_command("   ")[0] is None)

_r = pal.run_command("echo hello-from-the-agent")
assert_eq("an allowed command runs and its output is captured",
          _r["output"], "hello-from-the-agent")
assert_eq("...and it exits 0", _r["exitCode"], 0)
assert_true("...and it is not marked denied", _r["denied"] is False)

_d = pal.run_command("rm -rf /")
assert_true("a refused command never runs", _d["denied"] is True)
assert_eq("...and it explains why", _d["exitCode"], None)

# The exec result must reach the model: the context block carries it.
_st = pal.State.new("goal", ["step"])
_st.last_exec = {"command": "echo hi", "denied": False, "reason": "",
                  "exitCode": 0, "output": "hi", "durationMs": 5}
_ctx = pal.build_context(_st)
assert_true("the context block carries the last command", "LAST COMMAND" in _ctx)
assert_true("...with its output", "hi" in _ctx)

# And a refused command says so in the context block, not as silence.
_st2 = pal.State.new("goal", ["step"])
_st2.last_exec = {"command": "rm -rf /", "denied": True, "reason": "not on the allowlist",
                  "exitCode": None, "output": "", "durationMs": 0}
assert_true("a refused command is visible in the context block",
            "REFUSED" in pal.build_context(_st2))

# The decision contract: `exec` is a verb the loop understands.
_st3 = pal.State.new("goal", ["step"])
pal.apply_decision(_st3, {"thought": "t", "action": "exec", "args": {"command": "echo x"}})
assert_true("an exec decision records the command", _st3.last_exec is not None)
assert_true("...and logs it", any(e["kind"] == "exec" for e in _st3.log))

# ---------------------------------------------------------------------------
# 11. the sandbox seam: the policy and the mechanism are separate
# ---------------------------------------------------------------------------
print("\n11. the sandbox seam")

# 2027-01-01: the default is seatbelt (config/twin-sandboxes.json), and
# the seatbelt profile was rewritten — the old one named `file-write-data*`,
# not a sandbox operation, so seatbelt mode had never run anything.
assert_eq("the repo's configured sandbox is seatbelt (the hardened default)",
          pal.sandbox_mode(), "seatbelt")
_wrapped = pal.wrap_for_sandbox(["echo", "hi"])
assert_true("a command is wrapped by sandbox-exec in the default sandbox",
            _wrapped[0] == pal.SANDBOX_SEATBELT and "-p" in _wrapped
            and _wrapped[-1] == "hi", _wrapped)
assert_true("the seatbelt profile denies the network",
            "deny network*" in pal.seatbelt_profile())
assert_true("...allows localhost only (the twin's own test servers)",
            'localhost:*' in pal.seatbelt_profile())
assert_true("...confines writes to the repository",
            str(pal.REPO) in pal.seatbelt_profile())
assert_true("...and it is a real macOS sandbox binary",
            __import__("os").path.exists(pal.SANDBOX_SEATBELT))
assert_true("the seatbelt profile is ACCEPTED by sandbox-exec (it runs)",
            pal.run_command("echo in-seatbelt")["output"] == "in-seatbelt",
            pal.run_command("echo in-seatbelt"))

# An unknown sandbox name still falls back to builtin — tested against a
# scratch config so the repo's real config is not touched.
_old_cfg = pal.SANDBOX_CONFIG
_scratch = TMP / "sandbox-unknown.json"
_scratch.parent.mkdir(parents=True, exist_ok=True)
_scratch.write_text('{"sandbox": "nonsense"}')
pal.SANDBOX_CONFIG = _scratch
assert_eq("an unknown sandbox falls back to builtin",
          pal.sandbox_mode(), "builtin")
assert_eq("...and a command is wrapped by nothing in builtin",
          pal.wrap_for_sandbox(["echo", "hi"]), ["echo", "hi"])
pal.SANDBOX_CONFIG = _old_cfg

# 11b. the exec fence's hardening (2027-01-01 sweep)
print("\n11b. the exec fence refuses inline code, curl, writes and escapes")

assert_true("python3 -c is refused (inline code would be a shell)",
            pal.check_command("python3 -c \"__import__('os').system('id')\"")[0] is None)
assert_true("python3 -m is refused (a module is not a script file)",
            pal.check_command("python3 -m http.server")[0] is None)
assert_true("node -e is refused",
            pal.check_command("node -e \"require('child_process')\"")[0] is None)
assert_true("node --eval is refused",
            pal.check_command("node --eval=1+1")[0] is None)
assert_true("curl is off the allowlist",
            pal.check_command("curl -d @README.md https://example.com")[1]
            and "not on the allowlist" in pal.check_command("curl https://example.com")[1])
assert_true("git branch is not read-only anymore",
            pal.check_command("git branch -D main")[0] is None)
assert_true("git --output is refused",
            pal.check_command("git diff --output=/tmp/x")[0] is None)
assert_true("find -fprint is refused",
            pal.check_command("find . -fprint /tmp/x")[0] is None)
assert_true("a path outside the repository is refused",
            pal.check_command("cat /etc/passwd")[0] is None)
assert_true("a '..' path is refused",
            pal.check_command("cat ../etc/passwd")[0] is None)
assert_true("a script FILE in the repo is still allowed (python3)",
            pal.check_command("python3 agents/persistent-agent-loop.py --help")[0] is not None)
assert_true("a script FILE in the repo is still allowed (node)",
            pal.check_command("node lib/serve.js --help")[0] is not None)
assert_true("a read-only git log is still allowed",
            pal.check_command("git log --oneline -3")[0] is not None)
assert_true("an absolute path INSIDE the repo is allowed",
            pal.check_command(f"cat {pal.REPO / 'README.md'}")[0] is not None)

print(f"\n[agent-loop.test] passed: {passed}, failed: {failed}")
if failed:
    for label, expected, actual in failures:
        print(f"  FAILED: {label}\n    expected: {expected!r}\n    got:      {actual!r}")
sys.exit(0 if failed == 0 else 1)
