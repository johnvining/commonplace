// Copy a note as a PNG: just the note text, then the author and the
// work. No title, page, nick, date, or stamp — a neat quote card.
//
// The layout half is pure (a measure function is injected) so it can
// be tested without a canvas; rendering and the clipboard live below.

import { joinAuthorNames, AuthorLike } from './authorsDisplay'

// Design-system tokens (tokens.css): --surface, --ink, --muted,
// --font-reading. Canvas can't read CSS variables, so the values are
// repeated here; keep them in step with tokens.css.
const BACKGROUND = '#ffffff'
const INK = '#1b1b1a'
const MUTED = '#6e6e6b'
const FONT = "'Iowan Old Style', Charter, 'Source Serif Pro', Georgia, serif"

export const NOTE_PNG = {
  width: 880,
  padding: 72,
  bodySize: 26,
  bodyLeading: 40, // 26 * ~1.55
  paragraphGap: 20,
  attributionGap: 38,
  attributionSize: 20,
  attributionLeading: 30,
  scale: 2,
}

// Markdown -> plain readable text, paragraph breaks kept. Emphasis
// and code markers go, links keep their text, headings and quotes
// become plain lines, list items get a bullet.
export function stripMarkdown(text: string): string {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inFence = false
  for (const raw of lines) {
    let line = raw
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence) {
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) continue // rule
      line = line.replace(/^\s{0,3}#{1,6}\s+/, '') // heading
      line = line.replace(/^(\s*>\s?)+/, '') // blockquote
      line = line.replace(/^(\s*)[-*+]\s+/, '$1• ') // bullet list
      line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // image -> alt
      line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // link -> text
      line = line.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1') // reference link
      line = line.replace(/\[\^[^\]]+\]/g, '') // footnote ref
      line = line.replace(/(\*\*|__)(.+?)\1/g, '$2')
      line = line.replace(/(\*|_)([^*_]+?)\1/g, '$2')
      line = line.replace(/~~(.+?)~~/g, '$1')
      line = line.replace(/`([^`]+)`/g, '$1')
      line = line.replace(/<[^>]+>/g, '') // inline HTML
      line = line
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&amp;/g, '&')
      line = line.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1')
    }
    out.push(line.replace(/\s+$/, ''))
  }
  // Collapse 3+ blank lines to one paragraph break; trim the ends.
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface PngSegment {
  text: string
  italic?: boolean
}

export interface PngLine {
  segments: PngSegment[]
  y: number // baseline, 1x coordinates
  size: number
  color: string
}

export interface NotePngLayout {
  width: number
  height: number
  lines: PngLine[]
}

type Measure = (text: string, size: number, italic: boolean) => number

// Greedy word wrap over styled segments. A word longer than the line
// is broken by character so nothing is ever clipped.
function wrapSegments(
  segments: PngSegment[],
  maxWidth: number,
  size: number,
  measure: Measure,
): PngSegment[][] {
  const words: PngSegment[] = []
  for (const seg of segments) {
    for (const word of seg.text.split(/\s+/)) {
      if (word) words.push({ text: word, italic: seg.italic })
    }
  }
  const lines: PngSegment[][] = []
  let line: PngSegment[] = []
  let lineWidth = 0
  const spaceWidth = measure(' ', size, false)

  // Punctuation that opens a segment (the ", " before a work title)
  // hugs the previous word instead of taking a space before it.
  const hugsPrevious = (text: string) => /^[,.;:!?)\]]/.test(text)

  const pushWord = (word: PngSegment) => {
    const sep = line.length && !hugsPrevious(word.text) ? ' ' : ''
    const last = line[line.length - 1]
    if (last && !!last.italic === !!word.italic) {
      last.text += sep + word.text
    } else {
      line.push({ text: sep + word.text, italic: word.italic })
    }
  }

  for (const word of words) {
    let rest = word.text
    while (rest) {
      const sep = line.length && !hugsPrevious(rest) ? spaceWidth : 0
      const w = measure(rest, size, !!word.italic)
      if (lineWidth + sep + w <= maxWidth) {
        pushWord({ text: rest, italic: word.italic })
        lineWidth += sep + w
        rest = ''
      } else if (!line.length) {
        // Single word wider than the line: take what fits.
        let n = rest.length
        while (n > 1 && measure(rest.slice(0, n), size, !!word.italic) > maxWidth) n--
        pushWord({ text: rest.slice(0, n), italic: word.italic })
        lines.push(line)
        line = []
        lineWidth = 0
        rest = rest.slice(n)
      } else {
        lines.push(line)
        line = []
        lineWidth = 0
      }
    }
  }
  if (line.length) lines.push(line)
  return lines
}

export function layoutNotePng(
  input: { text: string; authors?: AuthorLike[] | null; work?: string | null },
  measure: Measure,
): NotePngLayout | null {
  const plain = stripMarkdown(input.text ?? '')
  if (!plain) return null

  const { width, padding, bodySize, bodyLeading, paragraphGap } = NOTE_PNG
  const maxWidth = width - padding * 2
  const lines: PngLine[] = []
  let y = padding + bodySize // first baseline

  const paragraphs = plain.split('\n\n')
  paragraphs.forEach((paragraph, pi) => {
    if (pi > 0) y += paragraphGap
    // Single line breaks inside a paragraph stay line breaks (verse,
    // lists); each source line wraps on its own.
    for (const sourceLine of paragraph.split('\n')) {
      if (!sourceLine.trim()) continue
      const wrapped = wrapSegments([{ text: sourceLine }], maxWidth, bodySize, measure)
      for (const segments of wrapped) {
        lines.push({ segments, y, size: bodySize, color: INK })
        y += bodyLeading
      }
    }
  })
  y -= bodyLeading // back to the last body baseline

  const authorText = joinAuthorNames(input.authors)
  const workText = (input.work ?? '').trim()
  if (authorText || workText) {
    const segments: PngSegment[] = [{ text: '— ' }]
    if (authorText) segments.push({ text: authorText })
    if (authorText && workText) segments.push({ text: ', ' })
    if (workText) segments.push({ text: workText, italic: true })
    y += NOTE_PNG.attributionGap + NOTE_PNG.attributionSize
    const wrapped = wrapSegments(
      segments,
      maxWidth,
      NOTE_PNG.attributionSize,
      measure,
    )
    for (const segs of wrapped) {
      lines.push({
        segments: segs,
        y,
        size: NOTE_PNG.attributionSize,
        color: MUTED,
      })
      y += NOTE_PNG.attributionLeading
    }
    y -= NOTE_PNG.attributionLeading
  }

  return { width, height: Math.ceil(y + padding), lines }
}

function canvasMeasure(ctx: CanvasRenderingContext2D): Measure {
  return (text, size, italic) => {
    ctx.font = `${italic ? 'italic ' : ''}${size}px ${FONT}`
    return ctx.measureText(text).width
  }
}

export async function renderNotePngBlob(input: {
  text: string
  authors?: AuthorLike[] | null
  work?: string | null
}): Promise<Blob | null> {
  const probe = document.createElement('canvas').getContext('2d')
  if (!probe) return null
  const layout = layoutNotePng(input, canvasMeasure(probe))
  if (!layout) return null

  // 2x for retina; a very long note scales down rather than hitting
  // the browser's canvas height limit and clipping.
  const scale = Math.min(NOTE_PNG.scale, 16000 / layout.height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(layout.width * scale)
  canvas.height = Math.round(layout.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.scale(scale, scale)
  ctx.fillStyle = BACKGROUND
  ctx.fillRect(0, 0, layout.width, layout.height)
  ctx.textBaseline = 'alphabetic'
  for (const line of layout.lines) {
    let x = NOTE_PNG.padding
    ctx.fillStyle = line.color
    for (const seg of line.segments) {
      ctx.font = `${seg.italic ? 'italic ' : ''}${line.size}px ${FONT}`
      ctx.fillText(seg.text, x, line.y)
      x += ctx.measureText(seg.text).width
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}

// 'copied' | 'downloaded' | 'empty'. Clipboard image write needs a
// secure context and permission; when it is refused the PNG is
// downloaded instead, so the click never silently does nothing.
export async function copyNotePng(input: {
  text: string
  authors?: AuthorLike[] | null
  work?: string | null
}): Promise<'copied' | 'downloaded' | 'empty'> {
  if (!stripMarkdown(input.text ?? '')) return 'empty'
  const blobPromise = renderNotePngBlob(input)
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blobPromise as Promise<Blob> }),
    ])
    return 'copied'
  } catch {
    const blob = await blobPromise
    if (!blob) return 'empty'
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'note.png'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    return 'downloaded'
  }
}
