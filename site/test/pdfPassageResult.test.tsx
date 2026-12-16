import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import PdfPassageResult from '../PdfPassageResult'

const item = {
  _id: 'chunk1',
  pdfId: 'pdf1',
  page: 46,
  filename: 'frontinus.pdf',
  snippet: 'The aqueducts of Rome carried water into the city.',
  work: {
    _id: 'work1',
    name: 'On Aqueducts',
    year: 97,
    authors: [{ _id: 'auth1', name: 'Frontinus' }],
  },
  _semantic: false,
}

describe('pdf passage result', () => {
  it('links into the reader at the passage page, with citation and snippet', () => {
    const { container } = render(
      <MemoryRouter>
        <PdfPassageResult item={item} query="aqueducts" />
      </MemoryRouter>,
    )
    const link = container.querySelector('a')
    expect(link?.getAttribute('href')).toBe('/pdf/pdf1?page=46')
    expect(container.textContent).toContain('Frontinus')
    expect(container.textContent).toContain('On Aqueducts')
    expect(container.textContent).toContain('p. 46')
    expect(container.textContent).toContain('carried water into the city')
    // The matched term is marked in the snippet.
    expect(container.querySelector('mark.search-highlight')?.textContent).toBe('Aqueducts')
  })

  it('falls back to the filename and marks semantic-only hits', () => {
    const { container } = render(
      <MemoryRouter>
        <PdfPassageResult
          item={{ ...item, work: null, _semantic: true }}
          query="water supply"
        />
      </MemoryRouter>,
    )
    expect(container.textContent).toContain('frontinus.pdf')
    expect(screen.getByText('~')).toBeTruthy()
  })
})
