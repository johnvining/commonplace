import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import PdfNoteChip, { pdfChipHref, pdfChipLabel } from '../PdfNoteChip'

const anchors = [
  { pdfId: 'pdf1', anchorId: 'a1', page: 46 },
  { pdfId: 'pdf2', anchorId: 'a7', page: 46 },
  { pdfId: 'pdf1', anchorId: 'a2', page: 112 },
]

afterEach(cleanup)

describe('pdf note chip', () => {
  it('labels deduped pages in order', () => {
    expect(pdfChipLabel(anchors)).toBe('Show in PDF · p. 46, 112')
    expect(pdfChipLabel([anchors[0]])).toBe('Show in PDF · p. 46')
  })

  it('deep-links to the first anchor page and mark', () => {
    expect(pdfChipHref(anchors)).toBe('/pdf/pdf1?page=46&highlight=a1')
  })

  it('renders a page chip link when anchored', () => {
    render(
      <MemoryRouter>
        <PdfNoteChip anchors={anchors} hasPdf />
      </MemoryRouter>,
    )
    const link = screen.getByRole('link', { name: 'Show in PDF · p. 46, 112' })
    expect(link.getAttribute('href')).toBe('/pdf/pdf1?page=46&highlight=a1')
  })

  it('renders faint not-in-PDF when the work has a PDF but no anchor', () => {
    render(
      <MemoryRouter>
        <PdfNoteChip hasPdf />
      </MemoryRouter>,
    )
    expect(screen.getByText('not in PDF')).toBeTruthy()
  })

  it('renders Show in PDF outside the Work page when anchored', () => {
    render(
      <MemoryRouter>
        <PdfNoteChip anchors={anchors} />
      </MemoryRouter>,
    )
    const link = screen.getByRole('link', { name: 'Show in PDF · p. 46, 112' })
    expect(link.getAttribute('href')).toBe('/pdf/pdf1?page=46&highlight=a1')
  })

  it('renders nothing when unanchored outside the Work page', () => {
    const { container } = render(
      <MemoryRouter>
        <PdfNoteChip />
      </MemoryRouter>,
    )
    expect(container.textContent).toBe('')
  })
})
