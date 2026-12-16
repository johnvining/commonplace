import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
// The worker is NOT bundled by Parcel: its optimizer mangles the
// worker's private class fields and the worker dies at startup.
// scripts/copy-pdf-worker.js copies it into dist byte-identical,
// version-stamped; keep this name in sync with that script.
import { version as pdfjsVersion } from 'pdfjs-dist/package.json'
import * as db from './Database'
import type { PdfFileRecord, PdfHighlight } from './Database'
import { cleanQuote, highlightAtPoint, normalizeRects } from './pdfSelection'
import IdeasPillList from './IdeasPillList'
import PilesPillList from './PilesPillList'
import { showToast } from './Toast'

pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.${pdfjsVersion}.js`

// How long the post-highlight bar stays up untouched, as in the
// article reader. Any interaction cancels the idle dismiss.
const BAR_IDLE_MS = 15000
const MAX_PAGE_WIDTH = 900
const MIN_ZOOM = 0.6
const MAX_ZOOM = 2.5

interface NotePill {
  _id: string
  name: string
}

interface PendingHighlight {
  page: number
  rects: db.PdfRect[]
  quote: string
}

// One page: canvas + text layer + highlight overlay. Renders lazily
// when it nears the viewport; the placeholder keeps scroll height
// stable before that. Highlights are plain overlay rectangles —
// pointer-events off, so text selection works over them; clicks are
// hit-tested geometrically by the parent.
function PdfPage(props: {
  doc: PDFDocumentProxy
  pageNumber: number
  cssWidth: number
  placeholderRatio: number
  highlights: PdfHighlight[]
  onVisible: (pageNumber: number) => void
}) {
  const { doc, pageNumber, cssWidth, highlights } = props
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textRef = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(false)
  const [ratio, setRatio] = useState(props.placeholderRatio)
  const [scale, setScale] = useState(1)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setNear(true)
            if (entry.intersectionRatio > 0.4) props.onVisible(pageNumber)
          }
        }
      },
      { rootMargin: '900px 0px', threshold: [0, 0.4] },
    )
    observer.observe(root)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageNumber])

  useEffect(() => {
    if (!near || cssWidth <= 0) return
    let cancelled = false
    let renderTask: { cancel: () => void } | null = null
    let textLayer: { cancel: () => void } | null = null
    ;(async () => {
      const page = await doc.getPage(pageNumber)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const pageScale = cssWidth / base.width
      const viewport = page.getViewport({ scale: pageScale })
      setRatio(base.height / base.width)
      setScale(pageScale)
      const canvas = canvasRef.current
      const textContainer = textRef.current
      if (!canvas || !textContainer) return
      // Cap devicePixelRatio at 2: past that, canvas memory grows
      // faster than visible sharpness.
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.floor(viewport.width * dpr)
      canvas.height = Math.floor(viewport.height * dpr)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const context = canvas.getContext('2d')
      if (!context) return
      renderTask = page.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      } as any)
      textContainer.replaceChildren()
      const layer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent(),
        container: textContainer,
        viewport,
      })
      textLayer = layer
      await Promise.allSettled([
        (renderTask as any).promise,
        layer.render(),
      ])
    })().catch(() => {
      // A cancelled render (zoom change, unmount) is not an error.
    })
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [doc, pageNumber, cssWidth, near])

  const height = Math.round(cssWidth * ratio)
  return (
    <div
      ref={rootRef}
      className="pdf-page"
      data-page={pageNumber}
      style={
        {
          width: cssWidth,
          height,
          '--total-scale-factor': scale,
          '--scale-round-x': '1px',
          '--scale-round-y': '1px',
        } as React.CSSProperties
      }
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" />
      <div className="pdf-highlight-layer" aria-hidden="true">
        {highlights.map(highlight =>
          highlight.rects.map((rect, i) => (
            <div
              key={`${highlight._id}-${i}`}
              className={
                'pdf-highlight-rect' +
                (String(highlight._id).startsWith('temp-')
                  ? ' pdf-highlight-pending'
                  : '')
              }
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          )),
        )}
      </div>
      <div ref={textRef} className="textLayer pdf-text-layer" />
      <span className="pdf-page-number">{pageNumber}</span>
    </div>
  )
}

// Read a PDF in place: select text, get a highlight + Note at once,
// same bar as the article reader (take / ideas / piles / undo).
function Pdf(props: any) {
  const { id = '' } = useParams()
  const [pdf, setPdf] = useState<PdfFileRecord | null>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [placeholderRatio, setPlaceholderRatio] = useState(11 / 8.5)
  const [highlights, setHighlights] = useState<PdfHighlight[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [containerWidth, setContainerWidth] = useState(0)
  const [active, setActive] = useState<{
    highlight: PdfHighlight
    isNew: boolean
  } | null>(null)
  const [failed, setFailed] = useState<PendingHighlight | null>(null)
  const [take, setTake] = useState('')
  const [noteIdeas, setNoteIdeas] = useState<NotePill[]>([])
  const [notePiles, setNotePiles] = useState<NotePill[]>([])

  const pagesRef = useRef<HTMLDivElement | null>(null)
  const highlightsRef = useRef<PdfHighlight[]>([])
  highlightsRef.current = highlights
  const activeRef = useRef(active)
  activeRef.current = active
  const takeRef = useRef('')
  takeRef.current = take
  const savedTakeRef = useRef('')
  const barTouchedRef = useRef(false)
  const savingRef = useRef(false)
  const handledKeyRef = useRef<string | null>(null)
  const settleTimerRef = useRef<number | null>(null)

  props.setPageTitle(pdf?.filename || 'PDF')

  useEffect(() => {
    let cancelled = false
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null
    setLoading(true)
    setLoadError('')
    ;(async () => {
      try {
        const [record, saved] = await Promise.all([
          db.getPdf(id),
          db.listPdfHighlights(id),
        ])
        if (cancelled) return
        if (!record) throw new Error('PDF not found.')
        setPdf(record)
        setHighlights(saved)
        // Range requests: PDF.js fetches pages as needed instead of
        // downloading the whole file before page 1 can render.
        loadingTask = pdfjs.getDocument({
          url: db.pdfFileUrl(id),
          withCredentials: true,
        })
        const loaded = await loadingTask.promise
        if (cancelled) return
        setDoc(loaded)
        setPageCount(loaded.numPages)
        const first = await loaded.getPage(1)
        const viewport = first.getViewport({ scale: 1 })
        if (!cancelled) setPlaceholderRatio(viewport.height / viewport.width)
        if (record.pageCount !== loaded.numPages) {
          db.updatePdfPageCount(id, loaded.numPages).catch(() => {})
        }
      } catch (error: any) {
        if (!cancelled) {
          setLoadError(
            error?.response?.data?.message ||
              error?.message ||
              'Could not load this PDF.',
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      void loadingTask?.destroy()
    }
  }, [id])

  // Fit-width by default: page width follows the container, capped.
  useEffect(() => {
    const element = pagesRef.current
    if (!element) return
    const measure = () =>
      setContainerWidth(Math.min(MAX_PAGE_WIDTH, element.clientWidth - 24))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [doc])

  const cssWidth = Math.max(0, Math.round(containerWidth * zoom))

  const flushTake = useCallback(async () => {
    const current = activeRef.current
    if (!current?.highlight.note) return
    const value = takeRef.current.trim()
    if (value === savedTakeRef.current) return
    savedTakeRef.current = value
    try {
      await db.updateRecord(db.types.note, current.highlight.note, {
        take: value,
      })
    } catch {
      // Toasted by the Database interceptor.
    }
  }, [])

  const openBar = useCallback((highlight: PdfHighlight, isNew: boolean) => {
    setTake(highlight.take || '')
    savedTakeRef.current = highlight.take || ''
    setNoteIdeas(highlight.ideas || [])
    setNotePiles(highlight.piles || [])
    barTouchedRef.current = false
    setActive({ highlight, isNew })
  }, [])

  const dismissBar = useCallback(() => {
    void flushTake()
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    barTouchedRef.current = false
  }, [flushTake])

  const createHighlight = useCallback(
    async (pending: PendingHighlight) => {
      if (savingRef.current) return
      savingRef.current = true
      setFailed(null)
      if (activeRef.current) await flushTake()
      // Optimistic overlay: the mark shows before the server answers.
      const temp: PdfHighlight = {
        _id: `temp-${Date.now()}`,
        note: '',
        page: pending.page,
        rects: pending.rects,
        quote: pending.quote,
      }
      setHighlights(prev => [...prev, temp])
      try {
        const { highlight, existed } = await db.createPdfHighlight(id, pending)
        window.getSelection()?.removeAllRanges()
        if (!highlight) throw new Error('Highlight was not saved.')
        setHighlights(prev => [
          ...prev.filter(h => h._id !== temp._id && h._id !== highlight._id),
          highlight,
        ])
        if (existed) {
          // Same passage already highlighted: open it, no new Note.
          const known = highlightsRef.current.find(h => h._id === highlight._id)
          openBar(known || highlight, false)
        } else {
          openBar(highlight, true)
        }
      } catch {
        setHighlights(prev => prev.filter(h => h._id !== temp._id))
        setFailed(pending)
      } finally {
        savingRef.current = false
      }
    },
    [id, flushTake, openBar],
  )

  // A settled selection inside one page becomes a highlight at once.
  // (Cross-page selections anchor to the start page only — a v1
  // limit; the quote still carries the full selected text.)
  const settleSelection = useCallback(() => {
    const activeElement = document.activeElement
    if (activeElement?.closest('.article-selection-bar')) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return
    }
    const range = selection.getRangeAt(0)
    const startElement =
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement
    const pageElement = startElement?.closest('.pdf-page') as HTMLElement | null
    if (!pageElement || !pagesRef.current?.contains(pageElement)) return
    const page = Number(pageElement.dataset.page)
    const quote = cleanQuote(selection.toString())
    if (!page || quote.length < 2) return
    const rects = normalizeRects(
      Array.from(range.getClientRects()),
      pageElement.getBoundingClientRect(),
    )
    if (rects.length === 0) return
    const key = `${page}\u0000${quote}\u0000${JSON.stringify(rects)}`
    if (handledKeyRef.current === key) return
    handledKeyRef.current = key
    const existing = highlightsRef.current.find(
      h => h.page === page && h.quote === quote,
    )
    if (existing) {
      window.getSelection()?.removeAllRanges()
      openBar(existing, false)
      return
    }
    void createHighlight({ page, rects, quote })
  }, [createHighlight, openBar])

  const scheduleSettle = useCallback(
    (delay: number) => {
      if (settleTimerRef.current != null) {
        window.clearTimeout(settleTimerRef.current)
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        settleSelection()
      }, delay)
    },
    [settleSelection],
  )

  useEffect(() => {
    const onSelectionChange = () => scheduleSettle(500)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (settleTimerRef.current != null) {
        window.clearTimeout(settleTimerRef.current)
      }
    }
  }, [scheduleSettle])

  const deleteActive = useCallback(async () => {
    const current = activeRef.current
    if (!current) return
    try {
      await db.deletePdfHighlight(id, current.highlight._id)
    } catch {
      // Toasted by the Database interceptor; bar stays for retry.
      return
    }
    setHighlights(prev => prev.filter(h => h._id !== current.highlight._id))
    handledKeyRef.current = null
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    showToast({
      kind: 'success',
      message: current.isNew ? 'Highlight undone.' : 'Highlight deleted.',
    })
  }, [id])

  // Cmd/Ctrl+Z undoes a just-made highlight while the bar is up;
  // Escape dismisses. Same as the article reader.
  useEffect(() => {
    if (!active && !failed) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (
        active?.isNew &&
        !typing &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'z'
      ) {
        event.preventDefault()
        void deleteActive()
      } else if (event.key === 'Escape' && !typing) {
        if (active) dismissBar()
        else setFailed(null)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [active, failed, deleteActive, dismissBar])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      if (!barTouchedRef.current) dismissBar()
    }, BAR_IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [active, dismissBar])

  // Ideas/piles on the highlight's Note, same pill ops as the
  // article reader. Optimistic; reverted if the server refuses.
  const notePillOps = (kind: 'pile' | 'idea') => {
    const noteId = active?.highlight.note
    const value = kind === 'pile' ? notePiles : noteIdeas
    const setValue = kind === 'pile' ? setNotePiles : setNoteIdeas
    return {
      addExisting: (item: { _id?: string; name?: string | null }) => {
        if (!noteId || !item._id) return
        barTouchedRef.current = true
        const pill = { _id: item._id, name: item.name || '' }
        if (value.some(p => p._id === pill._id)) return
        setValue(prev => [...prev, pill])
        db.addLinkToRecord(kind, pill._id, db.types.note, noteId)?.catch(() => {
          setValue(prev => prev.filter(p => p._id !== pill._id))
        })
      },
      createNew: (name: string) => {
        if (!noteId) return
        barTouchedRef.current = true
        db.createAndLinkToRecord(kind, name, db.types.note, noteId)
          .then(response => {
            const note = response?.data?.data ?? response?.data ?? {}
            const list = kind === 'pile' ? note.piles : note.ideas
            const found = Array.isArray(list)
              ? list.find(
                  (x: any) =>
                    x &&
                    typeof x === 'object' &&
                    String(x.name || '').toLowerCase() === name.toLowerCase(),
                )
              : null
            if (found?._id) {
              setValue(prev =>
                prev.some(p => p._id === found._id)
                  ? prev
                  : [...prev, { _id: found._id, name: found.name || name }],
              )
            }
          })
          .catch(() => {})
      },
      remove: (itemId: string) => {
        if (!noteId) return
        barTouchedRef.current = true
        const removed = value.find(p => p._id === itemId)
        setValue(prev => prev.filter(p => p._id !== itemId))
        db.removeFromRecord(kind, itemId, db.types.note, noteId).catch(() => {
          if (removed) setValue(prev => [...prev, removed])
        })
      },
    }
  }

  const onPagesClick = (event: React.MouseEvent) => {
    if (window.getSelection()?.isCollapsed === false) return
    const pageElement = (event.target as Element).closest?.(
      '.pdf-page',
    ) as HTMLElement | null
    if (!pageElement) return
    const bounds = pageElement.getBoundingClientRect()
    const hit = highlightAtPoint(
      highlightsRef.current,
      Number(pageElement.dataset.page),
      (event.clientX - bounds.left) / bounds.width,
      (event.clientY - bounds.top) / bounds.height,
    )
    if (hit && !String(hit._id).startsWith('temp-')) {
      if (activeRef.current?.highlight._id !== hit._id) void flushTake()
      openBar(hit, false)
    }
  }

  if (loading && !pdf) return <p className="articles-empty">Loading…</p>
  if (loadError || !pdf) {
    return (
      <div className="article">
        <p className="articles-empty">{loadError || 'PDF not found.'}</p>
      </div>
    )
  }

  const work = pdf.workRecords?.[0]
  return (
    <div className="pdf-reader">
      <div className="pdf-header">
        {work ? (
          <Link className="button compact" to={`/work/${work._id}`}>
            {work.name || 'Work'}
          </Link>
        ) : null}
        <span className="pdf-filename" title={pdf.filename}>
          {pdf.filename}
        </span>
        <span className="pdf-page-indicator">
          {pageCount ? `Page ${currentPage} of ${pageCount}` : 'Opening…'}
        </span>
        <span className="pdf-zoom">
          <button
            className="button compact"
            aria-label="Zoom out"
            onClick={() => setZoom(z => Math.max(MIN_ZOOM, z / 1.2))}
          >
            −
          </button>
          <button
            className="button compact"
            aria-label="Fit width"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="button compact"
            aria-label="Zoom in"
            onClick={() => setZoom(z => Math.min(MAX_ZOOM, z * 1.2))}
          >
            +
          </button>
        </span>
        <a
          className="button compact"
          href={db.pdfFileUrl(id)}
          target="_blank"
          rel="noreferrer"
        >
          Original
        </a>
      </div>

      <div
        ref={pagesRef}
        className="pdf-pages"
        onMouseUp={() => scheduleSettle(50)}
        onTouchEnd={() => scheduleSettle(300)}
        onClick={onPagesClick}
      >
        {doc && cssWidth > 0
          ? Array.from({ length: pageCount }, (_, i) => i + 1).map(pageNumber => (
              <PdfPage
                key={`${pageNumber}-${cssWidth}`}
                doc={doc}
                pageNumber={pageNumber}
                cssWidth={cssWidth}
                placeholderRatio={placeholderRatio}
                highlights={highlights.filter(h => h.page === pageNumber)}
                onVisible={setCurrentPage}
              />
            ))
          : null}
      </div>

      {failed ? (
        <div
          className="article-selection-bar"
          role="toolbar"
          aria-label="Highlight failed"
        >
          <span>Highlight failed.</span>
          <span className="article-selection-text">
            {failed.quote.length > 90
              ? failed.quote.slice(0, 90) + '…'
              : failed.quote}
          </span>
          <button
            className="button compact"
            onClick={() => void createHighlight(failed)}
          >
            Retry
          </button>
          <button className="button compact" onClick={() => setFailed(null)}>
            Dismiss
          </button>
        </div>
      ) : active ? (
        <div
          className="article-selection-bar"
          role="toolbar"
          aria-label="Highlighted"
          onFocus={() => {
            barTouchedRef.current = true
          }}
        >
          <span className="article-highlighted-label">
            Highlighted · p. {active.highlight.page}
          </span>
          <button className="button compact" onClick={() => void deleteActive()}>
            {active.isNew ? 'Undo' : 'Delete'}
          </button>
          {active.highlight.note ? (
            <Link to={`/note/${active.highlight.note}`}>Note</Link>
          ) : null}
          <span className="article-selection-text">
            {active.highlight.quote.length > 90
              ? active.highlight.quote.slice(0, 90) + '…'
              : active.highlight.quote}
          </span>
          <input
            type="text"
            className="article-take-input"
            placeholder="Add a take…"
            aria-label="Take"
            value={take}
            onChange={event => {
              barTouchedRef.current = true
              setTake(event.target.value)
            }}
            onBlur={() => void flushTake()}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                void flushTake()
                dismissBar()
              }
            }}
          />
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Ideas</span>
            <IdeasPillList
              value={noteIdeas}
              onAddExisting={notePillOps('idea').addExisting}
              onCreateNew={notePillOps('idea').createNew}
              onRemove={notePillOps('idea').remove}
              inputId="pdf-highlight-idea"
              dontAutofocus
            />
          </div>
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Piles</span>
            <PilesPillList
              value={notePiles}
              onAddExisting={notePillOps('pile').addExisting}
              onCreateNew={notePillOps('pile').createNew}
              onRemove={notePillOps('pile').remove}
              inputId="pdf-highlight-pile"
              dontAutofocus
              compact
            />
          </div>
          <button className="button compact" onClick={dismissBar}>
            Done
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default Pdf
