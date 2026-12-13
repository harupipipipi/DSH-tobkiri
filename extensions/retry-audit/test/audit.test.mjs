import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject } from '../index.js'
import { summarize } from '../audit.js'

const route = { provider: 'opaque-provider', model: 'opaque-model' }
const pos = { turn: 2, step: 1 }
const chunk = (type, rest = {}) => ({ type: 'chunk', time: 104, chunk: { type, ...rest } })
const failure = { code: 'RATE_LIMIT', status: 429 }
const finish = (reason = { kind: 'error', failure }) => chunk('finish', { reason })
const retry = { provider: route.provider, retryId: 'opaque-chain', retry: 1, mode: 'normal', maxRetries: 3,
  failure: { ...failure } }
const trap = () => { throw new Error('payload accessed') }
const deny = (object, ...keys) => {
  for (const key of keys) Object.defineProperty(object, key, { get: trap })
  return object
}
function history(...entries) {
  const all = [
    ['step/start', pos],
    ['request/header', { header: { config: route } }],
    ['request/context', route],
    ...entries,
    ['step/end', pos],
    ['turn/end', { turn: 2, reason: { kind: 'error' } }],
  ]
  let earliest = 100
  return all.map(([type, data], i) => {
    const time = 100 + i * 5
    if (type === 'llm/retry-started') earliest = time
    if (earliest > 100 && data.stream) {
      data = { ...data, stream: data.stream.map(r => ({ ...r, time: earliest + 1, time0: earliest + 1 })) }
    }
    return { type, data, seq: i + 10, time }
  })
}
const attempt = (...stream) => ['assistant/attempt', { ...pos, stream }]
const message = (...stream) => ['assistant/message', { ...pos, message: { source: route }, stream }]
const reserve = (d = {}) => ['llm/retry', { ...pos, ...retry, ...d }]
const start = (d = {}) => ['llm/retry-started', { ...pos, retryId: retry.retryId, retry: 1, ...d }]
const report = (...entries) => summarize(history(...entries), route)
const ok = () => message(chunk('usage', { usage: { inputTokens: 8, cacheReadTokens: 3, cacheWriteTokens: 1,
  outputTokens: 5, totalTokens: 17 } }), finish({ kind: 'stop' }))

