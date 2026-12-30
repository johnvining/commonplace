// Pure parsing for the writing prototype: heading outline and
// open TODO / TK markers, both with character offsets so a click
// in a sidebar can put the editor cursor on the exact line.

export interface Heading {
  level: number
  text: string
  offset: number
  line: number
}

// Index of the heading section the cursor is under: the last
// heading at or before the cursor, -1 before the first heading.
export function currentHeadingIndex(headings: Heading[], offset: number): number {
  let idx = -1
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].offset <= offset) idx = i
    else break
  }
  return idx
}

export interface Marker {
  kind: 'TODO' | 'TK'
  text: string
  offset: number
  line: number
}

export function parseHeadings(markdown: string): Heading[] {
  const out: Heading[] = []
  let offset = 0
  let inFence = false
  const lines = markdown.split('\n')
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence
    if (!inFence) {
      const m = raw.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (m) out.push({ level: m[1].length, text: m[2], offset, line: i + 1 })
    }
    offset += raw.length + 1
  })
  return out
}

export function parseMarkers(markdown: string): Marker[] {
  const out: Marker[] = []
  let offset = 0
  let inFence = false
  const lines = markdown.split('\n')
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence
    if (!inFence) {
      // Open markers only: TODO / TK not struck through and not in a
      // completed checkbox. "TODO:", "[TODO]", "TK —" all count.
      // Each marker in a paragraph is its own entry: a marker's
      // text runs only to the next marker on the line, never to
      // end of line (that swallowed every later marker).
      const done = /^\s*[-*]\s*\[[xX]\]/.test(raw)
      if (!done) {
        const scrubbed = raw.replace(/`[^`\n]*`/g, (x) => ' '.repeat(x.length))
        const struck: [number, number][] = []
        const strikeRe = /~~[^~]*~~/g
        let s: RegExpExecArray | null
        while ((s = strikeRe.exec(scrubbed))) struck.push([s.index, s.index + s[0].length])
        const found: { kind: 'TODO' | 'TK'; index: number; end: number }[] = []
        const re = /\b(TODO|TK)\b/g
        let m: RegExpExecArray | null
        while ((m = re.exec(scrubbed))) {
          if (struck.some(([a, b]) => m!.index >= a && m!.index < b)) continue
          found.push({ kind: m[1] as 'TODO' | 'TK', index: m.index, end: m.index + m[0].length })
        }
        found.forEach((f, j) => {
          const stop = j + 1 < found.length ? found[j + 1].index : raw.length
          const text = raw
            .slice(f.end, stop)
            .replace(/~~[^~]*~~/g, ' ')
            .replace(/^[\s:—\-\]]+/, '')
            .replace(stop < raw.length ? /[\s,;—\-~)\]]+$/ : /[\s,;—\-~]+$/, '')
            .replace(/\s+/g, ' ')
            .trim()
          out.push({
            kind: f.kind,
            text: text || (found.length === 1 ? raw.trim() : ''),
            offset: offset + f.index,
            line: i + 1,
          })
        })
      }
    }
    offset += raw.length + 1
  })
  return out
}

export interface StartHere {
  text: string
  offset: number
  line: number
}

// "START HERE" resume markers, exact uppercase as written.
// Context is the rest of the marker line, else the next
// non-empty line, else the heading section it sits under, so
// several markers in one draft are tellable apart in the
// sidebar. Fenced code and inline code do not count.
export function parseStartHere(markdown: string): StartHere[] {
  const out: StartHere[] = []
  const lines = markdown.split('\n')
  const headings = parseHeadings(markdown)
  let offset = 0
  let inFence = false
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence
    if (!inFence) {
      const scrubbed = raw.replace(/`[^`\n]*`/g, (x) => ' '.repeat(x.length))
      // Several markers on one line are separate entries; a
      // marker's context runs only to the next marker.
      const starts: number[] = []
      const re = /\bSTART HERE\b/g
      let m: RegExpExecArray | null
      while ((m = re.exec(scrubbed))) starts.push(m.index)
      starts.forEach((index, j) => {
        const stop = j + 1 < starts.length ? starts[j + 1] : raw.length
        let text = raw
          .slice(index + 'START HERE'.length, stop)
          .replace(/^[\s:—\-]+/, '')
          .replace(stop < raw.length ? /[\s,;—\-]+$/ : /$/, '')
          .trim()
        if (!text && stop === raw.length) {
          for (let k = i + 1; k < lines.length; k++) {
            const next = lines[k].trim().replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '')
            if (next) { text = next; break }
          }
        }
        if (!text) {
          const h = currentHeadingIndex(headings, offset + index)
          text = h >= 0 ? headings[h].text : ''
        }
        out.push({ text, offset: offset + index, line: i + 1 })
      })
    }
    offset += raw.length + 1
  })
  return out
}

