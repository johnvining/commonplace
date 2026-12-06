import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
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

// Draft regions drawn on one page photo.
export function overlaysForPage(
  drafts: ScanDraft[],
  pageId: string
): Array<{ draft: ScanDraft; bbox: ScanBBox }> {
  const out: Array<{ draft: ScanDraft; bbox: ScanBBox }> = []
  for (const draft of drafts) {
    const ref = draft.pages?.find((r) => r.page === pageId)
    if (ref?.bbox) out.push({ draft, bbox: ref.bbox })
  }
  return out
}

export function pageButtonLabel(page: ScanPage, index: number): string {
  return page.pageLabel ? `p. ${page.pageLabel}` : `Photo ${index + 1}`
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
  const [highlightDraftId, setHighlightDraftId] = useState<string>('')
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const objectUrls = useRef<string[]>([])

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
        <div className="scan-page-pane">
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
                {overlaysForPage(drafts, selectedPage._id).map(({ draft, bbox }) => (
                  <div
                    key={draft._id}
                    className={
                      'scan-overlay' +
                      (draft._id === highlightDraftId ? ' highlighted' : '') +
                      (draft.status !== 'pending' ? ' resolved' : '')
                    }
                    style={bboxStyle(bbox) ?? undefined}
                  />
                ))}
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
            return (
              <div
                key={draft._id}
                className="scan-draft"
                onMouseEnter={() => {
                  setHighlightDraftId(draft._id)
                  const first = draft.pages?.[0]?.page
                  if (first) setSelectedPageId(first)
                }}
                onMouseLeave={() => setHighlightDraftId('')}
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
                    onClick={() => run(() => db.mergeScanDraftWithNext(draft._id))}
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
