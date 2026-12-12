// Turning per-page extractions into draft notes: stitching passages
// that run over a page turn, attaching marginalia to the passage they
// sit beside, and filling in page numbers the camera missed.
//
// Pure functions only — the controllers feed them stored extractions
// and persist what comes back, so all of this is unit-testable without
// Mongo or a vision model.

export interface BBox {
  x: number
  y: number
  width: number
  height: number
}

export type SegmentKind = 'passage' | 'marginalia'

export interface PageSegment {
  kind: SegmentKind
  text: string
  // The printed words included in `text`, never the pencil mark
  // itself. This is the crop/overlay box, so conflating the two
  // puts the review rectangle over the margin instead of the quote.
  bbox: BBox | null
  markBbox?: BBox | null
  markType?: string
  markSide?: string
  markIndex?: number
  wholeParagraph?: boolean
  paragraphIndexes?: number[]
  // First/last printed words of the lines a margin stroke flanks:
  // the anchors normalization snaps to sentence boundaries.
  firstFlankedText?: string
  lastFlankedText?: string
  continuesToNext?: boolean
  continuesFromPrev?: boolean
  // Richer page-edge evidence from the annotation-first builder.
  // Legacy segments omit these and keep the old flag rule.
  startsAtFirstLine?: boolean
  endsAtLastLine?: boolean
  startsMidSentence?: boolean
  endsMidSentence?: boolean
  // The unmarked remainder of a sentence at a page top. It exists
  // only to complete a selection that runs off the previous page;
  // stitching drops it when no such selection is open.
  continuationOnly?: boolean
}

export type AnnotationKind =
  | 'margin-bracket'
  | 'margin-line'
  | 'underline'
  | 'highlight'
  | 'handwriting'
  | 'other'

// One complete pencil object from the annotation pass. The
// endpoints are the reader's actual top/bottom stroke limits,
// normalized to the same 0-1 photo grid as the bbox.
export interface ExtractedAnnotation {
  index: number
  kind: AnnotationKind | string
  bbox: BBox | null
  side?: string
  endpointTop?: number
  endpointBottom?: number
  endpointTopText?: string
  endpointBottomText?: string
  evidence?: string
  text?: string
  selectedText?: string
}

export interface ExtractedLine {
  text: string
  bbox: BBox | null
}

export interface ExtractedParagraph {
  index: number
  text: string
  bbox: BBox | null
  // The paragraph transcription split at its physical line
  // breaks. Line boxes anchor a partial selection to the lines it
  // covers instead of leaving its box as one free-form guess.
  lines?: ExtractedLine[]
  startsMidParagraph?: boolean
  endsMidParagraph?: boolean
}

export interface StitchPageInput {
  pageId: string
  pageLabel: string | null
  pageGuessed?: boolean
  segments: PageSegment[]
}

export interface DraftPageRef {
  page: string
  bbox: BBox | null
}

export interface StitchedDraft {
  kind: SegmentKind
  text: string
  // Marginalia attached to a passage become its take (#scan design):
  // the reader's pencil voice stays apart from the author's text.
  take: string
  pageLabel: string | null
  pageGuessed: boolean
  pages: DraftPageRef[]
}

// How much of the shorter page's extracted vocabulary also appears
// on the other page. Duplicate photographs of one printed page keep
// almost all of their words even when the folio OCR differs; short
// pages return 0 because a handful of common words proves nothing.
export function pageTextSimilarity(
  a: readonly PageSegment[],
  b: readonly PageSegment[]
): number {
  const wordsOf = (segments: readonly PageSegment[]) =>
    new Set(
      segments
        .map((segment) => segment.text.toLowerCase())
        .join(' ')
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    )
  const left = wordsOf(a)
  const right = wordsOf(b)
  if (Math.min(left.size, right.size) < 40) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / Math.min(left.size, right.size)
}

// Join text split by a page turn. A trailing hyphen is the printer's,
// not the author's: drop it and close the word up.
export function joinContinuation(a: string, b: string): string {
  const left = a.replace(/\s+$/, '')
  const right = b.replace(/^\s+/, '')
  if (!left) return right
  if (!right) return left
  if (left.endsWith('-')) return left.slice(0, -1) + right
  return left + ' ' + right
}

// "112" over one page, "112–113" over a turn. Either side may be
// missing (unnumbered page); the known side wins.
export function pageRangeLabel(
  first: string | null | undefined,
  last: string | null | undefined
): string | null {
  const a = first?.trim() || null
  const b = last?.trim() || null
  if (!a) return b
  if (!b || a === b) return a
  return `${a}–${b}`
}

