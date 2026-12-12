import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'
import { inspect, Invalid } from '../src/flow.js'
import { sample } from '../src/example.js'
import { store } from '../src/store.js'

const definition = (fn = () => {}) => {
  const raw = structuredClone(sample)
  fn(raw)
  return JSON.stringify(raw)
}
const change = (op, order, kind, role = 'normalize') =>
  ({ id: 'change-' + order, role, op, order, kind })
const changes = (...actions) => definition(d => { d.changes.actions = actions })
const fails = (code, fn) => assert.throws(fn, e => e instanceof Invalid && e.code === code)
const rejects = (code, fn) => fails(code, () => inspect(definition(fn)))
const sources = (graph, id) => graph.edges.filter(e => e.to === id).map(e => e.from)

test('omitted ports normalize before validation; input order, IDs and settings survive a round trip', () => {
  const { definition: data } = inspect(definition(d => {
    d.nodes[3].separator = 'line'
    d.edges.reverse()
  }))
  assert.deepEqual(data.nodes.map(n => n.id), sample.nodes.map(n => n.id))
  assert.equal(data.nodes[3].separator, 'line')
  assert(data.edges.every(e => e.input === 'in' && e.output === 'out'))
  assert.deepEqual(sources(data, 'combine'), ['suffix', 'clean'])
  assert.deepEqual(inspect(JSON.stringify(data)).definition, data)
})

test('a malformed edit, duplicate decoded key, unsupported step, field or version is not a definition', () => {
  const text = definition()
  fails('syntax', () => inspect(text + '{'))
  fails('duplicate', () => inspect(text.replace('"id":', '"\\u0069d":"another","id":')))
  fails('identity', () => inspect(text, 'another'))
  rejects('identity', d => { d.changes.for = 'another' })
  rejects('shape', d => { d.nodes[0].kind = 'script' })
  rejects('shape', d => { d.nodes[0].code = 'unused' })
  rejects('shape', d => { d.format += '.1' })
  rejects('shape', d => { d.nodes[0].value = 'https://example.invalid/' })
  rejects('shape', d => { d.nodes[0].kind = 'constructor' })
  fails('size', () => inspect('あ'.repeat(5500)))
  assert.deepEqual(inspect(text).base.nodes, sample.nodes)
})

test('type, reference, port, cycle, orphan and alias checks', () => {
  rejects('type', d => { d.edges[0].from = 'measure' })
  rejects('reference', d => { d.edges[0].to = 'lost' })
  rejects('port', d => { d.edges[0].output = 'fake' })
  rejects('cycle', d => { d.edges[0].from = 'combine' })
  rejects('duplicate', d => { d.nodes[1].id = d.nodes[0].id })
  rejects('duplicate', d => { d.nodes[5].role = 'normalize' })
  rejects('output', d => { d.nodes.push({ id: 'orphan', kind: 'number', value: 3 }) })
})

test('omitted and explicit handles share the same unary and ordered multi-input limits', () => {
  rejects('single', d => d.edges.push({ from: 'suffix', to: 'clean', input: 'in', output: 'out' }))
  rejects('multiple', d => {
    d.nodes = d.nodes.filter(n => n.id !== 'suffix')
    d.edges = d.edges.filter(e => e.from !== 'suffix')
  })
  rejects('duplicate', d => d.edges.push({ from: 'suffix', to: 'combine', input: 'in' }))
  rejects('multiple', d => d.edges.push(...Array(3).fill({ from: 'lead', to: 'combine' })))
})

test('insertion, replacement and removal are sorted, deterministic and leave the base graph untouched', () => {
  const actions = [change('before', 10, 'lower'), change('replace', 20, 'upper'), change('after', 30, 'trim'),
    change('after', 40, 'lower'), change('remove', 50, undefined, 'padding')]
  const result = inspect(changes(...actions))
  const { base, effective } = result
  assert.deepEqual(inspect(changes(...actions.reverse())), result)
  assert.deepEqual(base, inspect(definition()).base)
  assert.equal(effective.nodes.find(n => n.id === 'clean').kind, 'upper')
  assert.deepEqual(sources(effective, 'clean'), ['change-10'])
  assert.deepEqual(sources(effective, 'change-30'), ['clean'])
  assert.deepEqual(sources(effective, 'change-40'), ['change-30'])
  assert.deepEqual(sources(effective, 'combine'), ['change-40', 'suffix'])
  assert.deepEqual(sources(effective, 'display'), ['measure'])
  assert.deepEqual(inspect(JSON.stringify(result.definition)), result)
})

test('only the named anchor with a matching explicit allowlist and type can be changed', () => {
  rejects('closed', d => { delete d.nodes[2].allow; d.changes.actions.push(change('remove', 1)) })
  fails('closed', () => inspect(changes(change('after', 1, 'double', 'padding'))))
  fails('reference', () => inspect(changes(change('replace', 1, 'trim', 'lost'))))
  fails('type', () => inspect(changes(change('before', 1, 'double'))))
  fails('type', () => inspect(changes(change('replace', 1, 'length'))))
})

