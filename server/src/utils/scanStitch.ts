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
  bbox: BBox | null
  continuesToNext?: boolean
  continuesFromPrev?: boolean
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

// Fill missing printed page numbers from their neighbours. Only plain
// integer folios anchor a guess ("xii" is kept but anchors nothing);
// between two anchors the gap is stepped evenly, outside them pages
// count by one — a photographed batch is in reading order, so +1 per
// page is the honest default. Guesses are flagged, never silent.
export function inferPageLabels(
  labels: readonly (string | null | undefined)[]
): PageLabelGuess[] {
  const known = labels.map((l) => {
    const s = l?.trim()
    return s ? s : null
  })
  const anchor = known.map((l) => (l && /^\d+$/.test(l) ? parseInt(l, 10) : null))
  return known.map((label, i) => {
    if (label) return { label, guessed: false }
    let prev = -1
    for (let j = i - 1; j >= 0; j--) if (anchor[j] != null) { prev = j; break }
    let next = -1
    for (let j = i + 1; j < labels.length; j++) if (anchor[j] != null) { next = j; break }
    if (prev >= 0 && next >= 0) {
      const span = (anchor[next] as number) - (anchor[prev] as number)
      const steps = next - prev
      if (span > 0) {
        return { label: String(Math.round((anchor[prev] as number) + (span * (i - prev)) / steps)), guessed: true }
      }
      return { label: String(anchor[prev]), guessed: true }
    }
    if (prev >= 0) return { label: String((anchor[prev] as number) + (i - prev)), guessed: true }
    if (next >= 0) {
      const value = (anchor[next] as number) - (next - i)
      if (value > 0) return { label: String(value), guessed: true }
    }
    return { label: null, guessed: false }
  })
}

interface WorkingDraft extends StitchedDraft {
  continues: boolean
  firstLabel: string | null
  sortKey: number
}

const centerY = (b: BBox) => b.y + b.height / 2

// The passage on this page a marginalium belongs to: nearest by
// vertical centre when boxes are known, else the nearest in reading
// order (the preceding passage wins ties — pencil usually comments on
// what it sits beside or just below).
function marginaliaTarget(
  onPage: WorkingDraft[],
  seg: PageSegment,
  segIndex: number,
  passageIndexes: number[]
): WorkingDraft | null {
  if (!onPage.length) return null
  if (seg.bbox) {
    let best: WorkingDraft | null = null
    let bestDist = Infinity
    for (const draft of onPage) {
      const box = draft.pages[draft.pages.length - 1]?.bbox
      if (!box) continue
      const d = Math.abs(centerY(box) - centerY(seg.bbox))
      if (d < bestDist) { bestDist = d; best = draft }
    }
    if (best) return best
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

      if (open && (open.continues || seg.continuesFromPrev)) {
        open.text = joinContinuation(open.text, text)
        open.pages.push({ page: page.pageId, bbox: seg.bbox })
        open.pageLabel = pageRangeLabel(open.firstLabel, page.pageLabel)
        open.pageGuessed = open.pageGuessed || Boolean(page.pageGuessed)
        open.continues = Boolean(seg.continuesToNext)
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
        firstLabel: page.pageLabel,
        sortKey: key(segIndex),
      }
      drafts.push(draft)
      onPage.push(draft)
      passageIndexes.push(segIndex)
      open = draft
    })

    for (const { seg, segIndex } of marginalia) {
      const text = seg.text.trim()
      const target = marginaliaTarget(onPage, seg, segIndex, passageIndexes)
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
    .map(({ continues: _c, firstLabel: _f, sortKey: _s, ...draft }) => draft)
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
