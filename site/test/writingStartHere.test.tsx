import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'

const serverPieces = [{
  id: 'p1', title: 'Piece', status: 'drafting', draftVersion: 1,
  updatedAt: '2026-12-24T00:00:00.000Z',
  files: [
    { id: 'draft', name: 'Draft 1', kind: 'draft',
      text: '## Section\n\nSTART HERE: resume `START HERE` in code\n\n## Other\n\nplain\n' },
    { id: 'scrap1', name: 'Scrap', kind: 'scrap', text: '' },
  ],
}]

vi.mock('../Database', () => ({
  types: {},
  getInfo: vi.fn(async () => ({ data: { data: {} } })),
  getRunningTimer: vi.fn(async () => ({ data: { data: null } })),
  getWritingPieces: vi.fn(async () => ({ data: { data: serverPieces } })),
  importWritingPieces: vi.fn(async (p: any) => ({ data: { data: p } })),
  saveWritingPiece: vi.fn(async () => ({ data: { data: {} } })),
  getWritingConfig: vi.fn(async () => ({ data: { data: null } })),
  saveWritingConfig: vi.fn(async () => ({ data: { data: {} } })),
  getSuggestions: vi.fn(async () => ({ data: { data: [] } })),
  getNick: vi.fn(async () => ({ data: { data: null } })),
  getNoteByNick: vi.fn(async () => ({ data: { data: null } })),
  getNotesPageForEntity: vi.fn(async () => ({ data: { data: [] } })),
  getRecordsWithFilter: vi.fn(async () => ({ data: { data: [] } })),
}))

import Writing from '../Writing'

const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

afterEach(() => { cleanup(); localStorage.clear() })

describe('writing START HERE placement and highlight', () => {
  it('Start here sits above Outline; marker highlighted in text, not in code', async () => {
    window.history.replaceState(null, '', '/writing?piece=p1')
    const { container } = render(<Writing />)
    await waitFor(() =>
      expect(container.querySelector('.md-start-here')).not.toBeNull())
    const side = container.querySelector('.writing-side-left')!
    const text = side.textContent || ''
    expect(text.indexOf('Start here')).toBeGreaterThan(-1)
    expect(text.indexOf('Start here')).toBeLessThan(text.indexOf('Outline'))
    const hits = container.querySelectorAll('.md-start-here')
    expect(hits.length).toBe(1)
    expect(hits[0].textContent).toBe('START HERE')
    // Dot marks the section containing START HERE, not the
    // current section and not sections without a marker.
    const dots = container.querySelectorAll('.writing-outline-start-dot')
    expect(dots.length).toBe(1)
    expect(dots[0].closest('.writing-outline-row')?.textContent).toContain('Section')
    expect(dots[0].getAttribute('aria-label')).toBe('Contains START HERE')
  })
})