export function wordCount(markdown: string): number {
  const words = markdown.replace(/[#>*_`\-]/g, ' ').match(/\S+/g)
  return words ? words.length : 0
}

// Commonplace nicks inline in a draft: n/w/i/p/a + six digits,
// optionally colon-prefixed (`:n053993`), backticked or bare.
// In the hybrid editor they render as pills; a plain click
// pushes the record on the material pane's stack.

export const NICK_RE = /:?\b([nwipa]\d{6})\b/g

export interface NickRef {
  nick: string
  offset: number
  line: number
}

export function parseNicks(markdown: string): NickRef[] {
  const out: NickRef[] = []
  let offset = 0
  let inFence = false
  markdown.split('\n').forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence
    if (!inFence) {
      const line = raw
      let m: RegExpExecArray | null
      const re = new RegExp(NICK_RE.source, 'g')
      while ((m = re.exec(line))) {
        out.push({ nick: m[1], offset: offset + m.index, line: i + 1 })
      }
    }
    offset += raw.length + 1
  })
  return out
}

// Nick at a character offset (editor cursor), or null.
export function nickAt(markdown: string, offset: number): string | null {
  for (const ref of parseNicks(markdown)) {
    const start = ref.offset
    const end = start + (markdown[start] === ':' ? 8 : 7)
    if (offset >= start && offset <= end) return ref.nick
  }
  return null
}

// Rewrite bare nicks as markdown links to /<nick>.
export function linkifyNicks(markdown: string): string {
  let inFence = false
  return markdown
    .split('\n')
    .map((raw) => {
      if (/^\s*(```|~~~)/.test(raw)) {
        inFence = !inFence
        return raw
      }
      if (inFence) return raw
      // A backticked nick is still a nick reference here.
      const unbackticked = raw.replace(/`:?([nwipa]\d{6})`/g, '[$1](/$1)')
      // Split out inline code and existing links, linkify the rest.
      return unbackticked
        .split(/(`[^`]*`|\[[^\]]*\]\([^)]*\))/)
        .map((part) => {
          if (!part || part.startsWith('`') || part.startsWith('[')) return part
          return part.replace(/:?\b([nwipa]\d{6})\b/g, '[$1](/$1)')
        })
        .join('')
    })
    .join('\n')
}

// URL state: the active piece, both panes' files, and the
// active pane live in the query string, so a refresh (or a
// copied link) stays on the same work:
//   /writing?piece=<id>&left=<fileId>&right=<fileId>&pane=0
// File ids are scoped to the piece (every piece's first draft is
// id "draft"), so piece is always present alongside them.

export interface WritingUrlState {
  pieceId: string
  paneFiles: [string, string]
  activePane: 0 | 1
}

export function encodeWritingUrl(state: WritingUrlState): string {
  const q = new URLSearchParams()
  q.set('piece', state.pieceId)
  q.set('left', state.paneFiles[0])
  q.set('right', state.paneFiles[1])
  q.set('pane', String(state.activePane))
  return q.toString()
}

// Only a plain left click may be handled in-page. Modified
// clicks (Cmd/Ctrl/Shift/Alt, middle button) belong to the
// browser: anchors carry a real href so they open a new tab.
export function isPlainLeftClick(e: {
  button: number; metaKey: boolean; ctrlKey: boolean
  shiftKey: boolean; altKey: boolean
}): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
}

