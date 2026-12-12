import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../index.js'

const ref = 'FIXTURE_REF'
const row = { ref, monthly_budget_usd: 12.34, monthly_request_limit: 450 }
const notes = (...rows) => plugin.Config({ notes: rows }).notes.get()

test('profile schema admits independent positive monthly notes, rejects malformed metadata', () => {
  assert.deepEqual(plugin.Config({}).notes.get(), [])
  assert.deepEqual(notes(row), [row])
  assert.deepEqual(notes({ ref, monthly_budget_usd: 0.01 }), [{ ref, monthly_budget_usd: 0.01 }])
  assert.deepEqual(notes({ ref, monthly_request_limit: 1 }), [{ ref, monthly_request_limit: 1 }])
  for (const monthly_budget_usd of [-1, 0, 1.234, Infinity, NaN, '12', 1e9]) {
    assert.throws(() => notes({ ref, monthly_budget_usd }))
  }
  for (const monthly_request_limit of [-1, 0, 0.5, Infinity, NaN, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => notes({ ref, monthly_request_limit }))
  }
  for (const invalid of ['', '1invalid', 'not a ref', 'route/id']) assert.throws(() => notes({ ref: invalid }))
  assert.throws(() => notes({ monthly_budget_usd: 1 }))
})

async function fixture(t, initial = [row]) {
  const ctx = new Context()
  const sources = new Map(initial.map(item => [item.ref, 'file']))
  const writes = []
  const forbidden = []
  let revision = 7
  let entries = [...initial]
  const settings = {
    configure: () => () => {},
    describe(options) {
      assert.equal(options.redactSecrets, true)
      return [{ ns: plugin.name, revision, value: { notes: entries } }]
    },
    async mutate(ns, ops, expected) {
      assert.equal(ns, plugin.name)
      writes.push({ ops, expected })
      if (expected !== revision) throw new Error('conflict')
      for (const op of ops) {
        assert.equal(op.op, 'unset')
        assert.equal(op.path[0], 'notes')
        entries.splice(Number(op.path[1]), 1)
      }
      revision++
    },
  }
  const credentials = {
    async describe(id) {
      const source = sources.get(id)
      if (source instanceof Error) throw source
      if (typeof source === 'function') return source()
      return {
        configured: source !== undefined, source,
        get masked() { forbidden.push('preview'); throw new Error('Unexpected preview read') },
      }
    },
  }
  for (const key of ['resolve', 'readRecord', 'set', 'unset', 'modifyRecord', 'deleteRecord']) {
    credentials[key] = () => { forbidden.push(key); throw new Error('Unexpected credential access') }
  }
  ctx.provide('settings', settings)
  ctx.provide('credentials', credentials)
  const fiber = ctx.plugin(plugin)
  t.after(async () => { await fiber.dispose(); assert.deepEqual(forbidden, []) })
  await setImmediate()
  await setImmediate()
  return {
    writes, sources, current: () => entries,
    changed() { ctx.emit('credentials/reference-updated', ref) },
    replace(next) { revision++; entries = next },
    close: () => fiber.dispose(),
  }
}

test('replacement keeps notes; deletion with environment fallback unlinks only that reference', async t => {
  const other = { ref: 'FIXTURE_OTHER', monthly_budget_usd: 9 }
  const f = await fixture(t, [row, other])
  f.changed()
  await setImmediate()
  assert.deepEqual(f.current(), [row, other])
  assert.deepEqual(f.writes, [])
  f.sources.set(ref, 'env')
  f.changed()
  await setImmediate()
  assert.deepEqual(f.current(), [other])
  assert.deepEqual(f.writes, [{ expected: 7, ops: [{ op: 'unset', path: ['notes', '0'] }] }])
  f.sources.set(ref, 'file')
  f.changed()
  await setImmediate()
  assert.deepEqual(f.current(), [other])
})

test('missing references are pruned in descending order; failed or unknown reads preserve notes', async t => {
  const second = { ref: 'SECOND', monthly_request_limit: 15 }
  const third = { ref: 'THIRD', monthly_budget_usd: 11 }
  const f = await fixture(t, [row, second, third])
  f.sources.set(ref, new Error('unavailable'))
  f.sources.set('SECOND', 'unknown')
  f.changed()
  await setImmediate()
  assert.deepEqual(f.writes, [])
  f.sources.delete(ref)
  f.sources.delete('THIRD')
  f.changed()
  await setImmediate()
  assert.deepEqual(f.current(), [second])
  assert.deepEqual(f.writes[0].ops.map(op => op.path[1]), ['2', '0'])
})

test('a stale deletion cannot overwrite another edit or update after disposal', async t => {
  const f = await fixture(t)
  let deferred = Promise.withResolvers()
  f.sources.set(ref, () => deferred.promise)
  f.changed()
  await setImmediate()
  const newer = { ...row, monthly_budget_usd: 19 }
  f.replace([newer])
  deferred.resolve({ configured: false })
  await setImmediate()
  assert.deepEqual(f.current(), [newer])
  assert.equal(f.writes.length, 1)
  deferred = Promise.withResolvers()
  f.changed()
  await setImmediate()
  await f.close()
  deferred.resolve({ configured: false })
  await setImmediate()
  assert.equal(f.writes.length, 1)
})
