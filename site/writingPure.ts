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
