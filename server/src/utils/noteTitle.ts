import { getSuggestedTitle } from './suggestions.js'

// The one suggestion path, for one note or many. Remembers the
// suggestion as aiTitle (the last suggestion made, so the editor can
// still offer it). With `apply`, also makes it the title, but only
// while the note still has none. Nothing records where a title came
// from: a displayed title is computed from what's there, never
// provenance.
export async function suggestTitle(Note: any, note: { _id: unknown; text?: string | null }, { apply = false } = {}) {
  const suggestion = await getSuggestedTitle(note.text ?? '')
  if (!suggestion) return { suggestion, applied: false }
  if (apply) {
    const result = await Note.updateOne(
      { _id: note._id, $or: [{ title: { $exists: false } }, { title: null }, { title: '' }] },
      { $set: { title: suggestion, aiTitle: suggestion } }
    ).exec()
    if (result.modifiedCount) return { suggestion, applied: true }
  }
  await Note.updateOne({ _id: note._id }, { $set: { aiTitle: suggestion } }).exec()
  return { suggestion, applied: false }
}
