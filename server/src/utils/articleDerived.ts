// Derived article fields (#623): values computed from canonical
// data instead of stored as copies. Pure: no Mongo, no network.
//
// - Highlight text lives on the highlight's Note; the anchor on
//   the article stores only geometry/context (prefix/suffix).
//   Older anchors carry a stored `text` copy, used only as a
//   fallback when the note is gone or has no text.
// - readingMinutes is a pure function of wordCount. Both are
//   persisted as an explicit cache (list payloads must not load
//   body text per row) and every markdown writer recomputes them
//   in the same write; see FIELD_REGISTRY.md.

export interface HighlightLike {
  note: unknown
  text?: string
}

export function deriveHighlightTexts<T extends HighlightLike>(
  highlights: T[] | undefined,
  noteTextById: ReadonlyMap<string, string | undefined>
): Array<T & { text: string }> {
  return (highlights ?? []).map((h) => ({
    ...h,
    text: noteTextById.get(String(h.note))?.trim() || h.text || '',
  }))
}

export const readingMinutesFor = (wordCount: number): number =>
  wordCount > 0 ? Math.max(1, Math.ceil(wordCount / 200)) : 0
