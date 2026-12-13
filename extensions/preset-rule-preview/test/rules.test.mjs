import assert from 'node:assert/strict'
import { test } from 'node:test'
import { append, decode, encode, latest, matching } from '../src/rules.js'
import { inspect, load, namespace, preview, refreshTarget, save } from '../src/profile.js'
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
  const { Config } = await import('../index.js')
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

// Preloaded fixture only. The advisory path must never write, choose or run.
async function sampleHistory(ids = ['chat']) {
  const f = fixture()
  const rows = []
  for (const preset of ids) {
    rows.push({ ...await draft(f, { preset, id: 'rule-' + rows.length }), enabled: true, version: 1 })
  }
  f.revision = 1
  f.journal = encode(rows)
  f.calls.length = 0
  return f
}

function whileReading(f, change) {
  let first = true
  return {
    settings: f.remote.settings,
    pluginInventory: f.remote.pluginInventory,
    agentPresets: {
      list: f.remote.agentPresets.list,
      async read(id) {
        const reply = await f.remote.agentPresets.read(id)
        if (first) { first = false; change() }
        return reply
      },
    },
  }
}

function noEffects(f) {
  assert.equal(f.writes.length, 0)
  assert.doesNotMatch(JSON.stringify(f.calls), /最初に開く画面を設計|forbidden|settings\/update/)
}

test('refresh: use a fresh inventory and declaration together without editing the saved rule', async () => {
  const f = await sampleHistory(), before = await load(f.remote), saved = f.journal
  f.declaration = 'v2'
  f.rows = []
  const refreshed = await refreshTarget(f.remote, before, 'chat')
  assert.equal(refreshed.pin, (await inspect(f.remote, await load(f.remote), 'chat')).pin)
  assert.deepEqual(refreshed.state.options.get('chat').tools, [])
  assert.deepEqual(refreshed.state.history, before.history)
  assert.equal(f.journal, saved)
  assert.equal((await preview(f.remote, '最初に開く画面を設計', before)).candidate, null)
  noEffects(f)
})

test('refresh: deletion, unavailable roster or a mid-read change must not supply a pin', async () => {
  for (const change of [
    f => { f.presets = [] }, f => { f.presets = null }, f => { f.unreadable = true },
    f => { f.declaration = 'v2' }, f => { f.rows = [] }, f => { f.revision++ },
  ]) {
    const f = await sampleHistory(), before = await load(f.remote)
    await assert.rejects(refreshTarget(whileReading(f, () => change(f)), before, 'chat'),
      /missing|roster-unavailable|unreadable|changed|conflict/)
    noEffects(f)
  }
})

test('preview: a rule disabled during a declaration read cannot still be recommended', async () => {
  const f = await sampleHistory(), state = await load(f.remote)
  const peer = whileReading(f, () => {
    f.journal = encode(append(state.history, { ...state.history[0], enabled: false, version: 2 }))
    f.revision++
  })
  await assert.rejects(preview(peer, '最初に開く画面を設計', state), /conflict/)
  assert.equal((await preview(f.remote, '最初に開く画面を設計')).status, 'no-match')
  noEffects(f)
})

test('preview: recheck declaration, inventory and roster before displaying a version', async () => {
  for (const change of [
    f => { f.declaration += 'edited' },
    f => { f.rows = [] },
    f => { f.presets = [{ id: 'standard', isDefault: true }] },
  ]) {
    const f = await sampleHistory()
    const result = await preview(whileReading(f, () => change(f)), '最初に開く画面を設計')
    assert.equal(result.status, 'unavailable')
    assert.equal(result.candidate, null)
    assert.deepEqual(result.matches[0].tools, [])
    noEffects(f)
  }
})

test('preview: an unavailable roster is not evidence of deletion; a readable empty one is', async () => {
  const f = await sampleHistory()
  f.presets = null
  const unknown = await preview(f.remote, '最初に開く画面を設計')
  assert.equal(unknown.status, 'unavailable')
  assert.equal(unknown.matches[0].reason, 'roster-unavailable')
  f.presets = []
  assert.equal((await preview(f.remote, '最初に開く画面を設計')).matches[0].reason, 'missing')
  noEffects(f)
})

test('preview: a tie, one unresolved competitor and no usable target are not interchangeable', async () => {
  const f = await sampleHistory(['standard', 'chat'])
  for (const [size, status] of [[2, 'ambiguous'], [1, 'ambiguous'], [0, 'unavailable']]) {
    f.presets = f.presets.slice(0, size)
    const result = await preview(f.remote, '最初に開く画面を設計')
    assert.equal(result.status, status)
    assert.equal(result.matches.filter(m => m.reason === 'matched').length, size)
    assert.equal(result.candidate, null)
    assert.equal(result.fallback, 'unchanged')
  }
  noEffects(f)
})

test('preview: a shared ID coalesces only when every rule agrees on the observed version', async () => {
  const f = await sampleHistory(['chat', 'chat'])
  assert.equal((await preview(f.remote, '最初に開く画面を設計')).candidate, 'chat')
  const history = decode(f.journal)
  f.declaration += 'edited'
  history[1].pin = (await inspect(f.remote, await load(f.remote), 'chat')).pin
  f.journal = encode(history)
  const result = await preview(f.remote, '最初に開く画面を設計')
  assert.deepEqual(result.matches.map(m => m.reason), ['changed', 'matched'])
  assert.equal(result.status, 'unavailable')
  assert.equal(result.candidate, null)
  noEffects(f)
})
