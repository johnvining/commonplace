# Writing

Promoted to production Dec 23, 2026, at `/writing`.
In app navigation (Ctrl+Shift+O) as `writing`.

Platform ruling (#592): the standalone Writing app is Mac-only
(`WritingMac`). There is no standalone Writing iOS target, and
parity work should not be filed for one. On iOS, Writing pieces
live inside the Commonplace app; web, Mac, and iOS all use the
same server data.

A piece has one editable draft, frozen versions, and multiple scrap
pages, all markdown. Layout rule: drafting always in the left
pane, material (versions, scrap pages, opened records) always
in the right pane. The right pane collapses (Hide material /
the Material rail). Draft and scrap piles are editable;
versions are read-only until restored to the draft (restoring
snapshots the current draft first).

- **New draft** freezes the current draft as a version and starts
  the new editable draft from that same text. Only one editable
  draft exists at a time.
- **To scrap** moves the selection (or current line) from the
  active pane to the first scrap pile.
- Left sidebar: pieces, the heading outline of the active
  pane's file, open TODO / TK markers in the active draft, the
  piece's files, then the linked-pile browsing panel. Click a
  heading or marker to jump to it.
- **Linked pile** browses works and notes associated with the
  piece through its Commonplace pile (`Piece: <title>` by
  default, editable). Expand a work for its notes; click a note
  to open it in the active pane, `+` inserts a
  `- \`n053993\` Title` reference into the active draft.
- No Preview/Edit toggle: always a hybrid view. Markdown
  renders in place (headings, emphasis, link text, bullet dots
  with indent guides, images) and syntax markers stay hidden
  until the cursor moves into that token or line.
- Commonplace nicks inline (`n053993`, `:n053993`, backticked
  too) render as pills — light grey, rounded, mono blue-grey,
  backticks hidden until the cursor clicks in. A plain click
  fetches the record and pushes it as a new stack item on the
  right (material) pane, wherever it was clicked; no file is
  modified. Back in the pane head pops the stack, down to the
  pane's file. Cmd/Ctrl+click opens the real nick page in a
  background tab. Cursor on a nick also offers the pane-head
  "Open n053993" button.
- **Cmd+S** (Ctrl+S too) saves explicitly. This is a deliberate
  exception to the design-system rule that Cmd stays with the
  system/browser — in a writing surface Cmd+S saves the piece,
  never the browser's save-page dialog. Autosave also runs on
  every change.
- The URL carries the active piece, both panes' files, and
  the active pane (`?piece=…&left=…&right=…&pane=0`), so
  refreshing or reopening a copied link stays on the same work.
- Material hidden: the draft centers at a reading width.
- **Hide headers** (top-bar heading icon, persisted): heading
  lines in both panes collapse to a small inline icon marker
  showing the level, tooltip is the heading text. Click a
  marker — or arrow/outline-jump into the line — to reveal and
  edit that heading; it hides again when the cursor leaves.
  Display only, markdown unchanged.
- **Images**: paste, drop, or the pane-head image button uploads
  to the server (`POST /api/writing/image`, stored beside note
  images under `writing/`) and inserts `![alt](/api/writing/image/…)`
  at the cursor; renders in place, click into it to edit the markdown.
- **Export .md** downloads every file of the piece in one
  markdown file with file separators.

Storage is the Commonplace server (`writingpieces` collection:
pieces, status, draft/version/scrap markdown), autosaved;
`localStorage` is an offline cache and migration source.

- **Footnotes** are first-class standard markdown: `[^label]`
  references render as superscript numbers (numbered by first
  reference, then unreferenced definitions — the same numbering
  the shared markdown renderer uses), definitions render smaller
  with a number marker, indented continuation lines included.
  Insert with the pane-head footnote button or Ctrl+Shift+F:
  the reference lands at the cursor and the cursor lands in the
  new definition at the end, ready to type. Labels are stable;
  inserting never renumbers existing labels. Click a reference
  to jump to its definition (a missing definition is created),
  click a definition's number to jump back to the first
  reference, hover a reference to preview its text. The sidebar
  lists footnotes in number order, flagging missing,
  unreferenced, and duplicate definitions; the pane footer
  counts references and missing definitions.
- **Change-triggered backup**: `scripts/backup-writing.sh`
  hashes the `writingpieces` collection every 10 minutes from
  cron on johnnyserv and snapshots only when the hash changed
  (validated archive plus JSON-lines copy, checksums, manifest
  with piece count and hash), into `~/backups/writing/` with
  14-day retention, alongside the daily whole-Commonplace
  backup (30 days). Restore instructions are in the script
  header.

Run locally: `cd site && npm ci --ignore-scripts && npm run dev`,
then open `/writing` on the dev server (signed in to the API, or
stubbed). Build: `npm run build`.

- Commonplace timer sits centered in the top bar. Buttons are
  consolidated icons. Word count and saved info are in the pane
  footer. Cmd+B/I/K wrap bold/italic/link; Enter continues a
  list or quote (empty item exits); Tab/Shift-Tab indent/outdent.

- **Disliked phrases** are subtly highlighted in both panes
  (faint wash, dotted underline; not in code, link URLs, or
  nick pills). The list is configured in the sidebar —
  add/remove there, counts shown for the active file — and
  persisted on the server (`writingconfigs`, `GET/PUT
  /api/writing/config`), seeded with quite, quiet, quietly,
  seems, on the one hand, hone, pivot, proactive, icon,
  iconic, issues, awesome, aura, arguably, reach out,
  went viral, take it to the next level, and the fact that. Matching is case-insensitive on word
  boundaries.
- **Repeated unusual words** (distinctive words used more
  than once in a document, e.g. "legions" twice) get a dotted
  underline at every occurrence, hover shows the count.
  Common/short words and all-capitalized names never count.
  Phrase and repeated-word matching is case-insensitive.
