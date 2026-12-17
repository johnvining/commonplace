// Provenance for a work's publication year: where the year came from
// (yearsSource), on what evidence (yearsBasis), and when that was
// checked (yearsCheckedAt). The fill job and article save set these
// server-side; the work update API also accepts them so a year set
// from an evidenced lookup can say so, instead of keeping a stale
// source from an earlier guess.
//
// A manual year change that carries no provenance clears the old
// provenance: it described the old year, not the new one. An update
// that echoes the same year back (full-document PUTs) leaves
// provenance alone.

export const YEAR_SOURCES = ['ai', 'publishedAt', 'page', 'url', 'lookup'] as const

const MAX_BASIS_LENGTH = 500

export class InvalidProvenanceError extends Error {
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = 'InvalidProvenanceError'
  }
}

type Updates = Record<string, unknown>

// Validate provenance fields in a work update and apply the
// manual-year rule. `currentYear` is the work's year before the
// update (null/undefined when unset or unknown). Returns a new
// updates object; throws InvalidProvenanceError on bad input.
export function planYearProvenance(updates: Updates, currentYear: unknown): Updates {
  const out: Updates = { ...updates }
  const hasSource = 'yearsSource' in out
  const hasBasis = 'yearsBasis' in out
  const hasCheckedAt = 'yearsCheckedAt' in out

  if (hasSource && out.yearsSource !== null &&
      !(YEAR_SOURCES as readonly unknown[]).includes(out.yearsSource)) {
    throw new InvalidProvenanceError(
      `yearsSource must be one of ${YEAR_SOURCES.join(', ')} or null`)
  }
  if (hasBasis && out.yearsBasis !== null &&
      (typeof out.yearsBasis !== 'string' || out.yearsBasis.length > MAX_BASIS_LENGTH)) {
    throw new InvalidProvenanceError(
      `yearsBasis must be a string of at most ${MAX_BASIS_LENGTH} characters or null`)
  }
  if (hasCheckedAt && out.yearsCheckedAt !== null) {
    const when = out.yearsCheckedAt instanceof Date
      ? out.yearsCheckedAt
      : new Date(out.yearsCheckedAt as string)
    if (typeof out.yearsCheckedAt !== 'string' && !(out.yearsCheckedAt instanceof Date) ||
        Number.isNaN(when.getTime())) {
      throw new InvalidProvenanceError('yearsCheckedAt must be a valid date or null')
    }
    out.yearsCheckedAt = when
  }

  // Manual year change with no provenance supplied: the old source
  // and basis described the old year. Clear them rather than let a
  // stale source (e.g. an earlier guess) vouch for the new year.
  if ('year' in out && !hasSource && !hasBasis && !hasCheckedAt &&
      (out.year ?? null) !== (currentYear ?? null)) {
    out.yearsSource = null
    out.yearsBasis = null
    out.yearsCheckedAt = null
  }

  return out
}
