import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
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

// ── Duplicate lookups ────────────────────────────────────────────────────────
// A stub API holding the given entities. Autocomplete returns every
// entity of the type (a superset of the server's word-prefix hits);
// the CLI must filter those candidates down to exact names itself.
const ID = (c) => c.repeat(24)

async function runCliWithApi(entities, args) {
  const requests = []
  let created = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null
      requests.push({ method: req.method, path: req.url, body })
      const send = (obj) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(obj))
      }
      const ac = req.url.match(/^\/api\/(auth|work|idea|pile)\/autocomplete$/)
      if (ac) return send({ data: entities[ac[1]] || [] })
      if (req.method === 'POST' && req.url === '/api/note') {
        return send({ _id: ID('9'), title: body.title })
      }
      const create = req.url.match(/^\/api\/(auth|work|idea|pile)$/)
      if (req.method === 'POST' && create) {
        created += 1
        return send({ _id: ID(String(created)), name: body.name })
      }
      const getAuth = req.url.match(/^\/api\/auth\/([0-9a-f]{24})$/)
      if (req.method === 'GET' && getAuth) {
        const found = (entities.auth || []).find((a) => a._id === getAuth[1])
        return send({ data: found || {} })
      }
      if (req.url.startsWith('/api/nick/')) return send({ data: { key: 'n123456' } })
      return send({ data: {} })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const home = mkdtempSync(join(tmpdir(), 'cplace-test-'))
  try {
    writeFileSync(
      join(home, '.commonplace.json'),
      JSON.stringify({ token: 'x', url: `http://127.0.0.1:${server.address().port}/api/` })
    )
    const { status, out } = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CP, ...args], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8',
      })
      let out = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      child.on('close', (status) => resolve({ status, out }))
    })
    return { status, out, requests }
  } finally {
    server.close()
    rmSync(home, { recursive: true, force: true })
  }
}

const postsTo = (requests, path) =>
  requests.filter((r) => r.method === 'POST' && r.path === path)
const putsTo = (requests, path) =>
  requests.filter((r) => r.method === 'PUT' && r.path === path)

test('capture --idea reuses an existing exact idea instead of duplicating it', async () => {
  const { status, requests } = await runCliWithApi(
    { idea: [{ _id: ID('a'), name: 'Wyeth' }, { _id: ID('b'), name: 'Wyeth Family' }] },
    ['capture', 'Ship study', '--idea', 'wyeth']
  )
  assert.equal(status, 0)
  assert.equal(postsTo(requests, '/api/idea').length, 0)
  assert.deepEqual(putsTo(requests, `/api/note/${ID('9')}/idea`).map((r) => r.body.id), [ID('a')])
})

test('capture --idea creates when only a partial match exists', async () => {
  const { status, requests } = await runCliWithApi(
    { idea: [{ _id: ID('a'), name: 'prices' }] },
    ['capture', 'On price', '--idea', 'price']
  )
  assert.equal(status, 0)
  assert.deepEqual(postsTo(requests, '/api/idea').map((r) => r.body.name), ['price'])
})

test('capture reuses existing author, work and pile by exact name', async () => {
  const { status, requests } = await runCliWithApi(
    {
      auth: [{ _id: ID('a'), name: 'Andrew Wyeth' }],
      work: [{ _id: ID('b'), name: 'Selected Poems' }],
      pile: [{ _id: ID('c'), name: 'Art' }],
    },
    ['capture', 'A note', '--author', 'andrew wyeth', '--work', 'Selected Poems', '--pile', 'Art']
  )
  assert.equal(status, 0)
  assert.equal(postsTo(requests, '/api/auth').length, 0)
  assert.equal(postsTo(requests, '/api/work').length, 0)
  assert.equal(postsTo(requests, '/api/pile').length, 0)
  assert.deepEqual(putsTo(requests, `/api/note/${ID('9')}/pile`).map((r) => r.body.id), [ID('c')])
})

test('capture --force-create skips the lookup on purpose', async () => {
  const { status, requests } = await runCliWithApi(
    { idea: [{ _id: ID('a'), name: 'Wyeth' }] },
    ['capture', 'Another Wyeth', '--force-create', '--idea', 'Wyeth']
  )
  assert.equal(status, 0)
  assert.deepEqual(postsTo(requests, '/api/idea').map((r) => r.body.name), ['Wyeth'])
})

test('set --idea reuses an existing exact idea', async () => {
  const { status, requests } = await runCliWithApi(
    { idea: [{ _id: ID('a'), name: 'Wyeth' }] },
    ['set', ID('9'), '--idea', 'Wyeth']
  )
  assert.equal(status, 0)
  assert.equal(postsTo(requests, '/api/idea').length, 0)
  assert.deepEqual(putsTo(requests, `/api/note/${ID('9')}/idea`).map((r) => r.body.id), [ID('a')])
})

test('new refuses an existing exact name for every type, --force overrides', async () => {
  for (const type of ['idea', 'work', 'auth']) {
    const refused = await runCliWithApi(
      { [type]: [{ _id: ID('a'), name: 'Wyeth' }] },
      ['new', type, 'Wyeth']
    )
    assert.equal(refused.status, 1, type)
    assert.match(refused.out, /already exists/, type)
    assert.equal(postsTo(refused.requests, `/api/${type}`).length, 0, type)

    const forced = await runCliWithApi(
      { [type]: [{ _id: ID('a'), name: 'Wyeth' }] },
      ['new', type, 'Wyeth', '--force']
    )
    assert.equal(forced.status, 0, type)
    assert.equal(postsTo(forced.requests, `/api/${type}`).length, 1, type)
  }
})

