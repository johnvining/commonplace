import { isValidObjectId } from 'mongoose'
import Work from '../work/work.model.js'
import Pile from '../pile/pile.model.js'
import Idea from '../idea/idea.model.js'
import { findOrCreateAuthor } from '../auth/auth.controllers.js'
import { fillFromUrl } from '../../utils/inference.js'
import { createIdea } from '../idea/idea.controllers.js'
import { defaultControllers } from '../../utils/default.controllers.js'
import { deleteEntity } from '../../utils/deleteEntity.js'
import { rankByName, wordPrefixFilter } from '../../utils/searchInput.js'
import { findEntityNotesPage } from '../../utils/pagination.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import { planYearProvenance } from '../../utils/yearProvenance.js'
import { withNoteCounts } from '../../utils/noteCounts.js'
import { mergeWorks, planOptionsFrom, respondWithPlan } from '../../utils/merge.js'
import PdfFile from '../pdf/pdf.model.js'
import Note from '../note/note.model.js'
import { buildPdfNoteAnchors } from '../../utils/pdfNoteAnchors.js'
import type { Request, Response } from 'express'

const WORK_WRITABLE = [
  'name', 'original_name', 'authors', 'editors', 'translators', 'url', 'year',
  // Year provenance, validated in planYearProvenance
  'yearsSource', 'yearsBasis', 'yearsCheckedAt',
  'citation_information', 'summary', 'outlet',
  'piles', 'ideas',
] as const


// Anchors into this Work's attached PDFs, by Note id. Shared by the
// Work payload (page chips + filter counts) and the notes filter.
async function pdfAnchorsForWork(workId: string) {
  const pdfs = await PdfFile.find({ works: workId })
    .select('highlights')
    .lean()
    .exec()
  return { pdfCount: pdfs.length, pdfAnchors: buildPdfNoteAnchors(pdfs, workId) }
}

// Request response
export const reqGetNotesForWork = async (req: Request, res: Response) => {
  const query: Record<string, unknown> = { work: req.params.id }
  // ?pdf=linked|unlinked: only Notes anchored in an attached PDF, or
  // only Notes that are not. Anything else means all Notes.
  if (req.query.pdf === 'linked' || req.query.pdf === 'unlinked') {
    const { pdfAnchors } = await pdfAnchorsForWork(String(req.params.id))
    const linkedIds = Object.keys(pdfAnchors)
    query._id = req.query.pdf === 'linked' ? { $in: linkedIds } : { $nin: linkedIds }
  }
  // Insertion order (the order notes were added to the work).
  return findEntityNotesPage(req, res, query, { _id: 1 })
}

export const reqGetWorkInfo = async (req: Request, res: Response) => {
  // A missing work is a 404, so its page can say so (#384)
  const doc = isValidObjectId(req.params.id) ? await getWorkInfo(req.params.id) : null
  if (!doc) {
    return res.status(404).json({ message: 'Work not found' })
  }
  return doc
}

export const reqCreateWork = async (req: Request, res: Response) => {
  const doc = await createWork(req.body.name)
  if (!doc) {
    return res.status(400).json({ message: 'Could not create the work' })
  }
  return doc
}

export const reqUpdateWork = async (req: Request, res: Response) => {
  const picked: Record<string, unknown> = pickAllowed(req.body, WORK_WRITABLE)
  const current = await Work.findById(req.params.id).select('year').lean()

  // Validate year provenance; a manual year change without it clears
  // the stale source/basis that described the old year.
  const updates = planYearProvenance(picked, current?.year)

  // An empty year and authors are filled from the URL, by the shared rule (#377)
  if (typeof updates.url === 'string') await fillFromUrl(await Work.findById(req.params.id).lean(), updates)

  const doc = await updateWorkInfo(req.params.id, updates)
  if (!doc) return res.status(400).json({ message: 'Work not found' })
  return doc
}

export const reqCreateAndAddAuth = async (req: Request, res: Response) => {
  // Reuse an author found by exact name or synonym rather than
  // creating a duplicate under the other spelling.
  const newAuth = await findOrCreateAuthor(req.body.name)
  if (!newAuth) return res.status(400).json({ message: 'Could not create the author' })
  // Append to existing authors rather than overwrite — matches the
  // multi-author model.
  const doc = await Work.findOneAndUpdate(
    { _id: req.params.id },
    { $addToSet: { authors: newAuth._id } },
    { new: true }
  ).lean().exec()
  if (!doc) {
    return res.status(400).json({ message: 'Work not found' })
  }
  return doc
}

// POST /work/:id/merge { into, dryRun, expect }: fold this work into `into`
// (#360). `expect` is the previewed plan's fingerprint (#369).
export const reqMergeWork = async (req: Request, res: Response) =>
  respondWithPlan(res, () => mergeWorks(String(req.params.id), String(req.body.into), planOptionsFrom(req.body)))

export const reqDeleteWork = async (req: Request, res: Response) => {
  await deleteWork(req.params.id)
}

export const reqAddPile = async (req: Request, res: Response) => {
  const doc = await addPileToId(req.params.id, req.body.id)
  return doc
}

