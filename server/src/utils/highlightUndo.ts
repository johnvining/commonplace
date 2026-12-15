// Undoing a just-made highlight deletes its note too; removing an old
// highlight mark keeps the note. The client asks for the note deletion
// explicitly (?deleteNote=1), and the server only honours it for the
// note that highlight itself created — never an arbitrary note id from
// the request.
export function wantsDeleteNote(query: Record<string, unknown>): boolean {
  const value = query?.deleteNote
  return value === '1' || value === 'true'
}

export function highlightNoteToDelete(
  query: Record<string, unknown>,
  highlight: { note?: unknown } | null | undefined
): string | null {
  if (!wantsDeleteNote(query)) return null
  const note = highlight?.note
  if (!note) return null
  const id = typeof note === 'object' ? (note as { _id?: unknown })._id : note
  return id ? String(id) : null
}