export interface PageLabelGuess {
  label: string | null
  guessed: boolean
}

// Folios sequence in two notations: Arabic (body pages) and Roman
// (front matter, as in a preface). Parsing both lets a photographed
// batch prove — not assume — whether two pages turn directly into
// each other, and lets a missed Roman folio be filled from anchors.
type ParsedFolio = { family: 'arabic' | 'roman'; value: number; upper: boolean }

const ROMAN_VALUES: Record<string, number> = {
  i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000,
}

function parseRoman(raw: string): number | null {
  const s = raw.toLowerCase()
  if (!/^(m{0,3})(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/.test(s) || !s) {
    return null
  }
  let value = 0
  for (let i = 0; i < s.length; i++) {
    const current = ROMAN_VALUES[s[i]]
    const next = i + 1 < s.length ? ROMAN_VALUES[s[i + 1]] : 0
    value += current < next ? -current : current
  }
  return value > 0 ? value : null
}

function formatRoman(value: number, upper: boolean): string | null {
  if (!Number.isInteger(value) || value <= 0 || value > 3999) return null
  const table: Array<[number, string]> = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'],
    [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'],
    [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ]
  let remaining = value
  let out = ''
  for (const [amount, glyph] of table) {
    while (remaining >= amount) {
      out += glyph
      remaining -= amount
    }
  }
  return upper ? out.toUpperCase() : out
}

export function parseFolio(label: string | null | undefined): ParsedFolio | null {
  const s = label?.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return { family: 'arabic', value: parseInt(s, 10), upper: false }
  const roman = parseRoman(s)
  if (roman != null) {
    return { family: 'roman', value: roman, upper: s === s.toUpperCase() }
  }
  return null
}

function formatFolio(value: number, like: ParsedFolio): string | null {
  if (like.family === 'arabic') return value > 0 ? String(value) : null
  return formatRoman(value, like.upper)
}

/// Signed distance from one printed folio to the next photographed
/// one ("xii" after "xi" is 1; "xii" after "vii" is 5), or null
/// when the notations can't be compared.
export function folioDistance(
  from: string | null | undefined,
  to: string | null | undefined
): number | null {
  const a = parseFolio(from)
  const b = parseFolio(to)
  if (!a || !b || a.family !== b.family) return null
  return b.value - a.value
}

// Fill missing printed page numbers from their neighbours. Parsed
// folios (Arabic or Roman) anchor a guess; unparseable labels are
// kept but anchor nothing. Between two anchors the gap is stepped
// evenly, outside them pages count by one — a photographed batch
// is in reading order, so +1 per page is the honest default.
// Guesses are flagged, never silent.
export function inferPageLabels(
  labels: readonly (string | null | undefined)[]
): PageLabelGuess[] {
  const known = labels.map((l) => {
    const s = l?.trim()
    return s ? s : null
  })
  const parsed = known.map(parseFolio)
  return known.map((label, i) => {
    if (label) return { label, guessed: false }
    let prev = -1
    for (let j = i - 1; j >= 0; j--) if (parsed[j] != null) { prev = j; break }
    let next = -1
    for (let j = i + 1; j < labels.length; j++) if (parsed[j] != null) { next = j; break }
    const prevFolio = prev >= 0 ? parsed[prev] : null
    const nextFolio = next >= 0 ? parsed[next] : null

    if (prevFolio && nextFolio && prevFolio.family === nextFolio.family) {
      const span = nextFolio.value - prevFolio.value
      const steps = next - prev
      const value = span > 0
        ? Math.round(prevFolio.value + (span * (i - prev)) / steps)
        : prevFolio.value
      const formatted = formatFolio(value, prevFolio)
      if (formatted) return { label: formatted, guessed: true }
    }
    if (prevFolio && (!nextFolio || i - prev <= next - i)) {
      const formatted = formatFolio(prevFolio.value + (i - prev), prevFolio)
      if (formatted) return { label: formatted, guessed: true }
    }
    if (nextFolio) {
      const formatted = formatFolio(nextFolio.value - (next - i), nextFolio)
      if (formatted) return { label: formatted, guessed: true }
    }
    return { label: null, guessed: false }
  })
}

interface WorkingDraft extends StitchedDraft {
  continues: boolean
  endsAtLastLine?: boolean
  endsMidSentence?: boolean
  firstLabel: string | null
  lastLabel: string | null
  // Paragraph indexes are only meaningful within their own
  // photograph, so a stitched draft keeps them per page: index 0
  // on one photo must never claim a marginalium tied to
  // paragraph 0 on the next.
  paragraphIndexesByPage: Record<string, number[]>
  sortKey: number
}

// How far apart two printed regions sit vertically (0 when they
// overlap), as a fraction of the page height.
const verticalGap = (a: BBox, b: BBox) =>
  Math.max(0, Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height)))

