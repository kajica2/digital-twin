"""Thin CoreMIDI access via ctypes — MIDI *input* (controller sliders) and a
small CC *sender* (pre-flight round-trip tests).

Why not rtmidi? The evolver runs on the Python that mididings was compiled
against (brew python@3.15 here), and rtmidi has no wheel for it. CoreMIDI's C
API is stable, so ctypes is enough:

* :class:`MidiInput` creates a CoreMIDI client + input port on a dedicated
  thread, connects it to the sources whose names match, runs that thread's
  CFRunLoop and calls ``on_message(bytes)`` for every packet that arrives.
  **The ctypes callback object is stored on the instance for its whole life** —
  a CFUNCTYPE callback that gets garbage-collected while CoreMIDI still holds
  the function pointer crashes the process inside ffi_closure_SYSV the moment
  a message arrives (that was the 11:50 segfault).
* :class:`MidiSender` sends one CC to a named destination (e.g. the IAC bus).

Only used on macOS; everything else about the evolver is portable.
"""

from __future__ import annotations

import ctypes
import os
import threading
import time
from ctypes import (
    CFUNCTYPE,
    POINTER,
    Structure,
    byref,
    c_bool,
    c_char_p,
    c_int32,
    c_long,
    c_uint8,
    c_uint16,
    c_uint32,
    c_uint64,
    c_ulong,
    c_void_p,
    cast,
    string_at,
)
from typing import Callable, List, Optional, Tuple

_COREMIDI = "/System/Library/Frameworks/CoreMIDI.framework/CoreMIDI"
_COREFOUNDATION = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
_KCFStringEncodingUTF8 = 0x08000100
_PACKET_STRIDE = 10 + 256   # MIDIPacket: UInt64 timeStamp + UInt16 length + Byte data[256] (packed)
_LIST_HEADER = 4            # MIDIPacketList: UInt32 numPackets; first packet starts right after


class _Lib:
    """Lazily loaded CoreMIDI + CoreFoundation function table (singleton)."""

    _inst: Optional["_Lib"] = None

    def __init__(self) -> None:
        cm = ctypes.CDLL(_COREMIDI)
        cf = ctypes.CDLL(_COREFOUNDATION)
        self.cm, self.cf = cm, cf

        # --- CoreFoundation
        cf.CFStringCreateWithCString.restype = c_void_p
        cf.CFStringCreateWithCString.argtypes = [c_void_p, c_char_p, c_uint32]
        cf.CFStringGetCString.restype = c_bool
        cf.CFStringGetCString.argtypes = [c_void_p, c_char_p, c_long, c_uint32]
        cf.CFRelease.argtypes = [c_void_p]
        cf.CFRunLoopRun.restype = None
        cf.CFRunLoopRun.argtypes = []
        cf.CFRunLoopStop.argtypes = [c_void_p]
        cf.CFRunLoopGetCurrent.restype = c_void_p
        cf.CFRunLoopGetCurrent.argtypes = []

        # --- CoreMIDI objects / properties
        cm.MIDIGetNumberOfSources.restype = c_ulong
        cm.MIDIGetSource.restype = c_void_p
        cm.MIDIGetSource.argtypes = [c_ulong]
        cm.MIDIGetNumberOfDestinations.restype = c_ulong
        cm.MIDIGetDestination.restype = c_void_p
        cm.MIDIGetDestination.argtypes = [c_ulong]
        cm.MIDIObjectGetStringProperty.restype = c_int32
        cm.MIDIObjectGetStringProperty.argtypes = [c_void_p, c_void_p, POINTER(c_void_p)]
        cm.MIDIClientCreate.restype = c_int32
        cm.MIDIClientCreate.argtypes = [c_void_p, c_void_p, c_void_p, POINTER(c_void_p)]
        cm.MIDIClientDispose.restype = c_int32
        cm.MIDIClientDispose.argtypes = [c_void_p]
        cm.MIDIInputPortCreate.restype = c_int32
        cm.MIDIInputPortCreate.argtypes = [c_void_p, c_void_p, c_void_p, c_void_p, POINTER(c_void_p)]
        cm.MIDIOutputPortCreate.restype = c_int32
        cm.MIDIOutputPortCreate.argtypes = [c_void_p, c_void_p, POINTER(c_void_p)]
        cm.MIDIPortConnectSource.restype = c_int32
        cm.MIDIPortConnectSource.argtypes = [c_void_p, c_void_p, c_void_p]
        cm.MIDIPortDisconnectSource.restype = c_int32
        cm.MIDIPortDisconnectSource.argtypes = [c_void_p, c_void_p]
        cm.MIDIPortDispose.restype = c_int32
        cm.MIDIPortDispose.argtypes = [c_void_p]
        cm.MIDISend.restype = c_int32
        cm.MIDISend.argtypes = [c_void_p, c_void_p, c_void_p]
        cm.MIDIFlushOutput.restype = c_int32
        cm.MIDIFlushOutput.argtypes = [c_void_p, c_void_p]

        self.kDisplayName = c_void_p.in_dll(cm, "kMIDIPropertyDisplayName")

    @classmethod
    def get(cls) -> "_Lib":
        if cls._inst is None:
            cls._inst = cls()
        return cls._inst

    def cfstr(self, text: str) -> c_void_p:
        return self.cf.CFStringCreateWithCString(None, text.encode("utf-8"), _KCFStringEncodingUTF8)

    def display_name(self, endpoint) -> str:
        out = c_void_p()
        st = self.cm.MIDIObjectGetStringProperty(endpoint, self.kDisplayName, byref(out))
        if st != 0 or not out.value:
            return ""
        try:
            buf = ctypes.create_string_buffer(512)
            if self.cf.CFStringGetCString(out, buf, 512, _KCFStringEncodingUTF8):
                return buf.value.decode("utf-8", "replace")
            return ""
        finally:
            self.cf.CFRelease(out)


