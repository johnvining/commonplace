import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { EditorView } from '@codemirror/view'
import LiveEditor from '../writingLiveEditor'

afterEach(cleanup)

// jsdom has no layout; CodeMirror's mousedown handling asks
// ranges for client rects.
const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

const TEXT = '# Title\n\nBody text.\n\n## Section one\n\nMore.\n'

function mount(hideHeaders: boolean) {
  const onChange = vi.fn()
  let view: EditorView | null = null
  const utils = render(
    <LiveEditor
      value={TEXT}
      readOnly={false}
      hideHeaders={hideHeaders}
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

describe('writing hide headers', () => {
  it('headings show normally when the toggle is off', () => {
    const { container } = mount(false)
    expect(container.querySelector('.md-heading-marker')).toBeNull()
    expect(container.textContent).toContain('Section one')
  })

  it('headings collapse to icon markers, markdown unchanged', () => {
    const { container, onChange, view } = mount(true)
    const markers = container.querySelectorAll('.md-heading-marker')
    expect(markers.length).toBe(2)
    expect(markers[0].getAttribute('title')).toBe('Title')
    expect(markers[1].getAttribute('title')).toBe('Section one')
    expect(markers[1].textContent).toBe('2')
    expect(container.textContent).not.toContain('Section one')
    expect(container.textContent).toContain('Body text.')
    // Display only: document and onChange untouched.
    expect(view().state.doc.toString()).toBe(TEXT)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('clicking a marker reveals the heading for editing', () => {
    const { container, view } = mount(true)
    const marker = container.querySelectorAll('.md-heading-marker')[1]
    fireEvent.mouseDown(marker, { clientX: 10, clientY: 10 })
    // jsdom has no layout; a real click leaves an empty selection.
    view().dispatch({ selection: { anchor: TEXT.indexOf('Body') } })
    fireEvent.mouseUp(marker, { clientX: 10, clientY: 10 })
    // Cursor landed in the heading line, which now reveals raw.
    expect(view().state.selection.main.head).toBe(TEXT.indexOf('Section one'))
    expect(container.textContent).toContain('## Section one')
    expect(container.querySelectorAll('.md-heading-marker').length).toBe(1)
    expect(view().state.doc.toString()).toBe(TEXT)
  })

  it('dragging from a marker does not reveal', () => {
    const { container, view } = mount(true)
    const marker = container.querySelectorAll('.md-heading-marker')[1]
    fireEvent.mouseDown(marker, { clientX: 10, clientY: 10 })
    view().dispatch({ selection: { anchor: TEXT.indexOf('Body') } })
    fireEvent.mouseUp(marker, { clientX: 200, clientY: 10 })
    expect(view().state.selection.main.head).toBe(TEXT.indexOf('Body'))
    expect(container.querySelectorAll('.md-heading-marker').length).toBe(2)
  })

  it('cursor in a heading line reveals it; leaving hides it again', () => {
    const { container, view } = mount(true)
    view().focus()
    view().dispatch({ selection: { anchor: TEXT.indexOf('Section') } })
    expect(container.textContent).toContain('## Section one')
    view().dispatch({ selection: { anchor: TEXT.indexOf('More') } })
    expect(container.textContent).not.toContain('Section one')
    expect(container.querySelectorAll('.md-heading-marker').length).toBe(2)
  })
})
