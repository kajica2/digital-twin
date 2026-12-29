"""Minimal OSC listener for the evolver (UDP, pure Python, no dependencies).

Accepted addresses (float 0..1 unless noted; ints 0..127 are scaled):

    /evolver/complexity   f     also: /complexity
    /evolver/speed        f     also: /speed
    /evolver/bypass       i|f   0 = run, >= 0.5 (or >= 64) = bypass      also: /bypass
    /evolver/param        s f   generic: /evolver/param "speed" 0.4

Any address that does not match is ignored. A reply is sent back to the
sender for ``/evolver/state`` as ``/evolver/state`` + ``s`` JSON.
"""

from __future__ import annotations

import json
import socket
import struct
import threading
import time
from typing import Callable, List, Optional, Tuple

from .controls import ControlState, norm01, norm_bool

ADDRESS_ALIASES = {
    "/evolver/complexity": "complexity",
    "/complexity": "complexity",
    "/evolver/speed": "speed",
    "/speed": "speed",
    "/evolver/depth": "depth",
    "/depth": "depth",
    "/evolver/chaos": "chaos",
    "/chaos": "chaos",
    "/evolver/glide": "glide",
    "/glide": "glide",
    "/evolver/bypass": "bypass",
    "/bypass": "bypass",
}

# One-shot actions: address -> (action, fixed argument or None).
#   - no fixed argument: the first OSC argument is the value (e.g. /evolver/preset 2)
#   - fixed argument (e.g. /evolver/preset/3): a "press" (argument >= 0.5 or no argument)
#     fires the action with the fixed value; a release (argument < 0.5) is ignored.
ACTION_ADDRESSES = {
    "/evolver/preset": ("preset", None),
    "/preset": ("preset", None),
    "/evolver/preset/1": ("preset", 1),
    "/evolver/preset/2": ("preset", 2),
    "/evolver/preset/3": ("preset", 3),
    "/evolver/preset/4": ("preset", 4),
    "/evolver/reseed": ("reseed", None),
    "/reseed": ("reseed", None),
    "/evolver/center": ("center", None),
    "/center": ("center", None),
    "/evolver/randomize": ("randomize", None),
    "/randomize": ("randomize", None),
    "/evolver/reset": ("reset", None),
    "/reset": ("reset", None),
}
# glitch / snap buttons: /evolver/glitch/<kind>  (and /evolver/glitch <kind> as a string arg)
ACTION_ADDRESSES["/evolver/glitch"] = ("glitch", None)
for _kind in ("snap", "jump", "stutter", "chop", "flicker", "invert", "shuffle", "crush"):
    ACTION_ADDRESSES["/evolver/glitch/" + _kind] = ("glitch", _kind)


def _pad4(n: int) -> int:
    return (4 - (n % 4)) % 4


def parse_osc(data: bytes) -> Tuple[str, List[Tuple[str, object]]]:
    """Parse one OSC message → ``(address, [(typetag, value), ...])``."""
    if not data:
        raise ValueError("empty OSC packet")
    end = data.index(b"\x00")
    address = data[:end].decode("ascii", "replace")
    pos = end + 1 + _pad4(end + 1)
    if pos >= len(data) or data[pos:pos + 1] != b",":
        return address, []
    tend = data.index(b"\x00", pos + 1)
    tags = data[pos + 1:tend].decode("ascii", "replace")
    pos = tend + 1 + _pad4(tend + 1)
    args: List[Tuple[str, object]] = []
    for tag in tags:
        if tag == "f":
            (v,) = struct.unpack(">f", data[pos:pos + 4]); pos += 4
            args.append(("f", float(v)))
        elif tag == "i":
            (v,) = struct.unpack(">i", data[pos:pos + 4]); pos += 4
            args.append(("i", int(v)))
        elif tag == "d":
            (v,) = struct.unpack(">d", data[pos:pos + 8]); pos += 8
            args.append(("d", float(v)))
        elif tag == "s":
            e = data.index(b"\x00", pos)
            args.append(("s", data[pos:e].decode("utf-8", "replace")))
            pos = e + 1 + _pad4(e + 1)
        elif tag in ("T", "F"):
            args.append((tag, tag == "T"))
        else:  # unknown tag with fixed size 4 — bail out safely
            break
    return address, args


