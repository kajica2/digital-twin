---
title: Kišna soba — bedtime story songs (Treblo)
format: treblo-pack
instrumental: false
vocal: true
lyrics-source: assets/mural-prompts/nema-me-u-meni-12.md, assets/mural-prompts/ne-moze-biti-to-12.md
credits: 100 per generation
note: >
  Two bedtime-story songs from the Kišna soba series, written as Treblo
  (Melodia v3) generation prompts. The lyric lines are the ones the
  Midjourney frame packs already carry in their blockquotes — so the words
  on the picture and the words in the song are the same words, not a
  paraphrase.

  These are VOCAL prompts. Treblo's recommended call is prompt-only: the
  model infers tags, lyrics and the strength settings. Here the lyrics are
  explicit, because the story's words are the point — a model that
  improvises around "Nema me u meni" would be improvising around the title.

  EACH BULLET IS ONE GENERATION AND COSTS 100 CREDITS. The account holds
  200 (measured 2026-11-21), so this file is exactly two generations
  against the balance. The order below is the order they should be run:
  "Nema me u meni" first (the quieter song, cheaper to be wrong about),
  then "Ne može biti to" (the hook — the one that has to land).

  The `--vocal` flag on the CLI is required: the client defaults to
  instrumental and drops the lyrics when instrumental is set.

  RUN:

    node lib/treblo.js --prompt-file assets/song-prompts/kisna-soba-bedtime-2.md \
      --out data/treblo/kisna-soba --vocal --length-range 150,240 \
      --output-format mp3 --output-bit-rate 256

  The lyrics are carried in the prompt text because the Treblo pack format
  has no lyrics field — one bullet, one generation, and the words go in
  the prompt with the section markers Treblo understands.
---

- A gentle Serbian bedtime song for a small child, sung by a soft female voice in Serbian, slow and warm and unhurried, like someone talking in a dim room just before sleep. Sparse lo-fi arrangement: felt piano, warm electric piano chords, brushed drums barely there, soft upright bass, a muted nylon guitar, a light flute line that answers the vocal, rain and distant thunder as field recording under the whole song, gentle tape hiss and warm analogue saturation. Structure: a dry sparse verse, a floating pre-chorus that rises with wordless humming responses, a chorus that breaks into loose broken-funk with a warm bass groove and claps on the backbeat, and a final chorus where the voice comes back quieter and closer. Lyrics in Serbian, sung with tenderness and a little ache, never theatrical: [Verse] Opet isto jutro, isti prozor, isti zid. Kafa malo gorka, neki čudan mir. Telefon na stolu, nema ništa novo. Hteo sam da krenem, pa sam seo ponovo. Neko zove negde, čujem kroz prozor. Nešto bih da kažem, al' zaboravim odgovor. A ja već tri dana tražim neku pesmu. [Pre-Chorus] Nije da sam tužan, nije da sam sam. Samo... nešto nije isto. A ne znam šta. [Chorus] Nema me u meni, negde sam se ostavio na pogrešnom putu. A ja... ja bih malo mira. Samo malo... da se vratim. [Final Chorus] Možda sam tu. Samo malo drugačiji. No loud drums, no big vocal belting, no radio-pop production, no autotune, no crowd noise, no applause.

- A warm playful Serbian children's bedtime song for a small child, sung by a soft male voice in Serbian with a bright rising hook, bouncy and affectionate with a little comic frustration underneath, the way a child insists on something nobody will say out loud. Arrangement: a loose funk groove at a slow-medium tempo, warm electric piano, round bass, muted guitar stabs, light hand percussion and shaker, a small brass section playing a short answering figure, brushed ride cymbal, a short flute motif that returns between the lines, soft tape saturation and warm room ambience. Structure: a pre-chorus of falsetto call-and-response responses over the groove, then a chorus that lands the hook hard and joyful, then a verse that lowers and confides, then the chorus again fuller, and a soft final fade with wordless oh-oh singing. Lyrics in Serbian, playful and tender: [Pre-Chorus] Hajde, hajde... seti se. Kako bilo je... pre svega. Ti znaš... ja znam... al' niko neće da kaže. (Ah-ah...) [Chorus] Ne može biti to! Ma ne može... samo to. Kad me gledaš tako... a ja kao... ne znam ko. Ne može biti to! Da je sve... gotovo. A tako nežno, tako lako... sve ode naopako. Ne može biti to... Ne može biti to... No harsh brass, no distorted guitars, no aggressive drums, no arena crowd, no radio jingle production.