export const reqAddNewPile = async (req: Request, res: Response) => {
  const newPile = await Pile.create({ name: req.body.name })
  const doc = await addPileToId(req.params.id, newPile._id)
  return doc
}

export const reqGetAutoCompleteWithCounts = async (req: Request, res: Response) => {
  return await reqAutocompleteOnName(req, res, true)
}

export const reqAutocompleteOnName = async (req: Request, res: Response, withCounts = false) => {
  const doc = await findWorksByString(req.body.string, withCounts)
  if (!doc) {
    return res.status(400).json({ message: 'Work search failed' })
  }
  return doc
}

export const reqAddIdea = async (req: Request, res: Response) => {
  return addIdeaToWork(req.params.id, req.body.id)
}

export const reqAddNewIdea = async (req: Request, res: Response) => {
  const newIdea = await createIdea(req.body.name)
  return addIdeaToWork(req.params.id, newIdea._id)
}

export const reqRemoveIdeaFromWork = async (req: Request, res: Response) => {
  const doc = await Work.findOneAndUpdate(
    { _id: req.params.id },
    { $pull: { ideas: req.params.ideaId } },
    { new: true }
  )
    .populate('ideas')
    .lean()
    .exec()
  if (!doc) return res.status(400).json({ message: 'Work not found' })
  await touchIdea(req.params.ideaId)
  return doc
}

const addIdeaToWork = async (workId: string, ideaId: unknown) => {
  const doc = await Work.findOneAndUpdate(
    { _id: workId },
    { $addToSet: { ideas: ideaId } },
    { new: true }
  )
    .populate('ideas')
    .lean()
    .exec()
  await touchIdea(ideaId)
  return doc
}

export const reqRemovePileFromWork = async (req: Request, res: Response) => {
  const doc = await removePileFromWork(req.params.id, req.params.pileId)
  if (!doc) {
    return res.status(400).json({ message: 'Work not found' })
  }
  return doc
}

export const findWorksByString = async function(string: string, withCounts = false) {
  const works = rankByName(
    // Match the original title too, so either name finds the work.
    await Work.find({
      $or: [wordPrefixFilter('name', string), wordPrefixFilter('original_name', string)],
    })
      .populate('authors')
      .lean()
      .exec(),
    string
  )
  if (!withCounts || !works.length) return works
  return withNoteCounts(works)
}

export const createWork = async function(name: string) {
  const work = await Work.create({ name: name })
  return work
}

export const getWorkInfo = async function(workId: string) {
  const results = await Work.findOne({ _id: workId })
    .populate('authors')
    .populate('editors')
    .populate('translators')
    .populate('piles')
    .populate('ideas')
    .lean()
    .exec()
  if (!results) return results
  // Which Notes link back into an attached PDF, and where: the Work
  // page draws a page chip per anchored Note and counts the rest as
  // not in the PDF. Counts cover Notes on this Work only — an anchor
  // can point at a Note since moved elsewhere.
  const { pdfCount, pdfAnchors } = await pdfAnchorsForWork(workId)
  let pdfNoteCounts: { total: number; linked: number } | null = null
  if (pdfCount > 0) {
    const [total, linked] = await Promise.all([
      Note.countDocuments({ work: workId }),
      Note.countDocuments({ work: workId, _id: { $in: Object.keys(pdfAnchors) } }),
    ])
    pdfNoteCounts = { total, linked }
  }
  return { ...results, pdfCount, pdfAnchors, pdfNoteCounts }
}

export const updateWorkInfo = async function(workId: string, updateObject: object) {
  return await Work.findOneAndUpdate({ _id: workId }, updateObject)
}

export const findWorkByString = async function(name: string) {
  return await Work.findOne({ name: name }).exec()
}

export const findOrCreateWork = async function(name: string) {
  if (!name?.trim()) return null
  // TODO: Can this be done with a single mongo call?
  const work = await findWorkByString(name)
  if (work?._id != null) {
    return work
  }

  return await createWork(name)
}

export const deleteWork = (id: string) => deleteEntity('work', id)

export const addPileToId = async (workId: string, pileId: unknown) => {
  const doc = await Work.findOneAndUpdate(
    { _id: workId },
    { $addToSet: { piles: pileId } },
    { new: true }
  )
    .populate('piles')
    .lean()
    .exec()
  await touchPile(pileId)
  return doc
}

export const removePileFromWork = async (workId: string, pileId: unknown) => {
  const doc = await Work.findOneAndUpdate(
    { _id: workId },
    { $pull: { piles: pileId } },
    { new: true }
  )
    .lean()
    .exec()
  await touchPile(pileId)
  return doc
}

export default defaultControllers(Work, { writable: WORK_WRITABLE })

const touchPile = async (pileId: unknown) => {
  if (!pileId) return
  await Pile.findByIdAndUpdate(pileId, { $set: { updatedAt: new Date() } })
}

const touchIdea = async (ideaId: unknown) => {
  if (!ideaId) return
  await Idea.findByIdAndUpdate(ideaId, { $set: { updatedAt: new Date() } })
}
