# Commonplace native parity — frozen architecture plan

Status: audit complete statically; implementation not started under this plan.

Scope audited: all 21 web routes, all 23 Swift app files, the shared
Swift kit, design tokens, keyboard, data/state, and test harnesses.
Runtime behavior, screenshots, accessibility, and several server
contracts are still **probe-pending** (see §7). Nothing in this plan
changes the server or the database.

The single tracker stays `WORKFLOWS.md` (29 workflows × iOS/Mac/iPad).
This file is the architecture and sequencing plan; a workflow box may
only be ticked when its unit below passes its validation gate.

## 1. Source of truth

- Web visuals: `site/_minimal.scss` (loaded last, wins). Where
  `site/style.scss`, `_note_full.scss`, or `_note_slim.scss` disagree,
  they are superseded (button 28px not 42px, note title 15 not 18,
  action buttons 26px not 50×40). One open check: confirm the compiled
  `site/style.css` is in sync with the `.scss` before U1 relies on it.
- Web behavior: `site/Note.tsx`, `site/NoteList.tsx`,
  `site/KeyboardContext.tsx`, `site/App.tsx`, `site/Database.ts`,
  plus the page named in each unit.
- Native home: `native/Sources/CommonplaceApp/` (views),
  `native/Sources/CommonplaceKit/` (models, API client, time/timer).
- Build gates that exist today: `native/build.sh mac|ios|all|test`,
  site typecheck + vitest, server `npm test`.

Already done before this plan (do not redo): DS light/dark hexes match
web exactly; DSButton/DSIconButton/DSInput/NoteTag/PileTag base
metrics; CopyNick core; the `CardRoute` button-navigation pattern in
`NoteDetailView`; typeahead rows `.focusable(false)`; sidebar
`List(selection:)`; kind/scope segmented pickers, steppers, date
pickers, PhotosPicker (iOS), `.refreshable`, confirmation dialogs,
DisclosureGroup, Toggle; time formatting/rounding kit + tests; pin
sync protocol; flip/mail/import/maintenance happy-path APIs; timer 5s
poll; thumbnail cache/downsample; auth state-machine skeleton; all 66
web API functions have Swift counterparts.

Web bugs deliberately **not** replicated: `TopLevelStandardButton`
ignoring `disabled`; note cancelled edits still displaying pending
values; OCR stuck-flag; dead `useGroupings` prop; deleted-note blank
gaps; documented-but-unhandled Ctrl+S in EDIT_IDEAS (implement it).

## 2. Frozen architecture

### 2.1 Tokens (one layer, no literals)

Add to `DesignSystem.swift`: `DS.FontSize` (xs11 sm12 md13 lg14 xl16
xxl20; noteTitle 15/600/1.3; noteText serif 15/1.5; take serif-italic
14 muted with 2px hairline + 10 inset; pile-pre 10/600/0.06em),
`DS.Space` (2/4/6/8/12/16; main pad 16; topbar h44 gap12; shell gap28;
sidebar w190; note-full 12/12/12/14; slim 8/4; result 7/8; grid 3/4;
button h28 padH10; input 6/8 r3; tags h19 pad6 gap4/2), `DS.Radius`
(tags0 pills2 inputs3 panels4 buttons5 focusring6 overlays8),
`maxContentWidth 1180` centered, tabular-digit and line-height tokens
(body 1.45, noteText 1.5, title 1.3, slim 1.45, grid 1.6), inverse
(bg=ink fg=background) and selection=accent-soft tokens.

Fix the 40 off-scale font literals, the one raw `.system` font
(`NoteDetailView`), the untokenized amber (worn stripe rgba
196,140,60 at .3/.6/.95). Unify serifs on `DS.reading` (Iowan Old
Style); remove New York `DS.serif` from titles — web page titles are
sans 600 20px. New code must not introduce raw size/spacing/radius
literals (lint in U1).

Default content margin: web **16pt**. The current 20pt was "at user
request" in code — confirm or revert once (§6.1).

### 2.2 Primitives (one of each, in DS/Components only)

- `DSButtonStyle`: size standard (h28, 13 medium, padH10, r5) /
  compact (minH32, pad4–12) / icon (26×26, glyph 15, opacity .7→1 on
  hover, r4) / label-only; plus `selected`, icon/content, `shortcut`,
  `help` ("Label (shortcut)"), `tabbable`, joined-group `position`,
  `submit`. Used for Button, Link, NavigationLink labels, Pin.
  Deletes `DSButtonLabel`, `OpenInWebButton`, `labelAction`, and the
  per-page star copies.
- `StarButton`: single component (star/filled, optional
  "Star"/"Starred" text, aria-pressed, Ctrl+S, never triggers row
  navigation; variants standard/compact/icon-only/action).
- `DSLabel`: note-form (11/600 ls.06 faint, pad 6-0-2) and top-level
  (12 uppercase ls.04) variants.
- `DSInput`: edit variant (14px r3, bg background→surface, border
  hairline→accent) and top-level variant (20px r4, bg-only focus).
  Both take an **external FocusState binding** (kills the
  double-`@FocusState` conflict in `DSInputModifier`).
- `ClickableLabel`: 11px, pad1-6, hairline border r4, hover fill,
  help with shortcut; a real Button natively but `tabbable=false` by
  default (web is a span).
- `CopyNickButton`: mono 11, clipboard→check for 2s, plain
  non-clickable variant, help "Copy nick (y)", not a Tab stop.
