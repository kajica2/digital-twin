# YOUTUBE-PLAYLIST

Make a YouTube playlist out of a set list — a list of songs and artists.

The twin already had a Suno playlist tool (`lib/suno-playlist.js`) and a
YouTube **upload** tool (`lib/youtube-poster.js`). Neither could do this
job. A gig set list is a list of SONGS by ARTISTS, and turning that into
a playlist means resolving each song to a video and adding those videos
to one playlist on the artist's own channel.

```
node lib/youtube-playlist.js make --setlist <file> --name gig12
node lib/youtube-playlist.js make --setlist <file> --name gig12 --dry-run
node lib/youtube-playlist.js list
node lib/youtube-playlist.js show   --playlist <id>
node lib/youtube-playlist.js delete --playlist <id>
```

npm: `yt:pl:make`, `yt:pl:dry`, `yt:pl:list`, `yt:pl:show`,
`yt:pl:delete`.

## The set list format

The format is what a set list actually looks like:

```
Stand By Me — Ben E. King
Isn't She Lovely — Stevie Wonder
SET 2 — Popular Hits
More rhythm, energy, and familiar pop hooks.
Valerie — Amy Winehouse
```

- A song is `Title — Artist` (em dash, en dash or hyphen).
- A set header is `SET N — Name`. The header ALSO carries a dash, so it
  has to be recognised BEFORE a song line is — otherwise "Popular Hits"
  becomes a song by "Popular Hits".
- A line with no dash is prose: it describes the current set, and is
  kept as that set's note.

Diacritics fold: "Sve Još Miriše na Nju" matches "Sve Jos Mirise na
Nju".

## What the API actually looks like

Everything is YouTube's own innerTube API — the endpoints the web app
calls. No Data API key, no OAuth.

| Route | What it does |
|---|---|
| `POST /youtubei/v1/search` | the video candidates for a query. No auth. |
| `POST /youtubei/v1/playlist/create` | creates the playlist |
| `POST /youtubei/v1/browse/edit_playlist` | adds videos to it |
| `POST /youtubei/v1/browse?browseId=VL<id>` | reads the membership back |
| `POST /youtubei/v1/playlist/delete` | deletes it |

### Three things that cost an hour, recorded here so they cost none

**1. THE BODY IS FLAT.** The obvious shape — `{ playlist: { title,
privacyStatus } }` — answers `400 "Request contains an invalid
argument"`. The fields sit at the TOP LEVEL, beside `context`:

```json
{ "context": { "client": { "clientName": "WEB", ... } },
  "title": "gig12", "privacyStatus": "PRIVATE" }
```

**2. THE API KEY ON THE PAGE IS REDACTED.** `ytcfg` on www.youtube.com
serves `"AIzaSy...qcW8"` — literally an elided key — and a request made
with it answers `400 "Precondition check failed"`. The public WEB
client key works. Override with `YOUTUBE_API_KEY`.

**3. THE CONTEXT MUST STAY MINIMAL.** `context.client` plus the query.
Adding `context.user` / `context.request` is what produced the
"Precondition check failed" in the first place.

### Auth is a SAPISIDHASH header

```
SAPISIDHASH <ts>_<sha1(ts + " " + SAPISID + " " + origin)>
```

The one-part form works on www.youtube.com. (YouTube MUSIC wants the
three-part `SAPISID1PHASH` / `SAPISID3PHASH` form, and the three-part
form was measured to answer 401 there.)

The session comes from a Netscape cookie jar at `~/.youtube-cookies.txt`.

## The session is the fragile part

**A READ CARRIES NO COOKIE.** The search does not need a session, and
sending the account's session cookie with every read is what got one
revoked: a 45-track set list is ~45–90 searches, and a burst of
authenticated requests from a non-browser is exactly what Google's abuse
detection looks for. The session that created the first playlist here
answered `401` fifteen minutes later, and no header arrangement brought
it back. So the reads are anonymous and only the two writes carry the
session.

**THE SECOND QUERY IS CONDITIONAL.** One query per track; a second only
when the first pick does not name the artist or scores below 120.

**AN EXPORTED JAR GOES STALE.** The token in it can be revoked
server-side at any time, and the symptom is `401 "Request is missing
required authentication credential"` — which reads like a header bug and
is not one. The live browser still holds a good session; the jar does
not. Re-export from a browser that is signed in.

## How a track is matched

The score is made of named pieces so a wrong pick can be read off the
number rather than guessed at:

| Piece | Range | What it means |
|---|---|---|
| song match | 0 … +50 | how much of the song title the title carries |
| artist match | 0 … +60 | the CHANNEL is the artist's own channel |
| quality | 0 … +10 | "official", a VEVO, a Topic channel |
| disqualified | −60 | live / cover / karaoke / remix / concert… |
| lyric upload | −25 | a lyric video is not the recording |
| length | −15 … +10 | a song is 2–8 minutes |

Two caps, because a wrong song is worse than a wrong channel: a
candidate with NO song title in it can never score above 20, and one
that does not name the artist can never score above 40.

The tie-break is the search order — YouTube's own ranking wins a tie,
because it is the ranking a listener would expect.

## The read-back is the proof

The tool does not report "added 45 videos" because the add call said
OK. It reads the playlist back and counts what is actually in it. A
video the add response did not mention is a FAILURE, not a success —
and a response that says `STATUS_FAILED` is a failure even though the
HTTP status was 200.

## What it does not do

- It does not upload. `lib/youtube-poster.js` does that.
- It does not create three playlists for three sets. One set list is
  one playlist; the sets are the set list's own structure.
- It does not verify that a pick is the recording the artist would
  choose. It picks the artist's own official upload where one exists,
  and reports the picks that do NOT name the artist in the list.

## Files

| File | What it is |
|---|---|
| `lib/youtube-playlist.js` | the tool |
| `lib/youtube-playlist.test.js` | 74 checks, no network, no account |
| `lib/youtube-config.json` | the cookie jar path, shared with the poster |
