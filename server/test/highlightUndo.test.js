import { describe, it, expect } from 'vitest'
import {
  wantsDeleteNote,
  highlightNoteToDelete,
} from '../src/utils/highlightUndo.js'

// Pure: no setup.js / MongoMemoryServer. Undo deletes the note only
// when asked, and only the highlight's own note.
describe('highlight undo deleteNote decision', () => {
  it('defaults to keeping the note', () => {
    expect(wantsDeleteNote({})).toBe(false)
    expect(wantsDeleteNote({ deleteNote: '0' })).toBe(false)
    expect(highlightNoteToDelete({}, { note: 'abc' })).toBeNull()
  })

  it('accepts deleteNote=1 and deleteNote=true', () => {
    expect(wantsDeleteNote({ deleteNote: '1' })).toBe(true)
    expect(wantsDeleteNote({ deleteNote: 'true' })).toBe(true)
    expect(highlightNoteToDelete({ deleteNote: '1' }, { note: 'abc' })).toBe('abc')
  })

  it('only ever names the highlight own note', () => {
    expect(
      highlightNoteToDelete(
        { deleteNote: '1', note: 'someone-elses' },
        { note: 'mine' }
      )
    ).toBe('mine')
    expect(highlightNoteToDelete({ deleteNote: '1' }, { note: null })).toBeNull()
    expect(highlightNoteToDelete({ deleteNote: '1' }, null)).toBeNull()
    expect(
      highlightNoteToDelete({ deleteNote: '1' }, { note: { _id: 'populated' } })
    ).toBe('populated')
  })
})
