import React from 'react'
import * as db from './Database'
import NoteResult from './NoteResult'

// Quick previews under a note: the notes linked to it, and ten related
// notes. Related is pure embedding similarity — the server ranks other
// notes' stored embeddings against this note's stored embedding by
// cosine (GET /note/:id/related); no keyword score, no query embedding.
// Both lists render like a note on a search result page. It loads after
// the note page, in its own requests, so the page itself stays fast; if
// the related lookup is slow or fails, the note is unaffected and that
// section just stays empty. A linked note never also appears as
// related: linked ids (and the note itself) are dropped from the
// related results and the list fills back up to ten from the
// next-nearest matches, which is why we ask for more than ten.

export const RELATED_COUNT = 10
// Enough headroom to refill after dropping self + linked duplicates.
const RELATED_LIMIT = 40

// Related candidates (nearest first) minus the note itself and
// anything already shown as linked, cut to `count`. Order is
// preserved, so removing a duplicate pulls the next-nearest match up
// into the ten.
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
    // dedupe knows every linked id before picking the ten.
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

      try {
        const response: any = await db.getRelatedNotes(note._id, RELATED_LIMIT, controller.signal)
        if (cancelled) return
        setRelated(
          pickRelated(response?.data?.data ?? [], [
            note._id,
            ...linkedNotes.map((n: any) => n._id),
          ])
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
            <NoteResult key={'linked-' + linkedNote._id} note={linkedNote} />
          ))}
        </section>
      )}
      {related && related.length > 0 && (
        <section>
          <h2 className="related-notes-heading">Related notes</h2>
          {related.map((relatedNote: any) => (
            // No semantic badge here: every related note is a
            // semantic match, so the "~" would say nothing.
            <NoteResult key={'related-' + relatedNote._id} note={relatedNote} />
          ))}
        </section>
      )}
    </div>
  )
}

export default RelatedNotes
