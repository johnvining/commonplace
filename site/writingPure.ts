// Pure parsing for the writing prototype: heading outline and
// open TODO / TK markers, both with character offsets so a click
// in a sidebar can put the editor cursor on the exact line.

export interface Heading {
  level: number
  text: string
  offset: number
  line: number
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
      const done = /^\s*[-*]\s*\[[xX]\]/.test(raw) || /~~[^~]*(TODO|TK)[^~]*~~/.test(raw)
      if (!done) {
        const re = /\b(TODO|TK)\b[:\s—-]*(.*)$/g
        let m: RegExpExecArray | null
        while ((m = re.exec(raw))) {
          out.push({
            kind: m[1] as 'TODO' | 'TK',
            text: (m[2] || '').trim() || raw.trim(),
            offset: offset + m.index,
            line: i + 1,
          })
        }
      }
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
// optionally colon-prefixed (`:n053993`). In preview they link to
// the nick page; a plain click instead shows the record in the
// scrap pane. Code fences and inline code are left alone, as are
// nicks already inside a markdown link.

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

// Rewrite bare nicks as markdown links to /<nick>. The preview
// click handler intercepts plain clicks; Cmd/Ctrl+click keeps the
// real href and opens the nick page in a background tab.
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

// URL state: the active piece, both panes' files, the active
// pane, and preview toggles live in the query string, so a
// refresh (or a copied link) stays on the same work:
//   /writing?piece=<id>&left=<fileId>&right=<fileId>&pane=0&pv=00
// File ids are scoped to the piece (every piece's first draft is
// id "draft"), so piece is always present alongside them.

export interface WritingUrlState {
  pieceId: string
  paneFiles: [string, string]
  activePane: 0 | 1
  preview: [boolean, boolean]
}

export function encodeWritingUrl(state: WritingUrlState): string {
  const q = new URLSearchParams()
  q.set('piece', state.pieceId)
  q.set('left', state.paneFiles[0])
  q.set('right', state.paneFiles[1])
  q.set('pane', String(state.activePane))
  q.set('pv', state.preview.map((p) => (p ? '1' : '0')).join(''))
  return q.toString()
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
  const pv = q.get('pv')
  if (pv && /^[01]{2}$/.test(pv)) out.preview = [pv[0] === '1', pv[1] === '1']
  return out
}
