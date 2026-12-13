import { test } from 'node:test'
import assert from 'node:assert/strict'
import exercises from '../exercises.json' with { type: 'json' }
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { exerciseVersion, fit, pinsFor, reason } from '../fit.js'
import { installPromptFit } from '../index.js'

const provider = 'example'
const strict = { prefer: { 'format.strict': 55, 'format.columns': 25, 'check.bounds': 90 } }
const ordered = { prefer: ['instruction.explicit'], avoid: { 'format.strict': 80 } }
const chosen = rows => rows.map(row => row.winner)

test('two models select different layouts; model-specific tags override provider defaults, including avoid', () => {
  assert.deepEqual(chosen(fit({}, strict)), ['grid', 'bounds'])
  const rows = fit(strict, ordered)
  assert.deepEqual(chosen(rows), ['steps', 'bounds'])
  assert.match(reason(rows), /grid 一致不足 format.strict-80 format.columns\+25 優先5 計-50/)
  assert.match(reason(rows), /steps 特性一致 instruction.explicit\+100/)
})
test('positive net beats fallback, stable ID breaks ties, absent matches do not become positive by priority', () => {
  assert.deepEqual(chosen(fit({}, {})), ['plain', null])
  const pairs = [['format.strict', 5], ['format.steps', 5], ['check.bounds', 2], ['check.units', 2]]
  const forward = fit({}, { prefer: Object.fromEntries(pairs) })
  const reverse = fit({}, { prefer: Object.fromEntries(pairs.reverse()) })
  assert.deepEqual(forward, reverse)
  assert.deepEqual(chosen(forward), ['grid', 'bounds'])
  assert.deepEqual(chosen(fit({}, { prefer: { 'format.steps': 1 }, avoid: { 'instruction.explicit': 1 } })), ['plain', null])
})
test('explicit pins survive model changes without competition from required or foreign instructions', () => {
  for (const traits of [strict, ordered, {}]) {
    assert.deepEqual(chosen(fit({}, traits, pinsFor(['units', 'plain']))), ['plain', 'units'])
    assert.deepEqual(chosen(fit({}, traits, pinsFor(['grid', 'bounds']))), ['grid', 'bounds'])
  }
  for (const ids of [['units', 'bounds'], ['grid', 'steps'], ['steps', 'steps'], ['system'], ['policy'], ['PRIVATE_CARD']])
    assert.equal(pinsFor(ids), undefined)
})
test('malformed and unknown metadata cannot become a fallback or leak a raw field', () => {
  for (const traits of [
    null, false, [], { extra: 0 }, { avoid: null }, { prefer: ['PRIVATE_TAG'] }, { prefer: ['format.steps', 'format.steps'] },
    { prefer: { 'format.steps': '10' } }, { avoid: { 'format.columns': -2 } }, { prefer: { 'check.units': 101 } },
    { prefer: { 'format.steps': NaN } }, { prefer: ['format.strict'], avoid: ['format.strict'] },
    { get prefer() { throw Error('PRIVATE_ERROR') } },
  ]) {
    assert.equal(fit(traits, strict), undefined)
    assert.equal(fit(strict, traits), undefined)
  }
})

