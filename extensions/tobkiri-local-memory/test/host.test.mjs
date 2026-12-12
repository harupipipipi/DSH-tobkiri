import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { apply } from '../index.js'
import { memoryStore } from '../src/store.js'

function profile(t, name = 'web') {
  const dir = mkdtempSync(join(tmpdir(), 'memory-profile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, name }
}

function open(p) {
  const store = memoryStore(p)
  const off = store({ op: 'status' })[1]
  const { epoch } = off.enabled ? off : store({ op: 'enable', epoch: off.epoch })[1]
  const call = (op, fields = {}, expected = 200) => {
    const [code, result] = store({ op, epoch, ...fields })
    assert.equal(code, expected, op)
    return result
  }
  return { store, call, epoch }
}
const view = ({ group }) => ({ group: group.id, version: group.version })
const all = (call, scope, query = '') => call('search', { group: scope.group.id, query })

test('OFF creates nothing; disable hides groups and invalidates prior forms after re-enable', t => {
  const p = profile(t)
  const store = memoryStore(p)
  const unloaded = store({ op: 'status' })[1]
  assert.equal(unloaded.enabled, false)
  assert.deepEqual(unloaded.groups, [])
  assert.equal(store({ op: 'create', epoch: unloaded.epoch, name: 'unwanted' })[0], 409)
  assert(!existsSync(join(p.dir, '.tobkiri-local-memory')))
  const { call } = open(p)
  const book = call('create', { name: 'Notes' })
  const saved = call('add', { ...view(book), text: 'explicit' })
  const off = call('disable')
  assert.deepEqual(off.groups, [])
  assert.equal(store({ op: 'search', epoch: off.epoch, group: book.group.id, query: '' })[0], 403)
  assert.equal(store({ op: 'add', epoch: off.epoch, ...view(saved), text: 'unwanted' })[0], 403)
  assert.equal(memoryStore(p)({ op: 'status' })[1].enabled, false)
  const next = open(p)
  call('add', { ...view(saved), text: 'old form' }, 409)
  assert.deepEqual(all(next.call, book).rows.map(r => r.text), ['explicit'])
})

test('manual group and profile boundaries apply to lookup, record mutation and output', t => {
  const { call } = open(profile(t))
  const other = open(profile(t, 'research'))
  const a = call('create', { name: '記録' })
  const b = call('create', { name: '記録２' })
  const c = other.call('create', { name: '記録' })
  const av = call('add', { ...view(a), text: 'ＡｂＣ %_ カナ' })
  const bv = call('add', { ...view(b), text: 'independent' })
  assert.equal(other.call('search', { group: a.group.id, query: '' }, 409).error, 'stale')
  assert.equal(all(other.call, c).rows.length, 0)
  for (const query of ['ABC', 'ｶﾅ', '%_']) assert.equal(all(call, a, query).rows.length, 1)
  assert.equal(all(call, b, '%').rows.length, 0)
  call('edit', { ...view(bv), id: av.rows[0].id, text: 'no' }, 409)
  call('delete', { ...view(bv), id: av.rows[0].id }, 409)
  assert.equal(all(call, a).rows[0].text, 'ＡｂＣ %_ カナ')
  const json = call('export', view(bv))
  assert.equal(json.name, '記録２')
  assert.equal(json.records[0].text, 'independent')
  assert.deepEqual(Object.keys(json.records[0]).sort(), ['text', 'updatedAt'])
  assert(!JSON.stringify(json).includes(b.group.id))
})

test('group-level compare and commit guards add, edit, delete, remove and export', t => {
  const p = profile(t)
  const { call } = open(p)
  const peer = open(p).call
  const book = call('create', { name: 'One' })
  const r = call('add', { ...view(book), text: 'A' })
  const id = r.rows[0].id
  peer('add', { ...view(book), text: 'duplicate' }, 409)
  peer('remove', view(book), 409)
  assert.equal(peer('remove', view(r), 409).error, 'nonempty')
  const s = call('edit', { ...view(r), id, text: 'B' })
  const stale = peer('edit', { ...view(r), id, text: 'C' }, 409)
  assert.equal(stale.current.rows[0].text, 'B')
  peer('delete', { ...view(r), id }, 409)
  assert.equal(peer('export', view(r), 409).error, 'conflict')
  const empty = call('delete', { ...view(s), id })
  peer('edit', { ...view(s), id, text: 'D' }, 409)
  peer('edit', { ...view(empty), id, text: 'D' }, 409)
  assert.equal(all(open(p).call, book).total, 0)
  assert.equal(peer('export', view(empty)).records.length, 0)
  call('remove', view(empty))
  const replacement = call('create', { name: 'One' })
  assert.notEqual(book.group.id, replacement.group.id)
  assert.equal(peer('add', { ...view(empty), text: 'stale' }, 409).error, 'stale')
})

test('bounded plain text, no unknown fields, duplicate aliases or arbitrary scope paths', t => {
  const { call, store } = open(profile(t))
  for (const payload of [null, [], {}, { op: 'status', profile: 'other' }, { op: 'status', path: 'file' }]) {
    assert.equal(store(payload)[0], 400)
  }
  for (const name of [' ', 'a/b', 'a\\b', '\0', 'a'.repeat(41), 'a\u202e', '\ud800']) {
    call('create', { name }, 400)
  }
  const a = call('create', { name: 'が' })
  call('create', { name: ' か\u3099 ' }, 409)
  for (const text of [' ', '\0', '\ud800', 'a'.repeat(4097)]) call('add', { ...view(a), text }, 400)
  call('search', { group: a.group.id, query: 'q'.repeat(129) }, 400)
  call('search', { group: 'untrusted', query: '' }, 400)
  call('add', { ...view(a), text: 'no', path: 'other.sqlite' }, 400)
  call('add', { ...view(a), text: 'no', version: -1 }, 400)
  const exact = '🟢'.repeat(2048)
  assert.equal(call('add', { ...view(a), text: exact }).rows[0].text, exact)
})

test('both capacity limits are enforced on the host, not only in the browser', t => {
  const { call } = open(profile(t))
  let a
  for (let i = 0; i < 32; i++) a = call('create', { name: String(i) })
  assert.equal(call('create', { name: 'extra' }, 422).error, 'full')
  for (let i = 0; i < 128; i++) a = call('add', { ...view(a), text: String(i) })
  assert.equal(call('add', { ...view(a), text: 'extra' }, 422).error, 'full')
  assert.equal(all(call, a).total, 128)
})

test('dedicated directory, restricted file, no database alias to another profile', t => {
  const p = profile(t)
  open(p)
  const file = join(p.dir, '.tobkiri-local-memory', 'memory.sqlite')
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o077, 0)
    const link = profile(t)
    const path = join(link.dir, '.tobkiri-local-memory')
    mkdirSync(path)
    symlinkSync(file, join(path, 'memory.sqlite'))
    assert.throws(() => memoryStore(link)({ op: 'status' }))
  }
  assert.equal(memoryStore({ ...p, name: 'another' })({ op: 'status' })[0], 403)
  const q = profile(t)
  mkdirSync(join(q.dir, '.tobkiri-local-memory'))
  writeFileSync(join(q.dir, '.tobkiri-local-memory', 'memory.sqlite'), '')
  assert.equal(open(q).store({ op: 'status' })[1].enabled, true)
})

