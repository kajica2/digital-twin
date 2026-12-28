#!/usr/bin/env python3
"""lib/audio-ai-tagger/tagger.test.py — the Audio AI Tagger integration, no model.

The AST model needs ~350 MB of weights; the DECISIONS and the plumbing do
not. Every check here runs with the deterministic fake model (no decode, no
torch) and still exercises the REAL upstream tagging normalization and the
REAL ID3 metadata writer (mutagen).

    uv run --project lib/audio-ai-tagger python lib/audio-ai-tagger/tagger.test.py
"""

from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tagger  # noqa: E402

from mutagen.id3 import ID3, COMM, TIT2, TPE1, TXXX  # noqa: E402

FAILURES: list = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  ok   {name}")
    else:
        print(f"  FAIL {name} {detail}")
        FAILURES.append(name)


def section(title: str) -> None:
    print(f"\n{title}")


def fake_mp3_bytes(frames: int = 4) -> bytes:
    """A tiny structurally valid MPEG-1 Layer III frame sequence (no audio).

    Header FF FB 90 00 = MPEG1 Layer3, 128 kbps, 44.1 kHz, stereo → 417-byte
    frames. Enough for mutagen to write and read ID3 without re-encoding.
    """
    header = bytes([0xFF, 0xFB, 0x90, 0x00])
    frame = header + b"\x00" * (417 - 4)
    return frame * frames


def id3_ai_tags(path: Path):
    tags = ID3(path)
    txxx = [f for f in tags.getall("TXXX") if f.desc == "AI_TAGS"]
    comm = [f for f in tags.getall("COMM") if f.desc == "Audio AI Tagger"]
    return tags, txxx, comm


