// Guardrail for #667 (RCA t561222, gate-2 pick on t935069):
// silent-refresh loaders must make no mutating call except the
// allowlist below. The incident behind this (#655) was a loader
// re-calling recordOpened on every poll, inflating open counts;
// the server now caps opens per Chicago day, and this guard keeps
// the client from ever re-wiring a mutation into a poll path.
//
// The guard is static and pure: it reads the site sources, works
// out which Database functions mutate, then walks every poll
// loader (useSilentPoll / startSilentPoll callbacks and every
// getListOfNotes loader NoteList re-calls on its poll) through
// the local helpers it calls, collecting Database calls. Any
// mutating call that is not allowlisted fails the test, naming
// the loader file and the function. Behavioral proof that a
// repeated loader records exactly one open lives in
// noteViewOpened.test.tsx (note) and readOpened.test.tsx (work
// via Read); this file proves no other loader can mutate at all.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const siteRoot = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(siteRoot, rel), 'utf8')

// --- tiny source scanner (strings/comments aware) ---------------------------

type Frame = { kind: 'code' | 'template'; braces: number }

// Index just past the bracket opened at `start` (text[start] is
// one of ( [ { ), or -1. Skips strings, template literals (with
// nested ${} code), and comments.
function scanBalanced(text: string, start: number): number {
  const open = text[start]
  const close = open === '(' ? ')' : open === '[' ? ']' : '}'
  const stack: Frame[] = [{ kind: 'code', braces: 0 }]
  let i = start + 1
  while (i < text.length) {
    const c = text[i]
    const top = stack[stack.length - 1]
    if (top.kind === 'template') {
      if (c === '\\') { i += 2; continue }
      if (c === '`') { stack.pop(); i++; continue }
      if (c === '$' && text[i + 1] === '{') { stack.push({ kind: 'code', braces: 0 }); i += 2; continue }
      i++; continue
    }
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); i = e === -1 ? text.length : e; continue }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e === -1 ? text.length : e + 2; continue }
    if (c === "'" || c === '"') {
      i++
      while (i < text.length && text[i] !== c) { if (text[i] === '\\') i++; i++ }
      i++; continue
    }
    if (c === '`') { stack.push({ kind: 'template', braces: 0 }); i++; continue }
    if (c === '{') { top.braces++; i++; continue }
    if (c === '}') {
      if (stack.length > 1 && top.braces === 0) { stack.pop(); i++; continue }
      top.braces--
      if (stack.length === 1 && top.braces < 0) return i
      i++; continue
    }
    if (stack.length === 1) {
      if (c === open) top.braces++
      else if (c === close && open !== '{') {
        if (top.braces === 0) return i
        top.braces--
      }
    }
    i++
  }
  return -1
}

function balancedSlice(text: string, start: number): string {
  const end = scanBalanced(text, start)
  return end === -1 ? text.slice(start) : text.slice(start, end + 1)
}

// Function definitions in one file: name -> body source. Covers
// exported/plain functions, const arrow functions, and class
// methods. Bodies are brace-balanced slices.
function definitionsOf(text: string): Map<string, string> {
  const defs = new Map<string, string>()
  const patterns = [
    /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g,
    /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
    /^\s+(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm,
  ]
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const name = m[1]
      if (defs.has(name)) continue
      const brace = text.indexOf('{', m.index)
      if (brace === -1) continue
      // Skip call sites: a definition's opening brace belongs to
      // the matched construct, not to a later statement.
      const between = text.slice(m.index, brace)
      if (between.includes(';') || between.includes('}')) continue
      defs.set(name, balancedSlice(text, brace))
    }
  }
  return defs
}

// Imported names in one file: local name -> { from, imported }.
function importsOf(text: string): Map<string, { from: string; imported: string }> {
  const out = new Map<string, { from: string; imported: string }>()
  for (const m of text.matchAll(/import\s+([^;]+?)\s+from\s+'([^']+)'/g)) {
    const clause = m[1]
    const from = m[2]
    const named = clause.match(/\{([^}]*)\}/)
    if (named) {
      for (const part of named[1].split(',')) {
        const [imported, local] = part.trim().split(/\s+as\s+/)
        if (imported) out.set((local ?? imported).trim(), { from, imported: imported.trim() })
      }
    }
    const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
    if (ns) out.set(ns[1], { from, imported: '*' })
    const def = clause.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+[A-Za-z_$][\w$]*/, '').replace(/type\s+/, '').trim().replace(/,$/, '')
    if (def && /^[A-Za-z_$][\w$]*$/.test(def)) out.set(def, { from, imported: 'default' })
  }
  return out
}

// --- Database classification -------------------------------------------------

// POST/PUT endpoints that only read: the verb is transport, the
// call changes nothing on the server. A new read-by-POST Database
// function must be added here with its reason, or the guard
// treats it as mutating (the safe default).
const READ_BY_WRITE_VERB: Record<string, string> = {
  getSuggestions: 'POST autocomplete is a search query',
  unifiedSearch: 'POST unified-search is a search query',
  bulkGetNotesForMarkdown: 'POST bulk-markdown fetches note bodies for export',
  getWritingRelated: 'POST writing/related suggests related text; it stores nothing',
}