function fixture() {
  const handlers = {}, calls = { downstream: 0, catalog: 0, protectedReads: 0 }
  let command, dispose, nextTurn = 0
  const protectedRead = () => { calls.protectedReads++; throw Error('PRIVATE_INPUT') }
  const manifest = {
    generation: Symbol(), provider, requested: 'original', expires: Date.now() + 10_000, traits: {},
    models: [
      { id: 'original', approved: true, version: '1', traits: strict, get text() { return protectedRead() } },
      { id: 'alternate', approved: true, version: '2', traits: ordered, get preview() { return protectedRead() } },
      { id: 'refused', approved: false, version: '1', traits: {} },
    ],
  }
  const ctx = {
    on: (key, fn) => { handlers[key] = fn },
    effect: f => { dispose = f() },
    llm: { listProviders: () => [{ id: provider }] },
    commands: { register: options => {
      assert.equal(options.recordInput, false)
      command = options.handler
    } },
    get systemPrompt() { return protectedRead() },
    get tools() { return protectedRead() },
  }
  const observe = installPromptFit(ctx, () => { calls.catalog++; return manifest })
  const agent = {
    status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    model: { current: () => ({ provider, model: 'original' }), select: protectedRead },
  }
  const ask = (rawInput = 'result', id = 'a', options = {}) => command({
    rawInput, agent: { ...agent, session: { id } }, attachments: [], signal: new AbortController().signal, ...options,
  }).text
  const emit = (id, type, data) => handlers['session/event']({ id }, { type, data, time: Date.now() })
  function run(opt = {}) {
    const sessionId = opt.id ?? 'a'
    const signal = opt.streamSignal ?? new AbortController().signal
    const frame = { turn: ++nextTurn, step: 1 }
    const write = (type, data = frame) => emit(sessionId, type, data)
    write('turn/start')
    write('step/start')
    write('user/message', {
      source: { kind: 'user', rpcId: 'synthetic', ...opt.source },
      get content() { return protectedRead() },
    })
    const req = {
      sessionId, signal, provider, model: 'original', ...opt.request,
      get messages() { return protectedRead() },
    }
    const expected = {}
    assert.equal(handlers['llm/stream'](opt.unmarked ? req : markAgentLoopRequest(req),
      () => { calls.downstream++; return expected }), expected)
    const proof = { kind: 'verified-response', attempts: 1, generation: manifest.generation,
      model: 'original', provider, version: '1', ...opt.receipt, get raw() { return protectedRead() } }
    if (opt.beforeReceipt) opt.beforeReceipt(proof)
    const attest = () => observe({ sessionId, signal: opt.signal ?? signal }, proof)
    if (!opt.omit) attest()
    if (opt.duplicate) attest()
    if (opt.beforeEnd) opt.beforeEnd()
    if (opt.retry) write('assistant/attempt')
    if (opt.tool) write('tool/call')
    write('assistant/message', { ...frame, interrupted: opt.interrupted, message: {
      source: { kind: 'model', provider, model: opt.model ?? 'original' },
      get content() { return protectedRead() },
    } })
    write('step/end')
    write('turn/end', { ...frame, reason: { kind: opt.status ?? 'completed' } })
  }
  return { ask, run, emit, agent, handlers, calls, manifest, dispose }
}
const alternate = { receipt: { model: 'alternate', version: '2' } }
test('only an armed owner turn yields a decision; final approved receiver, not requested alias, wins', () => {
  const f = fixture()
  f.run()
  assert.equal(f.calls.catalog, 0)
  assert.match(f.ask('preview units'), /layout → grid/)
  assert.match(f.ask(), /完了待ち/)
  f.run(alternate)
  const result = f.ask()
  assert.match(result, /代替先で再評価（未適用）/)
  assert.match(result, /example\/original@1 → example\/alternate@2・ターン 2/)
  assert.match(result, /layout → steps/)
  assert.match(result, /check → units/)
  assert.doesNotMatch(result, /PRIVATE_|raw|preview/)
  f.run()
  assert.equal(f.ask(), result)
  assert.equal(f.calls.protectedReads, 0)
  assert.equal(f.calls.downstream, 3)
  f.dispose()
})
test('no guessed receiver on unsupported, stale, mismatched, aborted or cross-signal evidence', () => {
  const f = fixture()
  for (const variant of [
    { receipt: { provider: 'PRIVATE_ROUTE' } }, { receipt: { model: 'PRIVATE_MODEL' } },
    { receipt: { model: 'refused' } }, { receipt: { attempts: 2 } }, { receipt: { kind: 'unverified' } },
    { receipt: { version: '0' } }, { receipt: { generation: Symbol() } }, { signal: new AbortController().signal },
    { request: { model: 'other' } }, { request: { purpose: 'summary' } }, { request: { reasoningEffort: 'high' } },
    { source: { principal: { kind: 'guest' } } }, { source: { rpcId: undefined } },
    { model: 'alternate' }, { omit: true }, { duplicate: true }, { unmarked: true }, { status: 'aborted' },
    { interrupted: true }, { retry: true }, { tool: true }, { status: 'error' }, { status: 'max-tokens' },
  ]) {
    f.ask('preview units')
    f.run(variant)
    const text = f.ask()
    assert.match(text, /^照合不可/)
    assert.doesNotMatch(text, /PRIVATE_|→/)
  }
  assert.equal(f.calls.protectedReads, 0)
  f.dispose()
})
test('role and configuration changes clear pending review; cancellation never changes dispatch', () => {
  for (const revoke of [
    f => f.ask('cancel'), f => f.emit('a', 'model/selection'), f => f.emit('a', 'permission/preset'),
    f => f.emit('a', 'approval/policy'), f => f.emit('a', 'sandbox/mode'), f => f.emit('a', 'agent-preset/selected'),
    f => f.handlers['llm/models-updated'](), f => f.handlers['llm/adapters-updated'](),
    f => f.handlers['session/disposed']({ id: 'a' }), f => f.handlers['loader/volatile-update'](),
  ]) {
    const f = fixture()
    f.ask('preview grid units')
    f.run({ beforeEnd: () => revoke(f) })
    assert.match(f.ask(), /有効な照合はありません/)
    assert.equal(f.calls.downstream, 1)
    f.dispose()
  }
})
test('a revoked generation or old report is never reused; an approved new preview restores operation', () => {
  const f = fixture()
  f.ask('preview units')
  f.run({ beforeEnd: () => { f.manifest.generation = Symbol() } })
  assert.match(f.ask(), /照合不可/)
  f.ask('preview units')
  f.run()
  assert.match(f.ask(), /照合結果：一致/)
  f.manifest.expires = Date.now() - 1
  assert.match(f.ask(), /照合不可/)
  f.dispose()
})
test('separate sessions, invalid inputs and queued work cannot arm a different turn', () => {
  const f = fixture()
  for (const arg of ['preview', 'preview grid steps', 'preview PRIVATE_INPUT', 'promptfit preview grid'])
    assert.doesNotMatch(f.ask(arg), /仮選定|PRIVATE_/)
  assert.equal(f.calls.catalog, 0)
  f.ask('preview units')
  f.run({ id: 'b' })
  assert.match(f.ask(), /完了待ち/)
  assert.match(f.ask('result', 'b'), /有効な照合はありません/)
  f.agent.inbox.nextTurn.push({})
  assert.match(f.ask('preview units'), /待機状態/)
  f.agent.inbox.nextTurn.pop()
  f.agent.status = 'running'
  assert.match(f.ask('preview units'), /待機状態/)
  f.dispose()
})

