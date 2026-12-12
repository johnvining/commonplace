import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import autosize from 'autosize'
import * as db from './Database'
import type { ScanBBox, ScanData, ScanDraft, ScanPage } from '../types/api'
import {
  TopLevelStandardButton,
  TopLevelStandardButtonContainer,
} from './TopLevelStandardButton'
import { TopLevelTitle, TopLevelTitleContainer } from './TopLevelHeadings'

// Overlay box for a passage on the page photo. Boxes are 0–1
// fractions of the image, so percentages place them at any size.
export function bboxStyle(bbox: ScanBBox | null | undefined): CSSProperties | null {
  if (!bbox) return null
  return {
    left: `${bbox.x * 100}%`,
    top: `${bbox.y * 100}%`,
    width: `${bbox.width * 100}%`,
    height: `${bbox.height * 100}%`,
  }
}

// Pending drafts with no page number: the batch must not finish
// silently while any of these exist.
export function draftsMissingPage(drafts: ScanDraft[]): ScanDraft[] {
  return drafts.filter((d) => d.status === 'pending' && !d.pageLabel?.trim())
}

// Draft regions drawn on one page photo. A draft can hold
// several regions of the same photo (two selections merged in
// review), and every one of them is drawn.
export function overlaysForPage(
  drafts: ScanDraft[],
  pageId: string
): Array<{ draft: ScanDraft; bbox: ScanBBox; refIndex: number }> {
  const out: Array<{ draft: ScanDraft; bbox: ScanBBox; refIndex: number }> = []
  for (const draft of drafts) {
    draft.pages?.forEach((ref, refIndex) => {
      if (ref.page === pageId && ref.bbox) out.push({ draft, bbox: ref.bbox, refIndex })
    })
  }
  return out
}

export function pageButtonLabel(page: ScanPage, index: number): string {
  return page.pageLabel ? `p. ${page.pageLabel}` : `Photo ${index + 1}`
}

export interface DraftPhotoRef {
  pageId: string
  label: string
  pageIndex: number
}

// The distinct source photographs behind one draft, in the order
// the draft draws on them. A stitched draft can repeat a page
// (several regions), but the photo itself is named only once.
export function draftPhotoRefs(draft: ScanDraft, pages: ScanPage[]): DraftPhotoRef[] {
  const byId = new Map(pages.map((page, index) => [page._id, { page, index }]))
  const seen = new Set<string>()
  const refs: DraftPhotoRef[] = []
  for (const ref of draft.pages ?? []) {
    if (!ref.page || seen.has(ref.page)) continue
    seen.add(ref.page)
    const found = byId.get(ref.page)
    refs.push({
      pageId: ref.page,
      label: found ? pageButtonLabel(found.page, found.index) : 'Photo ?',
      pageIndex: found?.index ?? -1,
    })
  }
  return refs
}

interface EditState {
  text: string
  take: string
  pageLabel: string
}

