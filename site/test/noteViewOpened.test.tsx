import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router'
import React from 'react'

const recordOpened = vi.fn()
const getInfo = vi.fn(async (_type: string, id: string) => ({
  data: { data: [{ _id: id, title: 'T' + id, text: 'x', ideas: [], piles: [], authors: [] }] },
}))
let loader: any = null

vi.mock('../Database', () => ({
  types: { note: 'note' },
  getInfo: (...a: any[]) => getInfo(...a),
  getNoteByNick: vi.fn(async () => null),
  recordOpened: (...a: any[]) => recordOpened(...a),
}))
vi.mock('../NoteList', () => ({
  default: (props: any) => {
    loader = props.getListOfNotes
    return null
  },
}))
vi.mock('../RelatedNotes', () => ({ default: () => null }))
vi.mock('../Missing', () => ({ default: () => null, whatBecameOf: vi.fn(async () => ({ name: null })) }))

import NoteView from '../NoteView'

let navigateFn: any = null
function NavCapture() {
  navigateFn = useNavigate()
  return null
}

function renderView() {
  return render(
    <MemoryRouter initialEntries={['/note/n1']}>
      <NavCapture />
      <Routes>
        <Route path="/note/:id" element={<NoteView setPageTitle={() => {}} />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('NoteView opened counting (#655)', () => {
  beforeEach(() => {
    recordOpened.mockClear()
    loader = null
  })

  it('records exactly one open for repeated loader calls within one visit', async () => {
    renderView()
    await act(async () => {
      await loader()
      await loader()
      await loader()
    })
    expect(recordOpened).toHaveBeenCalledTimes(1)
    expect(recordOpened).toHaveBeenCalledWith('note', 'n1')
  })

  it('records one open for a different note after navigating to it', async () => {
    renderView()
    await act(async () => {
      await loader()
    })
    await act(async () => {
      navigateFn('/note/n2')
    })
    await act(async () => {
      await loader()
      await loader()
    })
    expect(recordOpened).toHaveBeenCalledTimes(2)
    expect(recordOpened).toHaveBeenNthCalledWith(1, 'note', 'n1')
    expect(recordOpened).toHaveBeenNthCalledWith(2, 'note', 'n2')
  })
})
