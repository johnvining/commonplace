import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import NoteResult from '../NoteResult'

const note = {
  _id: 'note1',
  title: 'A long title that the one-line row truncates',
  text: 'The full text of the note, shown whole in the hover preview.',
  take: 'My own comment on it.',
  openCount: 3,
  authors: [{ _id: 'auth1', name: 'An Author' }],
  work: { _id: 'work1', name: 'A Work', authors: [] },
  ideas: [],
}

describe('note result hover preview', () => {
  it('carries the full title, text and take for the hover panel', () => {
    const { container } = render(
      <MemoryRouter>
        <NoteResult note={note} />
      </MemoryRouter>,
    )
    const preview = container.querySelector('.note-hover-preview')
    expect(preview).toBeTruthy()
    expect(preview?.querySelector('.note-hover-preview-citation')?.textContent).toContain(
      'An Author',
    )
    expect(preview?.querySelector('.note-hover-preview-title')?.textContent).toBe(note.title)
    expect(preview?.querySelector('.note-hover-preview-text')?.textContent).toBe(note.text)
    expect(preview?.querySelector('.note-hover-preview-take')?.textContent).toBe(note.take)
    expect(preview?.querySelector('.note-hover-preview-meta')?.textContent).toBe(
      'Opened 3 times',
    )
    // The row itself stays the one-line truncating form, with no
    // competing native tooltip on it.
    expect(container.querySelector('.truncate')).toBeTruthy()
    expect(container.querySelector('.result-box')?.getAttribute('title')).toBeNull()
  })

  it('omits the preview when there is nothing to preview', () => {
    const { container } = render(
      <MemoryRouter>
        <NoteResult note={{ _id: 'note2', images: [{}] }} />
      </MemoryRouter>,
    )
    expect(container.querySelector('.note-hover-preview')).toBeNull()
    expect(container.textContent).toContain('Image note')
  })
})