export function parseWritingUrl(search: string): Partial<WritingUrlState> {
  const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const out: Partial<WritingUrlState> = {}
  const piece = q.get('piece')
  if (piece) out.pieceId = piece
  const left = q.get('left')
  const right = q.get('right')
  if (left || right) out.paneFiles = [left || '', right || '']
  const pane = q.get('pane')
  if (pane === '0' || pane === '1') out.activePane = Number(pane) as 0 | 1
  return out
}

// Pasting bulleted items into a bulleted list: normalize the
// pasted bullets to the current list instead of duplicating
// markers ("- - item", "- • item"). Returns null when the paste
// needs no normalization (not a bullet line, or no bullets in
// the pasted text). Relative indentation is preserved.
export function normalizeBulletPaste(pasted: string, currentLine: string): string | null {
  const cur = currentLine.match(/^(\s*)[-*+•]\s+/)
  if (!cur) return null
  const lines = pasted.replace(/\r\n?/g, '\n').split('\n')
  const bullet = /^(\s*)(?:[-*+•]|\d+[.)])\s+(.*)$/
  if (!lines.some((l) => bullet.test(l))) return null
  const baseIndent = Math.min(
    ...lines.filter((l) => bullet.test(l)).map((l) => l.match(bullet)![1].length)
  )
  const out = lines.map((l, i) => {
    const m = l.match(bullet)
    if (!m) return l
    const rel = ' '.repeat(Math.max(0, m[1].length - baseIndent))
    // First item lands on the current bullet line, which already
    // has its marker: emit text only, no duplicate bullet.
    if (i === 0) return m[2]
    return `${cur[1]}${rel}- ${m[2]}`
  })
  return out.join('\n')
}

// Footnotes: standard markdown [^label] references with
// [^label]: definitions (indented continuation lines included).
// Display numbers follow first-reference order, then orphan
// definitions in definition order — the same numbering
// safeMarkdown renders with, so the hybrid editor, the sidebar
// list, and rendered output all agree. Labels are stable text;
// inserting a footnote never renumbers existing labels.

export interface FootnoteRef {
  label: string
  offset: number
  line: number
  number: number
}

export interface FootnoteDefinition {
  label: string
  text: string
  offset: number // start of the [^label]: marker
  textOffset: number // where the definition text starts (edit point)
  endOffset: number // end of the definition block
  line: number
  number: number
  orphan: boolean // defined, never referenced
  duplicate: boolean // a later definition of the same label
}

export interface Footnotes {
  refs: FootnoteRef[]
  definitions: FootnoteDefinition[]
  missing: { label: string; number: number; offset: number }[] // referenced, no definition
}

const FOOTNOTE_DEF_RE = /^[ \t]{0,3}\[\^([^\]\s]+)\]:[ \t]?/
const FOOTNOTE_REF_RE = /(?<!\\)\[\^([^\]\s]+)\](?!:)/g

