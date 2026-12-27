import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'

const serverPieces = [{
  id: 'p1', title: 'Piece', status: 'drafting', draftVersion: 1,
  updatedAt: '2026-12-24T00:00:00.000Z',
  files: [
    { id: 'draft', name: 'Draft 1', kind: 'draft',
      text: 'Before.\n\n![A chart](/api/writing/image/abc-chart.png)\n\nAfter.\n' },
    { id: 'scrap1', name: 'Scrap', kind: 'scrap', text: '' },
  ],
}]
const uploadWritingImage = vi.fn(async () => ({
  data: { data: { url: '/api/writing/image/def-pasted.png' } },
}))

vi.mock('../Database', () => ({
  types: { note: 'note', work: 'work', idea: 'idea', pile: 'pile', auth: 'auth' },
  getInfo: vi.fn(async () => ({ data: { data: {} } })),
  getRunningTimer: vi.fn(async () => ({ data: { data: null } })),
  getWritingPieces: vi.fn(async () => ({ data: { data: serverPieces } })),
  importWritingPieces: vi.fn(async (p: any) => ({ data: { data: p } })),
  saveWritingPiece: vi.fn(async () => ({ data: { data: {} } })),
  getWritingConfig: vi.fn(async () => ({ data: { data: null } })),
  saveWritingConfig: vi.fn(async () => ({ data: { data: {} } })),
  getSuggestions: vi.fn(async () => ({ data: { data: [] } })),
  getNick: vi.fn(async () => ({ data: { data: null } })),
  uploadWritingImage: (...a: any[]) => (uploadWritingImage as any)(...a),
}))

import Writing from '../Writing'

const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

afterEach(() => { cleanup(); localStorage.clear(); uploadWritingImage.mockClear() })

describe('writing images', () => {
  it('renders markdown images and pasting an image uploads + inserts it', async () => {
    window.history.replaceState(null, '', '/writing?piece=p1')
    const { container } = render(<MemoryRouter><Writing /></MemoryRouter>)
    const img = await waitFor(() => {
      const el = container.querySelector('img.md-image') as HTMLImageElement | null
      expect(el).not.toBeNull()
      return el!
    })
    expect(img.getAttribute('src')).toBe('/api/writing/image/abc-chart.png')
    expect(img.alt).toBe('A chart')

    const content = container.querySelector('.cm-content')!
    const file = new File(['png'], 'pasted.png', { type: 'image/png' })
    fireEvent.paste(content, {
      clipboardData: { files: [file], getData: () => '' },
    })
    await waitFor(() => expect(uploadWritingImage).toHaveBeenCalled())
    await waitFor(() => {
      const srcs = Array.from(container.querySelectorAll('img.md-image'))
        .map((el) => el.getAttribute('src'))
      expect(srcs).toContain('/api/writing/image/def-pasted.png')
    })
  })
})
