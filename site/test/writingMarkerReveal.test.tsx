import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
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

function mount(text: string) {
  let view: EditorView | null = null
  const utils = render(
    <LiveEditor
      value={text}
      readOnly={false}
      ariaLabel="Draft"
      onChange={vi.fn()}
      onCursor={() => {}}
      onNickClick={() => {}}
      onFootnoteClick={() => {}}
      registerView={(v) => {
        view = v
      }}
    />
  )
  view!.focus()
  return { ...utils, view: () => view! }
}

// The preview undoes only with the cursor/selection on the
// marker characters themselves. Cursor in the decorated text —
// including at its very start, where a new bullet lands — keeps
// the preview, so moving through list lines does not jump.
describe('writing marker-only reveal', () => {
  it('a new empty bullet previews as a bullet, cursor at content start', () => {
    const text = 'What is good about the motto:\n- Ack’s luck\n- '
    const { container, view } = mount(text)
    view().dispatch({ selection: { anchor: text.length } })
    expect(container.querySelectorAll('.md-bullet').length).toBe(2)
    expect(container.querySelector('.md-list-marker-raw')).toBeNull()
    expect(container.textContent).not.toContain('-')
  })

  it('cursor in list item text keeps the bullet; on the dash reveals raw in the same slot', () => {
    const text = '- first item\n- second item\n'
    const { container, view } = mount(text)
    view().dispatch({ selection: { anchor: text.indexOf('second') + 3 } })
    expect(container.querySelectorAll('.md-bullet').length).toBe(2)
    expect(container.textContent).not.toContain('-')
    // Content start is not the marker character either.
    view().dispatch({ selection: { anchor: text.indexOf('second') } })
    expect(container.querySelectorAll('.md-bullet').length).toBe(2)
    // On the dash: raw marker, same depth line, fixed slot class.
    view().dispatch({ selection: { anchor: text.indexOf('- second') } })
    expect(container.querySelectorAll('.md-bullet').length).toBe(1)
    const raw = container.querySelector('.md-list-marker-raw')
    expect(raw?.textContent).toBe('- ')
    const line = raw!.closest('.cm-line')
    expect(line?.className).toContain('md-depth-0')
    expect(line?.className).not.toContain('md-list-raw')
    expect(view().state.doc.toString()).toBe(text)
  })

  it('selection over item text keeps the bullet; covering the dash reveals it', () => {
    const text = '- first item\n'
    const { container, view } = mount(text)
    view().dispatch({
      selection: { anchor: text.indexOf('first'), head: text.indexOf('item') + 4 },
    })
    expect(container.querySelectorAll('.md-bullet').length).toBe(1)
    view().dispatch({ selection: { anchor: 0, head: text.indexOf('item') } })
    expect(container.querySelector('.md-list-marker-raw')).not.toBeNull()
  })

  it('nested and checkbox items reveal only on their marker characters', () => {
    const text = '- top\n  - [x] done thing\n'
    const { container, view } = mount(text)
    view().dispatch({ selection: { anchor: text.indexOf('done') } })
    expect(container.querySelector('.md-checkbox-widget')).not.toBeNull()
    expect(container.textContent).not.toContain('[x]')
    view().dispatch({ selection: { anchor: text.indexOf('[x]') } })
    expect(container.querySelector('.md-checkbox-raw')?.textContent).toBe('[x] ')
    expect(container.querySelector('.md-done')?.textContent).toBe('done thing')
  })

  it('heading and quote markers reveal only on their characters', () => {
    const text = '# Title words\n\n> quoted words\n'
    const { container, view } = mount(text)
    view().dispatch({ selection: { anchor: text.indexOf('Title') } })
    expect(container.textContent).not.toContain('#')
    view().dispatch({ selection: { anchor: 0 } })
    expect(container.textContent).toContain('# Title')
    view().dispatch({ selection: { anchor: text.indexOf('quoted') } })
    expect(container.textContent).not.toContain('>')
    view().dispatch({ selection: { anchor: text.indexOf('>') } })
    expect(container.textContent).toContain('> quoted')
  })

  it('inline markers reveal only on their characters', () => {
    const text = 'A **bold word** and *italic* and [link text](https://example.com) end.\n'
    const { container, view } = mount(text)
    view().dispatch({ selection: { anchor: text.indexOf('bold') + 2 } })
    expect(container.textContent).not.toContain('*')
    view().dispatch({ selection: { anchor: text.indexOf('**') } })
    expect(container.textContent).toContain('**bold word**')
    expect(container.textContent).not.toContain('example.com')
    view().dispatch({ selection: { anchor: text.indexOf('link text') + 2 } })
    expect(container.textContent).not.toContain('example.com')
    expect(container.textContent).not.toContain('*')
    // On the URL characters the link syntax reveals.
    view().dispatch({ selection: { anchor: text.indexOf('example.com') } })
    expect(container.textContent).toContain('[link text](https://example.com)')
  })
})