def _osc_string(s: str) -> bytes:
    """OSC string: UTF-8 + NUL terminator, zero-padded to a 4-byte boundary."""
    b = s.encode("utf-8")
    return b + b"\x00" * (4 - len(b) % 4)


def encode_osc(address: str, value: str) -> bytes:
    """Encode a single-string OSC message (used for the /evolver/state reply)."""
    return _osc_string(address) + _osc_string(",s") + _osc_string(value)


def encode_osc_float(address: str, value: float) -> bytes:
    """Encode ``address ,f value`` — used for control feedback to TouchOSC."""
    return _osc_string(address) + _osc_string(",f") + struct.pack(">f", float(value))


def encode_osc_int(address: str, value: int) -> bytes:
    """Encode ``address ,i value`` — used for toggle / preset LEDs on TouchOSC."""
    return _osc_string(address) + _osc_string(",i") + struct.pack(">i", int(value))


class OscServer:
    def __init__(
        self,
        state: ControlState,
        host: str = "0.0.0.0",
        port: int = 9000,
        on_change: Optional[Callable[[str], None]] = None,
        on_state: Optional[Callable[[], dict]] = None,
        on_action: Optional[Callable[[str, object], None]] = None,
        log: Optional[Callable[[str], None]] = None,
    ) -> None:
        self.state = state
        self.host = host
        self.port = port
        self.on_change = on_change
        self.on_state = on_state
        self.on_action = on_action
        self.log = log or (lambda msg: None)
        self.received = 0
        self._sock: Optional[socket.socket] = None
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self.error: Optional[str] = None

    def start(self) -> "OscServer":
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((self.host, self.port))
            s.settimeout(0.5)
            self._sock = s
        except Exception as exc:
            self.error = str(exc)
            return self
        self._thread = threading.Thread(target=self._loop, name="osc-server", daemon=True)
        self._thread.start()
        return self

    def _loop(self) -> None:
        assert self._sock is not None
        while not self._stop.is_set():
            try:
                data, addr = self._sock.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError:
                break
            self.received += 1
            try:
                self.handle(data, addr)
            except Exception as exc:
                self.log(f"osc: bad packet from {addr}: {exc}")

    def handle(self, data: bytes, addr=None) -> dict:
        """Process one OSC message; returns the applied changes ({} if none)."""
        address, args = parse_osc(data)
        if address == "/evolver/state" and addr and self.on_state and self._sock:
            try:
                self._sock.sendto(encode_osc("/evolver/state", json.dumps(self.on_state())), addr)
            except Exception:
                pass
            return {}
        if address in ACTION_ADDRESSES:
            action, fixed = ACTION_ADDRESSES[address]
            arg = args[0][1] if args else None
            if fixed is not None:
                # fixed value: fire on press (argument missing or >= 0.5), ignore the release
                pressed = True
                if isinstance(arg, (int, float)) and not isinstance(arg, bool):
                    pressed = float(arg) >= 0.5
                value = fixed if pressed else 0
            else:
                value = arg
            if self.on_action:
                self.on_action(action, value)
            return {}
        if address == "/evolver/param" and len(args) >= 2 and isinstance(args[0][1], str):
            name, value = args[0][1], args[1][1]
            updates = {name: value}
        elif address in ADDRESS_ALIASES and args:
            updates = {ADDRESS_ALIASES[address]: args[0][1]}
        elif address in ADDRESS_ALIASES and not args:      # e.g. /evolver/bypass with no args → toggle on
            updates = {ADDRESS_ALIASES[address]: 1}
        else:
            return {}
        try:
            changed = self.state.apply(updates, source="osc")
        except Exception as exc:
            self.log(f"osc: cannot apply {updates}: {exc}")
            return {}
        if changed and self.on_change:
            self.on_change("osc")
        return changed

    def stop(self) -> None:
        self._stop.set()
        if self._sock:
            try:
                self._sock.close()
            except Exception:
                pass