test('every public exercise ID resolves, but no winning or rejected instruction body reaches the trace', () => {
  assert.equal(exercises.version, exerciseVersion)
  const rows = fit({}, strict, pinsFor(['units']))
  for (const { slot, ranked } of rows) {
    assert.deepEqual(ranked.map(r => r.id).sort(), Object.keys(exercises[slot]).sort())
    for (const { id } of ranked) {
      const text = exercises[slot][id]
      assert(text && !reason(rows).includes(text))
    }
  }
})
test('failed, mismatched or silently edited registration does not recycle a prior result', () => {
  for (const change of [
    f => { f.manifest.models[0].traits = ordered }, f => { f.manifest.models[0].approved = false },
    f => { f.manifest.models[0].version = '3' }, f => { f.manifest.models.push(f.manifest.models[0]) },
    f => { f.agent.model.current = () => ({ provider, model: 'alternate' }) },
  ]) {
    const f = fixture()
    f.ask('preview units')
    f.run()
    change(f)
    assert.match(f.ask(), /^照合不可/)
    f.dispose()
  }
})

test('stale alternate version cannot be certified by a later catalog with the same generation', () => {
  const f = fixture()
  assert.match(f.ask('preview units'), /^仮選定/)
  f.manifest.models[1].version = '3'
  f.run({ receipt: { model: 'alternate', version: '3' } })
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('changed alternate traits before the response cannot replace the reviewed alternative', () => {
  const f = fixture()
  f.ask('preview units')
  f.manifest.models[1].traits = strict
  f.run(alternate)
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('an added or newly approved recipient is outside the original preview', () => {
  for (const append of [true, false]) {
    const f = fixture()
    f.ask('preview units')
    if (append) f.manifest.models.push({ id: 'extra', approved: true, version: '3', traits: ordered })
    else f.manifest.models[2].approved = true
    f.run({ receipt: { model: append ? 'extra' : 'refused', version: append ? '3' : '1' } })
    assert.match(f.ask(), /^照合不可/)
    f.dispose()
  }
})

test('an attestation cannot survive a subsequent silent trait edit', () => {
  const f = fixture()
  f.ask('preview units')
  f.run({ ...alternate, beforeEnd() { f.manifest.models[1].traits = strict } })
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('extending the original approval deadline never renews a preview', () => {
  const f = fixture()
  f.ask('preview units')
  f.manifest.expires += 60_000
  f.run(alternate)
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('a completed result is bound to the complete original set, not just the winning receiver', () => {
  const f = fixture()
  f.ask('preview units')
  f.run()
  assert.match(f.ask(), /^照合結果：一致/)
  f.manifest.models[1].approved = false
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('a reviewed set tolerates order and equivalent notation, but not a masked provider change', () => {
  const f = fixture()
  f.manifest.traits = { prefer: { 'format.strict': 5 } }
  f.ask('preview units')
  f.manifest.models.reverse()
  f.manifest.models[1].traits = { avoid: { 'format.strict': 80 }, prefer: { 'instruction.explicit': 100 } }
  f.run(alternate)
  assert.match(f.ask(), /代替先で再評価/)
  // Both models override this tag. The visible scores alone would not change.
  f.manifest.traits.prefer['format.strict']++
  assert.match(f.ask(), /^照合不可/)
  f.dispose()
})

test('only a fresh preview can bind the changed version and new explicit choice', () => {
  const f = fixture()
  f.ask('preview units')
  f.manifest.models[1].version = '3'
  assert.match(f.ask(), /^照合不可/)
  f.ask('preview units')
  f.ask('preview grid bounds')
  f.run({ receipt: { model: 'alternate', version: '3' } })
  const report = f.ask()
  assert.match(report, /alternate@3/)
  assert.match(report, /grid 本人指定/)
  assert.match(report, /bounds 本人指定/)
  assert.doesNotMatch(report, /units 本人指定/)
  for (const options of [{ attachments: [{}] }, { signal: AbortSignal.abort() }]) {
    f.ask('preview units')
    f.ask('preview bounds', 'a', options)
    assert.match(f.ask(), /^有効な照合はありません/)
  }
  f.dispose()
})

test('malformed unused approvals invalidate review; unrelated and unapproved private fields stay unread', () => {
  const f = fixture()
  let reads = 0
  const fail = () => { reads++; throw Error('PRIVATE_FIELD') }
  Object.defineProperty(f.manifest, 'toJSON', { get: fail })
  Object.defineProperty(f.manifest.models[2], 'traits', { get: fail })
  Object.defineProperty(f.manifest.models[2], 'version', { get: fail })
  assert.match(f.ask('preview units'), /^仮選定/)
  f.run()
  assert.match(f.ask(), /^照合結果：一致/)
  const other = f.manifest.models[1]
  other.traits = { prefer: { 'format.steps': 0 } }
  assert.match(f.ask('preview units'), /^照合不可/)
  other.traits = { prefer: Object.defineProperty({}, 'format.steps', { enumerable: true, get: fail }) }
  assert.match(f.ask('preview units'), /^照合不可/)
  other.traits = ordered
  Object.defineProperty(other, 'version', { get: fail })
  assert.match(f.ask('preview units'), /^照合不可/)
  assert.equal(reads + f.calls.protectedReads, 0)
  f.dispose()
})

test('registration errors, changed evidence and stale signals never interrupt the ordinary request', () => {
  const f = fixture()
  const alt = f.manifest.models[1]
  const expires = f.manifest.expires
  f.ask('preview units')
  Object.defineProperty(alt, 'version', { configurable: true, get() { throw Error('PRIVATE_FIELD') } })
  f.run({ beforeReceipt() { Object.defineProperty(alt, 'version', { value: '2' }) } })
  assert.match(f.ask(), /^照合不可/)
  f.ask('preview units')
  f.run({
    beforeReceipt() { f.manifest.expires += 1 },
    beforeEnd() { f.manifest.expires = expires },
  })
  assert.match(f.ask(), /^照合不可/)
  f.ask('preview units')
  f.run({ beforeReceipt(proof) { Object.defineProperty(proof, 'model', { get() { return 'original' } }) } })
  assert.match(f.ask(), /^照合不可/)
  const streamSignal = new AbortController().signal
  f.ask('preview units')
  f.run({ streamSignal })
  assert.match(f.ask(), /^照合結果：一致/)
  f.ask('preview bounds')
  f.run({ streamSignal })
  assert.match(f.ask(), /^照合不可/)
  assert.equal(f.calls.downstream, 5)
  assert.equal(f.calls.protectedReads, 0)
  f.dispose()
})

test('neither a later approval nor a long registration bypasses the original time limit', t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const duration of [10_000, 900_000]) {
    const f = fixture()
    f.manifest.expires = now + duration
    assert.match(f.ask('preview units'), /^仮選定/)
    now += Math.min(duration, 300_000)
    if (duration < 300_000) f.manifest.expires = now + duration
    f.run(alternate)
    assert.match(f.ask(), /^照合不可/)
    assert.equal(f.calls.downstream, 1)
    f.dispose()
  }
})
