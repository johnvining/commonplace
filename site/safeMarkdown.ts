import { marked } from 'marked'
import DOMPurify from 'dompurify'

// Renders user-supplied markdown to HTML safe to inject via
// dangerouslySetInnerHTML. marked alone doesn't strip script/handler payloads,
// and notes/work summaries are arbitrary user text, so we always pass through
// DOMPurify before render.
//
// Keep this the single entry point for markdown → HTML.
//
// Pass { tabbableLinks: false } to keep the links out of the Tab order,
// e.g. in a note that isn't selected, so Tab moves from note to note.
//
// Lists re-render every visible note on selection/focus changes, and
// marked + DOMPurify is the expensive part of a row. Cache by exact
// input (bounded, and never for very large texts) so re-renders of
// unchanged notes are a Map hit instead of a re-parse.
const CACHE_LIMIT = 250
const CACHE_MAX_INPUT = 20_000
const renderedCache = new Map<string, string>()

// Footnotes. marked has no footnote support, so [^1] references and
// [^1]: definitions are handled here: references render as
// superscript numbers linking down to a definitions section at the
// end, each definition linking back up. A reference with no
// definition renders as a plain superscript (no dead link); a
// definition with no reference still shows, without a backlink.
//
// Articles saved before extraction learned footnotes carry legacy
// shapes in stored markdown. Where the pairing is provable they are
// normalized to [^n] form at render time, so unrepaired articles
// still read correctly:
//   Substack:  [1](https://host/post#footnote-1-123) inline, and a
//              [1](https://host/post#footnote-anchor-1-123) marker
//              paragraph followed by the note paragraph.
//   WordPress: [1](https://host/post/#_edn1) inline,
//              [\[1\]](https://host/post/#_ednref1) Note text.
//   Instapaper: [1](#ipfootnote0) inline (dead anchor); definitions
//              as numbered-list items "3. [3.](#ipfootnote7)Note…"
//              pair by their displayed number, and bare-ref tail
//              list items ("6. [1](#ipfootnote0)") drop out. When
//              no marked definitions survive, a trailing numbered
//              list whose items are exactly the referenced numbers
//              (nothing after it, starting after the last reference)
//              is the definition list with its markers stripped.
//   Generic:   [1](#footnote-1) inline (dead anchor); pairs with a
//              [^1]: definition when one exists, else superscript.
// Anything less exact (a trailing list longer or shorter than the
// references, unmarked definition paragraphs) cannot be paired and
// stays as body text; its inline references still become
// superscripts instead of links that leave the reader or go nowhere.

// Pair a trailing numbered list with Instapaper references when it
// is exactly the definition list: every block from some point to
// the end starts with a numbered item, the item numbers are
// exactly the referenced numbers in order, and the list starts
// after the last inline reference. Any mismatch leaves the text
// untouched. Runs on the whole article (a fenced code block
// between the references and the list must not split the pairing),
// ignoring references and lists inside fenced code.
function pairTrailingNumberedList(md: string): string {
  if (!md.includes('#ipfootnote')) return md
  // Marked definitions pair by number in normalizeLegacyFootnotes;
  // a trailing list next to them is not needed and might not be notes.
  if (/^[ \t]*\d+[.)][ \t]+\[\d+\.\]\(#ipfootnote\d+\)/m.test(md)) return md
  const fences = [...md.matchAll(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g)].map(
    (m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const,
  )
  const inFence = (index: number) => fences.some(([a, b]) => index >= a && index < b)
  // Inline references, excluding the junk tail list of bare refs.
  const junkLines = [
    ...md.matchAll(/^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*$/gm),
  ].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const)
  const refMatches = [...md.matchAll(/\[(\d+)\]\(#ipfootnote\d+\)/g)].filter(
    (m) =>
      !inFence(m.index ?? 0) &&
      !junkLines.some(([a, b]) => (m.index ?? 0) >= a && (m.index ?? 0) < b),
  )
  if (!refMatches.length) return md
  const want = [...new Set(refMatches.map((m) => Number(m[1])))].sort((a, b) => a - b)
  const lastRef = refMatches[refMatches.length - 1]
  const lastRefEnd = (lastRef.index ?? 0) + lastRef[0].length
  const blocks = md.split(/\n{2,}/)
  // Character offset of each block in the original text.
  const starts: number[] = []
  let offset = 0
  for (const block of blocks) {
    starts.push(offset)
    offset += block.length + 2
  }
  for (let s = 0; s < blocks.length; s++) {
    if (starts[s] <= lastRefEnd || inFence(starts[s])) continue
    const tail = blocks.slice(s).filter((b) => b.trim())
    if (!tail.length || !tail.every((b) => /^[ \t]{0,3}\d+[.)][ \t]/.test(b))) {
      continue
    }
    const numbers = tail.flatMap((b) =>
      [...b.matchAll(/^[ \t]{0,3}(\d+)[.)][ \t]+/gm)].map((m) => Number(m[1])),
    )
    if (numbers.length !== want.length || numbers.some((n, i) => n !== want[i])) {
      continue
    }
    const converted = tail.map((block) =>
      block
        .split('\n')
        .map((line) => {
          const item = line.match(/^[ \t]{0,3}(\d+)[.)][ \t]+(.*)$/)
          if (item) return `[^${item[1]}]: ${item[2]}`
          // Continuation of the definition above it.
          return line.trim() ? `    ${line.trim()}` : line
        })
        .join('\n'),
    )
    return [...blocks.slice(0, s), ...converted].join('\n\n')
  }
  return md
}

