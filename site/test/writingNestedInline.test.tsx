import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { EditorView } from '@codemirror/view'
import LiveEditor from '../writingLiveEditor'

afterEach(cleanup)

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
      onChange={() => {}}
      onCursor={() => {}}
      onNickClick={() => {}}
      onFootnoteClick={() => {}}
      registerView={(v) => { view = v }}
    />
  )
  return { ...utils, view: () => view! }
}

describe('writing nested inline formatting', () => {
  it('renders italic inside link text and hides its markers', () => {
    const { container } = mount('See [*Some Title*](https://example.com/page), 2025.\n')
    expect(container.querySelector('.md-link')?.textContent).toContain('Some Title')
    expect(container.querySelector('.md-italic')?.textContent).toBe('Some Title')
    expect(container.textContent).toContain('Some Title')
    expect(container.textContent).not.toContain('*')
    expect(container.textContent).not.toContain('example.com')
  })

  it('renders a link inside italic and inside bold', () => {
    const a = mount('*[Some Title](https://example.com/page)*\n')
    expect(a.container.querySelector('.md-link')?.textContent).toContain('Some Title')
    expect(a.container.querySelector('.md-italic')?.textContent).toContain('Some Title')
    expect(a.container.textContent).not.toContain('*')
    expect(a.container.textContent).not.toContain('example.com')
    cleanup()
    const b = mount('**[Some Title](https://example.com/page)**\n')
    expect(b.container.querySelector('.md-link')?.textContent).toContain('Some Title')
    expect(b.container.querySelector('.md-bold')?.textContent).toContain('Some Title')
    expect(b.container.textContent).not.toContain('*')
    expect(b.container.textContent).not.toContain('example.com')
  })

  it('renders bold, strike, and code inside link text', () => {
    const a = mount('[**bold**](https://example.com/page)\n')
    expect(a.container.querySelector('.md-bold')?.textContent).toBe('bold')
    expect(a.container.querySelector('.md-link')?.textContent).toContain('bold')
    cleanup()
    const b = mount('[~~struck~~](https://example.com/page)\n')
    expect(b.container.querySelector('.md-strike')?.textContent).toBe('struck')
    expect(b.container.querySelector('.md-link')?.textContent).toContain('struck')
    cleanup()
    const c = mount('[`code`](https://example.com/page)\n')
    expect(c.container.querySelector('.md-code')?.textContent).toBe('code')
    expect(c.container.querySelector('.md-link')?.textContent).toContain('code')
    expect(c.container.textContent).not.toContain('`')
  })

  it('renders mixed inner formatting and keeps plain links working', () => {
    const { container } = mount('[plain *it* and **bd**](https://example.com/page) and [plain](https://example.com/other)\n')
    expect(container.querySelector('.md-italic')?.textContent).toBe('it')
    expect(container.querySelector('.md-bold')?.textContent).toBe('bd')
    expect(container.textContent).not.toContain('*')
    expect(container.textContent).toContain('plain')
  })

  it('cursor in the link text reveals nothing; on a marker, only that marker', () => {
    const text = 'See [*Some Title*](https://example.com/page), 2025.\n'
    const { container, view } = mount(text)
    view().focus()
    view().dispatch({ selection: { anchor: text.indexOf('Some') } })
    expect(container.textContent).not.toContain('*')
    expect(container.textContent).not.toContain('example.com')
    // On the italic marker: italic raw, link still previewed.
    view().dispatch({ selection: { anchor: text.indexOf('*') } })
    expect(container.textContent).toContain('*Some Title*')
    expect(container.textContent).not.toContain('example.com')
    // On the link bracket: link raw, italic still previewed.
    view().dispatch({ selection: { anchor: text.indexOf('[') } })
    expect(container.textContent).not.toContain('*')
    expect(container.textContent).toContain('example.com')
    expect(container.querySelector('.md-italic')?.textContent).toBe('Some Title')
  })
})
