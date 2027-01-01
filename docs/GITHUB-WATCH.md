# GitHub watch — a field scan for things the twin is missing

`lib/twin-github-search.js` finds repositories on GitHub that answer a gap
the twin has already named. It is the FIELD; `lib/twin-github.js` is the
handshake with the owner's own repo.

```bash
# what will be asked
npm run github:watch -- queries

# run the scan and write the manifest
npm run github:watch

# read the last manifest without hitting GitHub
npm run github:watch -- manifest

# the raw manifest as JSON
npm run github:watch -- --json
```

## Why not search by stars

Measured on the live API: `gh search repos "topic:segmentation
stars:>2000"` puts a course repo at #1 and a Jetson guide at #5, next to
the repo that was actually wanted. Stars are a popularity prior, not a
fit signal.

So queries come from **gaps** — the `**Open:**` blocks in the sprint log —
and each candidate is scored against the gap that brought it.

## The one hard-won query decision

A topic goes out as a `--topic` flag, never as a `topic:...` query word.
GitHub reads `topic:segment-anything` as `topic:segment` AND NOT
`anything`, so the free-text form silently returns whatever is popular
(verified: it returned `public-apis/public-apis`, 507k stars, first).
From the flag the answer is right.

Every query is bounded: `--archived=false --include-forks=false` plus
the config's star and recency floors (`minStars`, `updatedSince`). A
dead repo is not a resource to grow with.

## Config — `config/github-watch.json`

```json
{
  "minStars": 200,
  "updatedSince": "2026-06-01",
  "perQuery": 8,
  "enrichTop": 8,
  "gaps": [
    {
      "id": "promptable-segmentation",
      "need": "Sprint 0.104: u2net answers 'what stands out', not 'what you named' — SAM 2 is the next step",
      "topics": ["segment-anything"],
      "keywords": ["sam 2", "promptable segmentation"],
      "language": "python"
    }
  ]
}
```

`need` names where the gap was said — it is the audit trail. A gap with
no topics uses keyword queries only. Change this file, not the code, to
change what is looked for.

The default seed is sized for GitHub's **30-search-requests-a-minute**
budget: 1 topic + at most 2 keywords per gap = 23 queries, measured
end-to-end at **20.3 s** with fresh quota.

## The score — 0–100, with a breakdown

| part        | max | how |
|-------------|-----|-----|
| gapFit      | 40  | the repo's own words (name + description + topics) name the gap: 15 per term hit, capped at 40 |
| maintenance | 25  | last push: ≤30d 25 · ≤90d 20 · ≤180d 12 · ≤365d 6 · older 0 |
| licence     | 15  | MIT/Apache/BSD 15 · ISC/MPL/Unlicense 10 · copyleft 5 · none 0 |
| language    | 10  | Python/JS/TS 10 · other 5 · unknown 3 |
| traction    | 10  | stars, a tiebreaker and nothing more |

Flags: `archived`, `fork`, `stale`, `copyleft`, `no-license`,
`fit-unconfirmed` (the repo's words never mention the gap — the score is
not a match).

The top `enrichTop` candidates are enriched with `gh api repos/{name}` —
which carries the `topics` that the search listing does not, and the
score is recomputed after enrichment.

## The manifest — `data/twin/github-watch.json`

Runtime state, gitignored: it records what the live API said that day.
`runWatch` writes it, `diffWatch` compares two:

- **added** — not in the previous scan
- **removed** — in the previous scan, not in this one
- **changed** — the record moved (new push, licence change, archived) or
  stars moved ≥ 25% since the last scan
- **unchanged** — the rest

`firstSeen` survives re-scans. Each candidate's `sha` is a hash of
`{ fullName, pushedAt, licence, archived }` — stars are deliberately
outside it, they tick constantly.

## What it does NOT do

- **No code is downloaded and nothing is run.** A candidate is a metadata
  record. The same boundary `twin-github.js` draws around fetched scripts.
- **A failed run never overwrites a good manifest.** If every query
  fails, the previous manifest is left alone; if only some fail the run
  is marked `partial: true`, a failed query never removes a known
  candidate, and the previous record is carried forward.
- **A rate-limited query waits for the reset and is retried once**
  (30 a minute; the reset is read from `gh api rate_limit`). Pass
  `--no-wait` to skip the wait.
- **A gap with no fresh, starred match comes back empty** — e.g.
  `silence-trimming` in the first sweep. That is a finding, not a bug.

## Tests

`npm run test:twin-github-search` — 41 checks, no network: the query
builder, the scorer, the hash, the diff and the whole `runWatch`
pipeline run against an injected `gh` that returns the real JSON
shapes; a missing `gh` is checked for real (PATH poisoning).
