// mailto: composition for the Email button. The user's own mail app
// does the sending; edition never sends mail and cannot know whether
// the message was sent, only that the compose window was opened.
//
// Truncation rule: mailto URLs get unreliable past a couple thousand
// characters, so the body is capped at ~1600 characters: byline,
// original URL, dek, then as much story text as fits, cut at a word
// boundary with a pointer back to the original for the rest. No
// recipient is prefilled; the user picks one in their mail app.

export interface MailtoStory {
  title: string
  url: string
  author?: string
  outlet?: string
  publishedAt?: string
  dek?: string
  summary?: string
  markdown?: string
}

const BODY_CAP = 1600

function plainText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function storyMailto(story: MailtoStory): string {
  const date = story.publishedAt
    ? new Date(story.publishedAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : ''
  const byline = [story.author, story.outlet, date]
    .filter(Boolean)
    .join(' · ')
  const head = [story.title, byline, story.url, '']
    .filter((line, i) => line || i === 3)
    .join('\n')
  const dek = (story.dek || '').trim()
  const text = plainText(story.markdown || story.summary || '')
  const tail = `\n\nFull text: ${story.url}`
  let body = head + (dek ? `\n${dek}\n` : '')
  const room = BODY_CAP - body.length - tail.length
  if (text && room > 80) {
    if (text.length <= room) {
      body += `\n${text}`
    } else {
      const cut = text.slice(0, room)
      const atWord = cut.slice(0, cut.lastIndexOf(' '))
      body += `\n${atWord} …`
    }
  }
  body += tail
  return (
    'mailto:?subject=' +
    encodeURIComponent(story.title) +
    '&body=' +
    encodeURIComponent(body)
  )
}