export default function ScanReview() {
  const { id: workId = '', batchId = '' } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState<ScanData | null>(null)
  const [edits, setEdits] = useState<Record<string, EditState>>({})
  const [dirty, setDirty] = useState<Record<string, boolean>>({})
  const [selectedPageId, setSelectedPageId] = useState<string>('')
  const [focusedDraftId, setFocusedDraftId] = useState<string>('')
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({})
  const [rescanFeedback, setRescanFeedback] = useState<Record<string, string>>({})
  const [rescanError, setRescanError] = useState('')
  const [busy, setBusy] = useState(false)
  const objectUrls = useRef<string[]>([])
  const pagePaneRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(async () => {
    const res = await db.getScan(batchId)
    const scan: ScanData = res.data.data
    setData(scan)
    setEdits((prev) => {
      const next = { ...prev }
      for (const d of scan.drafts) {
        if (!next[d._id]) {
          next[d._id] = {
            text: d.text ?? '',
            take: d.take ?? '',
            pageLabel: d.pageLabel ?? '',
          }
        }
      }
      return next
    })
    setRescanFeedback((prev) => {
      const next = { ...prev }
      for (const page of scan.pages) {
        if (!(page._id in next)) next[page._id] = page.extractionFeedback ?? ''
      }
      return next
    })
    setSelectedPageId((prev) =>
      prev && scan.pages.some((p) => p._id === prev) ? prev : scan.pages[0]?._id ?? ''
    )
    return scan
  }, [batchId])

  useEffect(() => {
    load().catch(console.error)
  }, [load])

  // Extraction runs on the server; poll while it is in flight.
  const extracting =
    data?.batch.status === 'extracting' ||
    data?.pages.some((p) => p.extractionStatus === 'extracting')
  useEffect(() => {
    if (!extracting) return
    const t = setInterval(() => load().catch(console.error), 2000)
    return () => clearInterval(t)
  }, [extracting, load])

  // Page photos arrive as blobs (the API needs the auth cookie).
  useEffect(() => {
    if (!data) return
    let cancelled = false
    for (const page of data.pages) {
      if (imageUrls[page._id]) continue
      db.getScanPageImage(batchId, page._id)
        .then((res) => {
          if (cancelled) return
          const url = URL.createObjectURL(res.data)
          objectUrls.current.push(url)
          setImageUrls((prev) => ({ ...prev, [page._id]: url }))
        })
        .catch(console.error)
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.pages, batchId])

  useEffect(
    () => () => {
      objectUrls.current.forEach((u) => URL.revokeObjectURL(u))
    },
    []
  )

  // Quotes and takes should read in full without dragging a
  // resize handle; keep every visible edit field sized to its
  // content as drafts load, split, merge, and change.
  useEffect(() => {
    document
      .querySelectorAll<HTMLTextAreaElement>(
        '.scan-draft-text, .scan-draft-take, .scan-rescan-feedback'
      )
      .forEach((el) => {
        autosize(el)
        autosize.update(el)
      })
  }, [data, edits])

  // Explicit photo focus replaces the old hover behaviour (which
  // flipped the photograph while merely moving across draft
  // cards): only a photo link changes the shown page, and it
  // brings the sticky photo pane into view when it is off-screen.
  const focusDraftPhoto = (draftId: string, pageId: string) => {
    setFocusedDraftId(draftId)
    setSelectedPageId(pageId)
    requestAnimationFrame(() => {
      const pane = pagePaneRef.current
      if (!pane) return
      const rect = pane.getBoundingClientRect()
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
        pane.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    })
  }

  if (!data) return <div className="scan-review">Loading scan…</div>

  const { batch, pages, drafts } = data
  const pending = drafts.filter((d) => d.status === 'pending')
  const resolved = drafts.filter((d) => d.status !== 'pending')
  const missing = draftsMissingPage(drafts)
  const selectedPage = pages.find((p) => p._id === selectedPageId) ?? pages[0]
  const extractedCount = pages.filter((p) => p.extractionStatus === 'extracted').length

  const setEdit = (draftId: string, field: keyof EditState, value: string) => {
    setEdits((prev) => ({ ...prev, [draftId]: { ...prev[draftId], [field]: value } }))
    setDirty((prev) => ({ ...prev, [draftId]: true }))
  }

  const saveDraft = async (draft: ScanDraft) => {
    if (!dirty[draft._id]) return
    const e = edits[draft._id]
    await db.updateScanDraft(draft._id, {
      text: e.text,
      take: e.take,
      pageLabel: e.pageLabel,
    })
    setDirty((prev) => ({ ...prev, [draft._id]: false }))
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      await load()
    } catch (e) {
      console.error(e)
    } finally {
      setBusy(false)
    }
  }

  const selectedRescanFeedback = selectedPage
    ? rescanFeedback[selectedPage._id] ?? selectedPage.extractionFeedback ?? ''
    : ''

  const rescanSelectedPage = () => {
    if (!selectedPage) return
    if (
      !window.confirm(
        'Rescan this page with your feedback? Pending drafts are rebuilt from all extracted pages, so unsaved draft edits can be lost. Approved notes are kept.'
      )
    ) {
      return
    }
    setRescanError('')
    setEdits({})
    setDirty({})
    run(async () => {
      try {
        await db.rescanScanPage(batchId, selectedPage._id, selectedRescanFeedback.trim())
      } catch (e) {
        const message =
          (e as { response?: { data?: { message?: string } } }).response?.data?.message ??
          (e instanceof Error ? e.message : 'Rescan failed')
        setRescanError(message)
      }
    })
  }

  const approve = (draft: ScanDraft, allowNoPage = false) =>
    run(async () => {
      await saveDraft(draft)
      await db.approveScanDraft(draft._id, allowNoPage)
    })

  const splitAtCursor = (draft: ScanDraft) => {
    const el = document.getElementById(
      `scan-text-${draft._id}`
    ) as HTMLTextAreaElement | null
    const at = el?.selectionStart ?? 0
    run(async () => {
      await saveDraft(draft)
      await db.splitScanDraft(draft._id, at)
    })
  }

  const mergeWithNext = (draft: ScanDraft) => {
    const next = pending
      .filter((d) => d.order > draft.order)
      .sort((a, b) => a.order - b.order)[0]
    run(async () => {
      await saveDraft(draft)
      if (next) await saveDraft(next)
      await db.mergeScanDraftWithNext(draft._id)
      // The merged draft keeps this draft's ID, so drop its local edit
      // state; the reload below then seeds the combined server text
      // instead of redisplaying the first draft's old words.
      const mergedIds = next ? [draft._id, next._id] : [draft._id]
      setEdits((prev) => {
        const remaining = { ...prev }
        mergedIds.forEach((id) => delete remaining[id])
        return remaining
      })
      setDirty((prev) => {
        const remaining = { ...prev }
        mergedIds.forEach((id) => delete remaining[id])
        return remaining
      })
    })
  }

  return (
    <div className="scan-review">
      <TopLevelTitleContainer>
        <TopLevelTitle>Scan review</TopLevelTitle>
      </TopLevelTitleContainer>
      <div className="scan-review-status">
        <Link to={`/work/${workId}`}>← Back to work</Link>
        <span>
          {pages.length} page{pages.length === 1 ? '' : 's'} · {extractedCount} extracted ·{' '}
          {pending.length} draft{pending.length === 1 ? '' : 's'} to review
          {batch.status === 'done' ? ' · done' : ''}
        </span>
        {missing.length > 0 && (
          <span className="scan-missing-page">
            {missing.length} draft{missing.length === 1 ? '' : 's'} missing a page number
          </span>
        )}
      </div>
      <TopLevelStandardButtonContainer className="top-level-toolbar">
        <TopLevelStandardButton
          name={extracting ? 'Extracting…' : 'Extract pages'}
          onClick={() => run(() => db.extractScan(batchId))}
        />
        <TopLevelStandardButton
          name="Re-extract all"
          onClick={() => {
            if (
              window.confirm(
                'Re-extract every page? Pending drafts (and edits to them) are rebuilt from scratch. Approved notes are kept.'
              )
            ) {
              setEdits({})
              setDirty({})
              run(() => db.extractScan(batchId, true))
            }
          }}
        />
        <TopLevelStandardButton
          name="Approve all"
          onClick={() =>
            run(async () => {
              for (const d of pending) await saveDraft(d)
              await db.approveAllScanDrafts(batchId)
            })
          }
        />
        <TopLevelStandardButton
          name="Delete batch"
          onClick={() => {
            if (
              window.confirm(
                'Delete this scan batch and its page photos? Notes already approved are kept.'
              )
            ) {
              run(async () => {
                await db.deleteScan(batchId)
                navigate(`/work/${workId}`)
              })
            }
          }}
        />
      </TopLevelStandardButtonContainer>

      <div className="scan-review-body">
        <div className="scan-page-pane" ref={pagePaneRef}>
          <div className="scan-page-rail">
            {pages.map((page, i) => (
              <button
                key={page._id}
                type="button"
                className={
                  'scan-page-button' + (page._id === selectedPage?._id ? ' selected' : '')
                }
                onClick={() => setSelectedPageId(page._id)}
              >
                {pageButtonLabel(page, i)}
                {page.pageGuessed ? ' ~' : ''}
                {page.duplicateSuspected ? ' ⧉' : ''}
                {page.extractionStatus === 'failed' ? ' !' : ''}
                {page.extractionStatus === 'extracting' ? ' …' : ''}
              </button>
            ))}
          </div>
          {selectedPage && (
            <>
              {selectedPage.pageGuessed && (
                <div className="scan-page-note">
                  Page number guessed from neighbours — check it against the photo.
                </div>
              )}
              {selectedPage.duplicateSuspected && (
                <div className="scan-page-note">
                  Same page number as the previous photo — shot twice?
                </div>
              )}
              {selectedPage.extractionStatus === 'failed' && (
                <div className="scan-page-note">
                  Extraction failed: {selectedPage.extractionError || 'unknown error'}
                </div>
              )}
              {selectedPage.extractionError && selectedPage.extractionStatus !== 'failed' && (
                <div className="scan-page-note">
                  Last extraction attempt failed: {selectedPage.extractionError}
                </div>
              )}
              {selectedPage.extractionDoubts?.length ? (
                <div className="scan-page-note">
                  Extraction doubts: {selectedPage.extractionDoubts.join(', ')}
                </div>
              ) : null}
              {(selectedPage.extractionModel || selectedPage.extractionPipeline) && (
                <div className="scan-page-meta">
                  {selectedPage.extractionModel ?? 'unknown model'}
                  {selectedPage.extractionPipeline
                    ? ` · ${selectedPage.extractionPipeline}`
                    : ''}
                  {selectedPage.extractionEscalated ? ' · escalated' : ''}
                </div>
              )}
              <div className="scan-page-image-wrap">
                {imageUrls[selectedPage._id] ? (
                  <img
                    className="scan-page-image"
                    src={imageUrls[selectedPage._id]}
                    alt={`Page photo ${selectedPage.pageLabel ?? ''}`}
                  />
                ) : (
                  <div>Loading photo…</div>
                )}
                {overlaysForPage(drafts, selectedPage._id).map(({ draft, bbox, refIndex }) => (
                  <div
                    key={`${draft._id}-${refIndex}`}
                    className={
                      'scan-overlay' +
                      (draft._id === focusedDraftId ? ' highlighted' : '') +
                      (draft.status !== 'pending' ? ' resolved' : '')
                    }
                    style={bboxStyle(bbox) ?? undefined}
                  />
                ))}
              </div>
              <div className="scan-rescan">
                <label className="scan-rescan-label">
                  Rescan this page
                  <textarea
                    className="scan-rescan-feedback"
                    value={selectedRescanFeedback}
                    rows={3}
                    maxLength={2000}
                    placeholder="Tell the model what it missed or got wrong on this page"
                    onChange={(ev) =>
                      setRescanFeedback((prev) => ({
                        ...prev,
                        [selectedPage._id]: ev.target.value,
                      }))
                    }
                  />
                </label>
                <div className="scan-rescan-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy || extracting}
                    onClick={rescanSelectedPage}
                  >
                    {selectedPage.extractionStatus === 'extracting'
                      ? 'Rescanning…'
                      : 'Rescan this page'}
                  </button>
                  <span>Feedback is sent with this page only.</span>
                </div>
                {rescanError && <div className="scan-rescan-error">{rescanError}</div>}
              </div>
            </>
          )}
        </div>

        <div className="scan-drafts">
          {pending.length === 0 && !extracting && (
            <div className="scan-empty">
              {drafts.length === 0
                ? 'No drafts yet — extract the pages to create them.'
                : 'All drafts reviewed.'}
            </div>
          )}
          {pending.map((draft) => {
            const e = edits[draft._id] ?? { text: '', take: '', pageLabel: '' }
            const noPage = !e.pageLabel.trim()
            const photoRefs = draftPhotoRefs(draft, pages)
            return (
              <div
                key={draft._id}
                className={'scan-draft' + (draft._id === focusedDraftId ? ' focused' : '')}
                onFocusCapture={() => setFocusedDraftId(draft._id)}
              >
                <div className="scan-draft-head">
                  <label className="scan-page-label">
                    p.
                    <input
                      className={'scan-page-input' + (noPage ? ' missing' : '')}
                      value={e.pageLabel}
                      placeholder="?"
                      onChange={(ev) => setEdit(draft._id, 'pageLabel', ev.target.value)}
                      onBlur={() => saveDraft(draft).catch(console.error)}
                    />
                    {draft.pageGuessed && e.pageLabel === (draft.pageLabel ?? '') ? (
                      <span className="scan-guessed" title="Guessed from neighbouring pages">
                        guessed
                      </span>
                    ) : null}
                  </label>
                  {draft.kind === 'marginalia' && (
                    <span className="scan-kind">margin note only</span>
                  )}
                  {dirty[draft._id] && <span className="scan-dirty">unsaved</span>}
                </div>
                <div className="scan-draft-photos">
                  {photoRefs.length > 0 ? (
                    <>
                      <span>
                        {photoRefs.length} photo{photoRefs.length === 1 ? '' : 's'}:
                      </span>
                      {photoRefs.map((ref, i) => (
                        <span key={ref.pageId}>
                          <button
                            type="button"
                            className={
                              'scan-photo-link' +
                              (ref.pageId === selectedPageId ? ' selected' : '')
                            }
                            aria-pressed={ref.pageId === selectedPageId}
                            onClick={() => focusDraftPhoto(draft._id, ref.pageId)}
                          >
                            {ref.label}
                          </button>
                          {i < photoRefs.length - 1 ? ', ' : ''}
                        </span>
                      ))}
                    </>
                  ) : (
                    <span>No source photos</span>
                  )}
                </div>
                <textarea
                  id={`scan-text-${draft._id}`}
                  className="scan-draft-text"
                  value={e.text}
                  rows={4}
                  placeholder={draft.kind === 'marginalia' ? '(no passage text)' : 'Passage text'}
                  onChange={(ev) => setEdit(draft._id, 'text', ev.target.value)}
                  onBlur={() => saveDraft(draft).catch(console.error)}
                />
                <label className="scan-take-label">
                  Take — marginalia
                  <textarea
                    className="scan-draft-take"
                    value={e.take}
                    rows={2}
                    placeholder="Your pencil notes on this passage"
                    onChange={(ev) => setEdit(draft._id, 'take', ev.target.value)}
                    onBlur={() => saveDraft(draft).catch(console.error)}
                  />
                </label>
                <div className="scan-draft-actions">
                  <button type="button" className="button" disabled={busy} onClick={() => approve(draft)}>
                    Approve
                  </button>
                  {noPage && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => approve(draft, true)}
                    >
                      Approve without page
                    </button>
                  )}
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    title="Split this draft into two at the text cursor"
                    onClick={() => splitAtCursor(draft)}
                  >
                    Split at cursor
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => mergeWithNext(draft)}
                  >
                    Merge with next
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => run(() => db.discardScanDraft(draft._id))}
                  >
                    Discard
                  </button>
                </div>
              </div>
            )
          })}

          {resolved.length > 0 && (
            <div className="scan-resolved">
              <div className="scan-resolved-head">Reviewed</div>
              {resolved.map((draft) => (
                <div key={draft._id} className="scan-resolved-row">
                  <span>{draft.pageLabel ? `p. ${draft.pageLabel} · ` : ''}</span>
                  <span className="scan-resolved-text">
                    {(draft.text || draft.take).slice(0, 80)}
                  </span>
                  {draft.status === 'approved' && draft.note ? (
                    <Link to={`/note/${draft.note}`}>note →</Link>
                  ) : (
                    <span>discarded</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
