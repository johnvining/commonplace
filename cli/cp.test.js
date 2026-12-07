import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CP = join(dirname(fileURLToPath(import.meta.url)), 'cp.js')

// Run the CLI with HOME pointed at a scratch dir holding the given
// config contents (null = no config file). Pointing the API at a
// dead port makes any real request fail fast as "not reachable", so
// a token error can only come from load-time validation (#421).
function runCli(configText, args = ['stats']) {
  const home = mkdtempSync(join(tmpdir(), 'cplace-test-'))
  try {
    const configPath = join(home, '.commonplace.json')
    if (configText != null) {
      writeFileSync(configPath, configText)
      chmodSync(configPath, 0o644)
    }
    const res = spawnSync(process.execPath, [CP, ...args], {
      // development → localhost:3000, refuses at once when no config
      // file overrides the URL (production default would hang).
      env: { ...process.env, HOME: home, NODE_ENV: 'development' },
      encoding: 'utf8',
      timeout: 20000,
    })
    return {
      status: res.status,
      out: (res.stdout ?? '') + (res.stderr ?? ''),
      configMode: existsSync(configPath) ? statSync(configPath).mode & 0o777 : null,
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

const DEAD = '"url": "http://127.0.0.1:1/api/"'

test('object token is reported clearly, not sent (#421)', () => {
  const { status, out } = runCli(`{ "token": {"jwt": "stored wrong"}, ${DEAD} }`)
  assert.equal(status, 1)
  assert.match(out, /saved token.*invalid/i)
  assert.match(out, /cplace login/)
  assert.doesNotMatch(out, /not reachable/i)
})

test('numeric and empty-string tokens are invalid too (#421)', () => {
  for (const token of ['12345', '""', '"   "']) {
    const { status, out } = runCli(`{ "token": ${token}, ${DEAD} }`)
    assert.equal(status, 1, `token ${token}`)
    assert.match(out, /saved token.*invalid/i, `token ${token}`)
  }
})

test('a string token passes validation and reaches the network', () => {
  const { out } = runCli(`{ "token": "header.payload.sig", ${DEAD} }`)
  assert.doesNotMatch(out, /saved token.*invalid/i)
  assert.match(out, /not reachable/i)
})

test('saving config tightens an existing token file to owner-only (#422)', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX file modes do not apply')
  const { status, configMode } = runCli(
    '{ "token": "header.payload.sig" }',
    ['config', 'url', 'http://127.0.0.1:1/api/']
  )
  assert.equal(status, 0)
  assert.equal(configMode & 0o077, 0)
})

test('no config file is not an invalid-token error', () => {
  const { status, out } = runCli(null)
  assert.equal(status, 1)
  assert.doesNotMatch(out, /saved token.*invalid/i)
  // It got past validation and tried the request; the exact
  // unreachable-server wording depends on the network sandbox.
  assert.match(out, /Error:/)
})
