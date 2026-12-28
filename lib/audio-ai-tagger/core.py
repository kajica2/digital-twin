from __future__ import annotations

import threading
from pathlib import Path
from typing import Optional

from analysis_store import (
    ensure_file_identity,
    find_analysis,
    load_store,
    path_key,
    save_store,
    utc_now,
)
from analyzer import (
    AudioEventModel,
    analysis_fingerprint,
    analysis_parameters,
    analyze_file,
    configured_model_identity,
    scan_audio_files,
)
from metadata import write_searchable_metadata
from tagging import apply_tagging


def process_library(
    root: Path,
    threshold: float,
    window_seconds: float,
    hop_seconds: float,
    max_tags: int,
    device: str = "auto",
    status_cb=None,
    file_progress_cb=None,
    segment_progress_cb=None,
    stop_event: Optional[threading.Event] = None,
):
    files = scan_audio_files(root)
    store = load_store()
    model = None
    params = analysis_parameters(window_seconds, hop_seconds)
    configured_identity = configured_model_identity()
    fingerprint = analysis_fingerprint(configured_identity, params)

    def status(s):
        status_cb(s) if status_cb else print(s, flush=True)

    for index, path in enumerate(files, 1):
        if stop_event and stop_event.is_set():
            status("Stopped.")
            break
        if file_progress_cb:
            file_progress_cb(index, len(files), path)

        absolute = path.expanduser().resolve()
        key = path_key(absolute)
        entry = store["files"].get(key)
        file_info, content_changed = ensure_file_identity(entry, absolute)

        if entry is None or content_changed:
            # If bytes changed at the same path, start a fresh analysis history for
            # that path. Historical entries for other paths remain untouched.
            entry = {
                "path": str(absolute),
                "filename": absolute.name,
                "file_info": file_info,
                "analyses": [],
            }
            store["files"][key] = entry
        else:
            entry["path"] = str(absolute)
            entry["filename"] = absolute.name
            entry["file_info"] = file_info

        previous = None if content_changed else find_analysis(entry, fingerprint)
        if previous:
            analysis = previous
            status(f"REUSE {absolute} — inference unchanged; applying current tagging settings from stored raw scores")
        else:
            if model is None:
                status("Loading AI model (first use may download model files)…")
                model = AudioEventModel(device=device)
                status(f"AI device: {model.device}")
                status(f"Model: {model.identity['model_id']} @ {model.identity['resolved_revision']}")
            status(f"ANALYZE {absolute}")
            raw = analyze_file(
                model,
                absolute,
                window_seconds,
                hop_seconds,
                progress_cb=segment_progress_cb,
                stop_event=stop_event,
            )
            analysis = {
                "analysis_id": f"{utc_now()}_{fingerprint[:12]}",
                "created_at": utc_now(),
                "analysis_fingerprint": fingerprint,
                "engine": model.identity,
                "analysis_parameters": params,
                "results": raw,
            }
            entry.setdefault("analyses", []).append(analysis)
            save_store(store)

        tagging = apply_tagging(analysis, threshold, max_tags)
        entry["current_tagging"] = {
            **{k: tagging[k] for k in ("threshold", "max_tags", "normalization_version", "tags")},
            "based_on_analysis_id": analysis["analysis_id"],
            "updated_at": utc_now(),
        }

        metadata_field = write_searchable_metadata(absolute, tagging["tags"])
        status(f"  Metadata written: {metadata_field}")
        # Metadata writes modify bytes. Record the resulting file identity so
        # our own tag write does not trigger re-analysis next launch.
        fi, _ = ensure_file_identity(None, absolute)
        entry["file_info"] = fi

        save_store(store)
        status("  Accepted tags: " + (", ".join(tagging["tags"]) if tagging["tags"] else "(none)"))
        status(f"  --- All model labels ({len(tagging['decisions'])} / probability descending) ---")
        for d in tagging["decisions"]:
            decision = "ACCEPTED" if d["accepted"] else "REJECTED: " + d["reason"].replace("_", " ")
            status(f"    [{decision}] {d['score']*100:6.2f}%  {d['label']}  (peak {d['peak_time_sec']:.1f}s)")
        status(f"  --- Threshold {threshold:.3f} ({threshold*100:.1f}%) / Maximum tags {max_tags} ---")

    if file_progress_cb:
        file_progress_cb(len(files), len(files), None)
    return store
