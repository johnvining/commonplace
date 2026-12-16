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
import {
  clampPage,
  findMatchesOnPage,
  flattenOutline,
  parsePageInput,
  parsePosition,
  positionKey,
  serializePosition,
} from './pdfReader'
import type { OutlineEntry, SearchItem, SearchMatch } from './pdfReader'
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
  flashRects: db.PdfRect[]
  searchRects: db.PdfRect[]
  flashKey: number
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
  const currentPageRef = useRef(1)
  currentPageRef.current = currentPage
  const pageCountRef = useRef(0)
  pageCountRef.current = pageCount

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

  const goToPage = useCallback(
    (page: number, flashRects?: db.PdfRect[]) => {
      const target = clampPage(page, pageCountRef.current || 1)
      const element = pagesRef.current?.querySelector(
        `[data-page="${target}"]`,
      ) as HTMLElement | null
      if (element) {
        const top =
          element.getBoundingClientRect().top + window.scrollY - scrollOffset()
        window.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
      }
      setCurrentPage(target)
      try {
        localStorage.setItem(positionKey(id), serializePosition(target))
      } catch {}
      if (flashRects?.length) {
        setFlash({ page: target, rects: flashRects, key: Date.now() })
      }
    },
    [scrollOffset, id],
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
            }
          })
        if (current !== currentPageRef.current) setCurrentPage(current)
        window.clearTimeout(saveTimer)
        saveTimer = window.setTimeout(() => {
          try {
            localStorage.setItem(positionKey(id), serializePosition(current))
          } catch {}
        }, 300)
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
      window.clearTimeout(saveTimer)
    }
  }, [doc, id, scrollOffset])

  // Resume where reading stopped.
  useEffect(() => {
    if (!doc || cssWidth <= 0 || restoredRef.current) return
    restoredRef.current = true
    let saved = 1
    try {
      saved = parsePosition(localStorage.getItem(positionKey(id)), pageCount)
    } catch {}
    if (saved > 1) {
      setResumedPage(saved)
      requestAnimationFrame(() => goToPage(saved))
    }
  }, [doc, cssWidth, id, pageCount, goToPage])

  // Zoom keeps the current page anchored under the toolbar.
  const anchorPageRef = useRef<number | null>(null)
  useEffect(() => {
    if (anchorPageRef.current == null || cssWidth <= 0) return
    const page = anchorPageRef.current
    anchorPageRef.current = null
    requestAnimationFrame(() => goToPage(page))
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

  // Paging keys. Typing in any field (take, page box, search,
  // pill inputs) keeps its keys; Cmd/Ctrl+F is find-in-PDF here.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearchOpen(true)
        requestAnimationFrame(() => searchInputRef.current?.select())
        return
      }
      if ((event.metaKey || event.ctrlKey) && ['+', '=', '-', '0'].includes(event.key)) {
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
          <span className="pdf-pager">
            <button
              className="button compact"
              aria-label="Previous page"
              disabled={currentPage <= 1}
              onClick={() => goToPage(currentPage - 1)}
            >
              ‹
            </button>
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
            <button
              className="button compact"
              aria-label="Next page"
              disabled={pageCount > 0 && currentPage >= pageCount}
              onClick={() => goToPage(currentPage + 1)}
            >
              ›
            </button>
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
          This PDF has no text layer (likely a scan), so highlighting and
          find will not work. Paging and page notes still do.
        </div>
      ) : null}

      {panel !== 'none' ? (
        <aside className="pdf-panel" aria-label={panel}>
          <div className="pdf-panel-head">
            <strong>
              {panel === 'contents'
                ? 'Contents'
                : `Highlights (${highlights.length})`}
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
              highlight and a Note at once.
            </p>
          ) : (
            <ul className="pdf-panel-list">
              {[...highlights]
                .sort((a, b) => a.page - b.page)
                .map(highlight => (
                  <li key={highlight._id} className="pdf-annotation">
                    <button
                      className="pdf-panel-item"
                      onClick={() =>
                        goToPage(highlight.page, highlight.rects)
                      }
                    >
                      <span className="pdf-annotation-page">
                        p. {highlight.page}
                      </span>{' '}
                      {highlight.quote.length > 160
                        ? highlight.quote.slice(0, 160) + '…'
                        : highlight.quote}
                      {highlight.take ? (
                        <span className="pdf-annotation-take">
                          {highlight.take}
                        </span>
                      ) : null}
                    </button>
                    {highlight.note ? (
                      <Link
                        className="pdf-annotation-note"
                        to={`/note/${highlight.note}`}
                      >
                        Note
                      </Link>
                    ) : null}
                  </li>
                ))}
            </ul>
          )}
        </aside>
      ) : null}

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
                flashRects={
                  flash && flash.page === pageNumber ? flash.rects : []
                }
                flashKey={flash?.key || 0}
                searchRects={
                  searchOpen && searchMatches[searchIndex]?.page === pageNumber
                    ? searchMatches[searchIndex].rects
                    : []
                }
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
