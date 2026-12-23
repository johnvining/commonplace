# Writing prototype

Branch-only prototype at `/writing`. Web only.

A piece has one main draft, frozen versions, and scrap piles, all
markdown. Two panes are visible; each pane's selector can show any
file of the piece — draft, version, or scrap pile — the same file
in both panes or different files. Draft and scrap piles are
editable; versions are read-only until restored to the draft
(restoring snapshots the current draft first).

- **New version** freezes the current draft as a version and keeps
  editing the same text as the next draft version.
- **To scrap** moves the selection (or current line) from the
  active pane to the first scrap pile.
- Left sidebar: pieces, then the heading outline of the active
  pane's file. Click a heading to jump to it.
- Right sidebar: open TODO / TK markers in the main draft, then
  the piece's files. Click a marker to jump to it.
- Each pane has a markdown Preview toggle.
- **Export .md** downloads every file of the piece in one
  markdown file with file separators.

Prototype storage is `localStorage` in the browser, so it touches
no server data. Server persistence is the open design question if
this graduates.

Run locally: `cd site && npm ci --ignore-scripts && npm run dev`,
then open `/writing` on the dev server (signed in to the API, or
stubbed). Build: `npm run build`.