test('pre-output 429 is not proof of non-acceptance, even after ordinary recovery', () => {
  const events = history(attempt(finish()), reserve(), start(), ok())
  events.at(-1).data.reason.kind = 'completed'
  const text = summarize(events, route)
  assert.match(text, /^代替不可：429だけでは処理の受理状況が不明/)
  assert.match(text, /予約 1、開始 1、再試行上限 3。試行結果 2 件/)
  assert.match(text, /A1（seq 13）429 \/ RATE_LIMIT｜出力開始記録なし｜利用量不明/)
  assert.match(text, /A2（seq 16）完了.*12 入力 \/ 5 出力/)
  assert.doesNotMatch(text, /opaque/)
})
test('scheduled, started, and committed results are distinct observations', () => {
  assert.match(report(attempt(finish()), reserve()), /予約 1、開始 0、.*試行結果 1 件/)
  assert.match(report(attempt(finish()), reserve(), start()), /予約 1、開始 1、.*試行結果 1 件/)
  assert.match(report(attempt(finish()), reserve({ mode: 'always', maxRetries: undefined })), /再試行上限 無制限/)
})
test('a retry notification is not a second result or evidence that a fallback ran', () => {
  const waiting = report(attempt(finish()), reserve())
  assert.match(waiting, /再試行 1：開始の記録なし/)
  const pending = report(attempt(finish()), reserve(), start())
  assert.match(pending, /再試行 1：開始の記録あり、試行結果は不明/)
  for (const text of [waiting, pending]) {
    assert.match(text, /試行結果 1 件/)
    assert.doesNotMatch(text, /A2|切替済み|設定済み/)
  }
  const second = report(attempt(finish()), reserve(), start(), attempt(finish()),
    reserve({ retry: 2 }), start({ retry: 2 }))
  assert.match(second, /予約 2、開始 2、再試行上限 3。試行結果 2 件/)
  assert.match(second, /再試行 2：開始の記録あり、試行結果は不明/)
  assert.doesNotMatch(second, /A3/)
  assert.doesNotMatch(report(attempt(finish()), reserve(), start(), ok()), /試行結果は不明|開始の記録なし/)
})
test('missing provider finish on a committed response does not erase the earlier 429 or claim a stop', () => {
  const events = history(attempt(finish()), reserve(), start(), message({ type: 'text-chunks', time0: 101 }))
  events.at(-1).data.reason.kind = 'completed'
  const text = summarize(events, route)
  assert.match(text, /ターン 2（完了）/)
  assert.match(text, /試行結果 2 件/)
  assert.match(text, /A1（seq 13）429 \/ RATE_LIMIT/)
  assert.match(text, /A2（seq 16）応答記録あり・終端不明｜本文差分/)
  assert.doesNotMatch(text, /A2（seq 16）完了|試行結果は不明/)
  assert.equal(report(attempt(finish()), reserve(), start(), message(finish())), undefined)
})
test('successive usage snapshots are not added and an invalid latest total is not replaced by an earlier one', () => {
  const usage = (inputTokens, totalTokens) => chunk('usage', {
    usage: { inputTokens, outputTokens: 0, totalTokens },
  })
  const result = latest => report(attempt(usage(1, 1), latest, finish()), reserve(), start(), ok())
  assert.match(result(usage(2, 2)), /A1（seq 13）429 \/ RATE_LIMIT.*報告 2 入力 \/ 0 出力/)
  assert.match(result(usage(0, 0)), /報告 0 入力 \/ 0 出力/)
  assert.match(result(usage(2, 1)), /A1（seq 13）429 \/ RATE_LIMIT.*利用量不明/)
})
test('neither a status alone nor a failure code nor error text qualifies', () => {
  for (const reason of [{ status: 429, code: 'OTHER' }, { code: 'RATE_LIMIT' },
    { code: 'SERVER', status: 503, message: '429 RATE_LIMIT opaque' }]) {
    const result = report(attempt(finish({ kind: 'error', failure: reason })))
    assert.match(result, /^代替不可：対象のレート制限を確認できません/)
    assert.doesNotMatch(result, /opaque|429/)
  }
})
test('independent first markers, with no text, arguments, result or error access', () => {
  const text = report(
    ['user/message', deny({}, 'content', 'attachments')],
    attempt(deny({ type: 'text-chunks', time0: 101 }, 'texts'),
      deny({ type: 'reasoning-chunks', time0: 102 }, 'texts'),
      finish({ kind: 'error', failure: deny({ ...failure }, 'message', 'requestId') })),
    reserve({ failure: deny({ ...failure }, 'message', 'requestId') }), start(), ok())
  assert.match(text, /^代替不可：429より前に出力関連/)
  assert.match(text, /本文差分 \+1ms、推論差分 \+2ms/)
  const answer = message(deny({ type: 'tool-call-chunks', time0: 101 }, 'name', 'args', 'id'),
    chunk('block-end', { block: deny({ type: 'tool-call' }, 'arguments', 'name') }),
    finish({ kind: 'tool-calls' }))
  deny(answer[1].message, 'content')
  const tool = report(answer, ['tool/call', deny({ ...pos }, 'name', 'arguments', 'callId')],
    ['tool/result', deny({ ...pos }, 'message', 'meta')])
  assert.match(tool, /ツール要求生成 \+1ms/)
  assert.match(tool, /ツール呼び出し記録：\+20ms/)
})
test('tool request generation is not evidence of a tool call', () => {
  const text = report(attempt(chunk('block-start', { blockType: 'tool-call' }), finish()))
  assert.match(text, /^代替不可：ツール要求の記録/)
  assert.match(text, /ツール呼び出し記録：なし/)
})
test('timestamp, ordinal, provider, model, policy and step inconsistencies fail closed', () => {
  const invalid = [
    [start()], [reserve(), reserve()], [reserve(), start({ retry: 2 })],
    [reserve(), start({ retryId: 'different' })], [reserve({ step: 2 })],
    [reserve({ provider: 'other' })], [reserve({ failure: { status: 500, code: 'SERVER' } })],
    [reserve({ maxRetries: 0 })], [reserve({ retry: 2 })],
    [['request/context', { ...route, model: 'other' }]], [ok()],
    [reserve(), start(), ['assistant/message', { ...pos, message: { source: { ...route, model: 'other' } },
      stream: [finish({ kind: 'stop' })] }]],
  ]
  for (const extra of invalid) assert.equal(report(attempt(finish()), ...extra), undefined)
  assert.equal(report(attempt({ type: 'text-chunks', time0: 150 }, finish())), undefined)
  assert.equal(report(attempt(finish(), finish())), undefined)
  assert.equal(report(attempt(...Array(4097).fill(chunk('block-start')))), undefined)
  const oldStream = history(attempt(finish()), reserve(), start(), ok())
  oldStream[6].data.stream[0].time = 102
  assert.equal(summarize(oldStream, route), undefined)
  const events = history(attempt(finish()))
  events[1].seq++
  assert.equal(summarize(events, route), undefined)
})
test('a second same-route 429 after prior partial output preserves that warning', () => {
  const result = report(attempt({ type: 'text-chunks', time0: 102 }, finish()), reserve(), start(), attempt(finish()),
    reserve({ retry: 2 }), start({ retry: 2 }), attempt(finish()))
  assert.match(result, /429より前に出力関連/)
  assert.match(result, /予約 2、開始 2、再試行上限 3。試行結果 3 件/)
})
test('invalid or incomparable usage is unknown, never reported as zero', () => {
  for (const usage of [{ inputTokens: 1, outputTokens: 0, totalTokens: 0 },
    { inputTokens: -1, outputTokens: 5 }, { inputTokens: 0, outputTokens: '5' }])
    assert.match(report(attempt(chunk('usage', { usage }), finish())), /利用量不明/)
})

