---
title: Letter Buildings — the four-frame animation
format: prompt-pack
ar: "4:3"
route: plain
run-flags: "--ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd"
run-command: >-
  node lib/mj-web.js --prompt-file assets/mural-prompts/letter-buildings-grid-4.md
      --all-prompts --defaults "" --output mj-output
engine-note: >
  Four plates of the same drawing — twelve isometric letter-shaped
  buildings in a four-by-three grid on light beige paper — turned so
  each frame reads as a different face of the same sheet. The suffix is
  the artist's, byte-for-byte on every bullet, so the only variables
  are the plate and the face it shows.
  `--defaults ""` is REQUIRED for this pack: the house master in
  lib/mj-config.json carries the Kišna soba look (a linocut bedtime
  still) AND an `--edit` identity anchor. Left alone, the master's
  prose is appended to every prompt below and the artist's face is
  dragged into an architectural plate that never asked for a person.
  The override empties the defaults, so the pack's own suffix owns
  every flag — exactly one --ar (last), one --raw, one --stylize, one
  --profile, one --hd.
  Plain generation — no identity attachment, no --sref: this is a
  drawing, not a face.
  WHAT MJ CANNOT DO: real glyphs. Diffusion models paint letter-shaped
  MARKS, not type (measured 2026-10-07), so the letters here are
  shapes — the A reads as two slanted legs and a crossbar because the
  shape is described, not because the character is spelled. The orange
  label at the lower right is likewise a solid orange BLOCK, not
  readable type. If readable lettering is wanted, it belongs in the
  layout (lib/flux2-renderer/lettering.py), never in the render.
  SUBJECT FIRST: the acceptance matcher reads the first 64 characters
  of each prompt, so each frame opens with its own distinctive clause.

- Twelve isometric letter-shaped buildings in a neat four-by-three grid on light beige background paper, the whole grid seen as one sheet, every glyph a multi-level structure, stairwells cut into the flanks, open framework of exposed beams, stepped platforms and rows of small windows, high contrast bright orange and deep indigo with white structural detail lines and hard black shadows, technical drafting annotation over the sheet, crosshair circles at the corners, fine grid lines running the whole page, a solid orange rectangular label at the lower right --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd

- The same complete four-by-three grid of twelve isometric letter-buildings seen from a slightly raised angle, all twelve glyphs present at once in their neat rows, the A B C D E F G H I J K L each a multi-level structure with stairwells down its flanks, open framework at the top storeys, stepped platforms and small windows, bright orange lit faces against deep indigo shadow sides with white structural lines and black cast shadows, light beige background paper, drafting crosshair circles and fine grid lines across the sheet, a solid orange rectangular label at the lower right --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd

- The same complete four-by-three grid of twelve isometric letter-buildings seen from a lower angle, all twelve glyphs A B C D E F G H I J K L present at once in their neat rows, the multi-level platforms stepping down one side of each structure, stairwells and open framework and rows of small windows all reading together, bright orange against deep indigo with white structural detail lines and hard black shadows, light beige background paper, technical drafting annotation over the whole sheet, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right, every one of the twelve glyphs small and legible at once, no people, no faces, no figures of any kind --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd

- Twelve isometric letter-buildings square-on under a dense overlay of drafting annotation, the glyphs A B C D E F G H I J K L standing in their four-by-three grid, stairwells, open framework, platforms and windows all reading at once, bright orange and deep indigo on light beige background paper, crosshair circles struck through the centre of the sheet, fine grid lines, dimension ticks and leader lines, a solid orange rectangular label at the lower right --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd
