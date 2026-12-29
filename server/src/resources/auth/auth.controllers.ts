import Note from '../note/note.model.js'
import { Auth } from './auth.model.js'
import Work from '../work/work.model.js'
import { defaultControllers } from '../../utils/default.controllers.js'
import { wordPrefixFilter } from '../../utils/searchInput.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import {
  authorMatchesQuery,
  cleanSynonyms,
  exactAuthorLabelRegex,
  normalizeAuthorName,
  rankAuthors,
  synonymConflict,
} from '../../utils/authorSynonyms.js'
import { findEntityNotesPage } from '../../utils/pagination.js'
import { withNoteCounts } from '../../utils/noteCounts.js'
import { deleteEntity } from '../../utils/deleteEntity.js'
import { mergeAuthors, planOptionsFrom, respondWithPlan, splitAuthor } from '../../utils/merge.js'
import type { Request, Response } from 'express'


export const reqGetNotesForAuthor = async (req: Request, res: Response) => {
  return findEntityNotesPage(req, res, { authors: req.params.id }, { updatedAt: -1 })
}

// Notes about this person, as opposed to notes they wrote (#246).
export const reqGetNotesAboutAuthor = async (req: Request, res: Response) => {
  return findEntityNotesPage(req, res, { people: req.params.id }, { updatedAt: -1 })
}

export const reqGetAllNotesForAuthor = async (req: Request, res: Response) => {
  const authorId = req.params.id
  const works = await Work.find({ authors: authorId }, { _id: 1 }).lean().exec()
  const workIds = works.map(w => w._id)
  const query = workIds.length
    ? { $or: [{ authors: authorId }, { work: { $in: workIds } }] }
    : { authors: authorId }
  return findEntityNotesPage(req, res, query, { updatedAt: -1 })
}

export const getAutoCompleteWithCounts = async (req: Request, res: Response) => {
  return getAutoComplete(req, res, true)
}

export const getAutoComplete = async (req: Request, res: Response, withCounts = false) => {
  const doc = await findAuthorsByString(req.body.string, withCounts)
  if (!doc) {
    return res.status(400).json({ message: 'Author search failed' })
  }
  return doc
}

export const findAuthorByUrl = async function (url: string) {
  try {
    const parsed = new URL(url)
    const candidates = new Set<string>()

    // subdomain: username.substack.com, username.github.io
    const hostParts = parsed.hostname.split('.')
    if (hostParts.length > 2 && hostParts[0] !== 'www') {
      candidates.add(hostParts[0].toLowerCase())
    }

    // first path segment: /username or /@username
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments.length > 0) {
      candidates.add(segments[0].replace(/^@/, '').toLowerCase())
    }

    if (candidates.size === 0) return null

    const escaped = [...candidates].map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const matches = await Auth.find({
      usernames: { $elemMatch: { $regex: new RegExp(`^(${escaped.join('|')})$`, 'i') } }
    }).limit(2).lean()
    return matches.length === 1 ? matches[0] : null
  } catch {
    return null
  }
}

export const findAuthorsByString = async function (str: string, withCounts: boolean) {
  // Candidates by name or by any synonym, then re-checked in JS: the
  // Mongo filter on the synonyms array can match different query
  // words in different synonyms, which is not a match. Ranked exact
  // name, exact synonym, name prefix, synonym prefix, then the rest.
  const candidates = await Auth.find({
    $or: [wordPrefixFilter('name', str), wordPrefixFilter('synonyms', str)],
  })
    .lean()
    .exec()
  const authors = rankAuthors(
    candidates.filter((a) => authorMatchesQuery(a, str)),
    str
  )
  if (!withCounts || !authors.length) return authors

  const authorIds = authors.map(a => a._id)
  // Notes and Works carry an authors[] array. The initial $match narrows on
  // the indexed array field, then $unwind explodes one row per (doc, author)
  // pair, and the second $match drops authors that weren't in our target set
  // for docs that have multiple authors.
  const [noteCounts, workCounts] = await Promise.all([
    Note.aggregate([
      { $match: { authors: { $in: authorIds } } },
      { $unwind: '$authors' },
      { $match: { authors: { $in: authorIds } } },
      { $group: { _id: '$authors', count: { $sum: 1 } } },
    ]),
    Work.aggregate([
      { $match: { authors: { $in: authorIds } } },
      { $unwind: '$authors' },
      { $match: { authors: { $in: authorIds } } },
      { $group: { _id: '$authors', count: { $sum: 1 } } },
    ]),
  ])
  const noteMap = Object.fromEntries(noteCounts.map(x => [String(x._id), x.count]))
  const workMap = Object.fromEntries(workCounts.map(x => [String(x._id), x.count]))
  return authors.map(a => ({
    ...a,
    note_count: noteMap[String(a._id)] || 0,
    work_count: workMap[String(a._id)] || 0,
  }))
}

export const reqCreateAuthor = async (req: Request, res: Response) => {
  // Create guard (#605): never duplicate a person under the
  // other spelling. A name that already answers to an author —
  // by canonical name or by synonym — is a 409 naming that
  // author, so QuickBar/Find quick-create surfaces the existing
  // record instead of minting a duplicate.
  const existing = await findAuthorByString(String(req.body.name ?? ''))
  if (existing) {
    throw Object.assign(
      new Error(
        `"${req.body.name}" already exists as author "${existing.name}"`),
      { status: 409 })
  }
  const doc = await createAuthor(req.body.name)
  if (!doc) {
    return res.status(400).json({ message: 'Could not create the author' })
  }
  return doc
}

export const reqGetWorksForAuthor = async (req: Request, res: Response) => {
  const works = await Work.find({ authors: req.params.id })
    .populate('authors')
    .populate('piles')
    .populate('ideas')
    .sort({ year: 1, name: 1, _id: 1 })
    .lean()
    .exec()
  return withNoteCounts(works)
}

// POST /auth/:id/merge { into, dryRun }: fold this author into `into` (#360)
export const reqMergeAuthor = async (req: Request, res: Response) =>
  respondWithPlan(res, () => mergeAuthors(String(req.params.id), String(req.body.into), planOptionsFrom(req.body)))

// Works this person edited or translated, credited apart from the works
// they wrote (#358).
export const reqGetCreditsForAuthor = async (req: Request, res: Response) => {
  const find = (field: string) =>
    Work.find({ [field]: req.params.id })
      .populate('authors')
      .sort({ year: 1, name: 1, _id: 1 })
      .lean()
      .exec()
      .then(withNoteCounts)
  const [edited, translated] = await Promise.all([find('editors'), find('translators')])
  return { edited, translated }
}

// POST /auth/:id/split { names, keep, dryRun }: one author per name (#356)
export const reqSplitAuthor = async (req: Request, res: Response) =>
  respondWithPlan(res, () =>
    splitAuthor(String(req.params.id), req.body.names, { keep: Boolean(req.body.keep), ...planOptionsFrom(req.body) }))

export const reqDeleteAuthor = async (req: Request, res: Response) => {
  await deleteAuthor(String(req.params.id))
}

export const createAuthor = async function (name: string) {
  return await Auth.create({ name: name })
}

// The author a whole name refers to: an exact canonical name wins,
// then an exact synonym, both ignoring case and whitespace. Several
// authors sharing one synonym (older data) resolve to the oldest.
// This is what byline, import and capture-by-name reuse instead of
// creating a duplicate under the other spelling.
export const findAuthorByString = async function (str: string) {
  const exact = exactAuthorLabelRegex(str)
  const byName = await Auth.findOne({ name: exact }).sort({ createdAt: 1, _id: 1 }).exec()
  if (byName) return byName
  return await Auth.findOne({ synonyms: exact }).sort({ createdAt: 1, _id: 1 }).exec()
}

export const findOrCreateAuthor = async function (name: string) {
  if (!name?.trim()) return
  // TODO: Can this be done with a single mongo call?
  const author = await findAuthorByString(name)

  if (author?._id != null) {
    return author
  }

  return await createAuthor(name)
}

export const deleteAuthor = (id: string) => deleteEntity('auth', id)

const AUTH_WRITABLE = ['name', 'birth_year', 'death_year', 'usernames', 'synonyms'] as const

function conflictError(message: string) {
  return Object.assign(new Error(message), { status: 409 })
}

// PUT /auth/:id, like the default update but for synonyms: cleaned on
// the way in (array or semicolon-separated string), and a new synonym
// another author already answers to — by name or by synonym — is
// refused with 409, since a shared lookup name is ambiguous. A rename
// onto another author's synonym is refused the same way; renaming
// onto another author's name stays as allowed as it always was.
export const reqUpdateAuthor = async (req: Request) => {
  const body = pickAllowed<Record<string, unknown>>(req.body, AUTH_WRITABLE)
  const id = String(req.params.id)
  const current = await Auth.findById(id).lean().exec().catch(() => null)
  if (current && ('synonyms' in body || 'name' in body)) {
    const effectiveName = typeof body.name === 'string' ? body.name : current.name
    if ('synonyms' in body) {
      body.synonyms = cleanSynonyms(body.synonyms, effectiveName)
    } else if (typeof body.name === 'string') {
      // A rename can turn an existing synonym into the author's own
      // name; drop it rather than keep a redundant lookup entry.
      body.synonyms = cleanSynonyms(current.synonyms ?? [], effectiveName)
    }
    const alreadyHad = new Set((current.synonyms ?? []).map(normalizeAuthorName))
    const added = (body.synonyms as string[]).filter((s) => !alreadyHad.has(normalizeAuthorName(s)))
    const renamed =
      typeof body.name === 'string' &&
      normalizeAuthorName(body.name) !== normalizeAuthorName(current.name)
    const labels = [...added, ...(renamed ? [body.name as string] : [])]
    if (labels.length) {
      const others = await Auth.find({
        _id: { $ne: id },
        $or: labels.flatMap((label) => {
          const exact = exactAuthorLabelRegex(label)
          return [{ name: exact }, { synonyms: exact }]
        }),
      })
        .lean()
        .exec()
      const conflict = synonymConflict(added, others)
      if (conflict) {
        throw conflictError(
          `Synonym "${conflict.synonym}" already belongs to author "${conflict.other.name}"`
        )
      }
      if (renamed) {
        const nameOwner = others.find((o) =>
          (o.synonyms ?? []).some(
            (s) => normalizeAuthorName(s) === normalizeAuthorName(body.name as string)
          )
        )
        if (nameOwner) {
          throw conflictError(
            `"${body.name}" is already a synonym of author "${nameOwner.name}"`
          )
        }
      }
    }
  } else if ('synonyms' in body) {
    body.synonyms = cleanSynonyms(body.synonyms, typeof body.name === 'string' ? body.name : undefined)
  }
  await Auth.findOneAndUpdate({ _id: id }, { $set: body })
  return null
}

export default { ...defaultControllers(Auth, { writable: AUTH_WRITABLE }), updateOne: reqUpdateAuthor }
