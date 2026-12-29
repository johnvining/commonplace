import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { EditorView } from '@codemirror/view'
import LiveEditor from '../writingLiveEditor'

afterEach(cleanup)

// jsdom has no layout; CodeMirror asks ranges for client rects.
const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

const TEXT = [
  'Before.',
  '',
  '- - -',
  '',
  '* * *',
  '',
  '_ _ _',
  '',
  '---',
  '',
  '  - - - -',
  '',
  '- -',
  '- - x',
  '- plain',
  '- [ ] task',
  '',
  '# Head',
  '',
  '> quote',
  '',
  '| a | b |',
  '| - | - |',
].join('\n')

function mount(text = TEXT) {
  const onChange = vi.fn()
  let view: EditorView | null = null
  const utils = render(
    <LiveEditor
      value={text}
      readOnly={false}
      ariaLabel="Draft"
      onChange={onChange}
      onCursor={() => {}}
      onNickClick={() => {}}
      onFootnoteClick={() => {}}
      registerView={(v) => {
        view = v
      }}
    />
  )
  return { ...utils, onChange, view: () => view! }
}

describe('writing spaced horizontal rules', () => {
  it('renders spaced thematic breaks as rules, not bullets', () => {
    const { container } = mount()
    // - - -, * * *, _ _ _, ---, and an indented - - - -.
    expect(container.querySelectorAll('.md-hr-widget').length).toBe(5)
    expect(container.querySelectorAll('.cm-line.md-hr').length).toBe(5)
    // Non-rules stay list items: - -, - - x, - plain (checkbox has
    // its own widget, no bullet dot).
    expect(container.querySelectorAll('.md-bullet').length).toBe(3)
    expect(container.querySelectorAll('.md-checkbox-widget').length).toBe(1)
    expect(container.querySelector('.md-h1')).not.toBeNull()
    expect(container.querySelector('.md-quote')).not.toBeNull()
    expect(container.querySelectorAll('.md-table').length).toBe(2)
  })

  it('reveals the raw spaced rule when the cursor enters the line', () => {
    const { container, view } = mount()
    view().focus()
    view().dispatch({ selection: { anchor: TEXT.indexOf('- - -') + 2 } })
    expect(container.textContent).toContain('- - -')
    // The other rules stay collapsed.
    expect(container.querySelectorAll('.md-hr-widget').length).toBe(4)
    view().dispatch({ selection: { anchor: TEXT.indexOf('Before') } })
    expect(container.querySelectorAll('.md-hr-widget').length).toBe(5)
  })

  it('Enter at the end of a spaced rule does not continue a list', () => {
    const { view } = mount()
    view().focus()
    const at = TEXT.indexOf('- - -') + '- - -'.length
    view().dispatch({ selection: { anchor: at } })
    fireEvent.keyDown(view().contentDOM, { key: 'Enter' })
    // A plain newline at the cursor: no new bullet is inserted.
    const expected = TEXT.slice(0, at) + '\n' + TEXT.slice(at)
    expect(view().state.doc.toString()).toBe(expected)
    expect(view().state.doc.toString()).not.toContain('- - -\n- ')
  })

  it('Enter still continues ordinary list items', () => {
    const { view } = mount('- plain')
    view().focus()
    view().dispatch({ selection: { anchor: '- plain'.length } })
    fireEvent.keyDown(view().contentDOM, { key: 'Enter' })
    expect(view().state.doc.toString()).toBe('- plain\n- ')
  })

  it('mixed markers and short spaced lines are not rules', () => {
    const { container } = mount('- * -\n\n- -\n')
    expect(container.querySelectorAll('.md-hr-widget').length).toBe(0)
    expect(container.querySelectorAll('.md-bullet').length).toBe(2)
  })
})
