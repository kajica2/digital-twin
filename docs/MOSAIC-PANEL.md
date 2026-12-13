# Mosaic Panel — 4 pictures from one mosaic

> 4 pictures · a glass-tile mosaic · one source cell as the reference

---

## The source

**Job.** `a372ee1b-befb-42c3-9331-5f359904ad00` index 2 (cell `0_2`)

**Reference.** `https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp`

**The source job's own prompt.** Make this mosaic denser: fill every gap between the tiles with more tesserae so it becomes one continuous, tightly packed field with thin, even light-grey grout lines and no bare yellow surface showing through. Keep the same composition and the same tile shapes, colours and materials - gold-leaf glass with bright gold edges, deep cobalt blue, matte burgundy red, silver mirror, black glass, the few white and amber tiles - and keep the diagonal band of silver tiles, the curved silver arc in the bottom right and the blue cluster in the upper left where they are. Straighten the tiles into clean rows with consistent spacing. Replace the yellow table with a flat, plain white background and remove all dust and debris. Flat, even, diffuse lighting: no flash hot spots, no blown-out highlights, no shadows, no vignette. Sharp focus edge to edge, no text, no frame.

**The source job's own flags.** `--ar 3:4 --raw --hd --v 8.2` — 1904x2544 native (0_2.webp) — 3:4

**What the source actually is.** the cell carries a small white domino-like tile with black pips near the centre, blue glass shards, two amber glass scraps and a scatter of grey grout between every tile — the source is HAND-SET, not a clean vector grid.

---

## The composition

**Concept.** One hand-set mosaic panel, and four pictures made from it: the panel itself as a radial design, a macro detail of its upper left, the panel taken apart into drifting clusters, and the same tile vocabulary laid out as a seamless repeat. The first and the last take the source as a STYLE reference and may show a different arrangement; the middle two EDIT the source, so they keep its tiles, colours and grout.

**The reference flag is per picture.**

| # | picture | reference | flags |
|---|---|---|---|
| 01 | THE PANEL | `--sref` | `--raw --sref https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --sw 300 --hd --v 8.2 --ar 3:4` |
| 02 | THE MACRO | `--edit` | `--raw --edit https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --hd --v 8.2 --ar 3:4` |
| 03 | THE EXPLODED VIEW | `--edit` | `--raw --edit https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --stylize 50 --hd --v 8.2 --ar 3:4` |
| 04 | THE REPEAT | `--sref` | `--tile --raw --sref https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --sw 250 --stylize 50 --hd --v 8.2 --ar 1:1` |

**Why.** The two `--sref` pictures ask for a NEW arrangement, so the source
is a STYLE reference and MJ may compose a different mosaic from the same
tile vocabulary. The two `--edit` pictures must keep the source's own
tiles, colours and grout, so the source is an EDIT.

---

## The pictures

### 01 — THE PANEL — the mosaic as a radial design

*The change:* a new arrangement — the same tile vocabulary, composed as a radial panel

*Reference:* `--sref`

```
Abstract geometric mosaic panel, radial composition: rings of small square tesserae radiating from a deep cobalt blue centre, gold-leaf glass tiles with bright gold edges forming the rays, matte burgundy red tiles as accents, a diagonal band of silver mirror tiles cutting across, a curved arc of silver tiles in one corner, black glass tiles grounding the outer ring, tightly packed with thin even light-grey grout lines and no gaps, flat even diffuse lighting, no hot spots, no shadows, straight-on view, full bleed to the edges, ultra sharp, print-ready --raw --sref https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --sw 300 --hd --v 8.2 --ar 3:4
```

### 02 — THE MACRO — a dozen tiles across

*The change:* a close read — the same tiles, seen so near that the grout and the relief show

*Reference:* `--edit`

```
Zoom in tightly on the upper left of this mosaic so the cobalt blue and gold-leaf tiles fill the entire frame as a macro detail, about a dozen tiles across. Keep the same tiles, colours and materials, the hand-set irregularity, the bright gold edges and the light-grey grout lines, and add no new elements. Raking side light that reveals the relief of each tile and the texture of the grout, no blown-out highlights, no shadows falling across the frame, straight-on view, sharp focus edge to edge, no text, no frame, no border. --raw --edit https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --hd --v 8.2 --ar 3:4
```

