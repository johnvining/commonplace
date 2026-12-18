// Highlight-on-select decisions, kept pure so they can be tested
// without a DOM. The reader captures an anchor from the live
// selection; this module decides whether that anchor should become a
// highlight note right now.

export interface SelectionAnchor {
  text: string
  prefix: string
  suffix: string
  // The selection touches an existing highlight mark. Creating
  // another highlight over it would nest marks and duplicate notes.
  overlapsMark?: boolean
}

export const MIN_HIGHLIGHT_CHARS = 2

export function anchorKey(anchor: SelectionAnchor): string {
  return [anchor.text, anchor.prefix, anchor.suffix].join('\u0000')
}

export type SelectionDecision =
  | 'create'
  | 'ignore' // nothing usable selected
  | 'already-highlighted' // exact text already has a highlight
  | 'in-flight' // this anchor is being saved
  | 'handled' // this anchor was just created (or undone selection cleared)
  | 'failed' // this anchor failed; wait for an explicit retry

export interface SelectionState {
  savingKey: string | null
  handledKey: string | null
  failedKey: string | null
  existingTexts: ReadonlySet<string> | readonly string[]
}

export function decideSelection(
  anchor: SelectionAnchor | null,
  state: SelectionState,
): SelectionDecision {
  if (!anchor) return 'ignore'
  const text = anchor.text.trim()
  if (text.length < MIN_HIGHLIGHT_CHARS) return 'ignore'
  if (anchor.overlapsMark) return 'already-highlighted'
  const existing =
    state.existingTexts instanceof Set
      ? state.existingTexts
      : new Set(state.existingTexts)
  if (existing.has(anchor.text) || existing.has(text)) {
    return 'already-highlighted'
  }
  const key = anchorKey(anchor)
  if (state.savingKey === key) return 'in-flight'
  if (state.handledKey === key) return 'handled'
  if (state.failedKey === key) return 'failed'
  return 'create'
}

// Clicking an existing highlight mark opens the highlight bar (the
// same bar a just-made highlight gets); navigating to the note is
// the bar's Note link, never the mark click itself. A click that
// ends a text selection is not a mark click.
export type MarkClickDecision = 'open-bar' | 'ignore'

export function decideMarkClick(
  hasHighlight: boolean,
  selectionCollapsed: boolean,
): MarkClickDecision {
  return hasHighlight && selectionCollapsed ? 'open-bar' : 'ignore'
}

// The bar's remove button: Undo only for a just-made highlight
// (mark and note both go, Cmd/Ctrl+Z too); Delete for an existing
// one (mark only, note kept).
export function highlightBarAction(isNew: boolean): 'Undo' | 'Delete' {
  return isNew ? 'Undo' : 'Delete'
}

export function canUndoHighlightWithKeyboard(isNew: boolean): boolean {
  return isNew
}
