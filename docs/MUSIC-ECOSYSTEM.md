# The music ecosystem — the map

> What a musician can do in this repo today, where the gaps were, and what
> now fills them. Written for the person who makes the music, not for the
> person who maintains the code.

---

## The shape of it

The repo already had ~100 engines. Almost all of them make things: images,
video, clips, covers, prompts, posts. What it did **not** have was the part
where a recording becomes a *release* — the paperwork, the identifiers, the
barcode, the artwork that is the right size, the loudness that is right for
the platform, and one place that says what is still missing.

That gap is why a lot of the existing engines each re-decided the same facts
on their own. The social engine wrote captions about a track. The marketplace
listed a daily frame. The Gumroad cover described an EP. Each of them read
the audio separately and each of them had a slightly different idea of what
the release was.

So the ecosystem needed a **spine**. One manifest per release, and everything
else reads it.

```
                      the spine
  releases/<id>/release.json
           ▲          │          ▲
           │          │          │
     the metadata   the cockpit   the package
     (identifiers)  (what's left)  (what ships)
```

---

## The journey, and what runs it

| Stage | What happens | What in the repo runs it | Gap it had |
|---|---|---|---|
| **Write it** | a lyric, a chart, a sketch of a tune | `lib/story/`, `lib/suno-*` (41 modules), `lib/treblo-*`, `lib/suno-web.js` | — |
| **Generate it** | a prompt → an audio or an image | Suno, Treblo, Midjourney (62 modules), FLUX (5 modules) | — |
| **Shape it** | cut, loop, pitch, stitch, render | `lib/audio-splitter/`, `lib/loopable-video-segmenter/`, `lib/render/`, `lib/midi-automap.js` | — |
| **Cover it** | artwork for the release and for the posts | `assets/marketplace/`, `lib/mj-contact-sheet.js`, `lib/ig-poster.js`, `lib/youtube-poster.js` | no release artwork spec |
| **Master it** | one loud, clean master | *(nothing measured it)* | **no loudness check at all** |
| **Name it** | ISRC, ISWC, UPC, credits, splits | **was nothing** | **the whole rights layer** |
| **Release it** | a package a distributor accepts | **was nothing** | **no manifest, no package** |
| **Promote it** | posts, reels, playlists | `lib/social-engine.js`, `lib/ig-poster.js`, `lib/x-poster.js`, `lib/daily-reels.js` (27 modules) | each re-read the audio |
| **Sell it** | a page you can buy from | `lib/gumroad.js`, `lib/marketplace-hourly.js` (10 modules) | each re-read the audio |
| **Know what it made** | the numbers | `lib/credits/store.mjs` (the billing ledger) | no earnings per release |

The two gaps that mattered were **mastering** and **releasing**, and they are
the two that are expensive to get wrong — one is the sound, the other is the
money and the rights.

---

## What now exists

### 1. The spine — `lib/release-manifest.js`

One manifest per release, in `releases/<id>/release.json`. It is the only
place the facts about a release live.

It validates the things a distributor rejects a release for, and it splits
them into **errors** (fix before it ships) and **warnings** (they will ask):

- an ISRC that does not validate, or that two tracks share
- an ISRC outside the release's own prefix
- a split that does not add up to 100%
- a missing composer — neither on the release nor on every track
- track numbers that skip
- a barcode with the wrong check digit
- a release dated in the future but marked as released

### 2. The rights layer — `lib/release-metadata.js`

The identifiers, with the rules as they actually are:

- **ISRC** — `US-SKG-19-12345`. Twelve characters: country, registrant,
  year, designation code. **There is no check digit.** Validity is structural,
  the agency code has to be a real one, and the code must not be degenerate
  (`AAAAAA`, `AAAAAA` style repeats). The agency codes come from the ICU
  display-name database intersected with IFPI's own list, minus the codes
  ISO has withdrawn.
- **UPC / EAN** — 12 or 13 digits, GS1 modulus 10. This one *does* have a
  check digit, and it is computed.
- **ISWC** — eleven characters: `T-034.524.680-1`. A prefix element, nine
  digits, and one check digit under the ISO 15707 weighted modulus 10.
  `S = 1 + Σ(i × dᵢ)`, `C = (10 − S mod 10) mod 10`.
- **Credits** — who wrote it, who performed it, who produced it, and the
  split between the writers. A composer on the release covers its tracks;
  a track with no credits of its own takes the release's.

> Note: `lib/credits/store.mjs` is a **billing ledger** — token balances for
> GPU jobs. It has nothing to do with music credits, and the two names do
> collide. That is worth renaming at some point.