with tempfile.TemporaryDirectory(prefix="aitag-test-") as tmp_raw:
    tmp = Path(tmp_raw)
    data_dir = tmp / "data"
    tagger.configure_data_dir(data_dir)

    # ------------------------------------------------------------------
    section("1. the settings and the file gate")
    good = tmp / "clip.mp3"
    good.write_bytes(fake_mp3_bytes())
    for bad_threshold in (0, -0.1, 1.5, "x"):
        try:
            tagger.tag_file(good, tmp / "o.mp3", model=tagger.FakeModel(), threshold=bad_threshold)
            check(f"threshold {bad_threshold!r} is refused", False, "no error")
        except ValueError:
            check(f"threshold {bad_threshold!r} is refused", True)
    for bad_max in (0, 31, 1.5, "x"):
        try:
            tagger.tag_file(good, tmp / "o.mp3", model=tagger.FakeModel(), max_tags=bad_max)
            check(f"maxTags {bad_max!r} is refused", False, "no error")
        except ValueError:
            check(f"maxTags {bad_max!r} is refused", True)
    txt = tmp / "notes.txt"
    txt.write_text("not audio")
    try:
        tagger.tag_file(txt, tmp / "o.mp3", model=tagger.FakeModel())
        check("a non-audio extension is refused", False, "no error")
    except ValueError:
        check("a non-audio extension is refused", True)
    try:
        tagger.tag_file(tmp / "missing.mp3", tmp / "o.mp3", model=tagger.FakeModel())
        check("a missing file is refused", False, "no error")
    except FileNotFoundError:
        check("a missing file is refused", True)

    # ------------------------------------------------------------------
    section("2. tagging — real upstream normalization via the fake model")
    out = tmp / "out" / "clip.mp3"
    rep = tagger.tag_file(good, out, model=tagger.FakeModel(), threshold=0.08, max_tags=24)
    tags = rep["tags"]
    check("the report carries tags", isinstance(tags, list) and len(tags) > 0)
    check("umbrella tags come first", tags[:3] == ["Bird", "Birdsong", "Music"], f"got {tags}")
    check("the compound label is expanded", "Bird Vocalization" in tags and "Bird Call" in tags, f"got {tags}")
    check("Speech produces the Human umbrella", "Human" in tags, f"got {tags}")
    check("a below-threshold label never becomes a tag", "Dog" not in tags, f"got {tags}")
    check("decisions carry scores and reasons", all("label" in d and "score" in d and "accepted" in d for d in rep["decisions"]))
    check("fake model is identified as fake", rep["model"]["fake"] is True)

    rep_cap = tagger.tag_file(good, tmp / "out" / "cap.mp3", model=tagger.FakeModel(), threshold=0.08, max_tags=3)
    check("maxTags caps the written tags", rep_cap["tags"] == ["Bird", "Birdsong", "Music"], f"got {rep_cap['tags']}")

    rep_hi = tagger.tag_file(good, tmp / "out" / "hi.mp3", model=tagger.FakeModel(), threshold=0.5, max_tags=24)
    check("a higher threshold drops Speech", "Speech" not in rep_hi["tags"] and "Music" in rep_hi["tags"], f"got {rep_hi['tags']}")

    # ------------------------------------------------------------------
    section("2b. the album-track name built from the tags (composer, not concatenation)")
    water_tags = ["Water", "Sine Wave", "White Noise", "Pink Noise", "Noise"]
    music_tags = ["Music", "Electronic Dance Music", "Trance Music", "Electronic Music", "Saxophone",
                  "House Music", "Techno", "Drum And Bass", "Dance Music", "Electronica",
                  "Swing Music", "Dubstep", "Musical Instrument", "Brass Instrument", "Jazz"]
    check("no tags falls back to the original stem", tagger.album_title([], "moja pesma") == "moja pesma")
    check("water tags -> a remix-style album title", tagger.album_title(water_tags) == "Water (White Noise Version)",
          tagger.album_title(water_tags))
    check("genre+instrument tags -> the instrument leads, generic Music is dropped",
          tagger.album_title(music_tags) == "Songs for Saxophone", tagger.album_title(music_tags))
    check("bird family collapses to Birdsong", tagger.album_title(["Bird", "Birdsong", "Bird Vocalization", "Bird Call", "Wind"]) == "Birdsong in the Evening",
          tagger.album_title(["Bird", "Birdsong", "Bird Vocalization", "Bird Call", "Wind"]))
    check("Piano wins over Keyboard", tagger.album_title(["Piano", "Music", "Musical Instrument", "Keyboard (musical)"]) == "Neon Piano",
          tagger.album_title(["Piano", "Music", "Musical Instrument", "Keyboard (musical)"]))
    check("Bark becomes Barking and Dog is the companion",
          tagger.album_title(["Dog", "Bark", "Animal"]) == "The Barking Tapes", tagger.album_title(["Dog", "Bark", "Animal"]))
    check("Speech becomes Voice and generic Music is dropped",
          tagger.album_title(["Music", "Speech"]) == "Amber Voice Reverie" == tagger.album_title(["Speech"]),
          f"{tagger.album_title(['Music', 'Speech'])} / {tagger.album_title(['Speech'])}")
    check("the only tag is kept (generic allowed when alone)",
          tagger.album_title(["Music"]) == "The Music Tapes", tagger.album_title(["Music"]))
    check("duplicate tags are folded before naming",
          tagger.album_title(["Music", "music", "Speech"]) == tagger.album_title(["Music", "Speech"]))
    weird = tagger.album_title(['A/B:C*D?', 'E"F<G>H|I'])
    check("illegal filename characters never survive",
          not any(c in weird for c in '/\\:*?"<>|'), weird)
    check("the same tags always give the same name",
          tagger.album_title(["Music", "Speech"]) == tagger.album_title(["Music", "Speech"]))
    check("a very long title is capped", len(tagger.album_title(["A" * 60, "B" * 60, "C" * 60])) <= 90)
    check("tag_file reports the title and suggested name",
          rep["title"] == tagger.album_title(tags) and rep["suggestedName"] == rep["title"] + ".mp3",
          f"{rep.get('title')} / {rep.get('suggestedName')}")

    # ------------------------------------------------------------------
    section("3. the ID3 metadata actually written")
    existing = ID3()
    existing.add(TIT2(encoding=3, text=["User Title"]))
    existing.add(TPE1(encoding=3, text=["User Artist"]))
    existing.add(COMM(encoding=3, lang="eng", desc="", text=["my own comment"]))
    existing.save(good)
    # Recompute the original audio region AFTER the (new) tag header so the
    # comparison is against what is on disk right now.
    original_bytes = good.read_bytes()
    with open(good, "rb") as f:
        id3_size = ID3(good).size
    original_audio = original_bytes[id3_size:]

    out2 = tmp / "out" / "meta.mp3"
    rep2 = tagger.tag_file(good, out2, model=tagger.FakeModel(), threshold=0.08, max_tags=24)
    written = rep2["tags"]
    check("source file bytes are untouched", good.read_bytes() == original_bytes)
    tags_read, txxx, comm = id3_ai_tags(out2)
    check("one TXXX AI_TAGS frame exists", len(txxx) == 1)
    check("TXXX AI_TAGS equals the displayed tags", len(txxx) == 1 and txxx[0].text[0] == ", ".join(written), f"got {txxx[0].text if txxx else None}")
    check("one COMM AI_TAGS frame exists", len(comm) == 1)
    check("COMM carries the AI_TAGS: prefix", len(comm) == 1 and comm[0].text[0] == "AI_TAGS: " + ", ".join(written))
    check("the user's title survives", str(tags_read.get("TIT2")) == "User Title")
    check("the user's artist survives", str(tags_read.get("TPE1")) == "User Artist")
    user_comm = [f for f in tags_read.getall("COMM") if f.desc == ""]
    check("the user's own comment survives", len(user_comm) == 1 and user_comm[0].text == ["my own comment"])
    tagged_bytes = out2.read_bytes()
    tagged_id3_size = ID3(out2).size
    check("the audio frames are byte-identical (no re-encode)", tagged_bytes[tagged_id3_size:] == original_audio)

    # Re-tag the same copy with a different threshold: replaced, not duplicated.
    rep3 = tagger.tag_file(good, out2, model=tagger.FakeModel(), threshold=0.5, max_tags=24)
    tags_read3, txxx3, comm3 = id3_ai_tags(out2)
    check("a second write replaces TXXX AI_TAGS", len(txxx3) == 1 and txxx3[0].text[0] == ", ".join(rep3["tags"]))
    check("a second write does not duplicate COMM", len(comm3) == 1)
    user_comm3 = [f for f in tags_read3.getall("COMM") if f.desc == ""]
    check("a second write keeps the user comment", len(user_comm3) == 1 and user_comm3[0].text == ["my own comment"])
    check("no backup directory is left in the data dir", not (data_dir / "backups").exists())

    # ------------------------------------------------------------------
    section("3b. the generated cover embedded as ID3 APIC")
    from mutagen.id3 import APIC, Frames

    tiny_png = (b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
    img_path = tmp / "cover.png"
    img_path.write_bytes(tiny_png)
    cover_audio = tmp / "out" / "cover-test.mp3"
    tagger.tag_file(good, cover_audio, model=tagger.FakeModel(), threshold=0.08, max_tags=24)
    pre_cover_bytes = cover_audio.read_bytes()
    pre_cover_audio = pre_cover_bytes[ID3(cover_audio).size:]
    emb = tagger.embed_cover(cover_audio, img_path, mime="image/png")
    check("embed_cover reports embedded true", emb.get("embedded") is True and emb.get("bytes") == len(tiny_png), str(emb))
    tags_c = ID3(cover_audio)
    apics = tags_c.getall("APIC")
    check("one front-cover APIC frame exists", len(apics) == 1 and apics[0].type == 3, str([a.type for a in apics]))
    check("the APIC bytes are the cover image", len(apics) == 1 and apics[0].data == tiny_png)
    check("the APIC mime is image/png", len(apics) == 1 and apics[0].mime == "image/png", str(apics[0].mime if apics else None))
    check("AI_TAGS survive the cover embed", len(id3_ai_tags(cover_audio)[1]) == 1)
    check("the user title survives the cover embed", str(tags_c.get("TIT2")) == "User Title")
    check("the audio frames are byte-identical after the cover embed",
          cover_audio.read_bytes()[ID3(cover_audio).size:] == pre_cover_audio)
    tagger.embed_cover(cover_audio, img_path, mime="image/png")
    tags_c2 = ID3(cover_audio)
    check("a second embed replaces the cover, no duplicate APIC", len(tags_c2.getall("APIC")) == 1)
    wav_stub = tmp / "notmp3.wav"
    wav_stub.write_bytes(b"RIFF" + b"\x00" * 40)
    wav_emb = tagger.embed_cover(wav_stub, img_path)
    check("a non-ID3 format reports embedded:false with a reason",
          wav_emb.get("embedded") is False and "MP3/AAC/AIFF" in wav_emb.get("reason", ""), str(wav_emb))

    # ------------------------------------------------------------------
    section("4. the cache — keyed by content, reused across threshold changes")
    cache_path = tmp / "cache.json"
    src_a = tmp / "a.mp3"
    src_a.write_bytes(fake_mp3_bytes(5))
    m1 = tagger.FakeModel()
    r1 = tagger.tag_file(src_a, tmp / "out" / "a1.mp3", model=m1, threshold=0.08, max_tags=24, cache_path=cache_path)
    check("first run analyzes", r1["reused"] is False and m1.calls == 1)
    m2 = tagger.FakeModel()
    r2 = tagger.tag_file(src_a, tmp / "out" / "a2.mp3", model=m2, threshold=0.08, max_tags=24, cache_path=cache_path)
    check("second run reuses cached scores", r2["reused"] is True and m2.calls == 0)

    # Same bytes at a different path — the content hash is the key.
    copy_path = tmp / "renamed-copy.mp3"
    copy_path.write_bytes(fake_mp3_bytes(5))
    m3 = tagger.FakeModel()
    r3 = tagger.tag_file(copy_path, tmp / "out" / "a3.mp3", model=m3, threshold=0.5, max_tags=24, cache_path=cache_path)
    check("the same bytes at a new path reuse the cache", r3["reused"] is True and m3.calls == 0)
    check("changing the threshold re-tags WITHOUT re-inference", r3["tags"] != r1["tags"] and "Speech" not in r3["tags"])

    changed = tmp / "changed.mp3"
    changed.write_bytes(fake_mp3_bytes(6))
    m4 = tagger.FakeModel()
    r4 = tagger.tag_file(changed, tmp / "out" / "a4.mp3", model=m4, threshold=0.08, max_tags=24, cache_path=cache_path)
    check("changed bytes re-analyze", r4["reused"] is False and m4.calls == 1)

    cached = json.loads(cache_path.read_text("utf-8"))
    check("the cache file is keyed by sha256", len(cached["files"]) == 2 and all(len(k) == 64 for k in cached["files"]))

    # ------------------------------------------------------------------
    section("5. the CLI — fake model, tagged copy written")
    cli_src = tmp / "cli.mp3"
    cli_src.write_bytes(fake_mp3_bytes(3))
    cli_out = tmp / "cli-out"
    proc = subprocess.run(
        [sys.executable, str(HERE / "tagger.py"), "tag", str(cli_src), "--output-dir", str(cli_out),
         "--fake-model", "--json", "--data-dir", str(tmp / "cli-data")],
        capture_output=True, text=True, timeout=60,
    )
    check("the CLI exits 0", proc.returncode == 0, proc.stderr[-300:])
    try:
        cli_reports = json.loads(proc.stdout)
        cli_ok = isinstance(cli_reports, list) and len(cli_reports) == 1 and "tags" in cli_reports[0]
    except Exception:
        cli_reports, cli_ok = None, False
    check("the CLI prints a JSON report", cli_ok, proc.stdout[:200])
    expected_cli_name = tagger.album_title(cli_reports[0]["tags"], "cli") + ".mp3" if cli_ok else "The Birdsong Sessions.mp3"
    check("the CLI default name is the album-track title", expected_cli_name == "The Birdsong Sessions.mp3", expected_cli_name)
    tagged_copy = cli_out / expected_cli_name
    check("the CLI writes the tagged copy renamed from its tags", tagged_copy.is_file(), f"expected {expected_cli_name} in {list(cli_out.glob('*'))}")
    check("the CLI report names the renamed file", cli_ok and cli_reports[0].get("name") == expected_cli_name, str(cli_reports and cli_reports[0].get("name")))
    check("no original-name copy is left behind", not (cli_out / "cli.mp3").exists())
    check("the CLI copy carries AI_TAGS", tagged_copy.is_file() and len(id3_ai_tags(tagged_copy)[1]) == 1)
    check("the CLI leaves the source untouched", cli_src.read_bytes() == fake_mp3_bytes(3))

    cli_keep_out = tmp / "cli-keep-out"
    proc_keep = subprocess.run(
        [sys.executable, str(HERE / "tagger.py"), "tag", str(cli_src), "--output-dir", str(cli_keep_out),
         "--fake-model", "--no-rename", "--json", "--data-dir", str(tmp / "cli-data")],
        capture_output=True, text=True, timeout=60,
    )
    check("--no-rename keeps the original filename", proc_keep.returncode == 0 and (cli_keep_out / "cli.mp3").is_file(),
          proc_keep.stderr[-200:] + str(list(cli_keep_out.glob('*')) if cli_keep_out.exists() else []))
    try:
        keep_reports = json.loads(proc_keep.stdout)
        check("--no-rename reports the original name", keep_reports[0].get("name") == "cli.mp3", str(keep_reports[0].get("name")))
    except Exception:
        check("--no-rename reports the original name", False, proc_keep.stdout[:200])

    # ------------------------------------------------------------------
    section("6. the worker protocol — one persistent process, JSON lines")
    worker_data = tmp / "worker-data"
    w_src = tmp / "wsrc.mp3"
    w_src.write_bytes(fake_mp3_bytes(4))
    w_out = tmp / "worker-out" / "wsrc.mp3"
    proc = subprocess.Popen(
        [sys.executable, str(HERE / "worker.py"), "--fake-model", "--data-dir", str(worker_data), "--idle-seconds", "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )

    def ask(obj):
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
        return json.loads(line) if line.strip() else None

    try:
        st = ask({"id": "1", "cmd": "status"})
        check("status answers ok", st and st.get("ok") is True, str(st))
        res = st["result"] if st else {}
        check("status says ready + fake model", res.get("ready") is True and res.get("fake") is True)
        check("status reports the upstream commit", res.get("upstreamCommit") == tagger.UPSTREAM_COMMIT)

        tg = ask({"id": "2", "cmd": "tag", "path": str(w_src), "output": str(w_out), "threshold": 0.08, "maxTags": 24})
        check("tag answers ok", tg and tg.get("ok") is True, str(tg and tg.get("error")))
        tr = (tg or {}).get("result", {})
        check("tag returns the tags written", tr.get("tags", [])[:3] == ["Bird", "Birdsong", "Music"], str(tr.get("tags")))
        check("tag returns the album-track suggested name",
              tr.get("suggestedName") == "The Birdsong Sessions.mp3", str(tr.get("suggestedName")))
        check("tag writes the output copy", w_out.is_file() and len(id3_ai_tags(w_out)[1]) == 1)
        check("tag reports the field", tr.get("field") == "ID3 COMM + TXXX", str(tr.get("field")))

        tg2 = ask({"id": "3", "cmd": "tag", "path": str(w_src), "output": str(tmp / "worker-out" / "wsrc2.mp3"), "threshold": 0.5, "maxTags": 24})
        check("second tag reuses the worker's cache", tg2 and tg2.get("ok") is True and tg2["result"].get("reused") is True)

        w_cover = tmp / "wcover.png"
        w_cover.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x01" * 24)
        ec = ask({"id": "3b", "cmd": "embed-cover", "audio": str(w_out), "image": str(w_cover)})
        check("embed-cover answers ok", ec and ec.get("ok") is True, str(ec))
        check("embed-cover embeds an APIC into the tagged file",
              ec and ec.get("ok") is True and len(ID3(w_out).getall("APIC")) == 1
              and ID3(w_out).getall("APIC")[0].data == w_cover.read_bytes())

        bad = ask({"id": "4", "cmd": "tag", "path": str(tmp / "nope.mp3"), "output": str(tmp / "x.mp3")})
        check("a missing input answers ok:false", bad and bad.get("ok") is False and "not found" in bad.get("error", ""))
        unknown = ask({"id": "5", "cmd": "bogus"})
        check("an unknown command answers ok:false", unknown and unknown.get("ok") is False)
        still = ask({"id": "6", "cmd": "status"})
        check("the worker survives errors", still and still.get("ok") is True)

        zpath = tmp / "worker-out" / "bundle.zip"
        zp = ask({"id": "7", "cmd": "zip", "output": str(zpath), "entries": [{"src": str(w_out), "name": "wsrc.mp3"}]})
        check("zip answers ok", zp and zp.get("ok") is True, str(zp))
        zok = False
        if zpath.is_file():
            with zipfile.ZipFile(zpath) as zf:
                zok = zf.namelist() == ["wsrc.mp3"] and len(zf.read("wsrc.mp3")) == w_out.stat().st_size
        check("the zip holds the tagged file byte for byte", zok)

        bye = ask({"id": "8", "cmd": "shutdown"})
        check("shutdown answers ok", bye and bye.get("ok") is True)
        proc.wait(timeout=10)
        check("the worker exits after shutdown", proc.returncode == 0)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)

print(f"\n[tagger.test] passed: {len(FAILURES) == 0 and 'yes' or 'no'}, failed: {len(FAILURES)}")
if FAILURES:
    for f in FAILURES:
        print(f"  FAILED: {f}")
    sys.exit(1)