test('registered route needs owner, exact same origin and loopback; bounds input without diagnostics', async t => {
  let route
  const p = profile(t)
  apply({ inject(keys, fn) {
    assert.deepEqual(keys, ['webServer', 'profileContext'])
    fn({ profileContext: p, effect: setup => setup(), webServer: {
      getOrigin: () => 'http://127.0.0.1:39999', register(options) { route = options },
    } })
  } })
  assert.equal(route.auth, 'required')
  assert.equal(route.path, '/tobkiri/local-memory')
  async function send({ origin = 'http://127.0.0.1:39999', host = '127.0.0.1', kind = 'owner', aborted = false,
    method = 'POST', type = 'application/json', body = '{"op":"status"}' } = {}) {
    const req = Readable.from([Buffer.from(body)])
    req.headers = { origin, 'content-type': type }
    req.socket = { remoteAddress: host }
    req.method = method
    let status, output
    await route.handler(req, {
      writeHead(code, headers) { status = code; assert.equal(headers['Cache-Control'], 'no-store') },
      end(data) { output = data },
    }, { principal: { kind }, signal: { aborted } })
    assert(!output.includes(p.dir))
    return status
  }
  for (const denied of [{ origin: '' }, { origin: 'http://localhost' }, { kind: 'guest' },
    { host: '192.0.2.1' }, { aborted: true }]) assert.equal(await send(denied), 403)
  assert.equal(await send({ method: 'GET' }), 405)
  assert.equal(await send({ type: 'text/plain' }), 415)
  assert.equal(await send({ body: 'not-json' }), 400)
  assert.equal(await send({ body: 'x'.repeat(28 * 1024 + 1) }), 413)
  assert.equal(await send(), 200)
  assert(!existsSync(join(p.dir, '.tobkiri-local-memory')))
})
