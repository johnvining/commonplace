import { describe, it, expect } from 'vitest'
import {
  anchorKey,
  canUndoHighlightWithKeyboard,
  decideMarkClick,
  decideSelection,
  highlightBarAction,
} from '../articleSelection'
import type { SelectionAnchor, SelectionState } from '../articleSelection'

const anchor = (over: Partial<SelectionAnchor> = {}): SelectionAnchor => ({
  text: 'a highlighted passage',
  prefix: 'before ',
  suffix: ' after',
  ...over,
})

const state = (over: Partial<SelectionState> = {}): SelectionState => ({
  savingKey: null,
  handledKey: null,
  failedKey: null,
  existingTexts: [],
  ...over,
})

describe('decideSelection', () => {
  it('creates for a settled usable selection', () => {
    expect(decideSelection(anchor(), state())).toBe('create')
  })

  it('ignores no selection and too-short selections', () => {
    expect(decideSelection(null, state())).toBe('ignore')
    expect(decideSelection(anchor({ text: 'x' }), state())).toBe('ignore')
    expect(decideSelection(anchor({ text: '  ' }), state())).toBe('ignore')
    expect(decideSelection(anchor({ text: 'ab' }), state())).toBe('create')
  })

  it('does not re-highlight exact existing text or marked text', () => {
    expect(
      decideSelection(
        anchor(),
        state({ existingTexts: ['a highlighted passage'] }),
      ),
    ).toBe('already-highlighted')
    expect(decideSelection(anchor({ overlapsMark: true }), state())).toBe(
      'already-highlighted',
    )
  })

  it('does not re-fire while saving or after handling the same anchor', () => {
    const key = anchorKey(anchor())
    expect(decideSelection(anchor(), state({ savingKey: key }))).toBe('in-flight')
    expect(decideSelection(anchor(), state({ handledKey: key }))).toBe('handled')
  })

  it('does not auto-retry a failed anchor, but a new selection creates', () => {
    const key = anchorKey(anchor())
    expect(decideSelection(anchor(), state({ failedKey: key }))).toBe('failed')
    expect(
      decideSelection(anchor({ text: 'another passage' }), state({ failedKey: key })),
    ).toBe('create')
  })

  it('same text at a different place is a different anchor', () => {
    const key = anchorKey(anchor())
    // Once the highlight exists, its exact text is blocked anywhere.
    expect(
      decideSelection(
        anchor({ prefix: 'elsewhere ', suffix: ' later' }),
        state({ handledKey: key, existingTexts: ['a highlighted passage'] }),
      ),
    ).toBe('already-highlighted')
    expect(
      decideSelection(
        anchor({ text: 'other words', prefix: 'elsewhere ' }),
        state({ handledKey: key }),
      ),
    ).toBe('create')
  })
})

describe('decideMarkClick', () => {
  it('clicking an existing highlight opens the bar, not the note', () => {
    expect(decideMarkClick(true, true)).toBe('open-bar')
  })
  it('a click ending a text selection is not a mark click', () => {
    expect(decideMarkClick(true, false)).toBe('ignore')
  })
  it('clicking plain text does nothing', () => {
    expect(decideMarkClick(false, true)).toBe('ignore')
  })
})

describe('highlightBarAction', () => {
  it('Undo only for a just-made highlight, Delete for an existing one', () => {
    expect(highlightBarAction(true)).toBe('Undo')
    expect(highlightBarAction(false)).toBe('Delete')
    expect(canUndoHighlightWithKeyboard(true)).toBe(true)
    expect(canUndoHighlightWithKeyboard(false)).toBe(false)
  })
})