### 03 — THE EXPLODED VIEW — the panel coming apart

*The change:* the panel disassembling — the same tiles, drifting apart along a diagonal

*Reference:* `--edit`

```
Deconstruct this mosaic into an exploded view: keep every tile the same shape, colour and material, but let the panel come apart into drifting clusters that separate along a diagonal, with small gaps of plain white between them, as if the panel is gently disassembling. Keep the overall silhouette of the original composition. Flat, even, diffuse lighting, no hot spots, no glare, no shadows at all, clean pure white background, generous white margin around the whole piece, sharp focus edge to edge, no text, no frame, no hands. --raw --edit https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --stylize 50 --hd --v 8.2 --ar 3:4
```

### 04 — THE REPEAT — the tiles as a seamless field

*The change:* no composition at all — the tile vocabulary repeated edge to edge

*Reference:* `--sref`

```
Seamless repeating pattern of small square glass tesserae: gold-leaf glass tiles with bright gold edges, deep cobalt blue glossy tiles, matte burgundy red tiles, silver mirror tiles and black glass tiles scattered in an even all-over rhythm, thin even light-grey grout lines, tightly packed with no gaps, flat even diffuse lighting, no hot spots, no shadows, no visible seams, no central motif, no border, ultra sharp, print-ready --tile --raw --sref https://cdn.midjourney.com/a372ee1b-befb-42c3-9331-5f359904ad00/0_2.webp --sw 250 --stylize 50 --hd --v 8.2 --ar 1:1
```

---

## The flags, and what was changed

Every picture's flags are the artist's OWN ACCEPTED COMMAND, read out of
the live feed's `full_command`. The pasted text and the accepted command
differ in exactly two places, and both are deliberate:

1. **`--q 4` is dropped, `--hd` stands in its place.** `--q` is the v6
   quality flag; v8 replaced it with `--hd` and ignores `--q` when it is
   present. MEASURED on this account: 0 of 400 live feed jobs and 0 of 469
   archived generations carry any `--q`, while every one of the artist's own
   accepted runs of these four prompts carries `--hd --v 8.2` and no `--q`.
   Same slot, same meaning, on the engine that is actually running.

2. **The reference url is the permanent cdn cell url, not the `s.mj.run`
   upload.** `https://s.mj.run/cS7yXamBV7o` is an upload that expires; the
   cdn url for the same picture does not.

Everything else — including the prose — is the artist's own wording,
character for character.

---

## The truncated fourth prompt

The pasted fourth prompt was cut off mid-sentence:

> Seamless repeating pattern of small square glass tesserae: gold-leaf glass tiles with bright gold

It is **recovered, not invented**. The artist ran it on 2026-12-05 as feed
job `0a01d2e0`, and the feed's `full_command` holds the command verbatim —
the rest of the sentence, and the flags that followed it (`--ar 1:1 --tile
--sref <url> --sw 250 --stylize 50 --hd --v 8.2`).

---

## Rendering it

The pack carries its own complete flags per picture, so it composes with NO
defaults — the config's master suffix would otherwise append the master's
prose and the master's `--edit` anchor to it:

```bash
node lib/mj-web.js --prompt-file assets/mural-prompts/mosaic-panel.md \
    --all-prompts --defaults '' --output mj-output/mosaic-panel \
    --cookies ~/.midjourney-cookies.live.txt
```

`--defaults ''` is empty on purpose, and the command
above is GENERATED from the registry's `render.defaults` field, so the two
can never drift apart. The house master ends with `--edit
https://s.mj.run/3Hv2HR2n3Zs` — the artist's own identity anchor — and it
leads with the house look ("…linocut print texture…"). Two of these four
pictures take a STYLE reference (`--sref`) and name no `--edit` of their
own, so the master's `--edit` would NOT be displaced by them: it would
ride along as an EXTRA reference, and a style reference would silently
become an edit of the artist's face. Midjourney honours the LAST of a
duplicated flag, so the master's copy is the one that wins.

The two `--edit` pictures come back as `v8-2_edit_diffusion` jobs and the
two `--sref` pictures as `v8-2_hd_diffusion`, four cells each.
