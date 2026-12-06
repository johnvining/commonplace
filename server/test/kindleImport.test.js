import { describe, expect, it } from 'vitest'
import { authedAgent } from './setup.js'
import {
  groupKindleEntries,
  parseKindleExport,
  parseKindleNotebookHtml,
  parseMyClippings,
} from '../src/utils/kindleImport.js'

const notebookHtml = `<!DOCTYPE html><html><body>
<div class="bookMain">
  <div class="bookTitle">Meditations</div>
  <div class="authors">Marcus Aurelius; Gregory Hays</div>
  <div class="sectionHeading">Book One</div>
  <div class="noteHeading">Highlight - Page 3 · Location 40-42</div>
  <div class="noteText">Begin the morning by saying to thyself, I shall meet with the busy-body &amp; the ungrateful.</div>
  <div class="noteHeading">Note - Page 3 · Location 41</div>
  <div class="noteText">Set expectations first.</div>
  <div class="noteHeading">Highlight (yellow) - Location 90-91</div>
  <div class="noteText">The impediment to action advances action.<br>What stands in the way becomes the way.</div>
  <div class="noteHeading">Bookmark - Page 9 · Location 120</div>
  <div class="noteText"></div>
  <div class="noteHeading">Note - Page 44 · Location 700</div>
  <div class="noteText">A free-standing thought.</div>
</div></body></html>`

const clippings = `Meditations (Marcus Aurelius)
- Your Highlight on Page 3 | Location 40-42 | Added on Friday, 1 January 2021 09:00:00

Begin the morning by saying to thyself.
==========
Meditations (Marcus Aurelius)
- Your Note on Page 3 | Location 41 | Added on Friday, 1 January 2021 09:01:00

Set expectations first.
==========
Other Book (Some One; Second Author)
- Your Highlight at location 7-8 | Added on Saturday, 2 January 2021 09:00:00

Another passage.
==========
`

describe('kindle parsing (#64)', () => {
  it('parses Notebook HTML into a book with sections, pages, and locations', () => {
    const [book] = parseKindleNotebookHtml(notebookHtml)
    expect(book.title).toBe('Meditations')
    expect(book.authors).toEqual(['Marcus Aurelius', 'Gregory Hays'])
    expect(book.entries).toHaveLength(5)
    expect(book.entries[0]).toMatchObject({
      kind: 'highlight', section: 'Book One', page: '3', locationStart: 40, locationEnd: 42,
    })
    expect(book.entries[0].text).toContain('busy-body & the ungrateful')
    expect(book.entries[2].text).toContain('advances action.\nWhat stands')
  })

  it('parses My Clippings.txt across books', () => {
    const books = parseMyClippings(clippings)
    expect(books.map((b) => b.title)).toEqual(['Meditations', 'Other Book'])
    expect(books[1].authors).toEqual(['Some One; Second Author'])
    expect(books[0].entries[1]).toMatchObject({ kind: 'note', page: '3', locationStart: 41 })
  })

  it('detects the export kind and rejects other text', () => {
    expect(parseKindleExport(notebookHtml)).toHaveLength(1)
    expect(parseKindleExport(clippings)).toHaveLength(2)
    expect(parseKindleExport('just some words')).toEqual([])
  })

  it('attaches a reader note to its highlight as the take, skips bookmarks', () => {
    const [book] = parseKindleNotebookHtml(notebookHtml)
    const grouped = groupKindleEntries(book.entries)
    expect(grouped).toHaveLength(3)
    expect(grouped[0]).toMatchObject({ page: '3', take: 'Set expectations first.' })
    expect(grouped[0].text).toContain('Begin the morning')
    expect(grouped[1]).toMatchObject({ take: '', page: 'Location 90-91' })
    expect(grouped[2]).toMatchObject({ text: '', take: 'A free-standing thought.' })
  })
})

describe('kindle import endpoint', () => {
  it('creates the work, its authors, and one note per highlight', async () => {
    const agent = await authedAgent()
    const res = await agent
      .put('/api/note/import/kindle')
      .send({ importList: notebookHtml })
      .expect(200)
    expect(res.body.data).toMatchObject({ imported: 3, failed: 0 })

    const Work = (await import('../src/resources/work/work.model.js')).default
    const Note = (await import('../src/resources/note/note.model.js')).default
    const work = await Work.findOne({ name: 'Meditations' }).lean()
    expect(work).not.toBeNull()
    const notes = await Note.find({ work: work._id }).populate('authors').sort('createdAt').lean()
    expect(notes).toHaveLength(3)
    expect(notes[0]).toMatchObject({ page: '3', take: 'Set expectations first.' })
    expect(notes[0].text).toContain('Begin the morning')
    expect(notes[0].authors.map((a) => a.name)).toEqual(['Marcus Aurelius', 'Gregory Hays'])
    expect(notes[2]).toMatchObject({ text: '', take: 'A free-standing thought.' })
  })

  it('imports My Clippings.txt too', async () => {
    const agent = await authedAgent()
    const res = await agent
      .put('/api/note/import/kindle')
      .send({ importList: clippings })
      .expect(200)
    expect(res.body.data).toMatchObject({ imported: 2, failed: 0 })
  })

  it('says so clearly when nothing Kindle-shaped is found', async () => {
    const agent = await authedAgent()
    const res = await agent
      .put('/api/note/import/kindle')
      .send({ importList: 'hello there' })
      .expect(400)
    expect(res.body.message).toMatch(/No Kindle highlights found/)
  })
})
