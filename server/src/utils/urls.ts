// Year parsed out of a URL path, or null. Only shapes that are a
// publication date by construction count, and only in the path —
// a year in the query, fragment, or slug is as likely the topic as
// the date, so it never counts:
//
//   /2026/12/06/story        full date segments
//   /2026-12-06-story        full date at a segment's start
//   /20261206/story          compact date segment
//   /2026/12/story           year + month segments
//   /2026/story              bare year segment
//   arxiv.org/abs/2612.01234 arXiv YYMM id
//
// A full date wins over a bare year elsewhere in the path (a
// "best of 2025" piece published 2026-12-06). Two different full
// dates, or two different bare years, are ambiguous: null. Years
// run 1900 to next year (a Jan 1 piece can be saved Dec 31).

const validDate = (y: number, m: number, d: number): boolean => {
  if (m < 1 || m > 12 || d < 1) return false
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return d <= days[m - 1]
}

const inRange = (year: number): boolean =>
  year >= 1900 && year <= new Date().getFullYear() + 1

export const guessYearFromUrl = function (url: string): number | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const segments = parsed.pathname.split('/').filter(Boolean)

  // arXiv: /abs/YYMM.NNNNN (ids from 2007-04 on)
  if (/(^|\.)arxiv\.org$/.test(parsed.hostname)) {
    const m = parsed.pathname.match(/\/abs\/(\d{2})(\d{2})\.\d{4,5}(?:v\d+)?\/?$/)
    if (m) {
      const year = 2000 + Number(m[1])
      const month = Number(m[2])
      if (year >= 2007 && inRange(year) && month >= 1 && month <= 12) return year
    }
    return null
  }

  const fullDates = new Set<number>()
  const bareYears = new Set<number>()
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    let m = seg.match(/^(\d{4})-(\d{2})-(\d{2})(?:[-_].*)?$/)
    if (m && validDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
      fullDates.add(Number(m[1]))
      continue
    }
    m = seg.match(/^(\d{4})(\d{2})(\d{2})$/)
    if (m && validDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
      fullDates.add(Number(m[1]))
      continue
    }
    m = seg.match(/^(\d{4})-(\d{2})(?:[-_].*)?$/) ?? seg.match(/^(\d{4})\.(?:html?|php|aspx?)$/)
    if (m && (m[2] === undefined || (Number(m[2]) >= 1 && Number(m[2]) <= 12))) {
      bareYears.add(Number(m[1]))
      continue
    }
    m = seg.match(/^(\d{4})$/)
    if (m) {
      const year = Number(m[1])
      const next = segments[i + 1] ?? ''
      const after = segments[i + 2] ?? ''
      if (/^\d{2}$/.test(next) && /^\d{2}$/.test(after) &&
          validDate(year, Number(next), Number(after))) {
        fullDates.add(year)
        i += 2
      } else if (/^\d{2}$/.test(next) && /^\d{2}$/.test(after)) {
        // Shaped like a date, but not a real one: no year at all.
        i += 2
      } else if (/^\d{2}$/.test(next) && Number(next) >= 1 && Number(next) <= 12) {
        // Year + month: a dated archive path, as strong as a bare
        // year and no stronger — count it with the bare years so a
        // second, different year still makes it ambiguous.
        bareYears.add(year)
        i += 1
      } else {
        bareYears.add(year)
      }
    }
  }

  const pick = (years: Set<number>): number | null => {
    if (years.size !== 1) return null
    const [year] = years
    return inRange(year) ? year : null
  }
  if (fullDates.size) return pick(fullDates)
  return pick(bareYears)
}
