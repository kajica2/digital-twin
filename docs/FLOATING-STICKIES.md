# Floating stickies — a window that records every interaction as a sticky note

A floating, draggable, resizable window that keeps a running list of what
happened on the page: a click, a key press, a note typed by hand. The newest
is on top; the last **80** notes survive a reload (`localStorage`).

```html
<script src="/lib/floating-stickies.js"></script>
<floating-stickies></floating-stickies>
```

Drop it on a page and call `.add(text, kind)` — or let the page's
interaction logger call it:

```js
const el = document.querySelector('floating-stickies');
el.add('clicked: Play', 'interaction');
el.add('note: this riff is the one', 'note');
```

## What it is

- **Floating** — `position: fixed`, macOS-chrome styled, drag by the bar
  (pointer drag, or the arrow keys when the bar is focused).
- **Resizable** — the bottom-right grip; `clampRect` keeps the window inside
  the viewport and above the minimums (240×200).
- **Shadow DOM** — no host CSS collisions; it inherits the page's skin tokens
  (`--bg-card`, `--line`, `--primary`, `--font-body`, …) the same way
  `lib/floating-toolset.js` does, so it re-tints with the theme.
- **Collapsible** — the yellow light folds the body to the chrome bar; the red
  one closes the window to a restore tab. The bar also takes the composer
  (type a sticky, press enter).
- **Persisted** — notes in `dt-floating-stickies-log`, the window rect in
  `dt-floating-stickies-rect`.
- **Pure helpers exported for Node** — the unit suite runs with no DOM and no
  browser.

## The API (element)

| member | what it does |
|---|---|
| `.add(text, kind?)` | append one sticky; returns the note or `null` for empty text |
| `.notes` | a copy of the current notes (newest first) |
| `.clear()` | drop every note |
| `.open()` / `.close()` | show / hide (close leaves a restore tab) |
| `.toggleCollapse()` | body folds to the chrome bar |
| `.closed` | `true` while the window is closed |

Events: `stickies:add` `{ text, kind, at }`, `stickies:clear`,
`stickies:move` `{ x, y }`, `stickies:resize` `{ w, h }`, `stickies:open`,
`stickies:close`, `stickies:collapse` `{ collapsed }`.

## The rules

- **A blank note is not a note.** `makeNote` returns `null` for empty or
  whitespace-only text — a list that fills with blanks is a list nobody reads.
- **A note is capped at 240 characters**, cut on the character and closed with
  an ellipsis; the list is capped at 80 notes, oldest dropped first.
- **Text is escaped before it is markup.** `renderNote` / `renderNotes` write
  `&lt;script&gt;` for a `<script>`, so a note that contains HTML shows the
  HTML — it does not run it.
- **The rect is clamped, never trusted.** A window saved on a bigger screen
  comes back inside the current one.

## The files

- `lib/floating-stickies.js` — the element and the pure helpers.
- `lib/floating-stickies.test.js` — **32 checks**, no DOM, no browser, no
  storage: the caps, `formatStamp`, `cleanKind`, `makeNote`, `appendNote` (no
  mutation), `clampRect`, `escapeHtml`, `renderNote` / `renderNotes` (escaping,
  order, empty state), and the element definition in the source.
  Wired into `npm run test:all` as `test:floating-stickies`.