- `Tag`: one component (h19 pad6 12px r0; idea accent/accentSoft;
  pile purple/pileSoft with PileName prefix split ≤20 single word at
  10/600/0.06 opacity .7; person muted transparent hairline border;
  slim variant 18h/11px). Tags are real Buttons when navigable, inert
  Views otherwise — never a hand cursor on an inert tag.
- `SelectToggle`: 20×20, circle/check 14px opacity .55→1, never a
  Tab stop, click toggles, Shift-click range-selects.
- Disabled opacity 0.45 everywhere (lightbox ends 0.2–0.35 as web).

All primitives expose `shortcut`/`help`/`tabbable`. Cursors and hover
are owned by these shared styles only — the `handPointer`
NSCursor push/pop stack is removed.

### 2.3 Click, cursor, hover, focus, selection (frozen rules)

1. A viewing-mode note opens on whole-card click **except** on
   interactive descendants (link, button, input, textarea, select,
   image, label, action bar, copy-nick, image reader, lightbox).
   Suppressed after a non-collapsed text selection, while editing,
   and on the note's own page. Cmd/Ctrl-click or context menu =
   Open in New Window. The title is a real link but not a Tab stop.
2. Cursor: pointing hand on whole non-edit notes, navigable tags,
   Show-more, buttons; zoom-in on reader images; I-beam in text;
   default when disabled.
3. Hover: rows/sidebar/results/buttons paint `--hover`; tag hover
   border = currentColor. Note action bar reveals on hover or
   focus-within only (static in edit-ideas/piles; selected-note only
   at compact width).
4. Focus: 2px accent ring on keyboard focus only (`:focus-visible`
   semantics; mouse focus gets no ring). Inputs go surface+accent.
   Per-note containment: the row is focusable only when its note is
   unselected; inner controls and markdown links are focusable only
   when that note is **selected**. Enter on a focused unselected note
   selects it; Enter again opens it. Roving focus via
   `@FocusState<Id>`; inner controls `.focusable(isSelected)`. FULL
   lists auto-select **and** focus the first note on load (FULL only;
   compact views focus without selecting). Suggestion rows, chip ×,
   SelectToggle, pill-remove, and the AI button are never Tab stops.
5. Selection: everything is selectable (titles, text, take,
   citations, entity names, status, snippets, URLs, outputs);
   accent-soft highlight (system color is an acceptable native
   substitute); a selection vetoes card-open.
6. One `FormFocus` enum-chain component serves every edit form
   (replaces per-page focusTick/onTab plumbing). `MacMultilineField`
   NSTextView Tab interception stays as its Mac backend; iPad
   hardware-keyboard Tab inside multiline fields must be wired
   (currently absent).

### 2.4 Composites (one each)

- **Autocomplete core**: one engine, four explicit profiles —
  `.pill` ≥1 char/180ms (pill editors), `.legacy` ≥3/300ms (note
  author/work, SearchBar entity mode), `.timeManual` ≥2/250ms,
  `.listSearch` ≥2/300ms. Floating overlay panel (surface r3, shadow,
  maxH240 scroll, options pad5-10 13px, highlight accentSoft+2pt
  accent / pileSoft+2pt pile, years subtitle 11px), hover syncs
  highlight, blur-outside closes, stale tasks cancelled,
  excludeIds/Names, per-profile create rows (pill: Enter
  pick-or-create, Backspace deletes last chip, Esc closes then
  exits; legacy: create row is raw text, case-sensitive exact-match
  suppression). **Frozen keyboard model: arrows + Return** for both.
  Web legacy Tab-into-options ring is a documented native deviation;
  do not rebuild it. Wrappers encode save timing (Authors staged;
  Ideas/Piles immediate). AI extra-suggestions, controls slot,
  `renderName` (PileLabel), and `showYears` are first-class options.
  Consumers: TypeaheadField, PillEditor, QuickBar, Search modifier
  mode, Time subject/manual pickers.
