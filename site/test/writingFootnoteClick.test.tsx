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

const TEXT = 'A claim.[^1] More text.\n\n[^1]: The note.\n'

function mount() {
  const onFootnoteClick = vi.fn()
  let view: EditorView | null = null
  const { container } = render(
    <LiveEditor
      value={TEXT}
      readOnly={false}
      ariaLabel="Draft"
      onChange={() => {}}
      onCursor={() => {}}
      onNickClick={() => {}}
      onFootnoteClick={onFootnoteClick}
      registerView={(v) => {
        view = v
      }}
    />
  )
  return { container, onFootnoteClick, view: () => view! }
}

describe('writing footnote clicks', () => {
  it('clicking the revealed definition marker goes back to the reference', () => {
    const { container, onFootnoteClick, view } = mount()
    // Cursor in the definition text keeps the number widget;
    // only cursor on the marker characters reveals [^1]: raw.
    view().focus()
    view().dispatch({ selection: { anchor: TEXT.indexOf('The note') } })
    expect(container.querySelector('.md-footnote-raw')).toBeNull()
    expect(container.querySelector('.md-footnote-def-marker')).not.toBeNull()
    view().dispatch({ selection: { anchor: TEXT.lastIndexOf('[^1]') } })
    const marker = container.querySelector('.md-footnote-raw')
    expect(marker?.textContent).toContain('[^1]:')
    fireEvent.mouseDown(marker!, { clientX: 10, clientY: 10 })
    // jsdom has no layout, so CodeMirror's mousedown selection
    // is meaningless; a real click leaves an empty selection.
    view().dispatch({ selection: { anchor: TEXT.lastIndexOf('[^1]') } })
    // Activation is on mouseup, not click: mousedown on a widget
    // reveals its raw form and removes the widget from the DOM,
    // and Chrome then fires no click event at all.
    fireEvent.mouseUp(container.querySelector('.md-footnote-raw')!, { clientX: 10, clientY: 10 })
    expect(onFootnoteClick).toHaveBeenCalledWith('1', 'definition')
  })

  it('clicking the definition number widget goes back to the reference', () => {
    const { container, onFootnoteClick, view } = mount()
    const marker = container.querySelector('.md-footnote-def-marker')
    expect(marker?.textContent).toBe('1')
    fireEvent.mouseDown(marker!, { clientX: 10, clientY: 10 })
    // Mousedown reveals the raw form, so the click target is
    // the line, not the widget.
    const line = marker!.closest('.cm-line') || container
    view().dispatch({ selection: { anchor: TEXT.indexOf('The note') } })
    fireEvent.mouseUp(line, { clientX: 10, clientY: 10 })
    expect(onFootnoteClick).toHaveBeenCalledWith('1', 'definition')
  })

  it('clicking the reference superscript jumps to the definition', () => {
    const { container, onFootnoteClick, view } = mount()
    const ref = container.querySelector('.md-footnote-ref')
    expect(ref?.textContent).toBe('1')
    fireEvent.mouseDown(ref!, { clientX: 10, clientY: 10 })
    view().dispatch({ selection: { anchor: TEXT.indexOf('[^1]') } })
    fireEvent.mouseUp(container.querySelector('.md-footnote-raw')!, {
      clientX: 10,
      clientY: 10,
    })
    expect(onFootnoteClick).toHaveBeenCalledWith('1', 'ref')
  })

  it('dragging from a footnote does not jump', () => {
    const { container, onFootnoteClick, view } = mount()
    const ref = container.querySelector('.md-footnote-ref')
    fireEvent.mouseDown(ref!, { clientX: 10, clientY: 10 })
    view().dispatch({ selection: { anchor: TEXT.indexOf('[^1]') } })
    fireEvent.mouseUp(container, { clientX: 200, clientY: 10 })
    expect(onFootnoteClick).not.toHaveBeenCalled()
  })
})
