# MJ Mutator — one idea, seven frames

> Evolve a source Midjourney job into a set of frames by moving it along
> creative axes. `lib/mj-mutator.js` + `lib/mj-mutator.json`.

---

## What it is

A **mutator** takes one source idea and produces N frames that differ from
it in **one dimension each**. That is the whole difference from a
generator: a generator produces N unrelated pictures, a mutator produces N
pictures that are legibly the *same idea* moving.

```
node lib/mj-mutator.js --source <jobId> --count 7 --dry-run
node lib/mj-mutator.js --source <jobId> --count 7 \
    --pack assets/mural-prompts/<name>.md --submit
```

The source is a Midjourney job id — the thing in the job URL:

```
https://www.midjourney.com/jobs/fc11cf6f-7edf-4c5d-afbc-cfa3284f2894?index=0
                                                          └── the source
```

## The algorithm, in four steps

**1. READ THE SOURCE.** The source job's own recorded `full_command` comes
out of the live feed — the only trustworthy record of what a job actually
ran with. It is split into **prose** (the scene) and **flags** (the
settings). The flags are never transcribed by hand, so "the same
settings" is true by construction.

**2. SEGMENT THE PROSE INTO CLAUSES.** The prose is split on commas, and
each clause is tagged with the creative **families** it belongs to
(`camera`, `palette`, `structure`, `overlay`, `ground`, `subject`).

A clause can carry several tags. The source's *"Isometric letter-shaped
buildings in a neat four-by-three grid on light beige background paper"*
is **both** `subject` and `ground`. That overlap is not a bug — it is
where the interesting failures come from (see below).

**3. APPLY ONE AXIS.** An axis either:

| kind | what it does |
|---|---|
| `rewrite` | **removes** the clauses it owns and substitutes its own mutation clause |
| `inject` | **keeps everything** and joins its mutation clause |

Everything the axis does not own is the source's **DNA** and survives
verbatim.

**4. MOVE THE MUTATION TO THE FRONT.** The acceptance matcher reads the
first 64 characters of a prompt. A shared prefix collapses that window,
and N prompts get attributed to a few task ids (measured 2026-09-24 →
2026-11-05). The mutation clause leads, so every frame opens differently
AND still says the same thing.

## The axes

The registry is `lib/mj-mutator.json` — data, not code. Each axis owns a
family and carries a clause.

| axis | kind | what moves |
|---|---|---|
| `camera` | inject | the viewpoint |
| `scale` | rewrite | one glyph instead of twelve |
| `light` | inject | flat overcast, no cast shadow |
| `state` | inject | mid-construction, bare steel skeletons |
| `overlay` | rewrite | the annotation becomes the drawing |
| `material` | inject | flat vector screenprint |
| `ground` | rewrite | beige paper → indigo blueprint |

Adding an axis is a JSON edit. The engine reads the registry; it does not
know any of these by name.

## The rule that keeps the registry honest

**A rewrite must restate what it removes.**

A clause can belong to several families, so an axis that owns the
`subject` removes that clause *entire* — and with it the `ground` it
happened to carry. If the axis's own clause does not put the ground
back, the frame silently loses the sheet it sits on.

That is why the registry's rewrite clauses are authored to stand alone:

```
"One letter-shaped building filling the whole sheet ON LIGHT BEIGE
 BACKGROUND PAPER, the other eleven glyphs out of frame"
```

The test suite enforces it generically — for every rewrite axis, it
computes the families the removed clauses carried and asserts none went
missing:

```
✓ the scale axis does not silently lose a family
✓ the ground axis does not silently lose a family
```

So adding an axis that forgets to restate something fails the suite
rather than the render.

## What it does NOT do

- **It does not read the images.** The mutator works on the source job's
  recorded *command*. It does not look at the picture, so it cannot know
  whether the picture matches the command.
- **It does not choose cells.** Four cells come back per frame; picking
  one is a separate step (and the repo's rule is that a cell is chosen by
  *looking*, not by a luma threshold — see `tools/all-cells-sheet.js`).
- **It does not edit an `--edit` job.** `lib/mj-revise.js` owns that case
  (it re-evolves a job while keeping its attachments). The mutator
  mutates the *scene* and carries the *flags*.

## Tests

```bash
npm run test:mj-mutator     # 53 assertions
```

The algorithm is the product, so it is pinned: what an axis removes, what
it keeps, what it must restate, that all seven frames open differently,
that the flags come from the source, and that the generated pack is
readable by the repo's **own** submitter parser — the pack's format is
not negotiable, because the submitter is what reads it.

## Files

| File | Purpose |
|---|---|
| `lib/mj-mutator.js` | The algorithm. Pure functions + a CLI. |
| `lib/mj-mutator.json` | The registry: families and axes. |
| `lib/mj-mutator.test.js` | 53 assertions. |
| `lib/mj-source-reader.js` | Reads a job's command from the live feed. |
| `tools/all-cells-sheet.js` | Every cell of every frame on one sheet, to pick by eye. |
| `tools/mj-job-probe.js` | Asks the feed AND the CDN about one job id. |
