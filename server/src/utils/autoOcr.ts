import Note from '../resources/note/note.model.js'
import config from '../config'
import { getOpenAiOCR } from './suggestions.js'
import { ocrMayWrite, setOcrText, textSourceOf } from './noteText.js'
import { UnsupportedImageError } from './imageSniff.js'

const ocrImage = async (img: string) =>
  ((await getOpenAiOCR(config.imageStorePath + '/' + img)) ?? '').trim()

// One unreadable file (HTML saved as an image, #405) must not sink
// the note's readable images. Only when every image read is
// unsupported does the note fail — with that clear reason, so bulk
// runs can skip it instead of counting a provider-style failure.
async function ocrImages(images: string[]): Promise<string[]> {
  const settled = await Promise.allSettled(images.map(ocrImage))
  const texts: string[] = []
  let unsupported: UnsupportedImageError | null = null
  for (const result of settled) {
    if (result.status === 'fulfilled') texts.push(result.value)
    else if (result.reason instanceof UnsupportedImageError) unsupported = result.reason
    else throw result.reason
  }
  if (unsupported && images.length && texts.length === 0) throw unsupported
  if (unsupported) {
    console.warn(`[auto-ocr] skipped unreadable image: ${unsupported.message}`)
  }
  return texts
}

export function isOcrConfigured() {
  return Boolean(config.secrets.openaikey)
}

// Fill a note's text from its images (#331). Every OCR path (upload,
// backlog, bulk OCR) comes through here.
//
// Only touches text that is blank or OCR's own (#379); anything the user
// typed or edited is left alone. `newImages` are images added since the
// last OCR: their text is appended. When there's no earlier OCR to build
// on, every image is read.
//
// Returns the updated note, or null if nothing changed.
export async function autoOcrNote(noteId: unknown, newImages: string[] = []) {
  const note = await Note.findById(noteId).lean()
  if (!note?.images?.length || !ocrMayWrite(note)) return null

  const text = note.text ?? ''
  // OCR text already covering the note's other images, if any. The
  // embedding job also fills ocrText for image-only notes.
  const prior = textSourceOf(note) === 'ocr' ? text : (note.ocrText ?? '').trim()
  const toRead = prior ? newImages.filter((img) => note.images.includes(img)) : note.images
  const fresh = await ocrImages(toRead)

  const combined = [prior, ...fresh].filter((t) => t.trim()).join('\n\n').trim()
  if (!combined || combined === text) return null
  return setOcrText(Note, note, combined)
}
