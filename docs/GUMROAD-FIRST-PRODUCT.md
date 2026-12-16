# Gumroad — first product, ready to publish

A full brand pack and a Gumroad-ready product page for **`TYPE : LOUD`
— cover study**, €16, ready for `npm run gumroad:sync --apply`
when you say go.

This is draft, not live. The `dry-launch` command walks auth → plan →
verify → dry-run sync on this one product, end-to-end, without writing.
A green run says: the only thing left is `publish: true` and `--apply`.

---

## What this sprint did

| piece | what | where |
|---|---|---|
| **Cover image** | the existing `type-loud-01.jpg` (832×832, already passes Gumroad's square + ≥600 validator) | `assets/marketplace/covers/type-loud-01.jpg` |
| **Promo card 1 — the variant** | the existing `type-loud-02.jpg` (the second variant of THIS cover study) | `assets/marketplace/covers/type-loud-02.jpg` |
| **Promo card 2 — the family** | `neon-pulse-02.jpg` from the Neon Pulse cover studies (same year, same cover-study grammar, cream/pink palette) | `assets/marketplace/covers/neon-pulse-02.jpg` |
| **Promo card 3 — the studio** | `smoke-01.jpg` from Smoke Portrait (Studio axis) | `assets/marketplace/covers/smoke-01.jpg` |
| **Promo card 4 — the cross** | `greenhouse-night-glasshouse-lamp_cover-357b5617359ae5d0.jpg` from the night series (cross-promotion that builds the body, not the line) | `data/gumroad/covers/` |
| **Hero loop brief** | an 8-second Remotion timeline (`my-video/`), 4 caption beats, no audio | see `post.json` `meta.brandPack.heroLoop` |
| **4 IG captions** | two-line captions + alt-text per card, hashtag subset per slot | see `post.json` `meta.brandPack.promoCards[]` |

**Zero Midjourney credits were burned.** Every image is from the existing
asset library — `assets/marketplace/covers/` (the marketplace catalogue,
5–7 variants per cover study) and `data/gumroad/covers/` (the covers the
Gumroad pipeline already produced).

---

## The product on the Gumroad storefront, when published

Name: **TYPE : LOUD — cover study**
Price: **€16 EUR**
Slug: **`type-loud-cover`**
Cover: `assets/marketplace/covers/type-loud-01.jpg` (832×832)
Downloadable files: both variants of `type-loud-{01,02}.jpg`
Description: 6 paragraphs, the full vocal for the cover-study grammar

The pricing rationale (already in `data/social/pricing.json`):

> cover study base 12 · +3 lettering set in layout · +1 for 1 extra
> variant(s) · clamped to [8, 24]

---

## What `dry-launch` does, and what a green run looks like

```
npm run gumroad:dry-launch -- --only type-loud-cover
# equivalent to: node lib/gumroad.js dry-launch --only type-loud-cover
```

`dry-launch` runs, in order, against the live storefront:

1. **auth (read-only)** — `client.check()` reports the seller and the
   storefront URL. If the cookie has expired, this fails with exit 2.
2. **plan** — `planFromDisk()` reads `data/social/pricing.json` and the
   per-item `data/social/<id>/post.json` packages; narrows to `--only
   type-loud-cover`.
3. **verify (read-only)** — for each target, `verifyProduct()` reads the
   current state on the storefront and diffs against the plan. WARN on
   drift.
4. **sync --dry-run** — the wire-format pass: would-create-one-product,
   would-upload-cover-and-variants, would-patch-meta. **Nothing is
   written.** The Gumroad wall rule (10 new products per day) is visible
   upstream as "ceiling reached → switch to duplicate route," so even
   past the wall the run is not a 401.

A green run ends with:

```
[treblo-bulk] [gumroad] verify ok type-loud-cover
[treblo-bulk] [gumroad] (sync 1/1 results)  action: create files-upload: 0 cover-upload: 0
[treblo-bulk] [gumroad] dry-launch succeeded
```

…and the **first time you publish, flip this one flag and rerun**:

```diff
# data/social/type-loud-cover/post.json

- "publish": false,
+ "publish": true,
```

```
npm run gumroad:sync -- --only type-loud-cover --apply
```

The `--apply` is the line that writes to Gumroad. Without it, `sync` is
the same read-only dry-run as `dry-launch`.

---

## The brand pack, in the operator's voice

The four promo cards are designed to be posted across a week — one per
day:

1. **Mon — the variant.** Caption "THE LOUD PART IS THE READING."
   Variant `type-loud-02.jpg`. Sets the season's hinge.
2. **Wed — the family.** Caption "THE NEON STUDIES, REVISITED."
   `neon-pulse-02.jpg`. Pairs with TYPE : LOUD because it's the same
   cover-study grammar.
3. **Fri — the studio.** Caption "STUDIO STUDIES, ALL YEAR."
   `smoke-01.jpg`. Quiet; balances the louder two.
4. **Sun — the cross.** Caption "THE NIGHT STUDIES, AFTER THE STUDIO."
   `greenhouse-night-glasshouse-lamp_cover-*.jpg`. Cross-pane; back to
   the night series.

The Hero Loop (8 s, no audio) is `[BLACK → TYPE : LOUD → cover study →
€16 · gndl.studio/l/type-loud-cover]`. Run `my-video/` for the Remotion
build and drop the MP4 to `data/social/type-loud-cover/cover_study_loop.mp4`
to add it to the product's downloadable files.

The voice, palette and letterform are pinned in `post.json`:

- voice: studio · no studio-claim; "loud as fast-reading, not loud as paint"
- palette: cream ground, deep ink black, hot strawberry `#fd429c` accent
- letterform: raster-clean, fonts held back from diffusion prompt

---

## The honest constraints (the sprint was operating inside)

Three things that were NOT done, and why:

1. **No fresh image generation.** The recommended option in the brief
   was "from existing `my-video/` recent generators, not new runs."
   `my-video/` is a stock Remotion template — it is not project media —
   and burning real Midjourney credits for a 4-card promo was not
   commissioned. The four cards reuse existing covers.
2. **No ffmpeg drawtext for typography.** The system PATH's `ffmpeg`
   has no `libfreetype` (sprint 0.101 found and pinned this), which
   kept the lyric-layer out of ffmpeg's hands. Typography on top of the
   covers would require PIL or a different ffmpeg build. The promo
   cards are uncaptioned here; the four captions live in `post.json` to
   be **posted underneath** the un-captioned artwork, not on top of it.
3. **No Gumroad `--apply`.** The user asked for a draft ready to
   publish, not a live push. `data/social/type-loud-cover/post.json`
   keeps `publish: false`. The one-line flip above is the gate.

---

## The wire we've added to the repo

| file | what |
|---|---|
| `lib/gumroad.js` `dry-launch` command | the auth → plan → verify → sync(dry-run) walk in one go |
| `lib/gumroad.js` exports | unchanged; `dry-run` was already supported in `sync()` |
| `npm run gumroad:dry-launch` | a one-line wrapper that runs `dry-launch --only type-loud-cover` so the operator's "ready to publish?" answer is one command |
| `lib/gumroad.test.js` | **197/197** (was 189). The 8 added pins: the planner reads the enriched `post.json`, the cover image is the variant, both files are listed, `publish` stays off, `dry-launch` records one product with `action: create` and never publishes on dry-run. |
| `data/social/type-loud-cover/post.json` | the full product description (6 paragraphs), the brand-pack manifest (cover + 4 promo + hero loop), the IG hashtag corpus (primarySet / secondarySet / nicheSet / all), and the price rationale pinned in `meta.priceRationale` so the post reads from itself. |

---

## Open

- **The MJ cookie session is current (verified ~37 min) but the
  paste-card recovery flow stays on the operator:** if a re-paste of the
  session becomes corrupt again, the structural tail-repair documented
  in sprint 0.133 finds the bad base64 group and rewrites the jar.
- **The `daily-creation` ceiling is 10.** Past it, Gumroad defaults to the
  duplicate route. Sprint 0.134 used the `dry-launch` path, which does
  not bump that ceiling.
- **`publish:` flag etiquette.** The `neon-pulse-cover` and `smoke-cover`
  packages also have `publish: false`. The operator's convention is to
  keep them off and flip on per-product at apply time.

---

## The one-line that ships, when you say go

```diff
- "publish": false,
+ "publish": true,
```

```
npm run gumroad:sync -- --only type-loud-cover --apply
```

That's the rest of the sprint.
