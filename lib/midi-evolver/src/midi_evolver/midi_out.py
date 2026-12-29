"""mididings output stage.

mididings (https://github.com/mididings/mididings) has exactly two backends:
ALSA and JACK. On macOS the only path that reaches CoreMIDI is JACK: jackd is
started with its CoreMIDI slave driver (``jackd -X coremidi -d dummy``), which
exposes every CoreMIDI source/destination as a JACK MIDI port
(``system_midi:capture_N`` / ``system_midi:playback_N`` with aliases like
``coremidi:Bus 1:in3``). mididings is configured with one output port wired to
the IAC Bus 1 playback port; everything we emit with ``engine.output_event()``
leaves through JACK → CoreMIDI → IAC Driver Bus 1 → Synesthesia.

Why ``output_event`` and not a patch? mididings' JACK *input* is not usable on
macOS (jack2's CoreMIDI capture ports deliver nothing, verified), so parameter
input is handled by the service itself (CoreMIDI via ctypes + HTTP + OSC) and
mididings is used as the event router / output engine.
"""

from __future__ import annotations

import os
import threading
from typing import Optional

from . import DEFAULT_JACK_OUT_PATTERN, DEFAULT_JACK_SERVER


class MidiOutError(RuntimeError):
    pass


class MididingsOut:
    """Owns the mididings engine (blocking :meth:`run` on the calling thread)."""

    def __init__(
        self,
        jack_server: str = DEFAULT_JACK_SERVER,
        client_name: str = "midi-evolver",
        out_pattern: str = DEFAULT_JACK_OUT_PATTERN,
    ) -> None:
        self.jack_server = jack_server
        self.client_name = client_name
        self.out_pattern = out_pattern
        self._engine = None
        self._event_cls = None
        self._started = threading.Event()
        self.error: Optional[str] = None

    # ------------------------------------------------------------------ run
    def run(self) -> None:
        """Configure mididings and block in its engine loop."""
        os.environ.setdefault("JACK_DEFAULT_SERVER", self.jack_server)
        try:
            from mididings import config, run, Pass  # type: ignore
            from mididings.event import MidiEvent  # type: ignore
            from mididings.constants import CTRL  # type: ignore
            import mididings.engine as engine  # type: ignore
        except Exception as exc:  # pragma: no cover - depends on host
            raise MidiOutError(f"mididings is not importable on this interpreter: {exc}") from exc

        self._engine = engine
        self._event_cls = MidiEvent
        self._ctrl_type = CTRL
        try:
            config(
                backend="jack",
                client_name=self.client_name,
                data_offset=0,                      # raw MIDI channels 0..15, ports 0-based
                in_ports=0,                         # input handled by the service (CoreMIDI/HTTP/OSC)
                out_ports=[("out", self.out_pattern)],
            )
        except Exception as exc:
            raise MidiOutError(f"mididings config failed: {exc}") from exc
        try:
            run(Pass())                             # blocks until engine.quit()
        finally:
            self._started.clear()

    # ------------------------------------------------------------------ emit
    def active(self) -> bool:
        try:
            return self._engine is not None and bool(self._engine.active())
        except Exception:
            return False

    def send_cc(self, channel: int, cc: int, value: int) -> bool:
        """Send one CC through mididings' engine → JACK out port → IAC."""
        if not self.active():
            return False
        ev = self._event_cls(self._ctrl_type, port=0, channel=int(channel) & 0x0F,
                             data1=int(cc) & 0x7F, data2=int(value) & 0x7F)
        self._engine.output_event(ev)
        return True

    def quit(self) -> None:
        try:
            if self._engine is not None and self._engine.active():
                self._engine.quit()
        except Exception:
            pass