- **Note presentations**: `NoteCardView` (full), `NoteRow` (slim),
  `NoteGridRow` (real table: checkbox20, nick64 mono11, author14%,
  title22%/500, text flex muted 13/1.6), `NoteTile` (290h, ≤4 images
  2-col, clamp 9 no-image / 2 has-image), `NoteResultRow` (citation +
  primary title|text|take, snippet 40-before/80-after first match,
  secondary line only when title misses, fallbacks ideas → "Image
  note" → "Untitled"). The `displayTitle`/`displayText` cascade is
  deleted; each presentation keeps its own web fallback.
- **NoteList**: shared by home, Filter, entity pages, Flip, File.
  View modes FULL/SLIM/GRID/RESULT/TILE. **Replace-paging**
  everywhere ("p. N of M – T notes", prev/next top and bottom, `[`/`]`
  keys, j/k cross pages). Two-try load + Loading/Retry/"No notes
  found." Multi-select bulk bar requires a non-empty selection.
  Image prefetch for visible rows.
- **EntityEditor + EntityPageHeader + EntityRow/WorkListRow +
  Citation**: staged load/draft/save/cancel-restores-saved/
  stays-on-failure; wrapping two-toolbar header (title 20, byline 24,
  secondary 16, nick); worn stripe thresholds 5/20/50 as background
  (no layout shift); citation = WorkCitationSpan + YearUrlCombo
  ("(2020)", year-as-link, "(link)", ", page"; 12px muted; BC years
  via one `formatYear`).
- **Markdown**: block-level renderer (marked-equivalent blocks,
  links tabbable only when the note is selected) for text **and**
  take **and** work summary (with nick-link rewriting) **and**
  overviews. Flow text is plain-escaped — never interpolate raw user
  text into a markdown string.
- **ViewSelector**: custom joined DSButton group (h28, shared
  borders, each segment its own Tab stop + help with Ctrl+Shift+N).
  KindPicker and scope tabs stay native segmented Pickers.
- **ToastHost + APIClient error delegate** (the axios-interceptor
  analog): one error/success surface; per-view `@State error`
  strings are deleted.

Single owners for previously unowned web components: Filter →
notes-reading (U10), PileHome → entities (U9/U10), InstantTooltip →
primitives (U2/U10), NickView → chrome-nav + search (U5/U10).

### 2.5 Navigation and routing

One `Route` enum: notes, note(id, editFirst), noteByNick, work, read,
author, authorNotes, idea, pile, pileNotes, piles, find(query,
category), filter(pileIds, ideaIds), recent(type), time(subject?),
flip, files, load/import, maintenance, starred, search, settings.
Per-section `NavigationPath` stacks; Mac detail column and iOS tabs
share the enum. This replaces section strings, tab integers, the
single-slot `entityRoute`, `pendingFind`/`pendingTimeSubject`/
`pendingRoute`, and string Notifications.

Content lists retire `List` + `NavigationLink`: `ScrollView` +
`LazyVStack` with hairline rows; the row is a plain view whose
background tap navigates (and loses to drag-selection); nested
Buttons/Links win hit-testing (generalizes `CardRoute`).
`List(selection:)` is kept **only** for the Mac sidebar. View-mode
switching changes one list's rendering (no dual-presentation
ZStacks); routes unmount (if prewarm is kept, inactive sections
unregister keyboard scopes and focus).

`v` is a real Route (authorNotes/pileNotes), never a local hide.
Nick resolution: replace-redirect, dispatch on the returned key's
first character, states resolving / retired (key, name, medium-format
date) / not-a-nick / invalid; window/navigation titles per record
(titleWithNick, "X – Notes", notePageTitle, "X does not exist").

Deep links: universal links for https URLs plus `commonplace://`.
Signed-out links queue to an exact `pendingRoute` and restore after
login; a 401 saves the exact location (not "notes"). QuickBar closes
before navigating on all platforms; its route carries `editFirst` on
Mac too. Fix the misnested sidebar: Recent Ideas/Piles and the
maintenance link become sibling List Sections, not children of the
Maintenance row.

### 2.6 State, data, and mutation timing

Server owns: entities, search ranking, flip deck + review schedule
(`since` = local midnight), nick mint/resolution, pin confirmed list
(last-write-wins by client timestamp), the single shared running
timer, stats/recents, time summaries, opened-counts, maintenance
jobs, OCR/suggestions. Client owns: auth cookie, pin pending queue,
timer mirror, view mode (one owner, incl. RESULT), theme
(auto/light/dark), nick caches, stats/sidebar TTL caches (5-min
stale-while-revalidate, to add natively), edit drafts, image caches
keyed by **filename** (not index).

`AppState` splits into `SessionStore` (+401 broadcast), `PrefsStore`,
`PinStore` (persist confirmed list **and** queue), `TimerStore`
(keep the 5s poll and `pushedTimerIdentity` logic verbatim), and
`EntityStore` (`[type: [id: entity]]` + id-list queries; the native
equivalent of NoteList-owns-notes + `refetchMe`). No wire change.

Mutation timing (must match web):

| Thing | Timing |
|---|---|
| Note title/text/take/url/year/page + authors/people/work | Staged; **one** PUT on Save (incl. `work: null` to clear; explicit-null encoding for cleared fields) |
| Note ideas/piles | Immediate per action, in their own modes; create = create-and-link instantly; Cancel keeps them |
| Work scalars | Staged; PUT sends edited fields only (never the whole stale record) |
| Work piles/ideas | Immediate, in separate modes (Cancel must not lie) |
| Author/Idea/Pile scalars | Staged |
| Time entries | Immediate form (one shared Manual/Edit form; pile/work editable; save clears + closes) |
| Pins | Optimistic + queued |
| Timer start/stop | Immediate, server-shared, via **one** validated stop path (existence check for pile and work, visible server error, no title pollution, no silent catch) |
| Deletes | Immediate after confirm "Do you want to permanently delete '‹name›'?" |
| Images add/delete | Immediate; auto-OCR merges into a clean editor only (web `_serverText` guard); confirm on delete; reset lightbox |

Loading: two tries + Retry + global toast. **Missing renders only
on a real 404** (auto-forward with replace when merged; never for
transport/decoding failures); header and list loads are decoupled so
one failing list does not blank the page. Mutations invalidate
counts/recents/totals; pins resync on foreground/focus.
`recordOpened` is best-effort and silent; cancellation is silent.
Pagination totals come from `X-Total-Count` (wire the existing Paged
APIs into views).

### 2.7 Keyboard (one mechanism)

One `KeyboardScope` router: a Kit-testable priority resolver
(autocomplete 0 > search/note-edit 1 > note-selected 2 > note-list 4 >
flip 5 > entity-edit 6 > entity-page 7 > global 10) driven by one
focusable-root `.onKeyPress` handler per window/scene (Mac + iPad
hardware keyboard). Command menus own **only** Cmd equivalents
(Cmd+K/N/0–9 are native extras; Cmd never triggers note keys).
Not an NSEvent monitor; not hidden Buttons (delete all ~76); not
Commands-only.