function normalizeLegacyFootnotes(md: string): string {
  let out = md

  // Instapaper. Marked definition items convert even when no inline
  // reference survived: an orphan definition still shows in the
  // definitions section, without a backlink, instead of as a list
  // of dead links.
  const ipMarkedDefs = /^[ \t]*\d+[.)][ \t]+\[\d+\.\]\(#ipfootnote\d+\)/m.test(out)
  const ipRefs = new Set(
    [...out.matchAll(/\[(\d+)\]\(#ipfootnote\d+\)/g)].map((m) => m[1]),
  )
  if (ipRefs.size || ipMarkedDefs) {
    out = out.replace(
      /^[ \t]*\d+[.)][ \t]+\[(\d+)\.\]\(#ipfootnote\d+\)[ \t]*/gm,
      '[^$1]: ',
    )
    // Junk tail list of bare references: no text, drop the lines.
    out = out.replace(/^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*\n?/gm, '')
    out = out.replace(/\[(\d+)\]\(#ipfootnote\d+\)/g, '[^$1]')
  }
  // Dead backlinks at the end of unmarked definition paragraphs.
  if (out.includes('#ipfootnote')) {
    out = out.replace(/[ \t]*\[↩\]\(#ipfootnote\d+\)/g, '')
  }

  // WordPress endnotes.
  out = out.replace(
    /^[ \t]*\[\\\[(\d+)\\\]\]\([^)]*#_ednref\1\)[ \t]*/gm,
    '[^$1]: ',
  )
  out = out.replace(/\[\\?\[?(\d+)\\?\]?\]\([^)]*#_edn(\d+)\)/g, '[^$2]')

  // Substack inline references (definition markers handled below;
  // the anchor form must not match here).
  out = out.replace(
    /\[(\d+)\]\((?:https?:\/\/[^)\s]*)?#footnote-(\d+)-[^)\s]*\)/g,
    (whole, _text: string, n: string) => `[^${n}]`,
  )

  // Generic dead anchors: [1](#footnote-1). Pairs with a [^1]:
  // definition when one exists, else a plain superscript.
  out = out.replace(/\[(\d+)\]\(#footnote-\1\)/g, '[^$1]')

  // Substack definition markers: a marker paragraph, then the note
  // paragraph. Consume exactly one following block — a longer note's
  // extra paragraphs stay as body text at the end rather than
  // swallowing whatever follows the footnotes.
  if (out.includes('#footnote-anchor-')) {
    const blocks = out.split(/\n{2,}/)
    const kept: string[] = []
    for (let i = 0; i < blocks.length; i++) {
      const m = blocks[i]
        .trim()
        .match(/^\[(\d+)\]\([^)]*#footnote-anchor-\1-[^)]*\)[ \t]*([\s\S]*)$/)
      if (!m) {
        kept.push(blocks[i])
        continue
      }
      const inlineText = m[2].trim()
      if (inlineText) {
        kept.push(`[^${m[1]}]: ${inlineText}`)
      } else if (i + 1 < blocks.length) {
        kept.push(`[^${m[1]}]: ${blocks[i + 1].trim()}`)
        i++
      }
      // A marker with nothing after it carries no text; drop it.
    }
    out = kept.join('\n\n')
  }

  return out
}

// Split out [^label]: definitions (with indented continuation
// lines). Returns the body markdown and label -> definition text.
function extractFootnoteDefinitions(md: string): {
  body: string
  definitions: Map<string, string>
} {
  const definitions = new Map<string, string>()
  const bodyLines: string[] = []
  const lines = md.split('\n')
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
    const m = !inFence && line.match(/^[ \t]{0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/)
    if (!m) {
      bodyLines.push(line)
      continue
    }
    const parts = [m[2]]
    // Continuation: indented lines, and blank lines that lead to one.
    while (i + 1 < lines.length) {
      const next = lines[i + 1]
      if (/^(?: {4}|\t)/.test(next)) {
        parts.push(next.replace(/^(?: {4}|\t)/, ''))
        i++
      } else if (
        !next.trim() &&
        i + 2 < lines.length &&
        /^(?: {4}|\t)/.test(lines[i + 2])
      ) {
        parts.push('')
        i++
      } else break
    }
    const label = m[1]
    if (!definitions.has(label)) {
      definitions.set(label, parts.join('\n').trim())
    }
  }
  return { body: bodyLines.join('\n'), definitions }
}

// Render markdown with footnotes. The superscript number is the same
// character the legacy link showed, so saved highlight anchors
// (text + prefix/suffix over rendered text) keep matching.
function renderWithFootnotes(input: string): string {
  // Trailing-list pairing sees the whole article; the other legacy
  // transforms run per segment so fenced code stays untouched.
  const paired = pairTrailingNumberedList(input)
  const segments = paired.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g)
  const normalized = segments
    .map((seg, i) => (i % 2 === 1 ? seg : normalizeLegacyFootnotes(seg)))
    .join('')
  const { body, definitions } = extractFootnoteDefinitions(normalized)

  const numbers = new Map<string, number>()
  const refCounts = new Map<string, number>()
  const numberFor = (label: string): number => {
    let n = numbers.get(label)
    if (n === undefined) {
      n = numbers.size + 1
      numbers.set(label, n)
    }
    return n
  }

  // References, skipping inline code spans and escaped \[^…].
  const withRefs = body
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g)
    .map((seg, i) => {
      if (i % 2 === 1) return seg
      return seg.replace(
        /(?<!\\)\[\^([^\]\s]+)\](?!:)/g,
        (_whole, label: string) => {
          const n = numberFor(label)
          if (!definitions.has(label)) {
            return `<sup class="footnote-ref">${n}</sup>`
          }
          const count = (refCounts.get(label) || 0) + 1
          refCounts.set(label, count)
          const id = count === 1 ? `fnref-${n}` : `fnref-${n}-${count}`
          return `<sup class="footnote-ref" id="${id}"><a href="#fn-${n}">${n}</a></sup>`
        },
      )
    })
    .join('')

  let raw = marked.parse(withRefs, { async: false }) as string

  if (definitions.size) {
    // Definitions nobody referenced get numbers after the referenced
    // ones, in definition order.
    for (const label of definitions.keys()) numberFor(label)
    const items = [...definitions.entries()]
      .sort((a, b) => (numbers.get(a[0]) as number) - (numbers.get(b[0]) as number))
      .map(([label, text]) => {
        const n = numbers.get(label) as number
        let html = (marked.parse(text, { async: false }) as string).trim()
        if (refCounts.has(label)) {
          const backref = ` <a class="footnote-backref" href="#fnref-${n}" aria-label="Back to reference ${n}">↩</a>`
          html = html.endsWith('</p>')
            ? html.slice(0, -'</p>'.length) + backref + '</p>'
            : html + backref
        }
        return `<li id="fn-${n}">${html}</li>`
      })
      .join('\n')
    raw += `\n<section class="footnotes">\n<hr>\n<ol>\n${items}\n</ol>\n</section>\n`
  }

  return raw
}

export function renderMarkdown(
  input: string | null | undefined,
  { tabbableLinks = true }: { tabbableLinks?: boolean } = {}
): string {
  if (!input) return ''
  const cacheable = input.length <= CACHE_MAX_INPUT
  const key = cacheable ? `${tabbableLinks ? '1' : '0'}\u0000${input}` : null
  if (key) {
    const hit = renderedCache.get(key)
    if (hit !== undefined) return hit
  }
  // Extractors emit linked images with blank lines inside the link
  // text, which marked renders as a literal bracket pair around
  // the image. Collapse to one line.
  const normalized = input.replace(
    /\[\s*!\[([^\]]*)\]\(([^)]+)\)\s*\]\(([^)]+)\)/g,
    "[![$1]($2)]($3)"
  )
  const raw = renderWithFootnotes(normalized)
  const html = DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    // Block javascript:, data:, vbscript: URIs in href/src
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|ftp):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  })
  // DOMPurify's output is normalized, so every link opens with "<a ".
  const rendered = tabbableLinks ? html : html.replace(/<a(?=[\s>])/g, '<a tabindex="-1"')
  if (key) {
    if (renderedCache.size >= CACHE_LIMIT) {
      const oldest = renderedCache.keys().next().value
      if (oldest !== undefined) renderedCache.delete(oldest)
    }
    renderedCache.set(key, rendered)
  }
  return rendered
}
