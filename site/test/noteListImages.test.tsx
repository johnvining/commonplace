import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { KeyboardProvider } from '../KeyboardContext'
import * as constants from '../constants'

const getImagesForNote = vi.fn(async (_id: string, i: number) => ({
  data: new Blob([`image-${i}`], { type: 'image/jpeg' }),
}))
const getInfo = vi.fn(async () => ({
  data: { data: [{ _id: 'a', text: 'first', nick: 'n1', images: ['x.jpg'] }] },
}))
vi.mock('../Database', () => ({
  types: { note: 'note', work: 'work', idea: 'idea', pile: 'pile', auth: 'auth' },
  getImagesForNote: (...a: any[]) => (getImagesForNote as any)(...a),
  getInfo: (...a: any[]) => (getInfo as any)(...a),
  notePageTotal: () => null,
}))
vi.mock('../Note', () => ({
  default: (props: any) => (
    <div id={props.id} data-note-id={props.id} tabIndex={0}>
      {props.note.text}
      {(props.note.imageUrls ?? []).map((u: any, i: number) =>
        u ? <img key={i} src={u} /> : null
      )}
      <button onClick={() => props.getImagesForNoteAtIndex(props.index, true)}>reload-images</button>
    </div>
  ),
}))

let observerCb: any = null
let observed: any[] = []
globalThis.IntersectionObserver = class {
  constructor(cb: any) { observerCb = cb }
  observe(el: any) { observed.push(el) }
  unobserve() {}
  disconnect() {}
} as any

import NoteList from '../NoteList'

let n = 0
URL.createObjectURL = vi.fn(() => `blob:mock-${++n}`) as any
URL.revokeObjectURL = vi.fn() as any

const notes = [{ _id: 'a', text: 'first', nick: 'n1', images: ['x.jpg'] }]
const getListOfNotes = async () => ({ data: { data: notes } })

afterEach(() => { cleanup(); vi.clearAllMocks(); n = 0; observerCb = null; observed = [] })

describe('NoteList lazy images via useNoteImages', () => {
  it('does not load until intersecting, then loads when enabled', async () => {
    const { container } = render(
      <MemoryRouter><KeyboardProvider>
        <NoteList viewMode={constants.view_modes.TILE} getListOfNotes={getListOfNotes} />
      </KeyboardProvider></MemoryRouter>
    )
    await waitFor(() => expect(container.querySelector('[data-note-id="a"]')).not.toBeNull())
    expect(getImagesForNote).not.toHaveBeenCalled()
    const el = container.querySelector('[data-note-id="a"]') as any
    observerCb([{ isIntersecting: true, target: el }])
    await waitFor(() =>
      expect(container.querySelector('img.tile-image')?.getAttribute('src')).toBe('blob:mock-1'))
    expect(getImagesForNote).toHaveBeenCalledWith('a', 1)
  })

  it('upload/delete reload (getImagesForNoteAtIndex refetch) refreshes through hook', async () => {
    const { container } = render(
      <MemoryRouter><KeyboardProvider>
        <NoteList viewMode={constants.view_modes.FULL} getListOfNotes={getListOfNotes} />
      </KeyboardProvider></MemoryRouter>
    )
    await waitFor(() => expect(container.querySelector('[data-note-id="a"]')).not.toBeNull())
    const el = container.querySelector('[data-note-id="a"]') as any
    observerCb([{ isIntersecting: true, target: el }])
    await waitFor(() =>
      expect(Array.from(container.querySelectorAll('img')).find((i) => i.getAttribute('src')?.startsWith('blob:'))?.getAttribute('src')).toBe('blob:mock-1'))
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'reload-images')!)
    await waitFor(() =>
      expect(Array.from(container.querySelectorAll('img')).find((i) => i.getAttribute('src')?.startsWith('blob:'))?.getAttribute('src')).toBe('blob:mock-2'))
    expect(getInfo).toHaveBeenCalled()
    expect(getImagesForNote).toHaveBeenCalledTimes(2)
  })
})