def list_sources() -> List[str]:
    lib = _Lib.get()
    return [lib.display_name(lib.cm.MIDIGetSource(i)) for i in range(lib.cm.MIDIGetNumberOfSources())]


def list_destinations() -> List[str]:
    lib = _Lib.get()
    return [lib.display_name(lib.cm.MIDIGetDestination(i)) for i in range(lib.cm.MIDIGetNumberOfDestinations())]


def find_source(name: str) -> Optional[int]:
    """Index of the first source whose display name matches (exact, else substring)."""
    names = list_sources()
    for i, n in enumerate(names):
        if n == name:
            return i
    for i, n in enumerate(names):
        if name.lower() in n.lower():
            return i
    return None


def find_destination(name: str) -> Optional[int]:
    names = list_destinations()
    for i, n in enumerate(names):
        if n == name:
            return i
    for i, n in enumerate(names):
        if name.lower() in n.lower():
            return i
    return None


def parse_messages(data: bytes) -> List[Tuple[int, int, int, bytes]]:
    """Split a raw byte chunk into ``(status, data1, data2, raw)`` triples.

    Handles channel voice messages and skips sys-ex / realtime bytes. Good
    enough for controller traffic (notes, CC, pitch-bend, aftertouch, PC).
    """
    out: List[Tuple[int, int, int, bytes]] = []
    i, n = 0, len(data)
    while i < n:
        st = data[i]
        if st & 0x80 == 0:            # stray data byte (running status) — skip
            i += 1
            continue
        if st >= 0xF0:                # system common / realtime — skip (approx.)
            if st == 0xF0:            # sys-ex: skip to 0xF7
                j = i + 1
                while j < n and data[j] != 0xF7:
                    j += 1
                i = j + 1
            else:
                i += 1
            continue
        kind = st & 0xF0
        size = 2 if kind in (0xC0, 0xD0) else 3
        if i + size > n:
            break
        d1 = data[i + 1]
        d2 = data[i + 2] if size == 3 else 0
        out.append((st, d1, d2, bytes(data[i:i + size])))
        i += size
    return out