function fixture(...entries) {
  let definition
  const events = history(...entries)
  const boundary = { openTurnStartSeq: null, lastStepStartSeq: 10, lastTurn: 2,
    lastStepBoundary: { kind: 'end', seq: events.at(-2).seq } }
  const reads = []
  const session = { seq: events.at(-1).seq + 1, inheritedEventCount: 0, requestHeader: () => ({ config: route }),
    requestContext: () => route, async readEvents(start, end) { reads.push([start, end]); return events } }
  const agent = { session, id: Symbol(), status: 'idle' }
  const agents = { get: id => id === agent.id ? agent : undefined, turnBoundaryOf: () => boundary }
  apply({ commands: { register: def => { definition = def } }, agents })
  assert.deepEqual(inject, ['commands', 'agents'])
  assert.equal(definition.recordInput, false)
  const controller = new AbortController()
  const run = async options => (await definition.handler({ agent, rawInput: '', attachments: [],
    signal: controller.signal, ...options })).text
  return { agent, agents, session, boundary, reads, run, controller }
}
test('concurrent commands stay within their own bounded session and never require a model', async () => {
  const a = fixture(attempt(finish()))
  const b = fixture(ok())
  const [aText, bText] = await Promise.all([a.run(), b.run()])
  assert.match(aText, /受理状況が不明/)
  assert.match(bText, /12 入力 \/ 5 出力/)
  assert.doesNotMatch(bText, /429/)
  assert.deepEqual(a.reads, [[10, 16]])
  assert.deepEqual(b.reads, [[10, 16]])
})
test('active, untrusted, invalid or inherited history does not trigger an event read', async () => {
  for (const change of [f => { f.agent.status = 'running' }, f => { f.agents.get = () => undefined },
    f => { f.session.inheritedEventCount = 11 }, f => { f.boundary.openTurnStartSeq = 9 },
    f => { f.boundary.lastStepBoundary.kind = 'start' }, f => { f.controller.abort() },
    f => { f.session.seq = 900; f.boundary.lastStepBoundary.seq = 266 },
    f => { f.session.requestContext = () => ({ ...route, provider: 'other' }) }]) {
    const f = fixture(attempt(finish()))
    change(f)
    assert.match(await f.run(), /^照合不可/)
    assert.deepEqual(f.reads, [])
  }
  const f = fixture(ok())
  assert.match(await f.run({ rawInput: 'PRIVATE' }), /^引数・添付なし/)
  assert.match(await f.run({ attachments: [deny({}, 'bytes')] }), /^引数・添付なし/)
  assert.deepEqual(f.reads, [])
})
test('race, incomplete turn, or read failure cannot disclose a stale or raw response', async () => {
  for (const change of [f => { f.session.seq++ }, f => { f.controller.abort() },
    f => { f.agent.session = {} }, f => { f.boundary.lastTurn++ }]) {
    const f = fixture(ok())
    const pending = f.run()
    change(f)
    assert.match(await pending, /^照合不可/)
  }
  const f = fixture(ok())
  f.session.readEvents = () => history(ok()).slice(0, -1)
  assert.match(await f.run(), /^照合不可/)
  f.session.readEvents = () => { throw Error('PRIVATE') }
  assert.doesNotMatch(await f.run(), /PRIVATE/)
})
