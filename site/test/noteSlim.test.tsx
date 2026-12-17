import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import NoteSlim from '../NoteSlim'

const note = {
  _id: 'note1',
  title: '',
  text: 'appreciate conservative support for a bipartisan coalition',
  openCount: 7,
  authors: [{ _id: 'auth1', name: 'Editorial Board' }],
  work: { _id: 'work1', name: 'The Legal Fight', authors: [] },
  ideas: [],
  piles: [],
}

function renderSlim(selected = false) {
  return render(
    <MemoryRouter>
      <NoteSlim
        note={note}
        id={note._id}
        index={0}
        selected={selected}
        tabIndex={0}
        markChecked={() => {}}
        markShiftChecked={() => {}}
      />
    </MemoryRouter>,
  )
}

describe('slim row worn stripe', () => {
  it('puts the worn class on the outer row, not the text column', () => {
    const { container } = renderSlim()
    const outer = container.querySelector('.note-slim.outer')
    expect(outer?.classList.contains('worn-1')).toBe(true)
    // No descendant carries it: the stripe is the row edge, full
    // height, not a bar jammed against the text.
    expect(outer?.querySelector('.worn-1')).toBeNull()
  })

  it('keeps the worn class on a checked row', () => {
    const { container } = renderSlim(true)
    const outer = container.querySelector('.note-slim.outer')
    expect(outer?.classList.contains('selected')).toBe(true)
    expect(outer?.classList.contains('worn-1')).toBe(true)
  })
})