class MidiInput:
    """CoreMIDI input on its own thread (run loop), one client, all matching sources."""

    def __init__(
        self,
        on_message: Callable[[bytes], None],
        source_filter: Optional[str] = None,
        client_name: str = "midi-evolver-in",
        on_sources: Optional[Callable[[List[str]], None]] = None,
    ) -> None:
        self.on_message = on_message
        self.source_filter = source_filter
        self.client_name = client_name
        self.on_sources = on_sources
        self.sources: List[str] = []
        self.error: Optional[str] = None
        self._thread: Optional[threading.Thread] = None
        self._keepalive: List[object] = []      # CALLBACKS + CFStrings — never GC while port lives
        self._client = c_void_p()
        self._port = c_void_p()
        self._ready = threading.Event()
        self._stop = False

    # -- callback plumbing (method kept alive via _keepalive)
    def _make_read_proc(self):
        def _read(pktlist, _refcon, _src):
            try:
                base = pktlist
                num = c_uint32.from_address(base).value
                off = _LIST_HEADER
                for _ in range(int(num)):
                    ln = c_uint16.from_address(base + off + 8).value
                    ln = min(int(ln), 256)
                    data = string_at(base + off + 10, ln)
                    try:
                        self.on_message(bytes(data))
                    except Exception:
                        pass
                    off += _PACKET_STRIDE
            except Exception:
                pass
        return CFUNCTYPE(None, c_void_p, c_void_p, c_void_p)(_read)

    def _thread_main(self) -> None:
        lib = _Lib.get()
        try:
            cf_name = lib.cfstr(self.client_name)
            cf_port = lib.cfstr(self.client_name + "-port")
            self._keepalive.extend([cf_name, cf_port])
            st = lib.cm.MIDIClientCreate(cf_name, None, None, byref(self._client))
            if st != 0:
                self.error = f"MIDIClientCreate failed ({st})"
                return
            read_proc = self._make_read_proc()
            self._keepalive.append(read_proc)   # <- the crash guard: callback outlives the port
            st = lib.cm.MIDIInputPortCreate(self._client, cf_port, cast(read_proc, c_void_p), None, byref(self._port))
            if st != 0:
                self.error = f"MIDIInputPortCreate failed ({st})"
                return
            n = lib.cm.MIDIGetNumberOfSources()
            for i in range(n):
                src = lib.cm.MIDIGetSource(i)
                nm = lib.display_name(src)
                if self.source_filter and self.source_filter.lower() not in nm.lower():
                    continue
                if lib.cm.MIDIPortConnectSource(self._port, src, None) == 0:
                    self.sources.append(nm)
            if self.on_sources:
                try:
                    self.on_sources(list(self.sources))
                except Exception:
                    pass
            self._ready.set()
            lib.cf.CFRunLoopRun()      # serves the MIDI read callback on this thread
        except Exception as exc:      # pragma: no cover — defensive
            self.error = str(exc)
            self._ready.set()

    def start(self) -> "MidiInput":
        self._thread = threading.Thread(target=self._thread_main, name="coremidi-in", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=3.0)
        return self

    def stop(self) -> None:            # pragma: no cover — process exit is the usual path
        self._stop = True
        try:
            lib = _Lib.get()
            if self._port.value:
                lib.cm.MIDIPortDispose(self._port)
            if self._client.value:
                lib.cm.MIDIClientDispose(self._client)
        except Exception:
            pass


class MidiSender:
    """Send CC messages to a named CoreMIDI destination (e.g. 'IAC Driver Bus 1')."""

    def __init__(self, dest_name: str, client_name: str = "midi-evolver-out") -> None:
        self.lib = _Lib.get()
        self.dest_name = dest_name
        self.client_name = client_name
        self._client = c_void_p()
        self._port = c_void_p()
        self._dest = c_void_p()
        self._keepalive: List[object] = []
        self.ok = False
        self.error: Optional[str] = None

    def open(self) -> "MidiSender":
        lib = self.lib
        cf_name = lib.cfstr(self.client_name)
        cf_port = lib.cfstr(self.client_name + "-port")
        self._keepalive.extend([cf_name, cf_port])
        st = lib.cm.MIDIClientCreate(cf_name, None, None, byref(self._client))
        if st != 0:
            self.error = f"MIDIClientCreate failed ({st})"
            return self
        st = lib.cm.MIDIOutputPortCreate(self._client, cf_port, byref(self._port))
        if st != 0:
            self.error = f"MIDIOutputPortCreate failed ({st})"
            return self
        idx = find_destination(self.dest_name)
        if idx is None:
            self.error = f"no CoreMIDI destination matching '{self.dest_name}' (have: {list_destinations()})"
            return self
        self._dest = c_void_p(lib.cm.MIDIGetDestination(idx))
        self.ok = True
        return self

    def send_cc(self, channel: int, cc: int, value: int) -> bool:
        """channel 0..15, cc 0..127, value 0..127."""
        if not self.ok:
            return False
        status = 0xB0 | (int(channel) & 0x0F)
        data = bytes([status, int(cc) & 0x7F, int(value) & 0x7F])
        buf = ctypes.create_string_buffer(_LIST_HEADER + _PACKET_STRIDE)
        # numPackets = 1
        c_uint32.from_buffer(buf, 0).value = 1
        c_uint64.from_buffer(buf, _LIST_HEADER).value = 0          # timeStamp = now
        c_uint16.from_buffer(buf, _LIST_HEADER + 8).value = len(data)
        for i, b in enumerate(data):
            buf[_LIST_HEADER + 10 + i] = bytes([b])
        buf[_LIST_HEADER + 10 + len(data)] = b"\x00"
        st = self.lib.cm.MIDISend(self._port, self._dest, ctypes.cast(buf, c_void_p))
        return st == 0

    def close(self) -> None:
        try:
            if self._port.value:
                self.lib.cm.MIDIPortDispose(self._port)
            if self._client.value:
                self.lib.cm.MIDIClientDispose(self._client)
        except Exception:
            pass

    def __enter__(self) -> "MidiSender":
        return self.open()

    def __exit__(self, *_exc) -> None:
        self.close()


def available() -> bool:
    """True when the CoreMIDI framework is loadable (macOS)."""
    try:
        _Lib.get()
        return True
    except Exception:
        return False
