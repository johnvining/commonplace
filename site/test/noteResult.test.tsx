import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import NoteResult from '../NoteResult'

// Pure render: no database, no network.
const anchored = {
  _id: 'n1',
  title: 'A note',
  text: 'Some text',
  pdfAnchors: [{ pdfId: 'pdf1', anchorId: 'a1', page: 46 }],
}
const unanchored = { _id: 'n2', title: 'Other note', text: 'More text', pdfAnchors: [] }

afterEach(cleanup)

describe('note result row', () => {
  it('shows Show in PDF beside the note link when anchored', () => {
    const { container } = render(
      <MemoryRouter>
        <NoteResult note={anchored} />
      </MemoryRouter>,
    )
    const chip = screen.getByRole('link', { name: 'Show in PDF · p. 46' })
    expect(chip.getAttribute('href')).toBe('/pdf/pdf1?page=46&highlight=a1')
    // No nested anchors: the chip is not inside the note link.
    const noteLink = container.querySelector('[data-note-id="n1"]')
    expect(noteLink?.getAttribute('href')).toBe('/note/n1')
    expect(noteLink?.contains(chip)).toBe(false)
  })

  it('shows no PDF option when unanchored', () => {
    render(
      <MemoryRouter>
        <NoteResult note={unanchored} />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: /Show in PDF/ })).toBeNull()
    expect(screen.queryByText('not in PDF')).toBeNull()
  })
})
