# data/ireal-export — the 95-song export's proof

The record of the FIRST iReal export: the twin's 95-song plan, the
batch that rendered it, and the archive that came back.

## The files

| file | what it is |
|---|---|
| `archive-manifest.json` | the archive's contents: every entry with its byte size, plus the batch's verdict and the duration coverage |
| `batch.log` | the batch's own log — 95 lines of `[ok]` / `[skip]` / `[FAIL]` |
| `durations.json` | the measured duration of each song the measuring pass opened |

## What the archive is

`Google Drive / My Drive / yracks.zip` — 3,018,076,998 bytes. The
archive's 95 WAV names and the twin's 95-row plan are SET-IDENTICAL.

`files[]` holds **190** entries: 95 real WAVs under `yracks/`, and 95
macOS resource-fork stubs under `__MACOSX/`. The stubs are metadata,
not audio — they exist because the archive was zipped from a Mac.

## The verdict, and the one "failure" that was not

```
total=95 ok=90 skip=4 fail=1 (Witch Hunt), then retry:
  Witch Hunt skipped (already there) -> all 95 present
```

"Witch Hunt" was a FALSE NEGATIVE. The file was there; the retry found
it already present. All 95 accounted for.

## The one gap, stated rather than hidden

`durations.json` covers **91 of 95**. The measuring pass SKIPS a file
that is already on disk, and the four songs the batch logged as
`[skip]` were already there from the first run. They are all in the
archive (with their byte sizes) and in the plan — only the DURATION
RECORD is partial. `durationsCoverage` in the manifest names the four.

## Hygiene

No absolute paths. `originalOutdir` is written with `~` so the file
carries no one's filesystem shape (AGENTS.md §11).
