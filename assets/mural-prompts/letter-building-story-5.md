---
title: Letter Building — five frames, the story of its making
format: prompt-pack
ar: "4:3"
route: plain
run-flags: "--ar 4:3 --v 8.2"
source-job: "c36de5d9-0c58-430c-8587-59dd9e8c627b"
run-command: >-
  node lib/mj-web.js --prompt-file assets/mural-prompts/letter-building-story-5.md
      --all-prompts --defaults "--ar 4:3 --v 8.2" --output mj-output
engine-note: >
  A STORY, not a set of variations. The source job is one finished
  letter-shaped building on a drafting sheet; these five frames are the
  five moments of that same building coming into being — the marked
  site, the bare frame, the platforms, the cladding, the finished
  letter. The subject never changes and the sheet never changes; only
  the state of the building advances.

  SUBJECT FIRST, AND EVERY OPENING IS DIFFERENT. The acceptance
  matcher reads the first 64 characters of a prompt, and a shared
  prefix collapses that window — which is how N prompts get attributed
  to a few task ids (measured 2026-09-24 → 2026-11-05). So each frame
  opens with its own clause naming the same subject from a different
  angle: "A marked-out site plan", "Bare white steel beams rising",
  "Stepped platforms and stairwells cut into", "Bright orange cladding
  panels being fitted", "The finished letter-shaped building standing".
  A shared "A letter-shaped building..." opening would have been five
  near-identical openings — the exact failure the repo names.

  THE FLAGS COME FROM THE SOURCE JOB. Its recorded command is
  `--ar 4:3 --v 8.2`, and that is what the run carries — read from the
  source's own record, never transcribed by hand.

  TEXT-FREE BY DESIGN: diffusion models paint letter-shaped MARKS, not
  glyphs (measured 2026-10-07), so the letter here is a shape, not a
  character. The orange label at the lower right is a solid orange
  BLOCK, not readable type.

- A marked-out site plan on light beige background paper, the footprint of a letter-shaped building drawn in white lines on the ground plane, elevation marks and dimension chains beside it, nothing built yet, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right --ar 4:3 --v 8.2

- Bare white steel beams rising into the air on light beige background paper, the frame of a letter-shaped building standing unfinished with no cladding, thin hard black shadow on the sheet, technical drafting annotation over the drawing, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right --ar 4:3 --v 8.2

- Stepped platforms and stairwells cut into the flanks of a half-built letter-shaped building on light beige background paper, open framework of exposed white beams still showing through, deep indigo shadow faces against bright orange lit faces, technical drafting annotation over the sheet, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right --ar 4:3 --v 8.2

- Bright orange cladding panels being fitted over a white structural frame on light beige background paper, rows of small windows going into a letter-shaped building as its shape turns solid, deep indigo shadow sides, hard black shadows on the sheet, technical drafting annotation, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right --ar 4:3 --v 8.2

- The finished letter-shaped building standing solid on light beige background paper, the whole letter legible at once, high contrast bright orange and deep indigo, white structural detail lines and hard black shadows, technical drafting annotation over the sheet, crosshair circles at the corners, fine grid lines, a solid orange rectangular label at the lower right --ar 4:3 --v 8.2