// The passage on this page a marginalium belongs to: the one the
// extractor tied it to by paragraph when it said so; else the
// passage its ink actually sits beside (overlapping or nearly
// touching vertically — a passage half a page away is not its
// subject); else the nearest in reading order (the preceding
// passage wins ties — pencil usually comments on what it sits
// beside or just below).
function marginaliaTarget(
  onPage: WorkingDraft[],
  seg: PageSegment,
  segIndex: number,
  passageIndexes: number[],
  pageId: string
): WorkingDraft | null {
  if (!onPage.length) return null
  const tiedIndexes = seg.paragraphIndexes?.length
    ? onPage
        .map((draft, i) => ({ draft, i }))
        .filter(({ draft }) =>
          (draft.paragraphIndexesByPage[pageId] ?? []).some((idx) =>
            seg.paragraphIndexes!.includes(idx)
          )
        )
        .map(({ i }) => i)
    : []
  if (tiedIndexes.length === 1) return onPage[tiedIndexes[0]]
  if (tiedIndexes.length > 1) {
    // Several selections can come from one long paragraph. The
    // paragraph tie no longer chooses among them, so the ink's
    // height does, with reading order as its fallback.
    if (seg.bbox) {
      let best: WorkingDraft | null = null
      let bestGap = Infinity
      for (const i of tiedIndexes) {
        const draft = onPage[i]
        const box = draft.pages.find((r) => r.page === pageId)?.bbox
        if (!box) continue
        const gap = verticalGap(box, seg.bbox)
        if (gap < bestGap) { bestGap = gap; best = draft }
      }
      if (best) return best
    }
    let best: WorkingDraft | null = null
    let bestDist = Infinity
    for (const i of tiedIndexes) {
      const d = Math.abs(passageIndexes[i] - segIndex)
      if (d < bestDist || (d === bestDist && passageIndexes[i] < segIndex)) {
        bestDist = d
        best = onPage[i]
      }
    }
    if (best) return best
  }
  if (seg.bbox) {
    let best: WorkingDraft | null = null
    let bestGap = Infinity
    for (const draft of onPage) {
      const box = draft.pages.find((r) => r.page === pageId)?.bbox
      if (!box) continue
      const gap = verticalGap(box, seg.bbox)
      if (gap < bestGap) { bestGap = gap; best = draft }
    }
    if (best && bestGap <= 0.08) return best
    if (best) return null
  }
  let best: WorkingDraft | null = null
  let bestDist = Infinity
  onPage.forEach((draft, i) => {
    const d = Math.abs(passageIndexes[i] - segIndex)
    if (d < bestDist || (d === bestDist && passageIndexes[i] < segIndex)) {
      bestDist = d
      best = draft
    }
  })
  return best
}