export function parseFootnotes(markdown: string): Footnotes {
  const lines = markdown.split('\n')
  const starts: number[] = []
  let offset = 0
  for (const raw of lines) {
    starts.push(offset)
    offset += raw.length + 1
  }
  const refs: FootnoteRef[] = []
  const definitions: FootnoteDefinition[] = []
  const seenDefLabels = new Set<string>()
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const def = raw.match(FOOTNOTE_DEF_RE)
    if (def) {
      const parts = [raw.slice(def[0].length)]
      let end = i
      // Continuation: indented lines, and blank lines leading to one.
      while (end + 1 < lines.length) {
        const next = lines[end + 1]
        if (/^(?: {4}|\t)/.test(next)) {
          parts.push(next.replace(/^(?: {4}|\t)/, ''))
          end++
        } else if (
          !next.trim() &&
          end + 2 < lines.length &&
          /^(?: {4}|\t)/.test(lines[end + 2])
        ) {
          parts.push('')
          end++
        } else break
      }
      definitions.push({
        label: def[1],
        text: parts.join('\n').trim(),
        offset: starts[i],
        textOffset: starts[i] + def[0].length,
        endOffset: starts[end] + lines[end].length,
        line: i + 1,
        number: 0,
        orphan: false,
        duplicate: seenDefLabels.has(def[1]),
      })
      seenDefLabels.add(def[1])
      i = end
      continue
    }
    // References, skipping inline code spans (blanked, offsets kept).
    const scrubbed = raw.replace(/`[^`\n]*`/g, (s) => ' '.repeat(s.length))
    let m: RegExpExecArray | null
    const re = new RegExp(FOOTNOTE_REF_RE.source, 'g')
    while ((m = re.exec(scrubbed))) {
      refs.push({ label: m[1], offset: starts[i] + m.index, line: i + 1, number: 0 })
    }
  }
  // Numbering: first-reference order, then orphan definitions.
  const numbers = new Map<string, number>()
  const numberFor = (label: string) => {
    let n = numbers.get(label)
    if (n === undefined) {
      n = numbers.size + 1
      numbers.set(label, n)
    }
    return n
  }
  for (const ref of refs) ref.number = numberFor(ref.label)
  const referenced = new Set(refs.map((r) => r.label))
  for (const def of definitions) {
    def.orphan = !referenced.has(def.label)
    def.number = numberFor(def.label)
  }
  const defined = new Set(definitions.map((d) => d.label))
  const missing: Footnotes['missing'] = []
  for (const ref of refs) {
    if (!defined.has(ref.label) && !missing.some((x) => x.label === ref.label))
      missing.push({ label: ref.label, number: ref.number, offset: ref.offset })
  }
  return { refs, definitions, missing }
}

// Append a definition for `label` at the end of the document.
// Returns the new text and the offset where its text starts.
export function addFootnoteDefinition(
  markdown: string,
  label: string
): { text: string; textOffset: number } {
  const sep = markdown === '' || markdown.endsWith('\n\n')
    ? ''
    : markdown.endsWith('\n')
      ? '\n'
      : '\n\n'
  const marker = `[^${label}]: `
  const text = markdown + sep + marker
  return { text, textOffset: text.length }
}

// Insert a footnote reference at `at` and its (empty) definition
// at the end. The label is one past the largest numeric label in
// use, so existing labels never change. textOffset is where the
// cursor should land: in the new definition, ready to type.
export function insertFootnote(
  markdown: string,
  at: number
): { text: string; label: string; refOffset: number; textOffset: number } {
  const { refs, definitions } = parseFootnotes(markdown)
  const used = new Set([...refs, ...definitions].map((x) => x.label))
  let n = 1
  for (const label of used) {
    const num = Number(label)
    if (Number.isInteger(num) && num >= n) n = num + 1
  }
  while (used.has(String(n))) n++
  const label = String(n)
  const clamped = Math.max(0, Math.min(at, markdown.length))
  const withRef =
    markdown.slice(0, clamped) + `[^${label}]` + markdown.slice(clamped)
  const { text, textOffset } = addFootnoteDefinition(withRef, label)
  return { text, label, refOffset: clamped, textOffset }
}

// Disliked phrases: subtly highlighted in the editor so they
// can be caught while writing. The list is configurable and
// persisted on the server; these are the seed defaults.
export const DEFAULT_DISLIKED_PHRASES = ['quite', 'quiet', 'quietly', 'seems', 'on the one hand', 'hone', 'pivot', 'proactive', 'icon', 'iconic', 'issues', 'awesome', 'aura', 'arguably', 'reach out', 'went viral', 'take it to the next level', 'the fact that']

export interface DislikedMatch {
  from: number
  to: number
  phrase: string
}

// Trim, collapse whitespace, drop empties and case-insensitive
// duplicates, cap the list. Order is the user's order.
export function normalizeDislikedPhrases(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const phrase = item.trim().replace(/\s+/g, ' ').slice(0, 100)
    if (!phrase || seen.has(phrase.toLowerCase())) continue
    seen.add(phrase.toLowerCase())
    out.push(phrase)
    if (out.length >= 200) break
  }
  return out
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Case-insensitive, word-boundary matches. Internal whitespace
// in a phrase matches any whitespace run. Longest phrase wins
// where matches overlap ("on the one hand" over "one").
export function findDislikedPhrases(
  text: string,
  phrases: string[]
): DislikedMatch[] {
  const list = normalizeDislikedPhrases(phrases).sort(
    (a, b) => b.length - a.length
  )
  const matches: DislikedMatch[] = []
  for (const phrase of list) {
    const pattern = phrase.split(' ').map(escapeRegExp).join('\\s+')
    const re = new RegExp(
      `(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`,
      'gi'
    )
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const from = m.index
      const to = from + m[0].length
      if (!matches.some((x) => from < x.to && to > x.from))
        matches.push({ from, to, phrase })
    }
  }
  return matches.sort((a, b) => a.from - b.from)
}

// Repeated unusual words: a distinctive word used three or
// more times in a document is subtly highlighted
// at every occurrence, so the echo is visible on a reread.
// Deliberately insensitive: only words of seven letters or
// more, and ordinary vocabulary (including likely topic words
// like "computer" and "software") never counts. Capitalized
// words (names, sentence starts) are left alone.
const COMMON_WORDS = new Set(
  (
    'about above across actually after again against along already also although ' +
    'always among another anyone anything around because become becomes before ' +
    'being below between beyond both cannot change changed changes children company ' +
    'computer computers consider country could course different does doing done ' +
    'down during each either enough even every example except family first from ' +
    'further general getting given goes going gone good government great having ' +
    'here history however important into itself just kept kind know known later ' +
    'least leave less like likely little long made make many matter might more ' +
    'most much must national never next often once only other others ought over ' +
    'part people perhaps place rather really right same second seems should ' +
    'since small social software some something still such sure system take taken ' +
    'than that their them then there these they thing things think third this ' +
    'those though three through thus together too toward towards under until ' +
    'upon used using very want wanted wants way ways well were what when where ' +
    'which while whole whose will with within without word words work working ' +
    'world would writing written year years young your yours ' +
    // Common 7+ letter function words and adverbs.
    'usually whether several someone everyone nothing everything ' +
    'sometimes probably certainly finally recently currently generally ' +
    'especially instead almost nearly mostly mainly simply merely ' +
    'hardly barely rarely seldom frequently occasionally immediately ' +
    'eventually originally basically essentially literally truly ' +
    'clearly obviously apparently presumably supposedly maybe possibly ' +
    'definitely surely indeed otherwise therefore thus hence meanwhile ' +
    'moreover furthermore nevertheless nonetheless regardless anyway besides'
  ).split(' ')
)

export interface RepeatedWord {
  from: number
  to: number
  word: string
  count: number
}

export function findRepeatedWords(text: string): RepeatedWord[] {
  const counts = new Map<string, number>()
  const seenLowercase = new Set<string>()
  const occurrences: { from: number; to: number; word: string }[] = []
  const re = /[A-Za-z][A-Za-z'’-]*[A-Za-z]|[A-Za-z]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const raw = m[0].replace(/['’]s$/i, '')
    const word = raw.toLowerCase().replace(/’/g, "'")
    // Contractions (doesn't, couldn't, it's) are ordinary
    // vocabulary, never a distinctive echo. The apostrophe
    // also inflated length past the seven-letter floor.
    if (/['’]/.test(raw)) continue
    if (word.length < 7 || COMMON_WORDS.has(word)) continue
    if (raw === word) seenLowercase.add(word)
    counts.set(word, (counts.get(word) || 0) + 1)
    occurrences.push({ from: m.index, to: m.index + raw.length, word })
  }
  // All-capitalized words are names; they repeat legitimately.
  return occurrences
    .filter((o) => (counts.get(o.word) || 0) >= 3 && seenLowercase.has(o.word))
    .map((o) => ({ ...o, count: counts.get(o.word)! }))
}

// Sentence around a caret offset, for related-ideas search when
// nothing is selected: expand to the nearest sentence-ending
// punctuation or paragraph break on each side.
export function sentenceAt(text: string, offset: number): string {
  const at = Math.max(0, Math.min(offset, text.length))
  let start = at
  while (start > 0) {
    const ch = text[start - 1]
    if (ch === '\n' && text[start - 2] === '\n') break
    if ('.!?'.includes(ch) && /\s/.test(text[start] || ' ')) break
    start--
  }
  let end = at
  while (end < text.length) {
    const ch = text[end]
    if (ch === '\n' && text[end + 1] === '\n') break
    end++
    if ('.!?'.includes(ch)) break
  }
  return cleanSelectionForSearch(text.slice(start, end))
}

// Markdown selection to plain search text: links keep their
// words, nick pills and syntax markers drop out.
export function cleanSelectionForSearch(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`[:]?[nwipa]\d{6}`/g, ' ')
    .replace(/\[\^[^\]]+\]/g, ' ')
    .replace(/[#>*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Bullet list toggle for the selection bar / Ctrl+Shift+B:
// every non-blank line the selection touches gains a "- "
// marker after its indent, or loses its marker when every
// such line already has one (mixed state makes a list first,
// so a second toggle unmakes it). A selection ending exactly
// at a line start does not touch that line. Returns the new
// text plus the selection mapped through the marker edits, so
// the same words stay selected; one dispatch, one undo step.
export interface BulletToggle {
  text: string
  anchor: number
  head: number
  bulleted: boolean // state after the toggle
}

const BULLET_LINE = /^(\s*)[-*+]\s+/

function bulletLines(text: string, from: number, to: number) {
  const start = text.lastIndexOf('\n', Math.max(0, from - 1)) + 1
  let end = text.indexOf('\n', to)
  if (end === -1) end = text.length
  // Selection ending at a line start leaves that line alone,
  // unless the selection is empty (caret on that line).
  if (to > from && to === start) end = to
  const lines: { start: number; end: number; text: string }[] = []
  let at = start
  while (at <= end) {
    let nl = text.indexOf('\n', at)
    if (nl === -1 || nl > end) nl = end
    if (!(to > from && at === to)) lines.push({ start: at, end: nl, text: text.slice(at, nl) })
    if (nl >= end) break
    at = nl + 1
  }
  return lines
}

export function bulletListState(
  text: string,
  from: number,
  to: number
): 'bulleted' | 'plain' | 'mixed' {
  const lines = bulletLines(text, from, to).filter((l) => l.text.trim())
  if (!lines.length) return 'plain'
  const marked = lines.filter((l) => BULLET_LINE.test(l.text)).length
  if (marked === lines.length) return 'bulleted'
  return marked ? 'mixed' : 'plain'
}

export function toggleBulletList(text: string, from: number, to: number): BulletToggle {
  const lines = bulletLines(text, from, to)
  const unmake = bulletListState(text, from, to) === 'bulleted'
  // Marker edits as [offset, delta] so the selection maps exactly.
  const edits: { at: number; delta: number }[] = []
  let out = ''
  let cursor = 0
  for (const line of lines) {
    out += text.slice(cursor, line.start)
    if (!line.text.trim()) {
      out += line.text
    } else if (unmake) {
      const m = line.text.match(BULLET_LINE)!
      out += m[1] + line.text.slice(m[0].length)
      edits.push({ at: line.start + m[1].length, delta: -(m[0].length - m[1].length) })
    } else if (BULLET_LINE.test(line.text)) {
      out += line.text
    } else {
      const indent = line.text.match(/^\s*/)![0]
      out += indent + '- ' + line.text.slice(indent.length)
      edits.push({ at: line.start + indent.length, delta: 2 })
    }
    cursor = line.end
  }
  out += text.slice(cursor)
  const map = (pos: number) =>
    pos + edits.filter((e) => e.at < pos || (e.at === pos && e.delta > 0)).reduce((a, e) => a + e.delta, 0)
  const anchor = Math.max(0, map(from))
  const head = Math.max(anchor, map(to))
  return { text: out, anchor, head, bulleted: !unmake }
}
