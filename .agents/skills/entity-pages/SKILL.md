---
name: entity-pages
description: Build and review Commonplace pages in the iOS/macOS apps so they match the website (tokens, components, focus, speed) and each other.
---

# Entity Pages

Use this skill whenever creating or changing a page or shared control
in `native/Sources/CommonplaceApp/`.

The website (`site/`, especially `site/_minimal.scss`, `site/Note.tsx`,
`site/Author.tsx`, `site/Work.tsx`, `site/Idea.tsx`, `site/Pile.tsx`,
`site/Time.tsx`) is the reference. Match it as closely as macOS/iOS
conventions allow — serif content, small sans controls — using the
shared components, never a per-page reinvention.

## Tokens (DS in DesignSystem.swift)

- Colours are the web's exact tokens, both themes (`_minimal.scss`
  `:root` and its dark mixin). Do not eyeball a new colour; take the
  hex. Dark values were corrected once already — keep them exact.
- Type: UI sans (`DS.ui`), note text in the reading face
  (`DS.reading`, Iowan), note titles 15pt sans semibold
  (`DS.noteTitle`), body line height ~1.5. Apple's system serif is
  not a substitute for the reading face.
- Insets: `EdgeInsets.standardRow` (16 sides) everywhere.

## Shared components (use these, do not rebuild per page)

- Header: `EntityPageHeader` — title, byline, nick left; action
  buttons (`DSButton`, `OpenInWebButton`) on ONE right-aligned row.
- A work in any list: `WorkListRow`; author joins: `joinAuthorNames`.
- A note in any list: `NoteRow` / `NoteFlowRow`; text: `NoteText`.
- Choice groups: native segmented `Picker` (`UnifiedViewSelector`,
  `KindPicker`, scope/import pickers) — never hand-drawn segments.
- Minutes: `MinutesField` (text field + Stepper). Dates: `DatePicker`.
- Dropdowns/typeaheads: `TypeaheadField` — one bordered panel, flat
  13px rows, highlighted row is accent tint + 2pt left tick, no focus
  rings, no per-row boxes. Clickables get `.handPointer()` inside the
  shared control, never per page.

## Rules

1. No section heading over the main works or notes list; headings only
   for meaningful groups (Edited, Translated, Notes about). Lists hide
   section separators (`.listSectionSeparator(.hidden)`) — separation
   is spacing, not lines.
2. Header buttons stay right-aligned on one row at any window width.
3. Navigation stays in the main window: selections route the split
   view's detail (quick bar = overlay, never a sheet). Visited sidebar
   sections stay mounted; the main ones prewarm in the background —
   do not reintroduce rebuild-on-switch.
4. Forms: every field in one explicit FocusState chain (Tab hands
   focus field to field; SwiftUI's own ring wanders into the
   sidebar). Entering note edit mode focuses Title.
5. Shortcuts bind to visible buttons where possible; hidden
   background buttons do not reliably receive keys on routed pages.
6. Fix patterns in the shared component, once — never patch one page
   at a time.

## Verify before calling it done

1. Build: `native/build.sh mac` and `native/build.sh ios` both succeed.
2. Open the same item in the running Mac app and on the website and
   compare: header alignment, headings, row composition, colours,
   separators — in BOTH themes.
3. Check a narrow window width as well as wide.
4. Keyboard walk the page (shortcuts from #406) after any focus or
   form change.
5. Server changes go in their own `[server]` commit; `[timer]` for
   timer work; say what was checked.
