import React from 'react'
import { Link } from 'react-router'
import * as db from './Database'
import NoteResult from './NoteResult'

// Quick previews under a note: the notes linked to it, and five
// semantically related notes. Related comes from the existing hybrid
// search (note/unified-search), which scores every note's stored
// embedding against an embedding of this note's own content — the same
// embeddings search already uses, no new pipeline. It loads after the
// note page, in its own request, so the page itself stays fast; if it
// is slow or fails, the note is unaffected and the section just stays
// empty. A linked note never also appears as related: linked ids (and
// the note itself) are dropped from the search results and the list
// fills back up to five from the next-best matches, which is why we
// ask search for more than five.

export const RELATED_COUNT = 5
// Enough headroom to refill after dropping self + linked duplicates.
const SEARCH_LIMIT = 30

// The text search embeds, mirroring what was embedded for this note
// (title, text, take — see buildEmbeddingInput on the server), capped
// so a long note doesn't make a huge query.
export function relatedQuery(note: any): string {
  return [note?.title, note?.text, note?.take]
    .filter(Boolean)
    .join('. ')
    .slice(0, 2000)
    .trim()
}

// Search results (best first) minus the note itself and anything
// already shown as linked, cut to `count`. Order is preserved, so
// removing a duplicate pulls the next-best match up into the five.
export function pickRelated(
  candidates: any[],
  excludeIds: Iterable<string>,
  count = RELATED_COUNT
): any[] {
  const exclude = new Set([...excludeIds].map(String))
  const seen = new Set<string>()
  const picked: any[] = []
  for (const note of candidates) {
    const id = String(note?._id ?? '')
    if (!id || exclude.has(id) || seen.has(id)) continue
    seen.add(id)
    picked.push(note)
    if (picked.length >= count) break
  }
  return picked
}

function previewText(note: any): string {
  const text = note.title || note.text || note.take || 'Untitled note'
  return text.length > 160 ? text.slice(0, 160) + '…' : text
}

function RelatedNotes({ note }: { note: any }) {
  const [linked, setLinked] = React.useState<any[] | null>(null)
  const [related, setRelated] = React.useState<any[] | null>(null)

  React.useEffect(() => {
    if (!note?._id) return
    const controller = new AbortController()
    let cancelled = false
    setLinked(null)
    setRelated(null)

    // Linked first (one fast indexed lookup), then related, so the
    // dedupe knows every linked id before picking the five.
    ;(async () => {
      let linkedNotes: any[] = []
      try {
        const response: any = await db.getLinkedNotes(note._id)
        linkedNotes = response?.data?.data ?? []
      } catch (error) {
        console.error(error)
      }
      if (cancelled) return
      setLinked(linkedNotes)

      const query = relatedQuery(note)
      if (!query) {
        setRelated([])
        return
      }
      try {
        const response: any = await db.unifiedSearch(query, SEARCH_LIMIT, controller.signal)
        if (cancelled) return
        const candidates = (response?.data?.data ?? [])
          .filter((result: any) => result.type === 'note')
          .map((result: any) => result.item)
        setRelated(
          pickRelated(candidates, [note._id, ...linkedNotes.map((n: any) => n._id)])
        )
      } catch (error: any) {
        if (!cancelled && error?.name !== 'CanceledError') {
          console.error(error)
          setRelated([])
        }
      }
    })()

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [note?._id])

  if (!note?._id) return null
  // Nothing to show yet (or nothing at all): render nothing rather
  // than a spinner or empty headings under the note.
  if (!linked?.length && !related?.length) return null

  return (
    <div className="related-notes">
      {linked && linked.length > 0 && (
        <section>
          <h2 className="related-notes-heading">Linked notes</h2>
          {linked.map((linkedNote: any) => (
            <Link
              to={'/note/' + linkedNote._id}
              key={'linked-' + linkedNote._id}
              className="related-notes-preview"
            >
              {previewText(linkedNote)}
              {linkedNote.nick ? (
                <span className="related-notes-nick"> {linkedNote.nick}</span>
              ) : null}
            </Link>
          ))}
        </section>
      )}
      {related && related.length > 0 && (
        <section>
          <h2 className="related-notes-heading">Related notes</h2>
          {related.map((relatedNote: any) => (
            <NoteResult
              key={'related-' + relatedNote._id}
              note={relatedNote}
              semantic={relatedNote._semantic}
            />
          ))}
        </section>
      )}
    </div>
  )
}

export default RelatedNotes