// PUT nick/<type>/<id> mints the entity's nick if it has none and
// otherwise returns it unchanged (server nickLifecycle mint:
// unminted -> active, active -> active). Poll loaders fetch the
// nick for the header, so this idempotent ensure is allowed in a
// loader; it can never run twice with effect.
const IDEMPOTENT_ENSURE = new Set([
  'getNoteNick',
  'getWorkNick',
  'getIdeaNick',
  'getAuthNick',
  'getPileNick',
])

const MUTATING_VERB = /axios\.(?:post|put|patch|delete)\s*\(|method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/

function databaseClassification(): { mutating: Set<string>; all: Set<string> } {
  const text = read('Database.ts')
  const mutating = new Set<string>()
  const all = new Set<string>()
  for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) {
    const name = m[1]
    all.add(name)
    const next = text.indexOf('\nexport ', m.index + 1)
    const slice = text.slice(m.index, next === -1 ? undefined : next)
    if (MUTATING_VERB.test(slice) && !READ_BY_WRITE_VERB[name] && !IDEMPOTENT_ENSURE.has(name)) {
      mutating.add(name)
    }
  }
  return { mutating, all }
}

// --- loader walking ----------------------------------------------------------

// Per-loader allowlist: the only mutating Database calls a poll
// may reach. Both flush a local outbox of the user's own queued
// actions; neither is a refresh side effect on viewed data, and
// both are no-ops when their queue is empty of new work (the pin
// sync confirms the same set, the timer retry keeps the original
// startedAt and stops on conflict). recordOpened is deliberately
// absent: an open count is exactly what a poll must never move.
const ALLOWLIST: Record<string, Array<{ call: string; why: string }>> = {
  'Sidebar.tsx': [
    {
      call: 'syncPins',
      why: 'flushes locally queued star/unstar ops and publishes only on change',
    },
  ],
  // The note loader counts the visit's open, but only behind the
  // openedForRef once-per-visit guard; noteViewOpened.test.tsx
  // proves repeated loader calls record exactly one open. Any
  // other file reaching recordOpened from a loader fails.
  'NoteView.tsx': [
    {
      call: 'recordOpened',
      why: 'once-per-visit guard in the loader; repeated calls record one open',
    },
  ],
}

const sourceFiles = () =>
  readdirSync(siteRoot).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.d\.ts$/.test(f))

const fileCache = new Map<string, string>()
function sourceOf(file: string): string {
  if (!fileCache.has(file)) fileCache.set(file, read(file))
  return fileCache.get(file)!
}

function resolveModule(from: string, importerFile: string): string | null {
  if (!from.startsWith('./')) return null
  const base = from.slice(2)
  for (const cand of [base + '.ts', base + '.tsx']) {
    try {
      sourceOf(cand)
      return cand
    } catch {
      // try next
    }
  }
  void importerFile
  return null
}

type Violation = { loaderFile: string; call: string; via: string[] }

