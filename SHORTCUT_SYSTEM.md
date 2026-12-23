# Shortcut system — Commonplace + Todo, web / Mac / iOS

Set up 2026-12-12. One system, four surfaces: Commonplace web,
Commonplace Mac, Commonplace iOS (hardware keyboard), Todo web.
Todo Mac/iOS later inherit the Todo column unchanged.

Canonical data: `shortcuts.json` in the repo root; validator `scripts/check-shortcuts.py`. This document is
the rules; the JSON is the registry. When they disagree, fix one in
the same change — never leave both standing.

Home: `shortcuts.json` + this file live in the
Commonplace repo root (next to `KEYBOARD_SHORTCUTS.md`, which becomes
generated). Todo gets a synced copy through its existing
`sync-design.sh`, byte-checked like `tokens.css`. Native
(`KeyboardScope.swift` table) and web (`KeyboardContext.tsx` +
`HelpOverlay.tsx`) are checked against the JSON in tests; help
overlays render from the registry, never from hand-kept lists.

## 1. Principles

1. Same chord, same concept, every app. A chord may do the app's
   version of a concept (`c` = create note / create task). It may
   never do an unrelated thing in another app.
2. Plain keys are for navigation and selection. Ctrl keys are for
   acting on the selected thing. On web, app shortcuts are Ctrl
   chords and Cmd is never bound or intercepted for an app action
   (Cmd+L address bar, Cmd+K, Cmd+Enter, Cmd+A select-all, Cmd+O,
   Cmd+digit stay with the system/browser; Cmd+click on a plain
   anchor stays the browser's background-tab behavior). Native
   apps may use Cmd where the platform expects it (Cmd+N, Cmd+K
   search, Cmd+0–9 sections on Mac).
3. One scope system everywhere (section 3). Most-specific scope
   wins; exactly one handler consumes a key.
4. The input shield is part of the system, not per-field luck
   (section 4). #450–#454 are what happens without it.
5. Help is generated from the registry. A binding not in the
   registry does not exist; a registry binding with no handler is
   a bug the checker flags.

## 2. Chord grammar

- A chord is modifiers + one key. Key is the unmodified base
  character, lowercased (`3`+Shift is `#`, `8`+Shift is `*`,
  `/`+Shift is `?`). Special keys by name: escape, return, delete,
  tab, space, arrows, brackets.
- Display form: `Ctrl+O`, `c`, `#`, `Shift+D`. Mac menus may show
  the Cmd equivalent; the registry stores the canonical chord.
- Browser-reserved chords are never load-bearing on web
  (Ctrl+T, Ctrl+N, Ctrl+Shift+N): bind them as extras, always
  with a plain-key or quick-bar path to the same action. Todo
  already does this (`l` beside Ctrl+T). Cmd chords are never
  bound on web at all (principle 2).
- Escape aliases everywhere: `Ctrl+.` and `Ctrl+[` are Escape,
  for keyboards without one.

## 3. Scopes and priority

Lower wins. Same names in every app; an app uses the subset it has.

| Priority | Scope | Meaning |
|---|---|---|
| 0 | autocomplete | Open dropdown / pill picker |
| 1 | search_bar, edit modes | Quick bar; editing one item |
| 2 | selected | One item selected in a list |
| 4 | list | List navigation and bulk actions |
| 5 | review | Flip / daily grid / gantt-like modes |
| 5 | edition | Daily newspaper front page (story grid) |
| 6 | entity_edit | Editing a container (work, project) |
| 7 | entity_page | Container page |
| 10 | global | Always on |

Rules: scopes register only while visible and active; hidden
sections unregister. A scope binds a chord only if it acts on it;
unbound chords fall through to lower priority. Escape is layered:
autocomplete, then overlay, then edit mode, then selection.

## 4. Input shield (the #450 rule)

While any text field or editor has focus:

- Plain keys type. No plain-key shortcut fires. Ever.
- Only Escape (and its aliases), Return where the field defines
  it, Tab/Shift+Tab for the form chain, and Ctrl chords escape
  to the router.
- Cmd chords never pass to app handlers on web; they stay
   native (text editing Cmd+A/C/V/X/Z included).

Every text input must report editing state to the router. Three
approved ways, in order of preference:

1. SwiftUI field bound to a `@FocusState`, registered with
   `.keyboardTextInput(focused)`.
2. AppKit/UIKit editor (NSTextView, NSTextField): report from
   become/resign first responder into plain `@State`. Never store
   AppKit-editor focus in `@FocusState` — a case with no bound
   SwiftUI view reads back `nil` and the shield drops (#450).
3. Always-editing surfaces (quick bar): register `true` while open.

Web equivalent: the document handler checks the event target
(input, textarea, contenteditable) before dispatch; fields see
keys first. Todo's capture listener is the model.

Conformance test per surface: focus every field, type `c h / ?`,
assert nothing but text happens. New field, new row in the test.

## 5. Shared registry (core)

Concept IDs are stable. `apps` says where the concept exists;
chord is identical wherever it exists.

Global: Ctrl+O app quick bar toggle; Ctrl+Shift+O quick app
navigation (the nine surfaces, private family app excluded;
an app with no quick bar of its own falls back to app
navigation on Ctrl+O); `/` quick bar; `?` and Ctrl+/
help; `h` home; `c` create item; `d` theme cycle (see conflicts);
Ctrl+Shift+1/2 full/slim rows (Commonplace adds 3/4 grid/tile);
Escape aliases.

List/selection: `j`/`k` move; Enter open/select; `e` and Ctrl+E
edit; `o` open in own page/view; `x` toggle select; `*` select
all/none; `#` delete (confirm); `y` copy (nick / text);
`[`/`]` previous/next page-or-period; Escape deselect/close.

Acting on the selection (Ctrl): Ctrl+P assign container
(piles / project); Ctrl+T assign tags (ideas / zones);
Ctrl+L link; Ctrl+S star-or-suggest (Commonplace);
Ctrl+A save in edit mode; Ctrl+N new item in context;
Ctrl+Enter submit multi-line/import forms.

Quick bar, both apps: type a modifier word, it becomes a chip;
Backspace on empty restores the word; Enter runs; Escape backs
out one layer. Modifier vocabularies are app-specific
(auth/idea/work/pile/note/read vs task/proj/zone/week/list/add)
but the mechanics are one spec.

Pill editors, both apps: type to filter, Enter adds highlighted,
Backspace on empty removes last chip, Escape closes dropdown
first, then the editor.

## 6. Conflicts — ruled 2026-12-12

John approved the proposals 2026-12-12, with Ctrl+O quick bar on
every surface (verified present: Commonplace web, Mac, iOS, Todo).

1. Ctrl+K = quick search on web (2026-12-23: Cmd+K unbound on
   web, Cmd stays system/browser; native menus may keep Cmd+K).
   Todo clean-up moves off the chord (quick-bar command; key
   TBD in Todo).
2. `d` theme stays on Commonplace web (updated 2026-12-13:
   Todo dropped its theme chord — button only — and `d` is the
   deadline overlay there). Native follows the OS; documented
   platform exception.
3. Plain key edits the assignment, Ctrl+key jumps to it:
   `p` edit piles/project, Ctrl+P jump; `l` edit zones, Ctrl+L
   jump. Commonplace Ctrl+P changes from edit-piles to jump;
   its add-links chord (Ctrl+L today) is TBD at implementation.
4. App-scoped keepers: `r` read (Commonplace work page) vs
   refresh (Todo); `n` create-alt (Todo) vs flip-next
   (Commonplace, flip scope only); `m` show-more vs mark-missed.
5. Ctrl+A save in edit mode; inside a field it stays select-all
   (shield).

## 7. Platform adaptations

- Mac: Cmd equivalents in menus (Cmd+N new, Cmd+K search,
  Cmd+0–9 sections, Cmd+Shift+T stop timer, Cmd+R reload).
  Plain/Ctrl chords
  identical to web. Root key handler per window; detached
  windows get their own router and scopes.
- iOS: same registry, hardware keyboard only; no chord may be
  the only path to an action. Escape aliases required.
- Web: app shortcuts are Ctrl chords; Cmd is never bound for
  an app action. Browser-reserved chords are extras only
  (section 2). Ctrl chords must not break text editing
  (Ctrl+A/C/V/X/Z stay platform inside fields, per shield,
  Ctrl+A dialog-accept excepted).

## 8. Change process

1. New or changed binding: edit `shortcuts.json` first, run
   `check.py` (duplicate chord in a scope, unregistered chord,
   concept reused with a different chord).
2. Implement in each app that has the concept; regenerate help.
3. Sync the JSON to Todo (`sync-design.sh`); byte-check in CI or
   the sync script's `--check`.
4. Add the field-focus test row if a new input appeared.
5. A binding that exists on one surface only is marked
   app-scoped in the registry with the reason. Silence is drift.
