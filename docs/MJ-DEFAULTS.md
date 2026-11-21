# MJ defaults — how a pack owns its own flags

> `--defaults` overrides the house master (`lib/mj-config.json`'s
> `mj.defaultArgs`) for one run. Added 2026-11-09.

---

## The problem

`lib/mj-config.json` carries a **house master** — the suffix every render
gets unless the prompt names its own:

```
handmade 2D bedtime animation still, linocut print texture, deep blue and
warm red ink on cream paper, no text --chaos 5 --ar 16:9 --raw
--profile a13mc1d --edit https://s.mj.run/3Hv2HR2n3Zs --stylize 21 --hd --v 8.2
```

That master is right for the house's own work (the Kišna soba frames) and
wrong for anything else, for two reasons:

1. **Its prose leaks.** `buildFullPrompt` appends the defaults to the
   prompt, so a pack of architectural illustrations came back with
   "handmade 2D bedtime animation still, linocut print texture" stapled
   onto it.
2. **Its `--edit` leaks.** The master carries an identity anchor — the
   artist's photograph. An `--edit` job renders the OWNER'S IMAGE, so the
   face would be dragged into a frame that never asked for a person. (And
   the acceptance gate has to be told to allow `--edit` when the prompt
   asks for it, or the job is rejected as somebody else's.)

Neither is a flag bug. Both are the house master doing its job — in the
wrong house.

## The flag

```bash
node lib/mj-web.js --prompt-file <pack.md> --all-prompts \
    --defaults "--ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd" \
    --output mj-output
```

- `--defaults "<flags>"` — **override** the house master for this run.
- `--defaults ""` — **no defaults at all**; the pack owns every flag.
- The flag absent — the house master is used (unchanged behaviour).

The empty string is a real value, distinct from "not passed": an empty
override strips the master's prose, a missing one keeps it. Only a
`--defaults` with NO value at all falls back to the house master —
silently wiping it because someone forgot the value would be a very quiet
disaster.

Both backends honour it (`lib/mj-web.js` and the legacy Discord
`lib/mj-submitter.js`), and the resolution lives in the shared composer
`lib/mj-flags.js` — the same file the browser console loads — so there is
one definition of what an override means.

## The rule

**A pack that carries its own suffix should be submitted with an
override.** The house master is a default, not a law. When the pack and
the master disagree about a slot, the pack wins — that is already how
`--ar`, `--sref`, `--style`, `--s`/`--stylize`, `--profile` and `--chaos`
behave. The override extends that to the master PROSE and the master's
`--edit`, which are not flag slots at all.

The prompt's own flags still win over the override: `buildFullPrompt`
resolves every slot exactly once, and a prompt carrying `--ar 4:3` keeps
it whatever the defaults say.

## Verifying it (costs nothing)

```bash
node lib/mj-web.js --prompt-file <pack.md> --all-prompts \
    --defaults "" --dry-run
```

The dry run prints the EXACT composed command per prompt. Read it. The
house rule is "verify the composed command rather than assuming it" —
every duplicated-flag bug in this repo was caught by reading that text.

What to check:

| check | how |
|---|---|
| one `--ar`, last | the printed command ends with `--ar <ratio>` |
| no duplicated flags | one `--raw`, one `--stylize`, one `--profile`, one `--hd` |
| no master prose | no "linocut", no "handmade 2D bedtime animation still" |
| no `--edit` | unless the pack asked for one |
| distinctive openings | the first 64 characters of each prompt differ (the acceptance matcher reads that window) |

`node tools/verify-composed-flags.js <pack.md>` checks the flag contract
mechanically — but it reads the CONFIG's defaults, so for an
override-carrying pack run it with the override in place (the composed
command from the dry run is the ground truth).

## Tests

`npm run test:mj-flags` — 42 assertions, and it pins the reason the
override exists:

> the override keeps the master's prose out
> the override keeps the master's `--edit` out
> without the override the house master DOES leak (the bug the override fixes)

That last one is deliberately negative. The leak is the bug; pinning it
means the override cannot be mistaken for a no-op later.

## The marker bug this run exposed

A separate defect, found on the same run, is worth recording because it
is the same failure CLASS (a shared namespace where a scoped one was
meant):

The per-prompt retry marker used to be `.mj-done-<N>` in the prompt
file's **directory**. That makes it a property of the directory, so two
packs in one directory shared one index namespace. `assets/mural-prompts/`
still holds 16 stale markers from earlier packs; a new pack dropped into
that directory and submitted with `--skip-done` reported

```
4 prompt(s) in letter-buildings-grid-4.md · 16 already done · 0 to submit
```

— every prompt of the NEW pack skipped, its generations never sent, and
the run reported success. A silent no-op that looks like a clean run.

Fixed 2026-11-09: the marker carries the pack's basename
(`.mj-done-<basename>-<N>`), so it is a property of the pack. The legacy
bare form is still READ, but only when the directory holds a single pack
— otherwise it cannot be attributed to anybody and is ignored. Clearing
one pack no longer deletes another pack's markers.

Pinned in `npm run test:mj-submitter` (§6b).
