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
//              list items ("6. [1](#ipfootnote0)") drop out.
// Unmarked definition paragraphs cannot be paired and stay as body
// text; their inline references still become superscripts instead
// of links that leave the reader or go nowhere.
function normalizeLegacyFootnotes(md: string): string {
  let out = md

  // Instapaper definition list items pair by displayed number when
  // an inline reference with that number exists.
  const ipRefs = new Set(
    [...out.matchAll(/\[(\d+)\]\(#ipfootnote\d+\)/g)].map((m) => m[1]),
  )
  if (ipRefs.size) {
    out = out.replace(
      /^[ \t]*\d+[.)][ \t]+\[(\d+)\.\]\(#ipfootnote\d+\)[ \t]*/gm,
      (whole, n: string) => (ipRefs.has(n) ? `[^${n}]: ` : whole),
    )
    // Junk tail list of bare references: no text, drop the lines.
    out = out.replace(/^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*\n?/gm, '')
    out = out.replace(/\[(\d+)\]\(#ipfootnote\d+\)/g, '[^$1]')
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
  // Protect fenced code from every footnote transform.
  const segments = input.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g)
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