test('pile new reports an existing pile instead of duplicating it', async () => {
  const existing = await runCliWithApi(
    { pile: [{ _id: ID('c'), name: 'Art' }] },
    ['pile', 'new', 'Art']
  )
  assert.equal(existing.status, 0)
  assert.match(existing.out, /already exists/)
  assert.equal(postsTo(existing.requests, '/api/pile').length, 0)

  const fresh = await runCliWithApi({ pile: [] }, ['pile', 'new', 'Reading: 2027-01'])
  assert.equal(fresh.status, 0)
  assert.equal(postsTo(fresh.requests, '/api/pile').length, 1)
})

test('update --name refuses renaming onto an existing exact name', async () => {
  const entities = { idea: [{ _id: ID('a'), name: 'Wyeth' }, { _id: ID('b'), name: 'Wyeths' }] }
  const refused = await runCliWithApi(entities, ['update', 'idea', ID('b'), '--name=Wyeth'])
  assert.equal(refused.status, 1)
  assert.match(refused.out, /already exists/)
  assert.equal(putsTo(refused.requests, `/api/idea/${ID('b')}`).length, 0)

  const forced = await runCliWithApi(entities, ['update', 'idea', ID('b'), '--name=Wyeth', '--force'])
  assert.equal(forced.status, 0)
  assert.equal(putsTo(forced.requests, `/api/idea/${ID('b')}`).length, 1)

  // Renaming to its own name (a case fix) is not a duplicate.
  const own = await runCliWithApi(entities, ['update', 'idea', ID('a'), '--name=wyeth'])
  assert.equal(own.status, 0)
  assert.equal(putsTo(own.requests, `/api/idea/${ID('a')}`).length, 1)
})

// ── Author synonyms ─────────────────────────────────────────────────────────
// One canonical author, extra names for lookup only: an exact synonym
// reuses the author everywhere an exact name would.
const peirce = { _id: ID('a'), name: 'C. S. Peirce', synonyms: ['Charles Sanders Peirce'] }

test('capture --author reuses an author found by exact synonym', async () => {
  const { status, requests } = await runCliWithApi(
    { auth: [peirce] },
    ['capture', 'A note', '--author', 'Charles Sanders Peirce']
  )
  assert.equal(status, 0)
  assert.equal(postsTo(requests, '/api/auth').length, 0)
  assert.deepEqual(
    putsTo(requests, `/api/note/${ID('9')}`).map((r) => r.body.authors),
    [[ID('a')]]
  )
})

test('new auth refuses a name that is an existing author’s synonym', async () => {
  const { status, out, requests } = await runCliWithApi(
    { auth: [peirce] },
    ['new', 'auth', 'Charles Sanders Peirce']
  )
  assert.equal(status, 1)
  assert.match(out, /already exists as C\. S\. Peirce \(synonym\)/)
  assert.equal(postsTo(requests, '/api/auth').length, 0)
})

// ── Import guardrail ──────────────────────────────────────────────────
// Synthetic fixtures only; a PDF/binary file must be refused locally,
// before any request reaches the stub API.
test('import refuses a .pdf file, a PDF-syntax .txt, and binary bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cplace-import-'))
  try {
    const pdf = join(dir, 'book.pdf')
    writeFileSync(pdf, '%PDF-1.4\n1 0 obj\nendobj\n')
    const asText = join(dir, 'dump.txt')
    writeFileSync(asText, ['%PDF-1.4', '1 0 obj', '<< /Length 9 /Filter /FlateDecode >>', 'endobj', 'startxref', '%%EOF'].join('\n'))
    const binary = join(dir, 'blob.txt')
    writeFileSync(binary, Buffer.from([0x61, 0x00, 0x01, 0x02, 0x03, 0x62, 0x7f, 0x0b, 0x0c, 0x00, 0x01]))
    for (const file of [pdf, asText, binary]) {
      const { status, out, requests } = await runCliWithApi({}, ['import', 'work', file, `--work=${ID('a')}`])
      assert.equal(status, 1, file)
      assert.match(out, /looks like a PDF file/, file)
      assert.match(out, /Add PDF/, file)
      assert.equal(requests.length, 0, file)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('import still sends a legit text file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cplace-import-'))
  try {
    const file = join(dir, 'notes.txt')
    writeFileSync(file, 'first quote\nsecond quote\n')
    const { status, requests } = await runCliWithApi({}, ['import', 'work', file, `--work=${ID('a')}`])
    assert.equal(status, 0)
    assert.equal(putsTo(requests, `/api/note/import/work/${ID('a')}`).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auth add-synonym PUTs the merged synonym list', async () => {
  const { status, out, requests } = await runCliWithApi(
    { auth: [{ _id: ID('a'), name: 'C. S. Peirce', synonyms: ['CSP'] }] },
    ['auth', 'add-synonym', 'C. S. Peirce', 'Charles Sanders Peirce']
  )
  assert.equal(status, 0)
  assert.match(out, /Added.*synonym "Charles Sanders Peirce" to C\. S\. Peirce/)
  assert.deepEqual(
    putsTo(requests, `/api/auth/${ID('a')}`).map((r) => r.body.synonyms),
    [['CSP', 'Charles Sanders Peirce']]
  )
})