test('order, ID, destructive conflicts and invalid intermediate states reject the entire set', () => {
  const first = change('replace', 1, 'trim')
  fails('order', () => inspect(changes(first, change('after', 1, 'lower'))))
  fails('duplicate', () => inspect(changes({ ...first, id: 'clean' })))
  fails('conflict', () => inspect(changes(first, change('remove', 2))))
  fails('conflict', () => inspect(changes(change('remove', 1), change('before', 2, 'lower'))))
  rejects('duplicate', d => {
    d.nodes.splice(1, 1)
    d.edges[2].from = 'lead'
    d.changes.actions = [change('remove', 1)] // would collapse two inputs into one
  })
  fails('size', () => inspect(changes(...Array.from({ length: 13 }, (_, i) => change('after', i + 1, 'trim')))))
})

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tobkiri-flow-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, name: 'web' }
}
function fixture(t) {
  const scope = profile(t)
  const run = store(scope)
  const { epoch } = run({ op: 'catalog' })
  const first = { op: 'save', epoch, id: sample.id, revision: 0, digest: null, text: definition() }
  const read = { op: 'read', epoch, id: sample.id, revision: null }
  return { scope, run, first, read, folder: join(scope.dir, '.tobkiri-flow-studio') }
}

test('read-only catalog, wrong epoch and type mismatch cannot create a file', t => {
  const { run, first, folder } = fixture(t)
  fails('stale', () => run({ ...first, epoch: 'z'.repeat(36) }))
  fails('type', () => run({ ...first, text: changes(change('replace', 1, 'double')) }))
  assert(!existsSync(folder))
})

test('CAS, rollback and append-only history across reopen; no-op does not bump version', t => {
  const { scope, run, first, read } = fixture(t)
  const a = run(first), other = store(scope)
  const edit = { ...first, revision: 1, digest: a.digest }
  assert.deepEqual(other(edit), a)
  fails('stale', () => run({ ...edit, digest: '0'.repeat(64) }))
  const b = run({ ...edit, text: changes(change('before', 10, 'upper')) })
  fails('stale', () => other(edit))
  fails('stale', () => other(first))
  fails('syntax', () => other({ ...first, revision: 2, digest: b.digest, text: '{' }))
  assert.equal(b.history.length, 2)
  assert.equal(b.history[0].definitionHash, b.history[1].definitionHash)
  assert.notEqual(b.history[0].changesHash, b.history[1].changesHash)
  assert.equal(other({ ...read, revision: 1 }).text, a.text)
  assert.deepEqual(store(scope)(read), b)
})

test('profile name, directory and path are not transferable from the request', t => {
  const { scope, run, first, read } = fixture(t)
  run(first)
  fails('denied', () => store({ ...scope, name: 'other' })(read))
  const separate = store(profile(t))
  assert.deepEqual(separate({ op: 'catalog' }).rows, [])
  fails('stale', () => separate(read))
  fails('shape', () => run({ ...read, dir: scope.dir }))
  fails('shape', () => run({ ...read, op: 'run' }))
})

test('a changed snapshot refuses read and refuses further writes', t => {
  const { folder, run, first, read } = fixture(t)
  const a = run(first)
  const db = new DatabaseSync(join(folder, 'versions.sqlite'))
  try { db.exec("UPDATE versions SET body='{}' WHERE revision=1") } finally { db.close() }
  fails('corrupt', () => run(read))
  fails('corrupt', () => run({ ...first, revision: 1, digest: a.digest }))
})

test('the history cap rejects a write instead of pruning or wrapping old records', t => {
  const { first, run, read } = fixture(t)
  let next = first
  for (let i = 1; i <= 40; i++) {
    const { revision, digest } = run({ ...next, text: definition(d => { d.title = 'Flow ' + i }) })
    assert.equal(revision, i)
    next = { ...first, revision, digest }
  }
  fails('size', () => run(next))
  const saved = run({ ...read, revision: 1 })
  assert.equal(saved.history.length, 40)
  assert.equal(JSON.parse(saved.text).title, 'Flow 1')
})

test('an indirect storage folder is refused', { skip: process.platform === 'win32' }, t => {
  const { folder, first, run } = fixture(t)
  const actual = join(profile(t).dir, 'actual')
  mkdirSync(actual)
  symlinkSync(actual, folder)
  fails('denied', () => run(first))
  assert(!existsSync(join(actual, 'versions.sqlite')))
})

test('only local, authenticated, non-revoked owner requests on the official origin reach the exact route', async t => {
  const origin = 'http://127.0.0.1:12345'
  let route
  const webServer = { getOrigin: () => origin, register: value => { route = value } }
  apply({ inject: (_, fn) => fn({ profileContext: profile(t), effect: register => register(), webServer }) })
  assert.equal(route.auth, 'required')
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, '/tobkiri/flow-studio')
  async function post({ kind = 'owner', address = '127.0.0.1', from = origin, method = 'POST',
    signal = new AbortController().signal, text = '{"op":"catalog"}' } = {}) {
    const req = Object.assign(Readable.from([Buffer.from(text)]), { method, socket: { remoteAddress: address },
      headers: { origin: from, 'content-type': 'application/json' } })
    let code
    const res = { writeHead(value) { code = value }, end() {} }
    await route.handler(req, res, { principal: { kind }, signal })
    return code
  }
  assert.equal(await post(), 200)
  assert.equal(await post({ kind: 'guest' }), 403)
  assert.equal(await post({ signal: AbortSignal.abort() }), 403)
  assert.equal(await post({ address: '192.0.2.12' }), 403)
  assert.equal(await post({ from: 'https://example.invalid' }), 403)
  assert.equal(await post({ method: 'GET' }), 405)
  assert.equal(await post({ text: '{"op":"run"}' }), 422)
  assert.equal(await post({ text: ' '.repeat(36 * 1024 + 1) }), 413)
})
