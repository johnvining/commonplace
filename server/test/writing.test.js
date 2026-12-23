import { describe, expect, it } from 'vitest'
import { parsePiece } from '../src/resources/writing/writing.controllers.ts'

describe('writing parsePiece', () => {
  it('normalizes status, one draft, files', () => {
    const p = parsePiece({ id: 'x', title: 'T', status: 'bogus', files: [
      { id: 'd', kind: 'draft', name: 'Main', text: 'a' },
      { id: 'd2', kind: 'draft', name: 'Old', text: 'b' },
      { id: 's', kind: 'scrap', name: 'Scrap', text: 'c' },
      { id: 'bad', kind: 'nope', name: 'Bad', text: 'd' },
    ]})
    expect(p.status).toBe('drafting')
    expect(p.files.map(f => f.kind)).toEqual(['draft', 'version', 'scrap'])
  })
  it('rejects no files / no id', () => {
    expect(parsePiece({ id: 'x', files: [] })).toBeNull()
    expect(parsePiece({ files: [{ id: 'd', kind: 'draft' }] })).toBeNull()
  })
})