// Walk a loader body: collect Database mutations, following
// local and imported helper calls transitively.
function walkLoader(
  loaderFile: string,
  rootBody: string,
  mutating: Set<string>,
  violations: Violation[],
  allowlistHits: Set<string>,
) {
  const queue: Array<{ file: string; body: string; via: string[] }> = [
    { file: loaderFile, body: rootBody, via: [] },
  ]
  const seen = new Set<string>()
  while (queue.length) {
    const { file, body, via } = queue.shift()!
    const text = sourceOf(file)
    const imports = importsOf(text)
    const defs = definitionsOf(text)
    // Namespace Database alias for this file (usually `db`).
    let dbAlias: string | null = null
    for (const [local, imp] of imports) {
      if (imp.from === './Database' && imp.imported === '*') dbAlias = local
    }
    const checkCall = (fn: string, callVia: string[]) => {
      if (!mutating.has(fn)) return
      const allowed = (ALLOWLIST[loaderFile] ?? []).some((e) => e.call === fn)
      if (allowed) {
        allowlistHits.add(`${loaderFile}::${fn}`)
        return
      }
      violations.push({ loaderFile, call: fn, via: callVia })
    }
    // db.<fn>(...)
    if (dbAlias) {
      for (const m of body.matchAll(new RegExp(`\\b${dbAlias}\\.([A-Za-z_$][\\w$]*)\\s*\\(`, 'g'))) {
        checkCall(m[1], [...via, `${dbAlias}.${m[1]}`])
      }
    }
    // Direct axios mutation inside a loader or its helpers.
    if (MUTATING_VERB.test(body) && /(^|[^\w$.])axios\.|fetch\s*\(/.test(body)) {
      for (const m of body.matchAll(/axios\.(post|put|patch|delete)\s*\(/g)) {
        violations.push({ loaderFile, call: `axios.${m[1]} (direct)`, via })
      }
    }
    // Ref-mediated calls: retryPendingRef.current() runs the
    // retryPending definition.
    for (const m of body.matchAll(/([A-Za-z_$][\w$]*)\.current\s*\(/g)) {
      const holder = m[1]
      const target = defs.has(holder) ? holder : holder.endsWith('Ref') ? holder.slice(0, -3) : null
      if (target && defs.has(target)) {
        const key = file + '::' + target
        if (!seen.has(key)) {
          seen.add(key)
          queue.push({ file, body: defs.get(target)!, via: [...via, target] })
        }
      }
    }
    // Follow resolvable calls: local defs, member refs
    // (fooRef.current(), this.foo()), and imported helpers.
    for (const m of body.matchAll(/(?:this\.|[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)(?:\.current)?\s*\(/g)) {
      const name = m[1]
      const key = file + '::' + name
      if (seen.has(key)) continue
      if (defs.has(name)) {
        seen.add(key)
        queue.push({ file, body: defs.get(name)!, via: [...via, name] })
        continue
      }
      const imp = imports.get(name)
      if (imp && imp.imported !== '*' && imp.imported !== 'default') {
        if (imp.from === './Database') {
          checkCall(imp.imported, [...via, name])
          continue
        }
        const target = resolveModule(imp.from, file)
        if (target) {
          const targetDefs = definitionsOf(sourceOf(target))
          if (targetDefs.has(imp.imported)) {
            const tKey = target + '::' + imp.imported
            if (!seen.has(tKey)) {
              seen.add(tKey)
              queue.push({ file: target, body: targetDefs.get(imp.imported)!, via: [...via, name] })
            }
          }
        }
      }
    }
  }
}

// Every poll loader root in the site: poll callbacks plus the
// getListOfNotes loaders NoteList re-invokes on its own poll.
function loaderRoots(): Array<{ file: string; body: string; kind: string }> {
  const roots: Array<{ file: string; body: string; kind: string }> = []
  for (const file of sourceFiles()) {
    if (file === 'silentRefresh.ts') continue
    const text = sourceOf(file)
    for (const hook of ['useSilentPoll', 'startSilentPoll']) {
      for (const m of text.matchAll(new RegExp(`\\b${hook}\\s*\\(`, 'g'))) {
        const open = text.indexOf('(', m.index)
        roots.push({ file, body: balancedSlice(text, open), kind: hook })
      }
    }
    const defs = definitionsOf(text)
    const imports = importsOf(text)
    for (const m of text.matchAll(/getListOfNotes\s*[=:]\s*\{?\s*/g)) {
      const rest = text.slice(m.index + m[0].length)
      const inline = rest.match(/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/)
      if (inline) {
        const brace = text.indexOf('{', m.index + m[0].length)
        if (brace !== -1) roots.push({ file, body: balancedSlice(text, brace), kind: 'getListOfNotes' })
        continue
      }
      const ident = rest.match(/^([A-Za-z_$][\w$]*)/)
      if (!ident) continue
      const name = ident[1].replace(/\.bind$/, '')
      const bare = rest.match(/^this\.([A-Za-z_$][\w$]*)/)?.[1] ?? name
      if (defs.has(bare)) {
        roots.push({ file, body: defs.get(bare)!, kind: 'getListOfNotes' })
      } else if (imports.has(bare) && imports.get(bare)!.from === './Database') {
        roots.push({ file, body: `${bare}()`, kind: 'getListOfNotes' })
      }
    }
  }
  return roots
}

describe('silent-refresh guard (#667)', () => {
  const { mutating, all } = databaseClassification()
  const roots = loaderRoots()
  const violations: Violation[] = []
  const allowlistHits = new Set<string>()
  for (const root of roots) {
    walkLoader(root.file, root.body, mutating, violations, allowlistHits)
  }

  it('classifies every Database export (new write-verbs default to mutating)', () => {
    expect(all.has('recordOpened')).toBe(true)
    expect(mutating.has('recordOpened')).toBe(true)
    for (const name of Object.keys(READ_BY_WRITE_VERB)) {
      expect(all.has(name)).toBe(true)
      expect(mutating.has(name)).toBe(false)
    }
    for (const name of IDEMPOTENT_ENSURE) {
      expect(all.has(name)).toBe(true)
      expect(mutating.has(name)).toBe(false)
    }
  })

  it('finds the poll loaders (the guard is not vacuous)', () => {
    expect(roots.length).toBeGreaterThanOrEqual(20)
    const files = new Set(roots.map((r) => r.file))
    for (const f of ['Work.tsx', 'Read.tsx', 'NoteView.tsx', 'Sidebar.tsx', 'Time.tsx']) {
      expect(files.has(f)).toBe(true)
    }
  })

  it('poll loaders make no mutating Database call except the allowlist', () => {
    const readable = violations.map(
      (v) => `${v.loaderFile}: ${v.call} via ${v.via.join(' -> ') || 'loader body'}`,
    )
    expect(readable).toEqual([])
  })

  it('every allowlist entry is still exercised (the list cannot rot)', () => {
    for (const [file, entries] of Object.entries(ALLOWLIST)) {
      for (const entry of entries) {
        expect(allowlistHits.has(`${file}::${entry.call}`)).toBe(true)
      }
    }
  })
})
