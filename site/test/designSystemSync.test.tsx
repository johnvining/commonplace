import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPin, syncDesignSystem } from '../scripts/design-system-sync.mjs'

// #625: the vendored sync script's --check must fail on drift.
// Pure tests against throwaway temp dirs (the design-system repo's
// own contract-test shape); no network, no database, no checkout.
const siteRoot = join(__dirname, '..')
const vendoredScript = readFileSync(join(siteRoot, 'scripts', 'design-system-sync.mjs'), 'utf8')
const vendoredTokens = readFileSync(join(siteRoot, 'tokens.css'), 'utf8')

let base: string | undefined
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true })
  base = undefined
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ds-sync-'))
  base = dir
  const ds = join(dir, 'design-system')
  const app = join(dir, 'app')
  mkdirSync(join(ds, 'tokens'), { recursive: true })
  mkdirSync(join(ds, 'scripts'), { recursive: true })
  mkdirSync(join(app, 'scripts'), { recursive: true })
  writeFileSync(join(ds, 'package.json'), JSON.stringify({ name: 'design-system', version: '9.9.9' }))
  writeFileSync(join(ds, 'tokens', 'tokens.css'), vendoredTokens)
  writeFileSync(join(ds, 'scripts', 'design-system-sync.mjs'), vendoredScript)
  writeFileSync(
    join(app, 'design-system.json'),
    JSON.stringify(
      {
        version: '0.0.1',
        files: {
          'tokens.css': 'tokens/tokens.css',
          'scripts/design-system-sync.mjs': 'scripts/design-system-sync.mjs',
        },
      },
      null,
      2,
    ) + '\n',
  )
  return { ds, app }
}

const cli = (app: string, ds: string, check: boolean) => {
  const script = join(siteRoot, 'scripts', 'design-system-sync.mjs')
  const args = [script, ...(check ? ['--check'] : []), '--root', app, '--from', ds]
  try {
    execFileSync((process as unknown as { execPath: string }).execPath, args, { stdio: 'pipe' })
    return 0
  } catch (e) {
    return (e as { status?: number }).status ?? -1
  }
}

describe('design-system sync --check (#625)', () => {
  it('reports missing files and pin drift before sync', () => {
    const { ds, app } = fixture()
    const r = syncDesignSystem({ root: app, from: ds, check: true })
    expect(r.drift).toBe(true)
    expect(r.pinDrift).toBe(true)
    expect(r.results.map((x: { status: string }) => x.status)).toEqual(['missing', 'missing'])
  })

  it('sync copies verbatim and re-pins, then --check passes', () => {
    const { ds, app } = fixture()
    const r = syncDesignSystem({ root: app, from: ds })
    expect(r.results.map((x: { status: string }) => x.status)).toEqual(['synced', 'synced'])
    expect(readFileSync(join(app, 'tokens.css'), 'utf8')).toBe(vendoredTokens)
    expect(loadPin(app).version).toBe('9.9.9')
    expect(syncDesignSystem({ root: app, from: ds, check: true }).drift).toBe(false)
    expect(cli(app, ds, true)).toBe(0)
  })

  it('CLI --check exits 1 on a hand edit, and sync repairs it', () => {
    const { ds, app } = fixture()
    syncDesignSystem({ root: app, from: ds })
    writeFileSync(join(app, 'tokens.css'), ':root { --ink: red; }\n')
    const r = syncDesignSystem({ root: app, from: ds, check: true })
    expect(r.drift).toBe(true)
    expect(r.results[0].status).toBe('differs')
    expect(cli(app, ds, true)).toBe(1)
    expect(cli(app, ds, false)).toBe(0)
    expect(cli(app, ds, true)).toBe(0)
  })

  it('rejects a pin path escaping the app root', () => {
    const { ds, app } = fixture()
    writeFileSync(
      join(app, 'design-system.json'),
      JSON.stringify({ version: '9.9.9', files: { '../outside.css': 'tokens/tokens.css' } }),
    )
    expect(() => syncDesignSystem({ root: app, from: ds })).toThrow()
  })

  it('the real vendored files match the real pin at the pinned version', () => {
    const pin = loadPin(siteRoot)
    expect(pin.version).toBe('0.46.0')
    expect(Object.keys(pin.files)).toEqual(['tokens.css', 'scripts/design-system-sync.mjs'])
    expect(vendoredTokens).toContain(`design-system v${pin.version} tokens`)
  })
})