// Stitch ordered pages into drafts in reading order. A passage joins
// the previous draft when either side says the bracket runs over the
// turn; marginalia attach to a passage on their own page as its take,
// or stand alone (text blank, take set) when the page has no passage.
export function stitchPages(pages: readonly StitchPageInput[]): StitchedDraft[] {
  const drafts: WorkingDraft[] = []
  let open: WorkingDraft | null = null

  pages.forEach((page, pageIndex) => {
    const onPage: WorkingDraft[] = []
    const passageIndexes: number[] = []
    const marginalia: { seg: PageSegment; segIndex: number }[] = []
    const key = (segIndex: number) => pageIndex * 100000 + segIndex

    // Passages first, so a margin note at the top of the page can
    // still attach to the first passage below it.
    page.segments.forEach((seg, segIndex) => {
      const text = seg.text.trim()
      if (!text) return
      if (seg.kind === 'marginalia') {
        marginalia.push({ seg, segIndex })
        return
      }

      // A continuation is claimed by flags, but photographed
      // pages need not be printed neighbours: across a proven
      // folio gap (vii → xii) one flag is just a passage running
      // off an edge, so only both sides agreeing join. On a proven
      // page turn — or when folios can't be compared — the old
      // one-flag rule stands.
      const distance = open ? folioDistance(open.lastLabel, page.pageLabel) : null
      const knownGap = distance !== null && distance !== 1
      const bothFlagged = Boolean(open?.continues && seg.continuesFromPrev)
      // Annotation-first segments carry actual page-edge and
      // sentence evidence. When the open draft has it, that
      // evidence is the whole rule: the previous selection must
      // end at the last line mid-sentence, and this segment must
      // begin at the first line mid-sentence. A new paragraph
      // flagged as a continuation can never satisfy it. Legacy
      // segments without the evidence keep the flag rule below.
      const openRich =
        open?.endsAtLastLine !== undefined || open?.endsMidSentence !== undefined
      const richJoin = Boolean(
        open?.endsAtLastLine &&
          open.endsMidSentence &&
          seg.startsAtFirstLine &&
          seg.startsMidSentence
      )
      const canJoin = openRich
        ? richJoin
        : Boolean(
            open && (bothFlagged || (!knownGap && (open.continues || seg.continuesFromPrev)))
          )
      // A page-top completion candidate is not a note in its own
      // right. If it cannot finish the open selection, drop it.
      if (seg.continuationOnly && !(open && canJoin)) return
      if (open && canJoin) {
        open.text = joinContinuation(open.text, text)
        open.pages.push({ page: page.pageId, bbox: seg.bbox })
        open.pageLabel = pageRangeLabel(open.firstLabel, page.pageLabel)
        open.lastLabel = page.pageLabel
        open.pageGuessed = open.pageGuessed || Boolean(page.pageGuessed)
        open.continues = Boolean(seg.continuesToNext)
        open.endsAtLastLine = seg.endsAtLastLine
        open.endsMidSentence = seg.endsMidSentence
        open.paragraphIndexesByPage = {
          ...open.paragraphIndexesByPage,
          [page.pageId]: [
            ...new Set([
              ...(open.paragraphIndexesByPage[page.pageId] ?? []),
              ...(seg.paragraphIndexes ?? []),
            ]),
          ],
        }
        onPage.push(open)
        passageIndexes.push(segIndex)
        return
      }

      const draft: WorkingDraft = {
        kind: 'passage',
        text,
        take: '',
        pageLabel: page.pageLabel,
        pageGuessed: Boolean(page.pageGuessed),
        pages: [{ page: page.pageId, bbox: seg.bbox }],
        continues: Boolean(seg.continuesToNext),
        endsAtLastLine: seg.endsAtLastLine,
        endsMidSentence: seg.endsMidSentence,
        firstLabel: page.pageLabel,
        lastLabel: page.pageLabel,
        paragraphIndexesByPage: { [page.pageId]: [...(seg.paragraphIndexes ?? [])] },
        sortKey: key(segIndex),
      }
      drafts.push(draft)
      onPage.push(draft)
      passageIndexes.push(segIndex)
      open = draft
    })

    for (const { seg, segIndex } of marginalia) {
      const text = seg.text.trim()
      const target = marginaliaTarget(onPage, seg, segIndex, passageIndexes, page.pageId)
      if (target) {
        target.take = target.take ? target.take + '\n\n' + text : text
      } else {
        drafts.push({
          kind: 'marginalia',
          text: '',
          take: text,
          pageLabel: page.pageLabel,
          pageGuessed: Boolean(page.pageGuessed),
          pages: [{ page: page.pageId, bbox: seg.bbox }],
          continues: false,
          firstLabel: page.pageLabel,
          lastLabel: page.pageLabel,
          paragraphIndexesByPage: { [page.pageId]: [...(seg.paragraphIndexes ?? [])] },
          sortKey: key(segIndex),
        })
      }
    }

    // A page with no passages leaves the continuation state alone:
    // the next page may still close an open bracket.
    if (onPage.length && open && !onPage.includes(open)) {
      open = onPage[onPage.length - 1]
    }
  })

  return drafts
    .sort((a, b) => a.sortKey - b.sortKey)
    .map(({ continues: _c, endsAtLastLine: _e, endsMidSentence: _m, firstLabel: _f, lastLabel: _l, paragraphIndexesByPage: _p, sortKey: _s, ...draft }) => draft)
}

// Pixel rect for a passage crop, with a little air around the model's
// box (vision boxes hug tight and clip ascenders). Clamped to the
// image; never smaller than a pixel.
export function bboxToPixels(
  bbox: BBox,
  imageWidth: number,
  imageHeight: number,
  padFrac = 0.02
): { left: number; top: number; width: number; height: number } {
  const padX = imageWidth * padFrac
  const padY = imageHeight * padFrac
  const left = Math.max(0, Math.floor(bbox.x * imageWidth - padX))
  const top = Math.max(0, Math.floor(bbox.y * imageHeight - padY))
  const right = Math.min(imageWidth, Math.ceil((bbox.x + bbox.width) * imageWidth + padX))
  const bottom = Math.min(imageHeight, Math.ceil((bbox.y + bbox.height) * imageHeight + padY))
  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  }
}
