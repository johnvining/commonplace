export function guessYearFromURL(url: string | undefined): number | null {
  if (!url) return null

  let val: number | undefined
  // A 4-digit year right after a slash. Don't use a lookbehind like
  // (?<=\/): Safari before 16.4 (older iPads) throws on it (#102).
  const matches = [...url.matchAll(/\/(\d{4})(?=\D|$)/g)]
  if (matches.length === 1) {
    val = parseInt(matches[0][1], 10)
  }

  //TODO: Also match 8 digit dates: 20200101, 01012020, 12312020, 31122020

  if (val === undefined || isNaN(val)) return null
  // Same range as the server's guessYearFromUrl.
  if (val < 1900 || val > new Date().getFullYear() + 1) return null
  return val
}

// Browser tab title with the nick first ("n12345 — My note"), so tabs,
// history and bookmarks can be found by nick (#318).
export function titleWithNick(title: string, nick?: string | null): string {
  return nick ? `${nick} — ${title}` : title
}

// Tab title for a note: its title, else its text, else "Untitled Note".
export function notePageTitle(note: { title?: string; text?: string; nick?: string | null }): string {
  const label = note.title || note.text || 'Untitled Note'
  return titleWithNick(label, note.nick)
}

// Years before 1 show as BC (#361). The stored value stays numeric.
export function formatYear(year: number | string | null | undefined): string {
  if (year === null || year === undefined) return ''
  const n = Number(year)
  return n < 0 ? `${-n} BC` : String(year)
}

const asYear = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Age in a given calendar year, for an author's age at a work's
// publication (#444). Negative stored years are BC labels, so a
// span crossing into AD does not count an invented year zero.
// A work dated after a known death year gets no age.
export function ageAtYear(
  birthYear: number | string | null | undefined,
  year: number | string | null | undefined,
  deathYear?: number | string | null | undefined,
): number | null {
  const birth = asYear(birthYear)
  const at = asYear(year)
  const death = asYear(deathYear)
  if (birth === null || at === null) return null
  if (death !== null && at > death) return null
  const age = at - birth - (birth < 0 && at > 0 ? 1 : 0)
  return age >= 0 ? age : null
}

// Short years label for picker rows, to tell same-named records apart
// (#315). Authors: "1924–2020", "b. 1962", "d. 1980". Ideas and piles:
// "1947–1991", "1947–", "–1991", or "1783" when both are the same year.
// Empty when there are no years.
export function yearsLabel(record: object): string {
  const item = record as Record<string, unknown>
  const birth = asYear(item.birth_year)
  const death = asYear(item.death_year)
  if (birth !== null || death !== null) {
    if (birth !== null && death !== null) return `${formatYear(birth)}–${formatYear(death)}`
    return birth !== null ? `b. ${formatYear(birth)}` : `d. ${formatYear(death!)}`
  }
  const start = asYear(item.start_year)
  const end = asYear(item.end_year)
  if (start === null && end === null) return ''
  if (start === end) return formatYear(start!)
  return `${start !== null ? formatYear(start) : ''}–${end !== null ? formatYear(end) : ''}`
}

// Spread onto text inputs that aren't credentials (pickers, the search
// bar) so browsers and password managers don't offer to fill or save
// them (#304). autoComplete="off" covers browsers; the data-* flags are
// the opt-outs LastPass, 1Password, Bitwarden and Dashlane honor.
export const NO_AUTOFILL = {
  autoComplete: 'off',
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const

// "Well-worn" look for notes and works that get opened a lot (#333,
// Fibonacci thresholds #655): a class naming the stripe's color step
// (see .worn-* in style.scss), and a tooltip with the count.
const WORN_THRESHOLDS = [1, 3, 5, 8, 13, 21, 34, 55]
export function wornClass(openCount?: number | null): string {
  const n = openCount ?? 0
  let step = 0
  for (const t of WORN_THRESHOLDS) if (n >= t) step++
  return step ? ` worn-${step}` : ''
}

export function wornTitle(openCount?: number | null): string | undefined {
  const n = openCount ?? 0
  return n > 0 ? `Opened ${n} ${n === 1 ? 'time' : 'times'}` : undefined
}

// What to say about a nick whose record was deleted (#366): the API sends
// { retired, name, retiredAt }. Nicks retired before names were kept
// have neither.
export function retiredNickMessage(key: string, data: { name?: string | null; retiredAt?: string | null }): string {
  const when = data.retiredAt ? ' on ' + new Date(data.retiredAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''
  return data.name
    ? `${key} pointed to “${data.name}”, which was deleted${when}.`
    : `${key} pointed to something that has since been deleted.`
}



// Only a plain left click may be handled in-page. Modified
// clicks (Cmd/Ctrl/Shift/Alt, middle button) belong to the
// browser: every link is a plain anchor with a real href, so
// Cmd/Ctrl/middle-click opens it in a background tab, and no
// handler intercepts a modified click. Row handlers pass link
// and modified clicks through by checking this first.
export function isPlainLeftClick(e: {
  button: number; metaKey: boolean; ctrlKey: boolean
  shiftKey: boolean; altKey: boolean
}): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
}
