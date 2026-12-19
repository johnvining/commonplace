// Plain-text form of an article's markdown, for text-to-speech (and
// anything else that wants the words without the markup). Pure and
// dependency-free so it can be unit-tested and reused by a future
// native reader.

export interface ArticlePlainText {
  text: string
  paragraphs: string[]
}

function stripInline(line: string): string {
  return line
    // Images: drop entirely (alt text is rarely speakable prose).
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    // Footnote references are not spoken: neither the markdown form
    // nor legacy stored anchors ([1](#ipfootnote0), Substack and
    // WordPress endnote links, definition backlinks), whose bare
    // numbers would otherwise be read as body text.
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(
      /\[(?:\\.|[^\]])*\]\([^)]*#[^)]*(?:footnote|ipfootnote|_edn|cite_note)[^)]*\)/gi,
      '',
    )
    // Links and reference links keep their text.
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    // Inline code keeps its contents.
    .replace(/`([^`]*)`/g, '$1')
    // Emphasis / strikethrough markers.
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    // Any raw HTML tags left in the markdown.
    .replace(/<[^>]+>/g, '')
    // Backslash escapes.
    .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function markdownToPlainText(
  markdown: string | null | undefined,
): ArticlePlainText {
  if (!markdown) return { text: '', paragraphs: [] }
  const paragraphs: string[] = []
  let current: string[] = []
  let inFence = false

  const flush = () => {
    if (!current.length) return
    const paragraph = stripInline(current.join(' '))
    if (paragraph) paragraphs.push(paragraph)
    current = []
  }

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (/^(```|~~~)/.test(line)) {
      // Code fences: keep the code as its own paragraph, unadorned.
      flush()
      inFence = !inFence
      continue
    }
    if (inFence) {
      if (line) current.push(line)
      continue
    }
    if (!line) {
      flush()
      continue
    }
    // Horizontal rules and table separator rows carry no words.
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush()
      continue
    }
    if (/^\|?[\s:|-]+\|?$/.test(line) && line.includes('-')) continue
    const heading = line.match(/^#{1,6}\s+(.*)$/)
    if (heading) {
      flush()
      const text = stripInline(heading[1].replace(/\s+#+\s*$/, ''))
      if (text) paragraphs.push(text)
      continue
    }
    const cleaned = line
      .replace(/^>\s?/, '') // blockquote
      .replace(/^[-*+]\s+/, '') // bullet list
      .replace(/^\d+[.)]\s+/, '') // numbered list
      // Footnote definition marker: keep the note text (read at the
      // end, where the definitions sit), never the "[^1]:" label.
      .replace(/^\[\^[^\]]+\]:\s?/, '')
      .replace(/^\||\|$/g, '')
      .replace(/\s*\|\s*/g, ', ') // table cells
    current.push(cleaned)
  }
  flush()

  return { text: paragraphs.join('\n\n'), paragraphs }
}
