import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config } from '../index.js'
import { append, decode, encode, latest, matching } from '../src/rules.js'
import { inspect, load, namespace, preview, save } from '../src/profile.js'
import { fixture } from './fixture.js'

async function draft(f, patch = {}) {
  const state = await load(f.remote)
  const preset = patch.preset ?? 'chat'
  const target = await inspect(f.remote, state, preset)
  return { id: 'design', mode: 'contains', text: '画面', version: 0, preset, pin: target.pin, ...patch }
}
async function create(f, patch) {
  return save(f.remote, await load(f.remote), await draft(f, patch))
}

test('one profile field holds the journal; no sample, model or capabilities are stored', async () => {
  const f = fixture()
  assert.equal(Config({}).journal.get(), '')
  await create(f)
  assert.equal(f.writes.length, 1)
  assert.equal(f.writes[0].name, namespace)
  assert.equal(f.writes[0].revision, 0)
  assert.equal(Config({ journal: f.journal }).journal.get(), f.journal)
  assert.throws(() => Config({ journal: '!!js unsafe()' }))
  const reopened = fixture()
  reopened.journal = f.journal
  const result = await preview(reopened.remote, 'sample-only 画面')
  assert.equal(result.status, 'suggested')
  assert.equal(result.candidate, 'chat')
  assert.equal(result.matches[0].rule.preset, 'chat')
  assert.deepEqual(result.matches[0].tools, ['web'])
  assert.equal(result.defaultModel, 'fixture / demo-model')
  assert.equal(result.fallback, 'unchanged')
  assert.doesNotMatch(JSON.stringify(reopened.calls), /sample-only|forbidden|settings\/update/)
  assert.doesNotMatch(JSON.stringify(decode(f.journal)), /model|tools|sample-only|dummy/)
})

test('literal matching is case-sensitive, bounded and treats regex metacharacters as text', async () => {
  const f = fixture()
  const row = { ...await draft(f), version: 1, enabled: true, text: '(a+)+$' }
  assert.equal(matching([row], 'a'.repeat(4096)).length, 0)
  assert.equal(matching([row], 'x(a+)+$').length, 1)
  assert.equal(matching([{ ...row, mode: 'prefix' }], 'x(a+)+$').length, 0)
  assert.equal(matching([{ ...row, mode: 'prefix' }], '(a+)+$x').length, 1)
  assert.equal(matching([{ ...row, mode: 'equals' }], '(A+)+$').length, 0)
  assert.throws(() => matching([row], 'x'.repeat(4097)), /invalid-input/)
})

test('edits and disabling append versions; only the latest participates', async () => {
  const f = fixture()
  const first = await create(f)
  const next = await save(f.remote, first, await draft(f, { version: 1, text: '検索' }))
  assert.equal((await preview(f.remote, '画面')).status, 'no-match')
  assert.equal((await preview(f.remote, '検索')).status, 'suggested')
  f.presets = []
  await save(f.remote, next, next.history[1], true)
  assert.deepEqual(decode(f.journal).map(r => [r.version, r.enabled]), [[1, true], [2, true], [3, false]])
  assert.equal((await preview(f.remote, '検索')).status, 'no-match')
  let history = decode(f.journal)
  for (let version = 4; version <= 12; version++) history = append(history, { ...history[0], version })
  assert.equal(decode(encode(history)).length, 8)
  assert.equal(latest(history)[0].version, 12)
})

test('competing targets are ambiguous in either order; no implicit fallback for a deleted match', async () => {
  const first = { id: 'b', preset: 'chat' }, second = { id: 'a', preset: 'standard' }
  for (const sequence of [[first, second], [second, first]]) {
    const f = fixture()
    for (const row of sequence) await create(f, row)
    let result = await preview(f.remote, '画面')
    assert.equal(result.status, 'ambiguous')
    assert.equal(result.candidate, null)
    assert.deepEqual(result.matches.map(m => m.rule.id), ['a', 'b'])
    f.presets = [{ id: 'standard', isDefault: true }]
    result = await preview(f.remote, '画面')
    assert.equal(result.status, 'ambiguous')
    assert.deepEqual(result.matches.map(m => m.reason), ['matched', 'missing'])
    assert.equal(result.fallback, 'unchanged')
  }
  const f = fixture()
  await create(f)
  await create(f, { id: 'second' })
  assert.equal((await preview(f.remote, '画面')).status, 'suggested')
})

test('nil, deleted, changed, broken or unavailable targets cannot be saved or silently rebound', async () => {
  for (const change of [
    f => { f.presets = null }, f => { f.presets = [null, { id: 'standard' }] },
    f => { f.declaration += 'changed' }, f => { f.presets[1].broken = 'private' },
    f => { f.unreadable = true }, f => { f.presets.push({ id: 'chat' }) },
  ]) {
    const f = fixture()
    const state = await create(f)
    const edit = await draft(f, { version: 1 })
    change(f)
    await assert.rejects(save(f.remote, state, edit), /changed/)
    const result = await preview(f.remote, '画面')
    assert.equal(result.status, 'unavailable')
    assert.deepEqual(result.matches[0].tools, [])
    assert.equal(f.writes.length, 1)
  }
  const f = fixture()
  await create(f, { preset: 'minimal' })
  f.coding = false
  assert.equal((await preview(f.remote, '画面')).matches[0].reason, 'restricted')
})

test('no overwrite after a stale edit, write denial or read-only profile', async () => {
  const f = fixture()
  const before = await load(f.remote)
  const rule = await draft(f)
  await save(f.remote, before, rule)
  await assert.rejects(preview(f.remote, '画面', before), /conflict/)
  await assert.rejects(save(f.remote, before, rule), /conflict/)
  const state = await load(f.remote)
  f.reject = true
  await assert.rejects(save(f.remote, state, state.history[0], true), /write-failed/)
  f.writable = false
  await assert.rejects(save(f.remote, state, state.history[0], true), /read-only/)
  assert.equal(f.writes.length, 1)
})

test('unknown fields, invalid conditions, tampering and grants fail before preview or persistence', async () => {
  const f = fixture()
  const before = await load(f.remote)
  for (const bad of [{ mode: 'regex' }, { tools: ['anything'] }, { allow: true }, { model: 'x' },
    { text: ' ' }, { id: 'x\ny' }, { text: 'x'.repeat(97) }, { permissions: ['all'] }]) {
    const rule = await draft(f, bad)
    await assert.rejects(save(f.remote, before, rule), /invalid-rule/)
    f.journal = encode([{ ...rule, version: 1, enabled: true }])
    await assert.rejects(preview(f.remote, '画面'), /invalid-journal/)
    f.journal = ''
  }
  const record = { ...await draft(f), version: 1, enabled: true }
  assert.throws(() => decode(encode([record, record])))
  for (const input of [null, '!!js', 'c3', 'a'.repeat(196610)]) assert.throws(() => decode(input))
  assert.equal(f.writes.length, 0)
  assert.doesNotMatch(JSON.stringify(f.calls), /forbidden|settings\/update/)
})