Scopes register/unregister with view lifecycle **and** active
visibility; first handler wins and consumes. Input shield: inside
text fields/editors only Esc, Enter, and Ctrl combos escape — plain
letters always type. Cmd+. and Ctrl+[ redispatch as true Escape
through the router on all platforms including compact (layering:
lightbox → focus-edit → reader → dropdown → mode-exit; a pill field's
first Esc closes its dropdown; QuickBar Esc in entity mode closes
the overlay per router priority; modifier back-out is
Backspace-on-empty).

Help is `?` and Ctrl+/ (Ctrl+H in old docs is stale). The help
overlay is data-driven from the same shortcut table that registers
handlers, with live context from active scopes; sections Global /
Search / Entity / Selecting-vs-Full / Flip / Note-Editing are
mutually exclusive as on web. Flip keys (1/2/3/n/p) are suppressed
while edit scopes are active. Note-list keys (j/k/o/Enter/e/Esc/x/X/
*/#/[ ]/Ctrl+T/W/@/Ctrl+P/Ctrl+R/Ctrl+S/y/m/z/Ctrl+I/J/K/arrows) work
in all view modes. Duplicate equivalents are impossible by
construction; the U4/U15 probe asserts exactly one effect per key.

## 3. Implementation units (in order; each its own small commits)

Every unit ends with: builds green (`native/build.sh all` unless noted),
its validation gate below, and small separate commits. Server code
is never touched; if a unit ever must read (not change) server code
to confirm a contract, that reading is noted in the commit message.
`[server]` / `[timer]` / `[testonly]` tags apply as usual.

### U0 — Harness-first vertical slice (before any refactor)

- `server/scripts/parity-seed.mjs` + `export-fixtures.mjs` (patterns
  from `server/test/setup.js`): deterministic entities — long/short/
  empty/image notes, starred + pending pin, running timer on a pile,
  overdue review, BC year (-384), merged/retired nicks, empty pile,
  work with editors/translators. OpenAI key empty; fixed dates.
  Outputs `parity/fixtures.json` + `parity/golden/*.json` consumed by
  vitest and XCTest decoding tests.
- `scripts/parity-check.sh`: server `npm test`; site typecheck +
  test; `native/build.sh test && native/build.sh all`.
- Test-only app seams: launch args `-UITesting`, `-UITestServerURL`,
  `-UITestTheme`, fixed locale, animations off; accessibility
  identifiers on interactive elements (note.row, star.button,
  viewmode.*, quickbar.field, timer.start/stop, …).
- Gate: seed boots on :3000; golden fixtures decode on both sides;
  builds green. No behavior change in this unit.

### U1 — Tokens

DS enums from §2.1 + literal sweep (248 font calls, 135 spacing
literals, 72 paddings, 52 radii), maxContentWidth 1180, tabular +
line-height tokens, worn/inverse/selection tokens. QuickBar surface
= DS.background, r6, shadow 0 12 32 rgba(0,0,0,.12).
Files: `DesignSystem.swift` + call sites. Web: `_minimal.scss`.
Gate: Notes-home screenshot pair (web 1440 vs Mac 1440, light+dark)
within pixel-diff threshold; `./build.sh all`.

### U2 — Primitives

§2.2 in full (covers the whole `BUTTON_STYLES.md` inventory).
Files: `DesignSystem.swift`, `Components.swift`; delete the copied
button/star implementations. Web: `TopLevelStandardButton.tsx`,
`PinButton.tsx`, `ClickableLabelButton.tsx`, `NoteCompactParts.tsx`.
Gate: primitive snapshots (ImageRenderer, light/dark); entity-header
screenshot pair; Tab-order walk (tabbable=false controls skipped).

### U3 — Autocomplete core

§2.4 autocomplete: four profiles, overlay panel, create rows, years
subtitles everywhere (`yearsLabel` incl. BC — Authors editor and
QuickBar currently lack them), Backspace-delete, Enter
pick-or-create (pill), layered Esc, tap-to-focus container, refocus
after add/remove, PileLabel chips (purple pile highlight), AI
extra-suggestions + controls, autocapitalization/autofill off.
Files: `Components.swift`, `QuickBarView.swift` (Suggestion gains a
subtitle). Web: `Autocomplete.tsx`, `PillInput.tsx`, pill lists.
Gate: pill-dropdown + QuickBar entity-mode screenshot pairs;
keyboard walk (1–2 char pill search, arrows, Enter-create,
Backspace-delete, double-Esc).

### U4 — Keyboard router, Help, FormFocus

§2.7 + §2.3(6): new `KeyboardScope.swift` (Kit resolver + app root
handler), delete hidden Buttons, Escape aliases on all platforms,
data-driven help overlay (max 600 wide, grid sections, mono-11 kbd),
FormFocus adopted by every edit form, DSInput external focus.
Gate: keyboard-probe matrix (each shortcut × {no field, text field,
text editor, QuickBar open, sheet open} → exactly one effect;
`parity/keyboard-results.json`); help-overlay screenshot per
context. **All runtime keyboard claims stay probe-pending until
this gate runs.**

### U5 — Navigation, rows, sidebar

§2.5: Route enum + per-section paths, ScrollView+LazyVStack content
(sidebar List kept), shared EntityRow/NoteRow (background tap,
nested buttons win, context-menu Open in New Window, selectable
text, hover bg; selected = hover bg + 2px inset accent left bar;
slim selected = accent-soft + bar). Sidebar misnest fix; recents/
pins (pending opacity .55 "Not synced yet", unstar outside the
link); stats (→ `/recent/:type`, grouped numbers, TTL cache);
universal links + exact pendingRoute; per-record titles.
Top-bar default (§6.3): native toolbar items Search/Home/New/Theme/
View + stats as sidebar counts; no replica 44px bar.
Files: `MacRootView`, `ContentView`, `CommonplaceApp`, `AppState`,
`Components`. Gate: home/piles/search screenshot pairs light+dark;
keyboard walk (sidebar arrows, roving focus, Cmd-click window, Back
restores the previous entity).

### U6 — Markdown, citation, status, worn

Block renderer (text + take + summary nick-rewrite + overviews);
Citation component + `formatYear` BC everywhere + YearUrlCombo link;
NoteStatus from `reviewState`/`lastOpenedAt` ("Created – edited –
reviewed Z (N×) – due/overdue (due …) – opened (N×)"), own-page and
Flip only; worn stripe as background on full/slim/result/work rows;
selectable-text coverage; `hideCitation`. Kills markdown-string
interpolation of user text. Files: `Components.swift`,
`NoteDetailView`. Gate: fixture notes (headings/lists/code/tables/
links/literal `*_[`) screenshot pair; markdown links tabbable only
when their note is selected; golden decode tests.

### U7 — Note reading: NoteCard + NoteList + images

Full card order Title → Images → Text → Take → Citation →
piles/ideas/people/links → hover action bar top-right (26px, incl.
Ctrl+P/T/L buttons; title clears 150px). Measured 10-line clamp +
Show more (`m`). Image row 80×120 **contain** (not fill). Reader:
image left / text 320–420 right, click image → lightbox, Ctrl+I
toggles, Ctrl+J/K + arrows step (opening first/last from closed),
`z`, Esc ladder. Lightbox: 88% backdrop, flanking 48px nav disabled
at ends, counter. Slim ("[N images] " inline, "no title."), real
GRID table row, TILE counts, RESULT row. Replace-paging. Visible
SelectToggle + Shift-click. Remove AuthorAllNotes grouping
(`useGroupings` is dead on web; ungrouped, paged 500). Bulk-bar
copy/confirm/clear-on-failure per web `NoteList` bulk bodies.
Files: `NotesView`, `Components`, `NoteDetailView`; then entity/
Read/File/Search list bodies adopt NoteList. Gate: screenshot pairs
per view mode × theme × Mac/iOS widths; keyboard walk (j/k/o/Enter/
Esc/x/*/[ ] in all modes; selection drag never navigates).

### U8 — Note editing: mode state machine

`NoteMode` = view / edit / editIdeas / editPiles / editLinks (plus
selected), with §2.6 save timing, per-mode autofocus (Title / pill
input / link input), layered Esc + visible Done. Compact default
(Title/Text/Authors/About/Work; full adds Take/URL/Page/Year) with a
**visible** Show-all/fewer button (Ctrl+M) persisted for the
component's life (fix the reset-on-entry and the editFirst path).
Field + Tab order follows web DOM: Title → Text → Take → Authors →
About → Work → URL → Page → Year; compact unmounts hidden fields.
Work clear sends `work: null`. Year range −5000…2100 + URL→Year
guess (single `/YYYY/`, 1900…next year, only when empty). Title is a
wrapping textarea with newline-collapse. Text autosizes unbounded
(remove the 360pt cap). Take edits in italic muted style. Suggested
title overwrites + "AI" tag until typed, with busy labels. Format
matches web exactly; OCR has busy state + toast (do not port the
stuck-flag bug). Focus-edit sheet (image + Text/Take, Ctrl+A saves).
Uploader: PhotosPicker on iOS; Mac fileImporter + drop +
"Uploading n/total"; Ctrl+U. Image delete confirms. Dirty model:
Cancel discards scalars (web's pending-display bug not ported);
chips follow §2.6; keep the native dirty-dismiss block but make
Cancel consistent with it. Files: `NoteDetailView` (+
`MacMultilineField`), `Components`. Gate: edit compact/full +
focus-edit screenshot pairs; keyboard walk (Ctrl+A/F/R/M/U/S,
Ctrl+P/T/L entries, Esc ladders, Cmd+. inside fields). Two commits:
modes + save timing; then images/focus-edit.

### U9 — Entities

EntityEditor + EntityPageHeader (§2.4). Work: linked
authors/editors/translators in header; two button rows incl. Piles
(Ctrl+P), Ideas (Ctrl+T), Upload (Ctrl+U), Import (`i`), Read (`r`);
multi-image upload → one note each with "Uploading n/m" + drop;
Import standalone with Ctrl+Enter; edit order Title / Original /
Authors / Editors / Translators / Citation / URL / Year / Summary,
20px inputs, autofocus; summary in a DisclosureGroup (native-keep)
with markdown + nick links. Author: usernames "@a, @b", Show Notes
`v`, author-only notes exclude work notes + "N more", edit Name /
Birth / Death / Usernames. Idea: person Toggle (native-keep),
overview collapsible and open, whitespace-only overview hidden.
Pile: View-notes/view-all as Routes, works empty state "No works
found.", boxed time line = **reading + writing** total (hidden while
editing). Read: linked first author + italic work + YearUrlCombo,
Add Note (Ctrl+N), "Quick Photo Note — ‹date›" titles,
`recordOpened`. Browse lists: dumb props-driven lists + separate
recent/search screens; kind icons + compact StarButton + PileName
split + "No X found." Missing: centered (480 / 15vh), "Go home",
404-only, gated (no flicker), auto-forward on merge. Delete confirm
names the record; dismiss to home (native dialog kept). Remove the
extra "Web" button (default; §6.4). Files: `EntityViews`,
`PileDetailView`, `PileListView`, `ReadView`, `Components`. Gate:
screenshot pair per entity page × themes; keyboard walk
(Ctrl+E/P/T/S/N/U/#, r/i/f/v/b per page, Ctrl+Enter import). One
commit per entity.

### U10 — Search, QuickBar, Find, Filter, PileHome, NickView, tooltip

QuickBar: Enter = fresh exact-or-`/find/<text>/<category>` (never
the first suggestion); `read` exact → /read, non-exact →
/find/work; `note` with empty text still creates; direct/view
commands match raw text strictly (case-sensitive); view commands
set the view and close without navigating; surface = background
token; suggestion years. Find becomes a Route value (query +
category, no in-page field): replace-paging page size 20, `[`/`]`,
`v` tag-notes mode, autofocus first result; category lists
(notes = unified search 200; work/idea/auth with counts; pile).
`UnifiedSearchItem` gains work/ideas/images/openCount (confirm
server payload first, §6.8; fallback: fetch the Note). Remove
colon-prefix chips and "Create note from search" (default; §6.4).
Nick: direct navigate; retired shows key/name/date. Filter page:
URL `piles=`/`ideas=`, `ignoreNew` creates nothing, backfill
placeholders, "Notes in all of", key-remount, AND at 500. PileHome:
`getAllPiles`, title "Piles", no search/create on the page (move
native search/create elsewhere or bless as native extra, §6.4).
NickView states + short URLs. InstantTooltip default (§6.5): custom
instant tooltip for icon buttons only, native `.help` elsewhere;
re-validate all tooltip verdicts after. Files: `QuickBarView`,
`SearchView` → FindView, `NotesView` (filter), `EntityViews`. Gate:
overlay/find/filter screenshot pairs; keyboard walk (`/`, Ctrl+O
toggle, `?`/Ctrl+/, modifier Esc/Backspace per router). Commits:
QuickBar; Find; Filter/PileHome/Nick/InstantTooltip.

### U11 — Chrome, auth, theme, stats, settings

Theme cycle already matches; add a visible Theme control +
wordmark/home per U5 (sun/moon/half icons, "Theme: … (d)"). AuthGate:
blank while checking (default; or keep the spinner as a documented
deviation), unreachable = "Can't reach the Commonplace server." +
Retry, cold 5xx → unreachable (not login), exact redirect-restore.
Login: `.textContentType(.password)` + autofocus, error map incl.
429 / 400-server-text / 5xx-with-code; Server URL + Username stay
(native); fix Enter-on-unchanged-URL logging out. Settings stays a
documented native-only surface (server/username/change-password/
logout-everywhere) with a single host (delete the duplicate scene/
section pair). Post-login warmup (counts/recents/maintenance/timer).
Error-boundary equivalent = toast + Retry. Files:
`CommonplaceApp`, `AppState`, `LoginView`, `SettingsView`,
`ContentView`. Gate: login + unreachable screenshot pairs (seeded
server down/up); keyboard walk (password Enter submits, `d` cycles
theme).

### U12 — Time and timer `[timer]`

One subject-resolution + label service (recents > pin > slug, then
fetch; no raw `pile:<hex>` leaks) replacing the four resolvers.
Subject picker per U3 profile (no auto-select; chip = pile pill /
italic work; 24-hex key validation; Start refuses while running).
Wrapping timer row (flex-wrap equivalent; keep List only if wrap is
proven, else `.time-card` VStack cards: surface r6 pad 14×16).
"Timing {kind} …" line. Loading shows "Loading…" (no false empty).
DatePicker bound to the **local** day (fix the UTC off-by-one).
Entry rows: kind 64×19 | minutes 64 tabular | linked pile pill /
italic work + " — title"/"Untitled"; StarButton toggles; Start-again
scrolls to the timer. One shared entry editor (title + pile/work
clear-or-create + kind + minutes + date; ordered validation;
explicit-null clears; wire `pileIsNull`). KindTotals as pills +
full-width split bar with accessibility label. Tables with
Pile|Work|Title headers and links. By-day tap jumps to that day;
today bold; "Nothing logged…". Manual form: details-equivalent,
labeled grid, MinutesField numberPad + clamp fix, "Log time" /
Save+Cancel, clears + closes on save. Delete confirm names
minutes/kind/subject. Pile cross-check line = reading+writing.
Global surfaces (sidebar timer, menu-bar extra) stay native but go
through the one validated stop path; "Discard timer" removed by
default (§6.4); time pin = select-only on every surface (incl.
PinsView navigable); compact in-app timer surface; widget honesty
(never show false-running); Live Activity ends + recreates on
restart, DS colors; preselect clears after use + kind inference.
Files: `TimeView`, `MenuTimerView`, `AppState` (stop path),
`Components`, Widgets. Gate: time page + analysis screenshot pairs;
keyboard walk (subject Tab-pick, Cmd+Shift+T); kit
TimeFormatting/TimerState tests. Commits: service + stop; page;
surfaces/widgets.

### U13 — Flip, File, Import, Maintenance, Pins, Toast

Flip adopts NoteList FULL: sticky header ("See again:" Fast|Med|
Slow with return-window hints), prev/next (p/n), "Dealing…" /
"Done." / Deal again (Enter), controls hidden with no card,
refetch on revisit, clamped stepping, toast "Could not save the
review". File adopts NoteList with inline filing; errors set
loaded + Retry. Import: one picker (default CSV; CSV/Instapaper/
URLs; time import as its own section), per-format help text,
clear-on-submit, progress done/total, Cancel + Esc, Ctrl+Enter,
note links in failures, `https://` prepend, 413 copy verbatim
(web's disabled-button bug not copied). Maintenance: `lastRun` in
the model + subtitle counts; output headers (Dry run / Run running /
failed / interrupted / finished); 1s unbounded poll + "Lost track";
Shift+D/R + Enter/Esc confirm; plain DS list. Pins: StarButton
everywhere, confirmed-list persistence, foreground resync, pending
affordance, time pins navigable + select-only, empty copy
reconciled ("No pinned items" / "Nothing starred yet."), pile
prefix split, "Untitled" fallback. ToastHost wired (interceptor +
explicit toasts; double-surfacing matches web). Files: `FlipView`,
`FileListView`, `MaintenanceView` (+ ImportView), `PinsView`,
`AppState`. Gate: flip/file/load/maintenance screenshot pairs;
keyboard walk (1/2/3/n/p, Shift+D/R, Ctrl+Enter). One commit per
surface.

### U14 — Data stores (no wire change)

EntityStore adopted by all lists/details (edits propagate; visited
sections get a reload policy); TTL stale-while-revalidate for
stats/recents; mutation invalidation; nick in-flight Task cache;
filename-keyed image cache (downsample kept); APIClient (timeouts /
waitsForConnectivity decision, upload MIME from the data, Paged
totals wired, dead pin APIs removed, cookie purge on server switch,
widget JWT refreshed on logout/change-password); generate models
from the server schema to end api.ts/server.ts/Swift drift (people,
editors, translators, summary, Idea fields, ocrText/_hybridScore,
Nick fields). Optional: split the app executable into a
`CommonplaceViews` library for snapshot tests (§6.7). Gate:
golden-fixture decode in both suites; offline launch shows persisted
stars; staleness probe (edit in window A visible in list B).

### U15 — Full harness and gating

Playwright (`site/playwright.config.ts`: Chromium 1440/834/390,
light/dark, storage-state login; `e2e/parity.spec.ts` over the
**corrected** surface list from `App.tsx` routes — `/file` singular,
no web `/starred` or `/settings`; mask timer text and relative
dates) + XCUITest targets/schemes (`CommonplaceUITests`,
`CommonplaceMacUITests`; ParityScreenshots / WorkflowTests /
KeyboardProbeTests; identical shot names web/mac/ios/
ipad-compact/ipad-regular) + pixel-diff (`parity/diff.mjs`,
calibrated thresholds) + optional snapshot-testing for primitives +
per-workflow result JSON + checker + CI (`.github/workflows/
parity.yml`, macOS runner). Order: seed → web shots → Mac shots →
keyboard probe → iOS/iPad → diff in CI → checker. First slice:
Notes home + Note detail + QuickBar. Gate: the harness itself —
every workflow has fresh artifacts.

## 4. Verification harness (summary; built in U0/U15)

One seeded server, three renderers, one naming scheme. Every
workflow in `WORKFLOWS.md` gets artifacts: web / mac / ios /
ipad-compact / ipad-regular × light / dark.

- **Layer 0**: existing gates wired into `scripts/parity-check.sh`
  (server tests, site typecheck+tests, `native/build.sh test && all`).
- **Layer 1**: deterministic seed + golden API fixtures (U0).
- **Layer 2**: Playwright web screenshots + one interaction spec
  per workflow (the executable spec native tests mirror).
- **Layer 3**: XCUITest native screenshots + workflow tests, shot
  names identical to web.
- **Layer 4**: pixel diffs (calibrated thresholds; browser vs
  CoreText rasterization differs) + primitive snapshots.
- **Layer 5**: keyboard probe via XCUITest `typeKey` — **not**
  Accessibility/AppleScript/CGEvent (needs TCC grants, flaky, no
  iOS). Emits `parity/keyboard-results.json`.
- **Layer 6**: `parity/results/<workflow>-<platform>.json`
  {workflow, platform, pass, shots, gitSha, ts} +
  `scripts/check-workflows.mjs`: a ticked box without a passing,
  fresh result file is a CI error.

## 5. Tracking

`WORKFLOWS.md` is the only checklist. A box may be ticked only when:
(a) fresh screenshot pairs (web vs platform, light+dark, required
widths) pass the pixel diff; (b) the keyboard walk passes (probe
JSON where applicable); (c) `scripts/parity-check.sh` is green;
(d) a fresh `parity/results/...json` exists. Probe-pending items
cannot be ticked until U4/U15 evidence lands. Manual-only items
(menu-bar extra, Live Activity/lock screen, cross-app deep-link
click, real-device iPad size-class switch) are ticked only with a
device + date sign-off in `parity/MANUAL.md`. Commit messages cite
their unit (e.g. "U7: NoteList replace-paging").

## 6. Decisions needed from you (defaults already frozen above)

Confirm or override once; work proceeds on the default otherwise.

1. **Content margin**: 16pt (web; plan default) vs the current 20pt
   marked "at user request" in code.
2. **Dynamic Type**: fixed point sizes (pixel parity; default) vs
   scaled text (accessibility) — decide per text class if mixed.
3. **Top bar**: native toolbar items (default) vs replicating the
   web 44px bar; and whether Stats → `/recent/:type` is acceptable
   natively (default: yes, via sidebar counts + Recent screens).
4. **Native-only surfaces** — keep / remove each: Starred page
   (keep), Settings page (keep, documented native-only), MenuBarExtra
   (keep), Widgets/Live Activity (keep), `reading_scale` setting
   (keep; scope: note text only vs all serif — evidence conflicts,
   pick one), `time_custom_titles` (server-sync or delete),
   "Discard timer" (default: **remove**), per-page "Web" button
   (default: **remove**).
5. **Tooltips**: instant inverse tooltip (web behavior) vs native
   `.help` delay. Default: instant for icon buttons, `.help`
   elsewhere.
6. **ViewSelector**: custom joined DSButton group (default) vs
   native segmented Picker (only if per-segment help + VoiceOver
   prove out in the probe).
7. **Snapshot testing**: split views into a `CommonplaceViews`
   library (enables fast snapshots) vs XCUITest-only (default:
   decide at U14; XCUITest covers views either way).
8. **Server contracts to confirm by reading** (no changes; needed
   before U8/U10/U14): PUT note/work omitted-vs-null-vs-empty
   semantics; whole-Work PUT field rejection; POST image
   `newNote.text` shape; addPile/addIdea idempotency on retry;
   unified-search payload fields; nick alias key semantics; pin
   last-write-wins; flip 100/day quota; time kind vocabulary (is
   there a third kind?); note/all + note/file page sizes;
   `types/server.ts` wire shapes.
9. **Small verifications**: compiled `site/style.css` in sync with
   `.scss` (full diff); base button cursor; bulk-op copy in web
   `NoteList`; `authorsDisplay` fallback; TopLevelHeadings metrics;
   Maintenance task inventory; OpenInWebButton URL rules.

## 7. What is still unproven (probe-pending, by design)

The audit is static. These are **not** confirmed current behavior
until the U4/U15 probes run:

- Whether plain-letter hidden-Button shortcuts fire while a text
  field/editor has focus (Mac vs iPad), and which duplicate wins.
- Whether Buttons inside `NavigationLink` List rows also trigger
  row navigation (macOS vs iOS) — structurally implied, unobserved.
- `handPointer` cursor-stack balance on unmount/nesting; whether
  hidden (opacity-0) sections' shortcuts fire.
- Which of the two `@FocusState` bindings on one field wins.
- How the misnested sidebar Sections actually render.
- `.textSelection` drag-select/copy inside List NavigationLinks.
- VoiceOver / Full Keyboard Access order; Dynamic Type behavior;
  iPad pointer behavior; touch-target adequacy (26–28pt controls).
- DatePicker day-1 rendering west of UTC; widget `.timer` format
  vs `formatElapsed`; Live Activity in dark mode; cookie/JWT
  persistence across relaunches and widgets.
- Line-height equivalence (web 1.5 serif vs `lineSpacing(5)` Iowan),
  hairline 1pt vs 0.5pt retina, per-screen effective margins where
  row insets are omitted — all need screenshot measurement.
- Simulator/XCUITest feasibility on this machine (CoreSimulator was
  unavailable in the audit sandbox) — re-check with
  `xcrun simctl list` + a hello-world UI-test target in U0.
- Pixel-diff tolerances — need one calibration pass with real PNG
  pairs.

## 8. Risks

- Runtime-unproven verdicts (12+) may shrink or grow after probes.
- Single-PUT note save + explicit-null clears depend on §6.8; until
  confirmed there is partial-save / stomping / auto-OCR-overwrite
  risk.
- A stale `style.css` would invalidate every "_minimal wins" metric
  at once — verify first (U0/U1).
- ScrollView+LazyVStack migration risks performance, scroll
  restoration, and focus differences vs List. Mitigation: sidebar
  keeps List; migrate one list first (U7 home) and measure.
- Keyboard router + FormFocus + multi-window is the
  highest-uncertainty refactor (hidden-section leakage, duplicate
  registrations) — hence the probe gate in U4 before pages adopt it.
- No simulator/XCUITest target exists today; U0/U15 assume standard
  feasibility.

## 9. What I need from you

1. The §6 decisions (or "defaults are fine").
2. A go/no-go on installing Playwright (site devDependency) in U15 —
   everything before that works without it.
3. Devices for the manual sign-offs in §5: this Mac (fine), plus
   iPhone and iPad availability for the size-class, lock-screen, and
   deep-link-click checks — simulators cover the rest if devices are
   unavailable.
4. Representative test data expectations: the U0 seed is synthetic
   and fixed; if any real-world note shapes matter (very long text,
   many images, BC years, merged records), name them and they go in
   the seed.
5. Confirmation to start at U0. Nothing in U0–U15 needs server or DB
   changes; §6.8 is read-only confirmation.