### 3. The preflight — `lib/release-package.js`

The set of things a distributor rejects a release for, run *before* you have
paid for the upload.

The loudness check is the one that earns its keep. It measures the actual
master with ffmpeg's EBU R128 filter — the same measurement the streaming
platforms make — and compares it against each platform's own normalisation
target:

| Platform | Target | True peak |
|---|---|---|
| Spotify | −14 LUFS | −1 dBTP |
| Apple Music | −16 LUFS | −1 dBTP |
| YouTube | −14 LUFS | −1 dBTP |
| Amazon Music | −14 LUFS | −1 dBTP |
| Tidal | −14 LUFS | −1 dBTP |
| Deezer | −15 LUFS | −1 dBTP |
| Bandcamp | −14 LUFS | −1 dBTP |

There is no single right number — one master cannot be right for all of
them — so the preflight says which platforms a given master is off for
instead of pretending otherwise.

It also checks the artwork size (3000×3000 is what they all want), the
barcode, the credits, and the splits.

### 4. The package — `lib/release-package.js`

What actually ships: the audio, the artwork, the manifest, one metadata
sidecar per track, and one combined file for a distributor that takes the lot.

The ID3 frames are written *into* the audio — title, artist, album, track
number, date, genre, copyright, publisher, ISRC, tempo, key, and the credits
as a comment — so the metadata travels into any uploader that reads tags
rather than a form.

The audio is copied, never re-encoded. Re-encoding is a judgement call that
belongs to the musician.

### 5. The cockpit — `pages/studio.html`

The one surface. Every release in flight, what is blocking it, how loud each
master actually is, and what the identifiers still need.

It reads a generated index (`releases/index.json`) and draws it. The
browser fetches facts; it never computes them.

### 6. The CLI — `lib/release-cli.js`

```
node lib/release-cli.js list                  # every release, and what is wrong with it
node lib/release-cli.js check keep-it-up      # the preflight for one release
node lib/release-cli.js package keep-it-up    # build the distribution package
node lib/release-cli.js index                 # write the index the cockpit reads
node lib/release-cli.js new <id> --title "…"  # start a release
```

And the seed, which derives the manifests from what is already in the repo:

```
node tools/seed-releases.js --write
```

---

## The identifiers that cannot be computed

An **ISRC** is applied for, one per recording. A **UPC** is bought from GS1,
one per product. An **ISWC** comes from a work registration. None of them can
be derived, so none of them are invented — they are left empty and reported
as the blockers they are, until a human applies for them and puts them in
the manifest.

Everything else *is* derived: the track list from the audio on disk, the
durations from `ffprobe`, the tempo and the genre from the tag sidecars that
already sit beside each recording, the loudness from the master itself.

---

## What the seed found

The two real releases in the repo, measured:

**Keep It Up** — four tracks of half-spoken jazz-funk, 11 minutes.

| Track | BPM | Loudness | True peak |
|---|---|---|---|
| It Ain't What It Is | 96 | −15.4 LUFS | −3.6 dBFS |
| Keep It Up | 105 | −14.7 LUFS | −3.8 dBFS |
| Needle Drop Healer | 100 | −13.7 LUFS | −3.5 dBFS |
| Slip Between the Beats | 108 | −15.3 LUFS | −3.8 dBFS |

Off target for Spotify, YouTube, Amazon Music, Tidal and Bandcamp. Nothing
is on target for Apple Music, which normalises to −16.

**Rado 2** — two parts at 95 BPM, 7 minutes.

| Track | Loudness | True peak |
|---|---|---|
| Rado 2 — Part One | −12.9 LUFS | **0.0 dBFS** |
| Rado 2 — Part Two | −13.2 LUFS | **+0.1 dBFS** |

**Both masters peak above 0 dBFS.** That is above the −1 dBTP ceiling every
streaming platform uses, so both will distort on the way out. It is not
visible in a waveform preview — it only shows up when you measure it. This is
the kind of thing the cockpit exists to say.

---

## What is still open

- **The artwork.** Neither real release has a cover. The preflight says so.
- **The identifiers.** Six ISRCs, two UPCs, six ISWCs — applied for, not
  computed. `node lib/release-cli.js check <id>` lists them.
- **`lib/agent-hub/lib/lm-client.js`** is a pre-existing four-provider LM
  client that does the same job as `lib/model-router.js`. Two clients for one
  job; the obvious cleanup is pointing the hub at the router.
- **Two "credits" in the repo** — the billing ledger and the music credits.
  The names collide.
- **The package does not yet talk to a distributor.** It produces the payload;
  uploading it is still a human action.
