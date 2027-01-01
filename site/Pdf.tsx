import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
// The worker is NOT bundled by Parcel: its optimizer mangles the
// worker's private class fields and the worker dies at startup.
// scripts/copy-pdf-worker.js copies it into dist byte-identical,
// version-stamped; keep this name in sync with that script.
import { version as pdfjsVersion } from 'pdfjs-dist/package.json'
import * as db from './Database'
import type { PdfFileRecord, PdfHighlight } from './Database'
import {
  INK_STROKE_WIDTH,
  appendPieceText,
  cleanQuote,
  exciseAppended,
  groupHighlightsByNote,
  highlightAtPoint,
  isSelectionDuplicate,
  normalizeRects,
  simplifyStroke,
  strokeBoundsRect,
  strokeLength,
} from './pdfSelection'
import type { PinPiece } from './pdfSelection'
import {
  chooseResumePosition,
  clampPage,
  findMatchesOnPage,
  flattenOutline,
  parsePageInput,
  parseStoredPosition,
  positionKey,
  serializePosition,
} from './pdfReader'
import type { OutlineEntry, SearchItem, SearchMatch } from './pdfReader'
import IdeasPillList from './IdeasPillList'
import PilesPillList from './PilesPillList'
import { showToast } from './Toast'
import { isPlainLeftClick, titleWithNick } from './utils'
import {
  isEditingFocus,
  publishIfChanged,
  publishIfChangedValue,
  useSilentPoll,
} from './silentRefresh'

pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.${pdfjsVersion}.js`

// How long the post-highlight bar stays up untouched, as in the
// article reader. Any interaction cancels the idle dismiss.
const BAR_IDLE_MS = 15000
// Reading column, not full width: fit-width means this cap,
// centered with backdrop either side. Zoom can exceed it.
const MAX_PAGE_WIDTH = 760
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
  flashRects: db.PdfRect[]
  searchRects: db.PdfRect[]
  flashKey: number
  ocrRect: db.PdfRect | null
  // The stroke being drawn right now, painted live.
  inkPreview: db.PdfStroke | null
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
          }
        }
      },
      { rootMargin: '900px 0px', threshold: [0] },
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
        // Baked-in annotations (old highlights) must not paint over
        // the page; Commonplace overlay marks are the record.
        annotationMode: pdfjs.AnnotationMode.DISABLE,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      })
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
        {highlights
          .filter(highlight => highlight.kind !== 'ink')
          .map(highlight =>
            highlight.rects.map((rect, i) => (
            <div
              key={`${highlight._id}-${i}`}
              className={
                'pdf-highlight-rect' +
                (highlight.kind === 'ocr' ? ' pdf-highlight-ocr' : '') +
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
      {highlights.some(h => h.kind === 'ink' && h.strokes?.length) ||
      props.inkPreview ? (
        <svg
          className="pdf-ink-layer"
          aria-hidden="true"
          viewBox={`0 0 1000 ${Math.round(1000 * ratio)}`}
          preserveAspectRatio="none"
        >
          {highlights
            .filter(h => h.kind === 'ink' && h.strokes?.length)
            .flatMap(highlight =>
              (highlight.strokes || []).map((stroke, i) => (
                <polyline
                  key={`${highlight._id}-${i}`}
                  className={
                    'pdf-ink-stroke' +
                    (String(highlight._id).startsWith('temp-')
                      ? ' pdf-ink-pending'
                      : '')
                  }
                  points={stroke.points
                    .map(
                      point =>
                        `${point.x * 1000},${point.y * 1000 * ratio}`,
                    )
                    .join(' ')}
                  strokeWidth={stroke.width * 1000}
                />
              )),
            )}
          {props.inkPreview ? (
            <polyline
              className="pdf-ink-stroke pdf-ink-preview"
              points={props.inkPreview.points
                .map(point => `${point.x * 1000},${point.y * 1000 * ratio}`)
                .join(' ')}
              strokeWidth={props.inkPreview.width * 1000}
            />
          ) : null}
        </svg>
      ) : null}
      {props.searchRects.length ? (
        <div className="pdf-highlight-layer" aria-hidden="true">
          {props.searchRects.map((rect, i) => (
            <div
              key={`s-${i}`}
              className="pdf-search-rect"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          ))}
        </div>
      ) : null}
      {props.flashRects.length ? (
        <div
          key={props.flashKey}
          className="pdf-highlight-layer"
          aria-hidden="true"
        >
          {props.flashRects.map((rect, i) => (
            <div
              key={`f-${i}`}
              className="pdf-flash-rect"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          ))}
        </div>
      ) : null}
      {props.ocrRect ? (
        <div
          className="pdf-ocr-select-rect"
          aria-hidden="true"
          style={{
            left: `${props.ocrRect.x * 100}%`,
            top: `${props.ocrRect.y * 100}%`,
            width: `${props.ocrRect.w * 100}%`,
            height: `${props.ocrRect.h * 100}%`,
          }}
        />
      ) : null}
      <div ref={textRef} className="textLayer pdf-text-layer" />
      <span className="pdf-page-number">{pageNumber}</span>
    </div>
  )
}

// Read a PDF in place: select text, get a highlight + Note at once,
// same bar as the article reader (take / ideas / piles / undo).
function Pdf(props: any) {
  const { id = '' } = useParams()
  // Deep link from a Note's page chip: ?page=N&highlight=<anchorId>
  const [searchParams] = useSearchParams()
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
  const [authorLine, setAuthorLine] = useState('')
  const [pageInput, setPageInput] = useState('')
  const [fitMode, setFitMode] = useState<'width' | 'page'>('width')
  const [panel, setPanel] = useState<'none' | 'highlights' | 'contents'>('none')
  const [outline, setOutline] = useState<OutlineEntry[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([])
  const [searchIndex, setSearchIndex] = useState(0)
  const [searching, setSearching] = useState(false)
  const [flash, setFlash] = useState<{
    page: number
    rects: db.PdfRect[]
    key: number
  } | null>(null)
  const [noTextLayer, setNoTextLayer] = useState(false)
  const [ocrMode, setOcrMode] = useState(false)
  const [ocrDrag, setOcrDrag] = useState<{
    page: number
    rect: db.PdfRect
  } | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrFailed, setOcrFailed] = useState<{
    page: number
    rect: db.PdfRect
    noteId?: string
    message: string
  } | null>(null)
  const [ocrText, setOcrText] = useState('')
  const [ocrPreview, setOcrPreview] = useState('')
  // Freehand ink: Draw mode turns page drags into strokes. Strokes
  // on one page join a single mark (one Note) until Done, Draw off,
  // or a stroke on another page starts the next mark.
  const [inkMode, setInkMode] = useState(false)
  const [inkPreview, setInkPreview] = useState<{
    page: number
    stroke: db.PdfStroke
  } | null>(null)
  const [workPdfs, setWorkPdfs] = useState<PdfFileRecord[]>([])
  const [workNick, setWorkNick] = useState('')
  const navigate = useNavigate()
  // Pin-to-append: while pinned, selections and OCR captures append
  // to this one Note (cross-page / cross-column quotes).
  const [pinned, setPinned] = useState<{
    noteId: string
    text: string
    pieces: PinPiece[]
  } | null>(null)
  const [resumedPage, setResumedPage] = useState(0)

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
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const textCacheRef = useRef<Map<number, SearchItem[]>>(new Map())
  const searchRunRef = useRef(0)
  const restoredRef = useRef(false)
  // Reading position sync: the server's copy as loaded with the
  // record, and the latest local save not yet confirmed by the
  // server (kept across a PDF switch so its flush names its own id).
  const serverPositionRef = useRef<PdfFileRecord['readingPosition']>(null)
  const pendingPositionRef = useRef<{
    id: string
    page: number
    updatedAt: number
  } | null>(null)
  const positionTimerRef = useRef(0)
  // A programmatic jump that must not re-stamp the position
  // (resume, zoom anchor): the scroll it causes is not reading.
  const programmaticPageRef = useRef<{ page: number; until: number } | null>(
    null,
  )
  const ocrDragRef = useRef<{
    page: number
    startX: number
    startY: number
    rect: db.PdfRect
    // Page bounds at drag start: pointer capture retargets move
    // events to the container, so the page element cannot be
    // re-found from event.target during the drag.
    bounds: { left: number; top: number; width: number; height: number }
  } | null>(null)
  const inkDragRef = useRef<{
    page: number
    points: db.PdfPoint[]
    bounds: { left: number; top: number; width: number; height: number }
  } | null>(null)
  // The mark further strokes join, once its anchor exists.
  const inkSessionRef = useRef<{ highlightId: string; page: number } | null>(
    null,
  )
  // Strokes drawn while the first stroke's create is in flight.
  const inkQueuedRef = useRef<db.PdfStroke[]>([])
  const inkCreatingRef = useRef(false)
  const ocrBlobRef = useRef<Blob | null>(null)
  const ocrTokenRef = useRef(0)
  const ocrTextRef = useRef('')
  const pinIntentRef = useRef(false)
  const noteIdeasRef = useRef<NotePill[]>([])
  const notePilesRef = useRef<NotePill[]>([])
  ocrTextRef.current = ocrText
  noteIdeasRef.current = noteIdeas
  notePilesRef.current = notePiles
  const pinnedRef = useRef(pinned)
  pinnedRef.current = pinned
  const panelCycleRef = useRef<Map<string, number>>(new Map())
  const lastSelectionRef = useRef<{
    page: number
    quote: string
    rects: db.PdfRect[]
    at: number
  } | null>(null)
  const currentPageRef = useRef(1)
  currentPageRef.current = currentPage
  const pageCountRef = useRef(0)
  pageCountRef.current = pageCount

  // Page title is the Work, as on the Work/Read pages.
  props.setPageTitle(
    pdf?.workRecords?.[0]?.name
      ? titleWithNick(pdf.workRecords[0].name, workNick)
      : pdf?.filename || 'PDF',
  )

  useEffect(() => {
    let cancelled = false
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null
    setLoading(true)
    setLoadError('')
    // Switching PDFs in place resumes the new one too.
    restoredRef.current = false
    setResumedPage(0)
    serverPositionRef.current = null
    ;(async () => {
      try {
        const [record, saved] = await Promise.all([
          db.getPdf(id),
          db.listPdfHighlights(id),
        ])
        if (cancelled) return
        if (!record) throw new Error('PDF not found.')
        setPdf(record)
        serverPositionRef.current = record.readingPosition ?? null
        setHighlights(saved)
        // Range requests: PDF.js fetches pages as needed instead of
        // downloading the whole file before page 1 can render.
        loadingTask = pdfjs.getDocument({
          url: db.pdfFileUrl(id),
          withCredentials: true,
          // Runtime assets copied byte-identical by
          // scripts/copy-pdf-worker.js. Without the wasm decoders,
          // JBIG2/JPEG2000 scanned pages render blank; without
          // standard fonts/cMaps, non-embedded fonts drop glyphs.
          wasmUrl: `/pdfjs-${pdfjsVersion}/wasm/`,
          standardFontDataUrl: `/pdfjs-${pdfjsVersion}/standard_fonts/`,
          cMapUrl: `/pdfjs-${pdfjsVersion}/cmaps/`,
          cMapPacked: true,
          iccUrl: `/pdfjs-${pdfjsVersion}/iccs/`,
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
        loaded
          .getOutline()
          .then(items => {
            if (!cancelled) setOutline(flattenOutline(items as any))
          })
          .catch(() => {})
        // Scanned PDFs have no text layer: highlighting and search
        // cannot work. Check the first pages before saying so.
        ;(async () => {
          let chars = 0
          for (let n = 1; n <= Math.min(3, loaded.numPages); n++) {
            const pg = await loaded.getPage(n)
            const content = await pg.getTextContent()
            chars += content.items.reduce(
              (sum: number, item: any) => sum + (item.str?.length || 0),
              0,
            )
          }
          if (!cancelled && chars < 20) setNoTextLayer(true)
        })().catch(() => {})
        const workId = record.workRecords?.[0]?._id
        if (workId) {
          db.listPdfsForWork(workId)
            .then(list => { if (!cancelled) setWorkPdfs(list) })
            .catch(() => {})
          db.getWorkNick(workId)
            .then(r => { if (!cancelled) setWorkNick(r.data?.data?.key || '') })
            .catch(() => {})
          db.getInfo('work', workId)
            .then(response => {
              const work = response.data?.data ?? response.data ?? {}
              const names = (work.authors || [])
                .map((a: any) => a?.name)
                .filter(Boolean)
              if (!cancelled && names.length) setAuthorLine(names.join(', '))
            })
            .catch(() => {})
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

  // Silent auto-refresh (#530): highlights made on another
  // client publish only on change. Skipped while the
  // highlight editor, ink, OCR, search, or a text selection
  // is active; page/zoom/position are never touched.
  useSilentPoll(async () => {
    if (
      active || inkMode || ocrMode || ocrBusy || searchOpen ||
      isEditingFocus() || window.getSelection()?.toString()
    ) {
      return
    }
    const saved = await db.listPdfHighlights(id)
    publishIfChanged(setHighlights, saved)
    const record = await db.getPdf(id)
    if (record) {
      // Own page turns write readingPosition; keep the loaded
      // one so position writes never republish the record.
      setPdf(prev =>
        prev && prev._id === record._id
          ? publishIfChangedValue(prev, {
              ...record,
              readingPosition: prev.readingPosition,
            })
          : prev,
      )
    }
  })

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

  const fitPageWidth = Math.round(
    Math.min(
      containerWidth,
      Math.max(200, window.innerHeight - 190) / placeholderRatio,
    ),
  )
  const baseWidth = fitMode === 'page' ? fitPageWidth : containerWidth
  const cssWidth = Math.max(0, Math.round(baseWidth * zoom))

  const scrollOffset = useCallback(() => {
    const toolbar = toolbarRef.current?.offsetHeight || 48
    return 60 + toolbar + 10
  }, [])

  // Save where reading stopped: stamped copy in this browser at
  // once, server copy debounced. A failed server write keeps the
  // pending save for the next attempt (and the hide/unload flush);
  // the local copy stands either way, so the position is not lost.
  const savePosition = useCallback(
    (page: number, fraction?: number) => {
      const updatedAt = Date.now()
      try {
        localStorage.setItem(
          positionKey(id),
          serializePosition(page, updatedAt, fraction),
        )
      } catch {}
      pendingPositionRef.current = { id, page, updatedAt }
      window.clearTimeout(positionTimerRef.current)
      positionTimerRef.current = window.setTimeout(() => {
        const pending = pendingPositionRef.current
        if (!pending) return
        db.updatePdfReadingPosition(pending.id, pending.page, pending.updatedAt)
          .then(() => {
            if (pendingPositionRef.current?.updatedAt === pending.updatedAt) {
              pendingPositionRef.current = null
            }
          })
          .catch(() => {})
      }, 800)
    },
    [id],
  )

  // Closing or backgrounding the reader must not drop a save still
  // inside its debounce window.
  useEffect(() => {
    const flush = () => {
      const pending = pendingPositionRef.current
      if (!pending) return
      pendingPositionRef.current = null
      window.clearTimeout(positionTimerRef.current)
      db.flushPdfReadingPosition(pending.id, pending.page, pending.updatedAt)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  const goToPage = useCallback(
    (
      page: number,
      flashRects?: db.PdfRect[],
      // Resuming and zoom re-anchoring move the view without
      // reading there: they must not re-stamp the position, or
      // merely opening the PDF would outrank a device that is
      // actively reading it.
      { save = true, fraction }: { save?: boolean; fraction?: number } = {},
    ) => {
      const target = clampPage(page, pageCountRef.current || 1)
      const element = pagesRef.current?.querySelector(
        `[data-page="${target}"]`,
      ) as HTMLElement | null
      if (element) {
        const rect = element.getBoundingClientRect()
        const top =
          rect.top +
          window.scrollY -
          scrollOffset() +
          (fraction != null ? fraction * rect.height : 0)
        window.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
      }
      setCurrentPage(target)
      if (save) {
        programmaticPageRef.current = null
        savePosition(target, fraction)
      } else {
        programmaticPageRef.current = {
          page: target,
          until: Date.now() + 1500,
        }
      }
      if (flashRects?.length) {
        setFlash({ page: target, rects: flashRects, key: Date.now() })
      }
    },
    [scrollOffset, savePosition],
  )

  // Current page follows scroll; position is saved for resume.
  useEffect(() => {
    if (!doc) return
    let frame = 0
    let saveTimer = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // The page filling most of the viewport below the toolbar
        // is the current page.
        const top = scrollOffset()
        let current = currentPageRef.current
        let best = 0
        let currentRect: DOMRect | null = null
        pagesRef.current
          ?.querySelectorAll<HTMLElement>('.pdf-page')
          .forEach(element => {
            const rect = element.getBoundingClientRect()
            const visible =
              Math.min(rect.bottom, window.innerHeight) -
              Math.max(rect.top, top)
            if (visible > best) {
              best = visible
              current = Number(element.dataset.page) || current
              currentRect = rect
            }
          })
        // Exact within-page spot for refresh, saved with the page.
        const fraction =
          currentRect && (currentRect as DOMRect).height > 0
            ? Math.min(
                1,
                Math.max(
                  0,
                  (top - (currentRect as DOMRect).top) /
                    (currentRect as DOMRect).height,
                ),
              )
            : undefined
        if (current !== currentPageRef.current) setCurrentPage(current)
        window.clearTimeout(saveTimer)
        saveTimer = window.setTimeout(() => {
          // No save before resume has run, and none for the scroll
          // a resume/zoom jump itself caused.
          if (!restoredRef.current) return
          const programmatic = programmaticPageRef.current
          if (
            programmatic &&
            programmatic.page === current &&
            Date.now() < programmatic.until
          ) {
            return
          }
          savePosition(current, fraction)
        }, 150)
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
      window.clearTimeout(saveTimer)
    }
  }, [doc, savePosition, scrollOffset])

  // Resume where reading stopped — unless a page chip deep-linked
  // here, which wins and flashes its mark. The server copy and
  // this browser's copy are compared by stamp, latest wins, so
  // reading on another device resumes here; a newer local copy
  // (including a pre-sync one the server has never seen) is
  // pushed up with its own stamp. Resuming does not re-stamp:
  // opening the PDF must not outrank a device actively reading it,
  // and nothing polls, so a position saved elsewhere mid-session
  // never yanks this reader — it applies on next open.
  useEffect(() => {
    if (!doc || cssWidth <= 0 || restoredRef.current) return
    restoredRef.current = true
    const linkedPage = Number(searchParams.get('page'))
    if (Number.isFinite(linkedPage) && linkedPage >= 1) {
      const anchorId = searchParams.get('highlight')
      const anchor =
        highlightsRef.current.find(h => String(h._id) === anchorId) ??
        highlightsRef.current.find(h => h.page === linkedPage)
      requestAnimationFrame(() =>
        goToPage(anchor?.page ?? linkedPage, anchor?.rects),
      )
      return
    }
    let local = null
    try {
      local = parseStoredPosition(
        localStorage.getItem(positionKey(id)),
        pageCount,
      )
    } catch {}
    const choice = chooseResumePosition(
      local,
      serverPositionRef.current,
      pageCount,
    )
    if (choice.pushLocal) {
      db.updatePdfReadingPosition(id, choice.page, choice.updatedAt).catch(
        () => {},
      )
    }
    if (choice.source !== 'none') {
      // Keep this browser's copy in step with the winner, stamp
      // included, so the next open compares honestly.
      try {
        localStorage.setItem(
          positionKey(id),
          serializePosition(choice.page, choice.updatedAt, choice.fraction),
        )
      } catch {}
    }
    if (choice.page > 1 || (choice.fraction ?? 0) > 0) {
      setResumedPage(choice.page)
      const resume = () =>
        goToPage(choice.page, undefined, {
          save: false,
          fraction: choice.fraction,
        })
      requestAnimationFrame(resume)
      // Pages render lazily and placeholders settle to real
      // heights; re-anchor once, inside the programmatic window.
      window.setTimeout(resume, 600)
    }
  }, [doc, cssWidth, id, pageCount, goToPage, searchParams])

  // Zoom keeps the current page anchored under the toolbar.
  const anchorPageRef = useRef<number | null>(null)
  useEffect(() => {
    if (anchorPageRef.current == null || cssWidth <= 0) return
    const page = anchorPageRef.current
    anchorPageRef.current = null
    requestAnimationFrame(() => goToPage(page, undefined, { save: false }))
  }, [cssWidth, goToPage])
  const applyZoom = useCallback((next: number) => {
    anchorPageRef.current = currentPageRef.current
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)))
  }, [])

  const pageTextItems = useCallback(
    async (pageNumber: number): Promise<SearchItem[]> => {
      const cached = textCacheRef.current.get(pageNumber)
      if (cached) return cached
      if (!doc) return []
      const page = await doc.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const items: SearchItem[] = []
      for (const item of content.items as any[]) {
        if (!item.str) continue
        const tx = pdfjs.Util.transform(viewport.transform, item.transform)
        const fontHeight = Math.hypot(tx[2], tx[3]) || item.height || 10
        items.push({
          str: item.str,
          rect: {
            x: tx[4] / viewport.width,
            y: (tx[5] - fontHeight) / viewport.height,
            w: (item.width || 0) / viewport.width,
            h: fontHeight / viewport.height,
          },
        })
      }
      textCacheRef.current.set(pageNumber, items)
      return items
    },
    [doc],
  )

  // Search extracts text in background chunks; matches appear as
  // they are found and reading never blocks.
  const runSearch = useCallback(
    async (query: string) => {
      const run = ++searchRunRef.current
      setSearchMatches([])
      setSearchIndex(0)
      if (query.trim().length < 2 || !doc) {
        setSearching(false)
        return
      }
      setSearching(true)
      const found: SearchMatch[] = []
      for (let start = 1; start <= pageCount; start += 8) {
        const batch = await Promise.all(
          Array.from(
            { length: Math.min(8, pageCount - start + 1) },
            (_, i) => pageTextItems(start + i),
          ),
        )
        if (searchRunRef.current !== run) return
        batch.forEach((items, i) => {
          found.push(...findMatchesOnPage(start + i, items, query))
        })
        setSearchMatches([...found])
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      if (searchRunRef.current === run) setSearching(false)
    },
    [doc, pageCount, pageTextItems],
  )

  const jumpToMatch = useCallback(
    (index: number) => {
      if (!searchMatches.length) return
      const wrapped =
        ((index % searchMatches.length) + searchMatches.length) %
        searchMatches.length
      setSearchIndex(wrapped)
      const match = searchMatches[wrapped]
      goToPage(match.page, match.rects)
    },
    [searchMatches, goToPage],
  )

  const openOutlineEntry = useCallback(
    async (entry: OutlineEntry) => {
      if (!doc || !entry.dest) return
      try {
        const dest =
          typeof entry.dest === 'string'
            ? await doc.getDestination(entry.dest)
            : (entry.dest as any[])
        if (!dest?.[0]) return
        const index =
          typeof dest[0] === 'number'
            ? dest[0]
            : await doc.getPageIndex(dest[0])
        goToPage(index + 1)
        setPanel('none')
      } catch {}
    },
    [doc, goToPage],
  )

  const addPageNote = useCallback(async () => {
    const workId = pdf?.workRecords?.[0]?._id
    if (!workId) return
    try {
      const note = await db.createNoteForWorkPage(
        workId,
        currentPageRef.current,
      )
      if (note?._id) {
        showToast({
          kind: 'success',
          message: `Note created for page ${currentPageRef.current}.`,
        })
        window.open(`/note/${note._id}/edit`, '_blank')
      }
    } catch {}
  }, [pdf])

  const flushTake = useCallback(async () => {
    const current = activeRef.current
    if (!current?.highlight.note) return
    const value = takeRef.current.trim()
    if (value === savedTakeRef.current) return
    savedTakeRef.current = value
    // Keep the panel/active copy in step, so typed marginalia shows
    // under the mark without a reload.
    setHighlights(prev =>
      prev.map(h =>
        String(h.note) === String(current.highlight.note)
          ? { ...h, take: value }
          : h,
      ),
    )
    setActive(prev =>
      prev && String(prev.highlight.note) === String(current.highlight.note)
        ? { ...prev, highlight: { ...prev.highlight, take: value } }
        : prev,
    )
    try {
      await db.updateRecord(db.types.note, current.highlight.note, {
        take: value,
      })
    } catch {
      // Toasted by the Database interceptor.
    }
  }, [])

  const openBar = useCallback((highlight: PdfHighlight, isNew: boolean) => {
    setOcrText(highlight.kind === 'ocr' ? highlight.quote || '' : '')
    // Appending to the pinned note: its take/ideas/piles carry over
    // (the new anchor response does not repeat them).
    const appending =
      pinnedRef.current && highlight.note === pinnedRef.current.noteId
    if (!appending || highlight.take) {
      setTake(highlight.take || '')
      savedTakeRef.current = highlight.take || ''
    }
    if (!appending || highlight.ideas) setNoteIdeas(highlight.ideas || [])
    if (!appending || highlight.piles) setNotePiles(highlight.piles || [])
    barTouchedRef.current = false
    setActive({ highlight, isNew })
  }, [])

  const dismissBar = useCallback(() => {
    inkSessionRef.current = null
    void flushTake()
    setOcrPreview('')
    setPinned(null)
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    barTouchedRef.current = false
  }, [flushTake])

  // Pin the active (or a panel) annotation's Note: further
  // selections/OCR append to it. Pieces are rebuilt from the note's
  // existing marks so pinning an old note works after reload.
  const pinNote = useCallback(async (highlight: PdfHighlight) => {
    if (!highlight.note) return
    const group =
      groupHighlightsByNote(highlightsRef.current).find(
        g => g.note === String(highlight.note),
      )?.pieces || [highlight]
    let text = group.map(g => g.quote).filter(Boolean).join('\n\n')
    try {
      const response = await db.getInfo(db.types.note, highlight.note)
      const note = response.data?.data ?? response.data ?? {}
      if (typeof note.text === 'string' && note.text) text = note.text
      if (note.take) {
        setTake(note.take)
        savedTakeRef.current = note.take
      }
    } catch {}
    const pieces: PinPiece[] = []
    let built = ''
    group.forEach((pieceHighlight, i) => {
      if (i === 0) {
        built = pieceHighlight.quote || ''
        pieces.push({
          highlightId: pieceHighlight._id,
          page: pieceHighlight.page,
          quote: pieceHighlight.quote || '',
          kind: pieceHighlight.kind,
          appended: '',
        })
      } else {
        const { text: next, appended } = appendPieceText(
          built,
          pieceHighlight.quote || '',
          pieceHighlight.page,
          group[i - 1].page,
        )
        built = next
        pieces.push({
          highlightId: pieceHighlight._id,
          page: pieceHighlight.page,
          quote: pieceHighlight.quote || '',
          kind: pieceHighlight.kind,
          appended: pieceHighlight.quote ? appended : '',
        })
      }
    })
    setPinned({ noteId: String(highlight.note), text, pieces })
    showToast({
      kind: 'info',
      message:
        'Pinned. Selections, OCR captures, and freehand marks now append to this note, on any page.',
    })
  }, [])

  const unpin = useCallback(() => setPinned(null), [])

  // --- OCR region select -------------------------------------------
  // Drag a rectangle on a page; the region is re-rendered from the
  // PDF at high resolution, attached as an image to a new Note, and
  // read by the existing auto-OCR on upload. The anchor (kind 'ocr')
  // makes it a mark + panel entry like any highlight. This is the
  // path for scans, figures, and broken text layers.
  const cropPageRegion = useCallback(
    async (pageNumber: number, rect: db.PdfRect): Promise<Blob> => {
      if (!doc) throw new Error('PDF not loaded')
      const page = await doc.getPage(pageNumber)
      const base = page.getViewport({ scale: 1 })
      // Aim for a ~1600px-wide crop, 2-4x the PDF's own points.
      let scale = Math.min(
        3,
        Math.max(2, 1400 / Math.max(1, rect.w * base.width)),
      )
      const maxPixels = 16_000_000
      while (base.width * scale * (base.height * scale) > maxPixels) {
        scale *= 0.8
      }
      const viewport = page.getViewport({ scale })
      const full = document.createElement('canvas')
      full.width = Math.floor(viewport.width)
      full.height = Math.floor(viewport.height)
      const fullCtx = full.getContext('2d')
      if (!fullCtx) throw new Error('Canvas unavailable')
      fullCtx.fillStyle = '#fff'
      fullCtx.fillRect(0, 0, full.width, full.height)
      await page.render({ canvas: full, canvasContext: fullCtx, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE })
        .promise
      const crop = document.createElement('canvas')
      crop.width = Math.max(1, Math.round(rect.w * full.width))
      crop.height = Math.max(1, Math.round(rect.h * full.height))
      const cropCtx = crop.getContext('2d')
      if (!cropCtx) throw new Error('Canvas unavailable')
      cropCtx.drawImage(
        full,
        rect.x * full.width,
        rect.y * full.height,
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height,
      )
      const blob = await new Promise<Blob | null>(resolve =>
        crop.toBlob(resolve, 'image/png'),
      )
      if (!blob) throw new Error('Could not encode the cropped image')
      return blob
    },
    [doc],
  )

  const captureOcr = useCallback(
    async (
      pageNumber: number,
      rect: db.PdfRect,
      retry?: { noteId?: string; blob?: Blob },
    ) => {
      const workId = pdf?.workRecords?.[0]?._id
      if (!workId) return
      setOcrFailed(null)
      const pin = pinnedRef.current
      const token = ++ocrTokenRef.current
      let noteId = retry?.noteId || pin?.noteId
      // Bar opens on release, before crop/note/OCR: annotate at
      // once; take/ideas/piles typed now are applied when the
      // Note exists (queued in state, flushed below).
      if (!pin) {
        setTake('')
        savedTakeRef.current = ''
        setNoteIdeas([])
        setNotePiles([])
      }
      setOcrText('')
      setOcrPreview('')
      setOcrBusy(true)
      barTouchedRef.current = true
      setActive({
        highlight: {
          _id: 'temp-ocr',
          note: noteId || '',
          page: pageNumber,
          rects: [rect],
          quote: '',
          kind: 'ocr',
        } as PdfHighlight,
        isNew: true,
      })
      try {
        const blob = retry?.blob || (await cropPageRegion(pageNumber, rect))
        ocrBlobRef.current = blob
        setOcrPreview(URL.createObjectURL(blob))
        if (!noteId) {
          const note = await db.createNoteForWorkPage(workId, pageNumber)
          if (!note?._id) throw new Error('Note was not created')
          noteId = note._id
        }
        if (!noteId) throw new Error('Note was not created')
        // Anchor first, bar immediately: annotate (take/ideas/piles/
        // pin) while OCR runs in the background. The note exists, so
        // edits save against it right away.
        const { highlight } = await db.createPdfHighlight(id, {
          page: pageNumber,
          rects: [rect],
          quote: '',
          kind: 'ocr',
          noteId,
          workId,
          piece: pin ? pin.pieces.length : undefined,
        })
        if (!highlight) throw new Error('OCR mark was not saved')
        setHighlights(prev => [
          ...prev.filter(h => h._id !== highlight._id),
          highlight,
        ])
        if (pin) {
          setPinned({
            noteId: pin.noteId,
            text: pin.text,
            pieces: [
              ...pin.pieces,
              {
                highlightId: highlight._id,
                page: pageNumber,
                quote: '',
                kind: 'ocr',
                appended: '',
              },
            ],
          })
        }
        if (ocrTokenRef.current !== token) {
          // Undone while creating: remove the anchor/note again.
          void db.deletePdfHighlight(id, highlight._id, {
            keepNote: !!pin,
          }).catch(() => {})
          return
        }
        const queuedTake = takeRef.current.trim()
        const queuedIdeas = noteIdeasRef.current
        const queuedPiles = notePilesRef.current
        const queuedText = ocrTextRef.current
        openBar(highlight, true)
        if (queuedText) setOcrText(queuedText)
        if (queuedTake && !pin) {
          setTake(queuedTake)
          savedTakeRef.current = queuedTake
          void db.updateRecord(db.types.note, noteId, {
            take: queuedTake,
          }).catch(() => {})
        }
        if (!pin && queuedIdeas.length) setNoteIdeas(queuedIdeas)
        if (!pin && queuedPiles.length) setNotePiles(queuedPiles)
        for (const pill of pin ? [] : queuedIdeas) {
          if (pill._id.startsWith('queued:')) {
            void db.createAndLinkToRecord('idea', pill.name, db.types.note, noteId).catch(() => {})
          } else {
            void db.addLinkToRecord('idea', pill._id, db.types.note, noteId)?.catch(() => {})
          }
        }
        for (const pill of pin ? [] : queuedPiles) {
          if (pill._id.startsWith('queued:')) {
            void db.createAndLinkToRecord('pile', pill.name, db.types.note, noteId).catch(() => {})
          } else {
            void db.addLinkToRecord('pile', pill._id, db.types.note, noteId)?.catch(() => {})
          }
        }
        if (pinIntentRef.current && !pin) {
          pinIntentRef.current = false
          void pinNote(highlight)
        }
        setOcrBusy(true)
        // Background: upload triggers auto-OCR server-side.
        const response = await db.addImageToNote(
          noteId,
          blob,
          `pdf-page-${pageNumber}.png`,
        )
        if (ocrTokenRef.current !== token) return // undone meanwhile
        const note = response.data?.data?.newNote ?? response.data?.newNote
        let text = (note?.text || '').trim()
        const pinNow = pinnedRef.current
        const isPinPiece = pinNow && pinNow.noteId === noteId && pin
        if (isPinPiece) {
          if (text.startsWith(pin.text) && text.length > pin.text.length) {
            text = text.slice(pin.text.length).trim()
          } else if (text === pin.text.trim() || !text) {
            const all = (await db.ocrNoteText(noteId).catch(() => '')).trim()
            const chunks = all.split(/\n\n+/).filter(Boolean)
            text = chunks.length ? chunks[chunks.length - 1].trim() : ''
          }
        }
        // Never clobber what he typed while waiting: OCR text is
        // appended below his text in the box and in the note.
        const typed = ocrTextRef.current.trim()
        const finalText = [typed, text].filter(Boolean).join('\n\n')
        if (finalText) {
          if (isPinPiece && pinNow) {
            const appendedText = appendPieceText(
              pinNow.text,
              finalText,
              pageNumber,
              pinNow.pieces[pinNow.pieces.length - 2]?.page ?? null,
            )
            await db.updateRecord(db.types.note, noteId, {
              text: appendedText.text,
            })
            setPinned({
              noteId,
              text: appendedText.text,
              pieces: pinNow.pieces.map(pc =>
                pc.highlightId === highlight._id
                  ? { ...pc, quote: finalText, appended: appendedText.appended }
                  : pc,
              ),
            })
          } else if (typed) {
            await db.updateRecord(db.types.note, noteId, { text: finalText })
          }
          void db.updatePdfHighlightQuote(id, highlight._id, finalText).catch(() => {})
          setOcrText(finalText)
          setHighlights(prev =>
            prev.map(h =>
              h._id === highlight._id ? { ...h, quote: finalText } : h,
            ),
          )
          setActive(prev =>
            prev && prev.highlight._id === highlight._id
              ? { ...prev, highlight: { ...prev.highlight, quote: finalText } }
              : prev,
          )
        }
        ocrBlobRef.current = null
        if (!text && !typed) {
          showToast({
            kind: 'error',
            message:
              'OCR read no text. The image note is saved; retry from the bar.',
          })
        }
      } catch (error: any) {
        if (ocrTokenRef.current !== token) return
        setOcrFailed({
          page: pageNumber,
          rect,
          noteId,
          message:
            error?.response?.data?.message ||
            error?.message ||
            'OCR capture failed.',
        })
      } finally {
        if (ocrTokenRef.current === token) setOcrBusy(false)
      }
    },
    [pdf, cropPageRegion, id, openBar, pinNote],
  )

  // Retry OCR on the active OCR highlight's note image.
  const retryActiveOcr = useCallback(async () => {
    const current = activeRef.current
    if (!current?.highlight.note) return
    setOcrBusy(true)
    try {
      const text = (await db.retryNoteOcr(current.highlight.note)).trim()
      if (text) {
        void db.updatePdfHighlightQuote(id, current.highlight._id, text).catch(() => {})
        setOcrText(text)
        setHighlights(prev =>
          prev.map(h =>
            h._id === current.highlight._id ? { ...h, quote: text } : h,
          ),
        )
        setActive({
          ...current,
          highlight: { ...current.highlight, quote: text },
        })
      } else {
        showToast({
          kind: 'error',
          message: 'OCR still read no text. The image note is saved.',
        })
      }
    } catch {
      showToast({ kind: 'error', message: 'OCR retry failed.' })
    } finally {
      setOcrBusy(false)
    }
  }, [id])

  const saveOcrText = useCallback(async () => {
    const current = activeRef.current
    if (!current?.highlight.note || current.highlight.kind !== 'ocr') return
    if (ocrBusy) return // arrival appends OCR below typed text and saves
    const text = ocrText.trim()
    if (text === (current.highlight.quote || '')) return
    try {
      const pin = pinnedRef.current
      const piece = pin?.pieces.find(
        pc => pc.highlightId === current.highlight._id,
      )
      if (pin && piece && String(current.highlight.note) === pin.noteId) {
        const base = exciseAppended(pin.text, piece.appended)
        const idx = pin.pieces.indexOf(piece)
        const { text: next, appended } = appendPieceText(
          base,
          text,
          piece.page,
          pin.pieces[idx - 1]?.page ?? null,
        )
        await db.updateRecord(db.types.note, pin.noteId, { text: next })
        setPinned({
          noteId: pin.noteId,
          text: next,
          pieces: pin.pieces.map(pc =>
            pc.highlightId === piece.highlightId
              ? { ...pc, quote: text, appended }
              : pc,
          ),
        })
      } else {
        await db.updateRecord(db.types.note, current.highlight.note, { text })
      }
      void db.updatePdfHighlightQuote(id, current.highlight._id, text).catch(() => {})
      setHighlights(prev =>
        prev.map(h =>
          h._id === current.highlight._id ? { ...h, quote: text } : h,
        ),
      )
      setActive({
        ...current,
        highlight: { ...current.highlight, quote: text },
      })
    } catch {
      // Toasted by the Database interceptor.
    }
  }, [ocrText, ocrBusy, id])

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
      const pin = pinnedRef.current
      let appendedText: { text: string; appended: string } | null = null
      try {
        let highlight: PdfHighlight | null
        let existed = false
        if (pin) {
          // Append to the pinned note: text first (reverted on
          // failure), then the new mark linked to the same Note.
          appendedText = appendPieceText(
            pin.text,
            pending.quote,
            pending.page,
            pin.pieces[pin.pieces.length - 1]?.page ?? null,
          )
          await db.updateRecord(db.types.note, pin.noteId, {
            text: appendedText.text,
          })
          const result = await db.createPdfHighlight(id, {
            ...pending,
            noteId: pin.noteId,
            piece: pin.pieces.length,
          })
          highlight = result.highlight
          existed = result.existed
        } else {
          const result = await db.createPdfHighlight(id, pending)
          highlight = result.highlight
          existed = result.existed
        }
        window.getSelection()?.removeAllRanges()
        if (!highlight) throw new Error('Highlight was not saved.')
        setHighlights(prev => [
          ...prev.filter(h => h._id !== temp._id && h._id !== highlight._id),
          highlight,
        ])
        if (pin && appendedText) {
          const piece: PinPiece = {
            highlightId: highlight._id,
            page: pending.page,
            quote: pending.quote,
            kind: 'text',
            appended: appendedText.appended,
          }
          setPinned({
            noteId: pin.noteId,
            text: appendedText.text,
            pieces: [...pin.pieces, piece],
          })
          openBar(highlight, true)
        } else if (existed) {
          // Same passage already highlighted: open it, no new Note.
          const known = highlightsRef.current.find(h => h._id === highlight._id)
          openBar(known || highlight, false)
        } else {
          openBar(highlight, true)
        }
      } catch {
        if (pin && appendedText) {
          // Anchor failed after the text append: put the text back.
          db.updateRecord(db.types.note, pin.noteId, {
            text: pin.text,
          }).catch(() => {})
        }
        setHighlights(prev => prev.filter(h => h._id !== temp._id))
        setFailed(pending)
      } finally {
        savingRef.current = false
      }
    },
    [id, flushTake, openBar],
  )

  // --- Freehand ink --------------------------------------------------
  // First stroke on a page creates the mark + Note at once (quote
  // empty; marginalia goes in the bar's take, as with any highlight).
  // Further strokes on that page join the same anchor until Done,
  // Draw off, or a stroke on another page. No handwriting
  // recognition: the strokes are the record.
  const appendInkStrokes = useCallback(
    async (highlightId: string, added: db.PdfStroke[]) => {
      const current = highlightsRef.current.find(h => h._id === highlightId)
      if (!current) return
      const strokes = [...(current.strokes || []), ...added]
      const rects = [strokeBoundsRect(strokes)]
      setHighlights(prev =>
        prev.map(h => (h._id === highlightId ? { ...h, strokes, rects } : h)),
      )
      setActive(prev =>
        prev && prev.highlight._id === highlightId
          ? { ...prev, highlight: { ...prev.highlight, strokes, rects } }
          : prev,
      )
      try {
        await db.updatePdfHighlightStrokes(id, highlightId, strokes)
      } catch {
        // Toasted by the Database interceptor; put the mark back.
        setHighlights(prev =>
          prev.map(h =>
            h._id === highlightId
              ? { ...h, strokes: current.strokes, rects: current.rects }
              : h,
          ),
        )
      }
    },
    [id],
  )

  const finishInkStroke = useCallback(
    async (page: number, rawPoints: db.PdfPoint[]) => {
      const points = simplifyStroke(rawPoints)
      // A tap or a sliver is not a mark.
      if (points.length < 2 || strokeLength(points) < 0.008) return
      const stroke: db.PdfStroke = { points, width: INK_STROKE_WIDTH }
      if (inkCreatingRef.current) {
        inkQueuedRef.current.push(stroke)
        setHighlights(prev =>
          prev.map(h => {
            if (!String(h._id).startsWith('temp-ink')) return h
            const strokes = [...(h.strokes || []), stroke]
            return { ...h, strokes, rects: [strokeBoundsRect(strokes)] }
          }),
        )
        return
      }
      const session = inkSessionRef.current
      if (session && session.page === page) {
        await appendInkStrokes(session.highlightId, [stroke])
        return
      }
      inkCreatingRef.current = true
      inkQueuedRef.current = []
      if (activeRef.current) await flushTake()
      const temp: PdfHighlight = {
        _id: `temp-ink-${Date.now()}`,
        note: '',
        page,
        rects: [strokeBoundsRect([stroke])],
        quote: '',
        kind: 'ink',
        strokes: [stroke],
      }
      setHighlights(prev => [...prev, temp])
      const pin = pinnedRef.current
      try {
        const result = await db.createPdfHighlight(id, {
          page,
          rects: temp.rects,
          quote: '',
          kind: 'ink',
          strokes: [stroke],
          ...(pin
            ? { noteId: pin.noteId, piece: pin.pieces.length }
            : {}),
        })
        const highlight = result.highlight
        if (!highlight) throw new Error('Freehand mark was not saved.')
        const queued = inkQueuedRef.current
        inkQueuedRef.current = []
        const strokes = [...(highlight.strokes || [stroke]), ...queued]
        const merged: PdfHighlight = {
          ...highlight,
          strokes,
          rects: [strokeBoundsRect(strokes)],
        }
        setHighlights(prev => [
          ...prev.filter(h => h._id !== temp._id && h._id !== highlight._id),
          merged,
        ])
        inkSessionRef.current = { highlightId: highlight._id, page }
        if (pin) {
          setPinned({
            noteId: pin.noteId,
            text: pin.text,
            pieces: [
              ...pin.pieces,
              {
                highlightId: highlight._id,
                page,
                quote: '',
                kind: 'ink',
                appended: '',
              },
            ],
          })
        }
        openBar(merged, true)
        if (queued.length) {
          await db.updatePdfHighlightStrokes(id, highlight._id, strokes)
        }
      } catch {
        // Toasted by the Database interceptor.
        inkQueuedRef.current = []
        setHighlights(prev => prev.filter(h => h._id !== temp._id))
      } finally {
        inkCreatingRef.current = false
      }
    },
    [id, appendInkStrokes, flushTake, openBar],
  )

  // A settled selection inside one page becomes a highlight at once.
  // (Cross-page selections anchor to the start page only — a v1
  // limit; the quote still carries the full selected text.)
  const settleSelection = useCallback(() => {
    if (inkMode) return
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
    // Touch selection growing after lift: same passage, moments
    // later, bigger. Not a second highlight.
    if (
      isSelectionDuplicate(
        lastSelectionRef.current,
        { page, quote, rects },
        Date.now(),
      )
    ) {
      handledKeyRef.current = key
      window.getSelection()?.removeAllRanges()
      return
    }
    handledKeyRef.current = key
    lastSelectionRef.current = { page, quote, rects, at: Date.now() }
    const existing = highlightsRef.current.find(
      h => h.page === page && h.quote === quote,
    )
    if (
      existing &&
      (!pinnedRef.current ||
        String(existing.note) === pinnedRef.current.noteId)
    ) {
      window.getSelection()?.removeAllRanges()
      openBar(existing, false)
      return
    }
    void createHighlight({ page, rects, quote })
  }, [createHighlight, openBar, inkMode])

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
    const onSelectionChange = () => {
      // A collapsed selection re-arms the same passage for later.
      if (window.getSelection()?.isCollapsed) handledKeyRef.current = null
      scheduleSettle(500)
    }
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
    ocrTokenRef.current += 1
    setOcrBusy(false)
    setOcrPreview('')
    if (current.highlight._id === 'temp-ocr') {
      setActive(null)
      return
    }
    const pin = pinnedRef.current
    // One piece of a pinned multi-mark note: remove only that mark
    // and excise exactly its appended text. The note and the other
    // pieces stay; pinning continues on the remaining last piece.
    if (
      pin &&
      String(current.highlight.note) === pin.noteId &&
      pin.pieces.length > 1
    ) {
      const piece = pin.pieces.find(
        pc => pc.highlightId === current.highlight._id,
      )
      try {
        await db.deletePdfHighlight(id, current.highlight._id, {
          keepNote: true,
        })
        const nextText = piece
          ? exciseAppended(pin.text, piece.appended)
          : pin.text
        if (nextText !== pin.text) {
          await db.updateRecord(db.types.note, pin.noteId, {
            text: nextText,
          })
        }
        const pieces = pin.pieces.filter(
          pc => pc.highlightId !== current.highlight._id,
        )
        setPinned({ noteId: pin.noteId, text: nextText, pieces })
        setHighlights(prev =>
          prev.filter(h => h._id !== current.highlight._id),
        )
        handledKeyRef.current = null
        const remaining = highlightsRef.current.find(
          h => h._id === pieces[pieces.length - 1]?.highlightId,
        )
        if (remaining) openBar(remaining, true)
        else setActive(null)
        showToast({
          kind: 'success',
          message: 'Last piece removed. Note kept, still pinned.',
        })
      } catch {
        // Toasted by the Database interceptor; bar stays for retry.
      }
      return
    }
    try {
      await db.deletePdfHighlight(id, current.highlight._id)
    } catch {
      // Toasted by the Database interceptor; bar stays for retry.
      return
    }
    setHighlights(prev => prev.filter(h => h._id !== current.highlight._id))
    handledKeyRef.current = null
    if (inkSessionRef.current?.highlightId === current.highlight._id) {
      inkSessionRef.current = null
    }
    if (pin && String(current.highlight.note) === pin.noteId) {
      setPinned(null)
    }
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    showToast({
      kind: 'success',
      message: current.isNew ? 'Highlight undone.' : 'Highlight deleted.',
    })
  }, [id, openBar])

  // Ctrl+Z undoes a just-made highlight while the bar is up
  // (Cmd+Z stays native undo);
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
        event.ctrlKey &&
        !event.metaKey &&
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
    if (!active || pinned || inkMode) return
    const timer = window.setTimeout(() => {
      if (!barTouchedRef.current) dismissBar()
    }, BAR_IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [active, pinned, inkMode, dismissBar])

  // Ideas/piles on the highlight's Note, same pill ops as the
  // article reader. Optimistic; reverted if the server refuses.
  const notePillOps = (kind: 'pile' | 'idea') => {
    const noteId = active?.highlight.note
    const value = kind === 'pile' ? notePiles : noteIdeas
    const setValue = kind === 'pile' ? setNotePiles : setNoteIdeas
    return {
      addExisting: (item: { _id?: string; name?: string | null }) => {
        if (!item._id) return
        if (!noteId) {
          // Note still being created (OCR capture): queue in state,
          // flushed to the Note when it exists.
          barTouchedRef.current = true
          const pill = { _id: item._id, name: item.name || '' }
          setValue(prev =>
            prev.some(p => p._id === pill._id) ? prev : [...prev, pill],
          )
          return
        }
        barTouchedRef.current = true
        const pill = { _id: item._id, name: item.name || '' }
        if (value.some(p => p._id === pill._id)) return
        setValue(prev => [...prev, pill])
        db.addLinkToRecord(kind, pill._id, db.types.note, noteId)?.catch(() => {
          setValue(prev => prev.filter(p => p._id !== pill._id))
        })
      },
      createNew: (name: string) => {
        if (!noteId) {
          barTouchedRef.current = true
          setValue(prev => [...prev, { _id: 'queued:' + name, name }])
          return
        }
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

  const pagePoint = (event: React.PointerEvent) => {
    const pageElement = (event.target as Element).closest?.(
      '.pdf-page',
    ) as HTMLElement | null
    if (!pageElement) return null
    const bounds = pageElement.getBoundingClientRect()
    return {
      pageElement,
      page: Number(pageElement.dataset.page),
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    }
  }

  const onPagesPointerDown = (event: React.PointerEvent) => {
    if (inkMode) {
      const point = pagePoint(event)
      if (!point?.page) return
      event.preventDefault()
      ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
      const bounds = point.pageElement.getBoundingClientRect()
      inkDragRef.current = {
        page: point.page,
        points: [{ x: point.x, y: point.y }],
        bounds: {
          left: bounds.left,
          top: bounds.top,
          width: bounds.width,
          height: bounds.height,
        },
      }
      setInkPreview({
        page: point.page,
        stroke: {
          points: [{ x: point.x, y: point.y }],
          width: INK_STROKE_WIDTH,
        },
      })
      return
    }
    if (ocrMode) {
      const point = pagePoint(event)
      if (!point?.page) return
      event.preventDefault()
      ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
      const rect = { x: point.x, y: point.y, w: 0, h: 0 }
      const bounds = point.pageElement.getBoundingClientRect()
      ocrDragRef.current = {
        page: point.page,
        startX: point.x,
        startY: point.y,
        rect,
        bounds: {
          left: bounds.left,
          top: bounds.top,
          width: bounds.width,
          height: bounds.height,
        },
      }
      setOcrDrag({ page: point.page, rect })
      return
    }
    // PDF.js text-layer contract: while selecting, the layer gets
    // .selecting so its endOfContent spacer covers the page and the
    // selection cannot jump/grab the whole page past a line end.
    const layer = (event.target as Element).closest?.('.pdf-text-layer')
    layer?.classList.add('selecting')
  }

  const onPagesPointerMove = (event: React.PointerEvent) => {
    const inkDrag = inkDragRef.current
    if (inkMode && inkDrag) {
      const point = {
        x: Math.min(
          1,
          Math.max(0, (event.clientX - inkDrag.bounds.left) / inkDrag.bounds.width),
        ),
        y: Math.min(
          1,
          Math.max(0, (event.clientY - inkDrag.bounds.top) / inkDrag.bounds.height),
        ),
      }
      const last = inkDrag.points[inkDrag.points.length - 1]
      if (Math.hypot(point.x - last.x, point.y - last.y) >= 0.0015) {
        inkDrag.points.push(point)
        setInkPreview({
          page: inkDrag.page,
          stroke: { points: [...inkDrag.points], width: INK_STROKE_WIDTH },
        })
      }
      return
    }
    const drag = ocrDragRef.current
    if (!ocrMode || !drag) return
    const point = {
      x: Math.min(
        1,
        Math.max(0, (event.clientX - drag.bounds.left) / drag.bounds.width),
      ),
      y: Math.min(
        1,
        Math.max(0, (event.clientY - drag.bounds.top) / drag.bounds.height),
      ),
    }
    const rect = {
      x: Math.min(drag.startX, point.x),
      y: Math.min(drag.startY, point.y),
      w: Math.abs(point.x - drag.startX),
      h: Math.abs(point.y - drag.startY),
    }
    drag.rect = rect
    setOcrDrag({ page: drag.page, rect })
  }

  const onPagesPointerUp = (event: React.PointerEvent) => {
    document
      .querySelectorAll('.pdf-text-layer.selecting')
      .forEach(layer => layer.classList.remove('selecting'))
    const inkDrag = inkDragRef.current
    if (inkMode && inkDrag) {
      inkDragRef.current = null
      setInkPreview(null)
      void finishInkStroke(inkDrag.page, inkDrag.points)
      return
    }
    const drag = ocrDragRef.current
    if (!ocrMode || !drag) return
    ocrDragRef.current = null
    setOcrDrag(null)
    setOcrMode(false)
    const { page, rect } = drag
    // Ignore accidental clicks / slivers.
    if (rect.w < 0.02 || rect.h < 0.008) return
    void captureOcr(page, rect)
  }

  const onPagesClick = (event: React.MouseEvent) => {
    // Modified clicks pass through untouched; only a plain click
    // opens a highlight's bar.
    if (!isPlainLeftClick(event)) return
    if (ocrMode || inkMode) return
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

  // Paging keys. Typing in any field (take, page box, search,
  // pill inputs) keeps its keys; Ctrl+F is find-in-PDF here
  // (Cmd+F stays the browser's find).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearchOpen(true)
        requestAnimationFrame(() => searchInputRef.current?.select())
        return
      }
      if (event.ctrlKey && !event.metaKey && ['+', '=', '-', '0'].includes(event.key)) {
        event.preventDefault()
        if (event.key === '0') {
          anchorPageRef.current = currentPageRef.current
          setFitMode('width')
          setZoom(1)
        } else {
          applyZoom(zoom * (event.key === '-' ? 1 / 1.2 : 1.2))
        }
        return
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      const page = currentPageRef.current
      switch (event.key) {
        case 'ArrowRight':
        case 'PageDown':
          event.preventDefault()
          goToPage(page + 1)
          break
        case 'ArrowLeft':
        case 'PageUp':
          event.preventDefault()
          goToPage(page - 1)
          break
        case ' ':
          event.preventDefault()
          goToPage(page + (event.shiftKey ? -1 : 1))
          break
        case 'Home':
          event.preventDefault()
          goToPage(1)
          break
        case 'End':
          event.preventDefault()
          goToPage(pageCountRef.current)
          break
        case 'j':
          window.scrollBy({ top: window.innerHeight * 0.4 })
          break
        case 'k':
          window.scrollBy({ top: -window.innerHeight * 0.4 })
          break
        case 'Escape':
          if (pinnedRef.current) setPinned(null)
          if (ocrMode) {
            setOcrMode(false)
            ocrDragRef.current = null
            setOcrDrag(null)
          }
          if (inkMode) {
            setInkMode(false)
            inkDragRef.current = null
            inkSessionRef.current = null
            setInkPreview(null)
          }
          setPanel('none')
          setSearchOpen(false)
          break
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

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
      <div className="pdf-toolbar" ref={toolbarRef}>
        <div className="pdf-toolbar-row">
          {work ? (
            <Link
              className="button compact"
              to={`/work/${work._id}`}
              title="Back to work"
            >
              ← Work
            </Link>
          ) : null}
          <span className="pdf-toolbar-title">
            {work ? (
              <Link to={`/work/${work._id}`}>{work.name || pdf.filename}</Link>
            ) : (
              pdf.filename
            )}
            {authorLine ? (
              <span className="pdf-toolbar-author"> · {authorLine}</span>
            ) : null}
          </span>
          {workPdfs.length > 1 ? (
            <select
              className="pdf-switcher"
              aria-label="PDFs on this work"
              value={id}
              onChange={event => navigate(`/pdf/${event.target.value}`)}
            >
              {workPdfs.map(p => (
                <option key={p._id} value={p._id}>
                  {p.filename}
                  {p.pageCount ? ` (${p.pageCount} pages)` : ''}
                  {p._id === id ? ' — current' : ''}
                </option>
              ))}
            </select>
          ) : null}
          {pinned ? (
            <span className="pdf-pinned-chip" role="status">
              Pinned: adding to this note ({pinned.pieces.length}{' '}
              {pinned.pieces.length === 1 ? 'piece' : 'pieces'})
              <button className="button compact" onClick={unpin}>
                Unpin
              </button>
            </span>
          ) : null}
          <span className="pdf-pager">
            <a
              className="button compact"
              aria-label="Previous page"
              aria-disabled={currentPage <= 1 || undefined}
              href={`/pdf/${id}?page=${Math.max(1, currentPage - 1)}`}
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return
                event.preventDefault()
                if (currentPage > 1) goToPage(currentPage - 1)
              }}
            >
              ‹
            </a>
            <input
              className="pdf-page-input"
              aria-label="Page number"
              value={pageInput || String(currentPage)}
              onChange={event => setPageInput(event.target.value)}
              onFocus={event => event.target.select()}
              onBlur={() => setPageInput('')}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  const target = parsePageInput(pageInput, pageCount)
                  if (target) goToPage(target)
                  setPageInput('')
                  ;(event.target as HTMLInputElement).blur()
                }
              }}
            />
            <span className="pdf-page-total">/ {pageCount || '…'}</span>
            <a
              className="button compact"
              aria-label="Next page"
              aria-disabled={(pageCount > 0 && currentPage >= pageCount) || undefined}
              href={`/pdf/${id}?page=${currentPage + 1}`}
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return
                event.preventDefault()
                if (!(pageCount > 0 && currentPage >= pageCount)) goToPage(currentPage + 1)
              }}
            >
              ›
            </a>
          </span>
          <span className="pdf-zoom">
            <button
              className="button compact"
              aria-label="Zoom out"
              onClick={() => applyZoom(zoom / 1.2)}
            >
              −
            </button>
            <button
              className="button compact"
              title="Fit width"
              onClick={() => {
                anchorPageRef.current = currentPageRef.current
                setFitMode('width')
                setZoom(1)
              }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              className="button compact"
              aria-label="Zoom in"
              onClick={() => applyZoom(zoom * 1.2)}
            >
              +
            </button>
            <button
              className={'button compact' + (fitMode === 'page' ? ' pdf-tool-on' : '')}
              title="Fit whole page"
              onClick={() => {
                anchorPageRef.current = currentPageRef.current
                setFitMode(fitMode === 'page' ? 'width' : 'page')
                setZoom(1)
              }}
            >
              Fit page
            </button>
          </span>
          <span className="pdf-tools">
            {outline.length ? (
              <button
                className={'button compact' + (panel === 'contents' ? ' pdf-tool-on' : '')}
                onClick={() =>
                  setPanel(panel === 'contents' ? 'none' : 'contents')
                }
              >
                Contents
              </button>
            ) : null}
            <button
              className={'button compact' + (panel === 'highlights' ? ' pdf-tool-on' : '')}
              onClick={() =>
                setPanel(panel === 'highlights' ? 'none' : 'highlights')
              }
            >
              Highlights ({highlights.length})
            </button>
            <button
              className={'button compact' + (searchOpen ? ' pdf-tool-on' : '')}
              onClick={() => {
                setSearchOpen(!searchOpen)
                if (!searchOpen) {
                  requestAnimationFrame(() => searchInputRef.current?.focus())
                }
              }}
            >
              Find
            </button>
            <button
              className={'button compact' + (ocrMode ? ' pdf-tool-on' : '')}
              title="Drag a rectangle on a page; it is sent for OCR right away and becomes a note"
              aria-pressed={ocrMode}
              onClick={() => {
                setOcrMode(!ocrMode)
                if (!ocrMode) {
                  setInkMode(false)
                  inkSessionRef.current = null
                }
              }}
            >
              Select image for OCR
            </button>
            <button
              className={'button compact' + (inkMode ? ' pdf-tool-on' : '')}
              title="Draw a freehand highlight on a page; it becomes a note, and typed marginalia goes in the take"
              aria-pressed={inkMode}
              onClick={() => {
                if (inkMode) inkSessionRef.current = null
                setInkMode(!inkMode)
                if (!inkMode) setOcrMode(false)
              }}
            >
              Draw
            </button>
            <button
              className="button compact"
              title="Create a note for this page"
              onClick={() => void addPageNote()}
            >
              Note on page
            </button>
            <a
              className="button compact"
              href={db.pdfFileUrl(id)}
              target="_blank"
              rel="noreferrer"
            >
              Original
            </a>
          </span>
        </div>
        {searchOpen ? (
          <div className="pdf-search-row">
            <input
              ref={searchInputRef}
              className="pdf-search-input"
              placeholder="Find in PDF…"
              aria-label="Find in PDF"
              value={searchQuery}
              onChange={event => {
                setSearchQuery(event.target.value)
                void runSearch(event.target.value)
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  jumpToMatch(searchIndex + (event.shiftKey ? -1 : 1))
                } else if (event.key === 'Escape') {
                  setSearchOpen(false)
                }
              }}
            />
            <span className="pdf-search-count">
              {searchQuery.trim().length < 2
                ? ''
                : searching
                  ? `${searchMatches.length} found, searching…`
                  : searchMatches.length
                    ? `${searchIndex + 1} of ${searchMatches.length}`
                    : 'No matches'}
            </span>
            <button
              className="button compact"
              aria-label="Previous match"
              disabled={!searchMatches.length}
              onClick={() => jumpToMatch(searchIndex - 1)}
            >
              ↑
            </button>
            <button
              className="button compact"
              aria-label="Next match"
              disabled={!searchMatches.length}
              onClick={() => jumpToMatch(searchIndex + 1)}
            >
              ↓
            </button>
            <button
              className="button compact"
              onClick={() => setSearchOpen(false)}
            >
              Close
            </button>
          </div>
        ) : null}
        <div
          className="pdf-progress"
          style={{
            width: pageCount
              ? `${Math.min(100, (currentPage / pageCount) * 100)}%`
              : '0%',
          }}
        />
      </div>

      {resumedPage > 1 ? (
        <div className="pdf-notice">
          Resumed at page {resumedPage}.{' '}
          <button
            className="articles-manage-link"
            onClick={() => {
              goToPage(1)
              setResumedPage(0)
            }}
          >
            Start over
          </button>{' '}
          <button
            className="articles-manage-link"
            onClick={() => setResumedPage(0)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {noTextLayer ? (
        <div className="pdf-notice">
          This PDF has no text layer (likely a scan), so text highlighting
          and find will not work. Use{' '}
          <button
            className="articles-manage-link"
            onClick={() => setOcrMode(true)}
          >
            Select image for OCR
          </button>{' '}
          and drag over a passage to make a note from it.
        </div>
      ) : null}
      {ocrMode ? (
        <div className="pdf-notice">
          Drag a rectangle over part of a page. It is sent for OCR right
          away and becomes a note. Esc cancels.
        </div>
      ) : null}
      {inkMode ? (
        <div className="pdf-notice">
          Draw on a page to highlight freehand. Strokes on one page join
          one mark and note; type marginalia in the take below. Done or
          Draw off starts the next mark. Esc cancels.
        </div>
      ) : null}

      {panel !== 'none' ? (
        <aside className="pdf-panel" aria-label={panel}>
          <div className="pdf-panel-head">
            <strong>
              {panel === 'contents'
                ? 'Contents'
                : `Highlights (${highlights.length})`}
              <span className="pdf-panel-file">{pdf.filename}</span>
            </strong>
            <button
              className="button compact"
              aria-label="Close panel"
              onClick={() => setPanel('none')}
            >
              ×
            </button>
          </div>
          {panel === 'contents' ? (
            <ul className="pdf-panel-list">
              {outline.map((entry, i) => (
                <li key={i}>
                  <button
                    className="pdf-panel-item"
                    style={{ paddingLeft: 10 + entry.depth * 16 }}
                    onClick={() => void openOutlineEntry(entry)}
                  >
                    {entry.title}
                  </button>
                </li>
              ))}
            </ul>
          ) : highlights.length === 0 ? (
            <p className="pdf-panel-empty">
              No highlights yet. Select text in the PDF and it becomes a
              highlight and a Note at once. Pin a note to keep adding
              pieces from other pages or columns to the same note.
            </p>
          ) : (
            <ul className="pdf-panel-list">
              {groupHighlightsByNote(highlights).map(group => {
                const first = group.pieces[0]
                const pages = [...new Set(group.pieces.map(pc => pc.page))]
                const joined = group.pieces
                  .map(pc => pc.quote)
                  .filter(Boolean)
                  .join(' … ')
                return (
                  <li key={group.note} className="pdf-annotation">
                    <a
                      className="pdf-panel-item"
                      href={`/pdf/${id}?page=${first.page}`}
                      title={
                        group.pieces.length > 1
                          ? 'Click to cycle through this note’s pieces'
                          : undefined
                      }
                      onClick={(event) => {
                        if (!isPlainLeftClick(event)) return
                        event.preventDefault()
                        const at =
                          panelCycleRef.current.get(group.note) ?? -1
                        const next = (at + 1) % group.pieces.length
                        panelCycleRef.current.set(group.note, next)
                        const piece = group.pieces[next]
                        goToPage(piece.page, piece.rects)
                      }}
                    >
                      <span className="pdf-annotation-page">
                        p. {pages.join(', ')}
                        {group.pieces.length > 1
                          ? ` · ${group.pieces.length} pieces`
                          : ''}
                      </span>{' '}
                      {first.kind === 'ocr' && group.pieces.length === 1
                        ? 'OCR · '
                        : first.kind === 'ink' && group.pieces.length === 1
                          ? 'Freehand · '
                          : ''}
                      {joined
                        ? joined.length > 160
                          ? joined.slice(0, 160) + '…'
                          : joined
                        : first.kind === 'ink'
                          ? 'Freehand mark'
                          : 'OCR image — no text read'}
                      {first.take ? (
                        <span className="pdf-annotation-take">
                          {first.take}
                        </span>
                      ) : null}
                    </a>
                    {first.note ? (
                      <Link
                        className="pdf-annotation-note"
                        to={`/note/${first.note}`}
                        title="Open this highlight's note"
                      >
                        Note ↗
                      </Link>
                    ) : null}{' '}
                    <button
                      className={
                        'articles-manage-link' +
                        (pinned?.noteId === group.note ? ' pdf-tool-on' : '')
                      }
                      title="Pin this note and append further selections to it"
                      onClick={() => {
                        if (pinned?.noteId === group.note) unpin()
                        else {
                          openBar(first, false)
                          void pinNote(first)
                        }
                      }}
                    >
                      {pinned?.noteId === group.note ? 'Pinned' : 'Pin'}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>
      ) : null}

      <div
        ref={pagesRef}
        className={
          'pdf-pages' +
          (ocrMode ? ' pdf-pages-ocr' : '') +
          (inkMode ? ' pdf-pages-ink' : '')
        }
        onMouseUp={() => scheduleSettle(50)}
        onTouchEnd={() => scheduleSettle(300)}
        onClick={onPagesClick}
        onPointerDown={onPagesPointerDown}
        onPointerMove={onPagesPointerMove}
        onPointerUp={onPagesPointerUp}
        onPointerCancel={onPagesPointerUp}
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
                flashRects={
                  flash && flash.page === pageNumber ? flash.rects : []
                }
                flashKey={flash?.key || 0}
                searchRects={
                  searchOpen && searchMatches[searchIndex]?.page === pageNumber
                    ? searchMatches[searchIndex].rects
                    : []
                }
                ocrRect={
                  ocrDrag && ocrDrag.page === pageNumber ? ocrDrag.rect : null
                }
                inkPreview={
                  inkPreview && inkPreview.page === pageNumber
                    ? inkPreview.stroke
                    : null
                }
              />
            ))
          : null}
      </div>

      {ocrBusy && !active ? (
        <div className="article-selection-bar" role="status" aria-label="OCR">
          <span className="article-highlighted-label">OCR…</span>
          <span className="article-selection-text">
            Reading the selected image.
          </span>
        </div>
      ) : ocrFailed ? (
        <div
          className="article-selection-bar"
          role="toolbar"
          aria-label="OCR failed"
        >
          <span>OCR failed.</span>
          <span className="article-selection-text">
            {ocrFailed.message}
            {ocrFailed.noteId
              ? ' The image note is saved.'
              : ''}
          </span>
          <button
            className="button compact"
            onClick={() =>
              void captureOcr(ocrFailed.page, ocrFailed.rect, {
                noteId: ocrFailed.noteId,
                blob: ocrBlobRef.current || undefined,
              })
            }
          >
            Retry
          </button>
          <button
            className="button compact"
            onClick={() => setOcrFailed(null)}
          >
            Dismiss
          </button>
        </div>
      ) : failed ? (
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
            {active.highlight.kind === 'ocr'
              ? ocrBusy
                ? 'OCR…'
                : 'OCR'
              : active.highlight.kind === 'ink'
                ? 'Freehand mark'
                : 'Highlighted'}{' '}
            · p. {active.highlight.page}
          </span>
          {active.highlight.kind === 'ocr' && ocrPreview ? (
            <img
              className="pdf-ocr-preview"
              src={ocrPreview}
              alt="Selected region"
            />
          ) : null}
          <button className="button compact" onClick={() => void deleteActive()}>
            {active.isNew ? 'Undo' : 'Delete'}
          </button>
          {pinned &&
          String(active.highlight.note) === pinned.noteId ? (
            <button
              className="button compact pdf-tool-on"
              aria-pressed={true}
              title="Selections, OCR captures, and freehand marks append to this note. Click to unpin."
              onClick={unpin}
            >
              Pinned
            </button>
          ) : (
            <button
              className="button compact"
              aria-pressed={false}
              title="Pin this note: keep selecting on any page or column and each piece appends to it"
              onClick={() => {
                if (active.highlight._id === 'temp-ocr') {
                  pinIntentRef.current = true
                  showToast({ kind: 'info', message: 'Pinning as soon as the note is created.' })
                } else void pinNote(active.highlight)
              }}
            >
              Pin
            </button>
          )}
          {active.highlight.note ? (
            <Link to={`/note/${active.highlight.note}`}>Note</Link>
          ) : null}
          {active.highlight.kind === 'ocr' ? (
            <>
              <textarea
                className="article-take-input pdf-ocr-text"
                placeholder={ocrBusy ? "OCR is reading… annotate meanwhile; text lands here." : "OCR read no text. Type it here, or retry OCR."}
                aria-label="OCR text"
                rows={3}
                value={ocrText}
                onChange={event => {
                  barTouchedRef.current = true
                  setOcrText(event.target.value)
                }}
                onBlur={() => void saveOcrText()}
              />
              {!ocrText.trim() && !ocrBusy ? (
                <button
                  className="button compact"
                  onClick={() => void retryActiveOcr()}
                >
                  Retry OCR
                </button>
              ) : null}
            </>
          ) : (
            <span className="article-selection-text">
              {active.highlight.kind === 'ink'
                ? inkMode
                  ? 'Draw more strokes on this page to add to the mark.'
                  : 'Freehand mark. Marginalia goes in the take below.'
                : active.highlight.quote.length > 90
                  ? active.highlight.quote.slice(0, 90) + '…'
                  : active.highlight.quote}
            </span>
          )}
          <input
            type="text"
            className="article-take-input"
            placeholder={
              active.highlight.kind === 'ink'
                ? 'Add marginalia…'
                : 'Add a take…'
            }
            aria-label={
              active.highlight.kind === 'ink' ? 'Marginalia (take)' : 'Take'
            }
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
