# Mosaic Panel — 4 variations from one source frame (3:4)

> 4 prompts from one source frame — job 83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce index 3 (cell 0_3).
> That cell is the ANCHOR for all four: the panel's tile palette, its gold-leaf
> material, the hand-set irregularity and the light-grey grout.
>
> Source: https://www.midjourney.com/jobs/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce?index=3
> Anchor URL (the CDN cell, publicly fetchable — measured 200 without credentials):
> https://cdn.midjourney.com/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce/0_3.webp
>
> The four prompts are the artist's own, verbatim. Only `YOUR_IMAGE_URL` is
> substituted — with the anchor URL above. The flags travel with each prompt:
> `--ar 3:4 --v 8.2 --hd --raw` plus the per-prompt `--s` / `--sref` / `--sw` /
> `--edit` / `--tile`.
>
> `--sref` carries the STYLE (the tile palette and the material), `--edit` carries
> the IMAGE (this account refuses `--cref`; `--edit` is measured as accepted).
>
> `--defaults ''` is empty on purpose: the config's master suffix would otherwise
> append its prose ("handmade 2D bedtime animation still, linocut print texture…")
> and its own `--edit` anchor, and MJ honours the LAST of a duplicated flag.

## 01 — THE PANEL (the source frame, rebuilt from its own style)

> the whole panel, as a reference to itself

- Abstract geometric mosaic panel, radial composition: rings of small square tesserae radiating from a deep cobalt blue centre, gold-leaf glass tiles with bright gold edges forming the rays, matte burgundy red tiles as accents, a diagonal band of silver mirror tiles cutting across, a curved arc of silver tiles in one corner, black glass tiles grounding the outer ring, tightly packed with thin even light-grey grout lines and no gaps, flat even diffuse lighting, no hot spots, no shadows, straight-on view, full bleed to the edges, ultra sharp, print-ready --ar 3:4 --v 8.2 --hd --q 4 --raw --s 100 --sref https://cdn.midjourney.com/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce/0_3.webp --sw 300

## 02 — THE DETAIL (macro, raking light)

> the tiles at arm's length — the relief, the gold edge, the grout

- Zoom in tightly on the upper left of this mosaic so the cobalt blue and gold-leaf tiles fill the entire frame as a macro detail, about a dozen tiles across. Keep the same tiles, colours and materials, the hand-set irregularity, the bright gold edges and the light-grey grout lines, and add no new elements. Raking side light that reveals the relief of each tile and the texture of the grout, no blown-out highlights, no shadows falling across the frame, straight-on view, sharp focus edge to edge, no text, no frame, no border. --ar 3:4 --v 8.2 --hd --q 4 --raw --edit https://cdn.midjourney.com/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce/0_3.webp

## 03 — THE DISASSEMBLY (the panel coming apart)

> the same composition, taken apart along the diagonal

- Deconstruct this mosaic into an exploded view: keep every tile the same shape, colour and material, but let the panel come apart into drifting clusters that separate along a diagonal, with small gaps of plain white between them, as if the panel is gently disassembling. Keep the overall silhouette of the original composition. Flat, even, diffuse lighting, no hot spots, no glare, no shadows at all, clean pure white background, generous white margin around the whole piece, sharp focus edge to edge, no text, no frame, no hands. --ar 3:4 --v 8.2 --hd --q 4 --raw --s 50 --edit https://cdn.midjourney.com/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce/0_3.webp

## 04 — THE TILE (seamless, square)

> the palette as a repeating surface

- Seamless repeating pattern of small square glass tesserae: gold-leaf glass tiles with bright gold edges, deep cobalt blue glossy tiles, matte burgundy red tiles, silver mirror tiles and black glass tiles scattered in an even all-over rhythm, thin even light-grey grout lines, tightly packed with no gaps, flat even diffuse lighting, no hot spots, no shadows, no visible seams, no central motif, no border, ultra sharp, print-ready --tile --ar 1:1 --v 8.2 --hd --q 4 --raw --s 50 --sref https://cdn.midjourney.com/83e056b1-1f1b-4ac3-ad2d-db102dfeb5ce/0_3.webp --sw 250
