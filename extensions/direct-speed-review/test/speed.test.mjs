import test from 'node:test'
import assert from 'node:assert/strict'
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { installSpeedReview } from '../index.js'
import { comparable, review, windowMs } from '../score.js'

let clock
test.beforeEach(t => {
  clock = Date.UTC(2026, 0, 1)
  t.mock.method(Date, 'now', () => clock)
})

const provider = 'local-synthetic'
const route = model => ({
  model, provider, allowed: true, direct: true, available: true, tools: true, text: true,
  noReasoning: true, context: 8192, maxOutput: 512, inputNanoUSD: 100, outputNanoUSD: 1000,
})
const setup = () => ({
  revision: Symbol(), validUntil: Date.now() + 600_000, input: 4096, reference: 128, output: 256,
  tools: true, budgetMicroUSD: 1000, routes: [route('regular'), route('alternative')],
})
const regular = route('regular')
const notRanked = /^現在の選択を維持/
const faster = /^速さの参考候補：local-synthetic\/alternative/
const usage = { inputTokens: 2700, outputTokens: 120, totalTokens: 2820 }
function run(changes = {}) {
  const now = Date.now()
  const plan = setup()
  const rows = (model, decode) => Array.from({ length: 3 }, (_, i) =>
    ({ revision: plan.revision, key: provider + '/' + model, at: now - 100 - i, first: 200, decode, tokens: 128 }))
  const input = { plan, samples: [...rows('regular', 1000), ...rows('alternative', 500)],
    now, providers: new Set([provider]), current: regular, ceiling: 2000 }
  changes.alter?.(input, rows)
  return review(input)
}
test('median includes first token latency and decode cost, not a fixed model, fastest sample or name', () => {
  const strong = run({ alter: ({ samples }) => { samples[3].decode = 20000 } })
  assert.match(strong, faster)
  assert.match(strong, /推定 700 ms、初回 200 ms、256.0 token\/s、666 µUSD、3 件・最新/)
  assert.match(strong, /概算枠 1000 µUSD/)
  assert.match(run({ alter: ({ samples }) => samples.slice(3).forEach(s => { s.first = 910 }) }), /現モデルが最短/)
  assert.match(run({ alter: ({ samples }) => samples.slice(3).forEach(s => { s.decode = 950 }) }), /上位差が10%未満/)
  assert.match(run({ alter: input => { input.current = route('alternative') } }), /現モデルが最短/)
})
test('stale, future, unmeasured, too few, missing baseline, expired and different-generation evidence keep selection', () => {
  for (const alter of [
    a => { a.samples.pop() }, a => { a.samples.length = 0 }, a => { a.samples.shift() },
    a => { a.samples[3].at = a.now + 1 }, a => { a.plan.validUntil = a.now },
    a => { a.samples[5].revision = Symbol() }, a => { a.samples[4].decode = 0 },
    a => { a.current = { ...regular, reasoningEffort: 'high' } }, a => { a.current = route('other') },
    a => { a.samples[2].tokens = 1 }, a => { a.providers.clear() },
  ]) assert.match(run({ alter }), notRanked)
  const stale = run({ alter: a => a.samples.forEach(s => { s.at -= windowMs }) })
  assert.match(stale, /直近 0\/3 件・最新 .+（期限外）/)
})
test('registered, permitted, direct, capable, available and conservatively budgeted candidates only', () => {
  for (const attr of [
    { allowed: false }, { direct: false }, { available: false }, { inputNanoUSD: undefined },
    { tools: false }, { noReasoning: false }, { text: false }, { context: 4096 }, { maxOutput: 255 },
    { inputNanoUSD: -1 }, { outputNanoUSD: 999999 }, { outputNanoUSD: NaN },
    { model: 'invalid/model' }, { model: regular.model },
  ]) assert.match(run({ alter: a => Object.assign(a.plan.routes[1], attr) }), notRanked)
  assert.match(run({ alter: a => { a.ceiling = 665 } }), /予算超過/)
  assert.match(run({ alter: a => { a.ceiling = 666 } }), faster)
  assert.doesNotMatch(run({ alter: a => { a.plan.routes[1].allowed = false } }), /alternative/)
})
test('only same load bands and complete uncached usage', () => {
  assert(comparable(setup(), usage))
  for (const change of [
    { inputTokens: 2048, totalTokens: 2168 }, { inputTokens: 4097, totalTokens: 4217 },
    { outputTokens: 64, totalTokens: 2764 }, { outputTokens: 129, totalTokens: 2829 },
    { outputTokens: 0 }, { totalTokens: 0 }, { cacheReadTokens: 1 }, { cacheWriteTokens: 1 },
    { cacheReadTokens: null }, { reasoningTokens: 1 }, { outputTokens: 110.5 },
  ]) assert(!comparable(setup(), { ...usage, ...change }))
})

// Drive the same public hooks as DSH without invoking a remote or a model.
function scenario() {
  const plan = setup()
  const hooks = {}
  const calls = { plans: 0, listings: 0, selections: 0, downstream: 0 }
  let handler, turn = 0, cleanup
  const ctx = {
    effect: factory => { cleanup = factory() },
    on: (key, f) => { hooks[key] = f },
    commands: { register: spec => { assert.equal(spec.recordInput, false); handler = spec.handler } },
    llm: { listProviders: () => { calls.listings++; return [{ id: provider }] } },
  }
  const attest = installSpeedReview(ctx, () => { calls.plans++; return plan })
  const ask = (rawInput = 'compare 1000', id = 'a') => handler({
    agent: { session: { id }, model: { current: () => regular, select() { calls.selections++ } } },
    rawInput, signal: new AbortController().signal, attachments: [],
  }).text
  let inspected = 0
  const forbidden = () => { inspected++; throw Error('not metadata') }
  function sample(model, opt = {}) {
    const sessionId = opt.sessionId ?? 'a'
    clock += model === 'regular' ? 600 : 250
    const end = Date.now() - (opt.backdate ?? 0)
    const start = end - (model === 'regular' ? 600 : 250)
    const frame = { turn: ++turn, step: 1 }
    const send = (type, data, time = end) => hooks['session/event']({ id: sessionId }, { type, data, time })
    send('turn/start', frame, start)
    send('step/start', frame, start)
    send('user/message', { source: { kind: 'user' }, get content() { return forbidden() } }, start + (opt.inputDelay ?? 0))
    if (opt.additional) send('user/message', { source: opt.additional, get content() { return forbidden() } }, start)
    const signal = new AbortController().signal
    const o = { provider, model, sessionId, signal, tools: [{}], maxTokens: 256,
      get messages() { return forbidden() }, ...opt.request }
    const downstream = {}
    assert.equal(hooks['llm/stream'](opt.unmarked ? o : markAgentLoopRequest(o),
      () => { calls.downstream++; return downstream }), downstream)
    const receipt = { revision: plan.revision, provider, model, kind: 'live-direct-text', attempts: 1,
      cached: false, replayed: false, get credential() { return forbidden() }, ...opt.receipt }
    const prove = () => attest({ sessionId, signal: opt.signal ?? signal }, receipt)
    if (!opt.omit) prove()
    if (opt.duplicate) prove()
    if (opt.retry) send('assistant/attempt', frame)
    const stream = [
      { type: opt.reasoning ? 'reasoning-chunks' : 'text-chunks', index: 0,
        time0: start + 100, dt: [], texts: ['SYNTHETIC_PRIVATE_OUTPUT'] },
      { type: 'chunk', time: end, chunk: { type: 'usage', usage: opt.wireUsage ?? usage } },
      { type: 'chunk', time: end, chunk: { type: 'finish', reason: { kind: opt.finish ?? 'stop' } } },
    ]
    opt.adjust?.(stream, start, end)
    send('assistant/message', { ...frame, message: {
      source: { kind: 'model', provider, model: opt.source ?? model }, get content() { return forbidden() } },
      stream, usage: opt.noUsage ? undefined : usage, interrupted: opt.interrupted })
    send('step/end', frame, end + (opt.closeOffset ?? 0))
    if (opt.extra) send('step/start', { ...frame, step: 2 })
    send('turn/end', { turn, reason: { kind: opt.result ?? 'completed' } })
    assert.equal(inspected, 0)
  }
  const both = () => { for (let i = 0; i < 3; i++) { sample('regular'); sample('alternative') } }
  return { hooks, calls, ask, sample, plan, both, cleanup }
}
test('strict opt-in, no discovery, transcript reads, default changes, or ordinary dispatch interference', () => {
  const f = scenario()
  f.both()
  assert.match(f.ask(), notRanked)
  for (const arg of ['', 'on extra', 'compare 0', 'compare 1.2', 'compare 1e2', 'compare 1 -- probe']) {
    assert.match(f.ask(arg), /\/fast on/)
  }
  assert.deepEqual(f.calls, { plans: 0, listings: 0, selections: 0, downstream: 6 })
  f.ask('on')
  assert.match(f.ask(), /計測なし/)
  f.both()
  assert.equal(f.calls.listings, 1)
  const summary = f.ask()
  assert.match(summary, faster)
  assert.doesNotMatch(summary, /SYNTHETIC_PRIVATE_OUTPUT/)
  assert.equal(f.calls.downstream, 12)
  assert.equal(f.calls.selections, 0)
  f.cleanup()
})
test('failed, partial, unmarked, replayed, auxiliary, wrong model/signal or unverified turns cannot fill a missing sample', () => {
  const f = scenario()
  f.ask('on')
  for (let i = 0; i < 3; i++) f.sample('regular')
  for (let i = 0; i < 2; i++) f.sample('alternative')
  for (const opt of [
    { omit: true }, { signal: new AbortController().signal }, { duplicate: true }, { unmarked: true },
    { receipt: { kind: 'fixture' } }, { receipt: { revision: Symbol() } }, { receipt: { cached: true } },
    { receipt: { replayed: true } }, { receipt: { attempts: 2 } }, { receipt: { model: 'wrong' } },
    { request: { temperature: 0.1 } }, { request: { maxTokens: 128 } }, { request: { tools: [] } },
    { request: { purpose: 'summary' } }, { request: { reasoningEffort: 'high' } },
    { source: 'different' }, { extra: true }, { retry: true }, { interrupted: true }, { noUsage: true },
    { wireUsage: { ...usage, inputTokens: 2300 } }, { finish: 'max-tokens' }, { reasoning: true }, { result: 'aborted' }, { result: 'error' },
    { sessionId: 'other' },
  ]) {
    f.sample('alternative', opt)
    assert.match(f.ask(), /alternative：直近 2\/3 件/)
  }
  f.sample('alternative')
  assert.match(f.ask(), faster)
  f.cleanup()
})
test('scope and account changes, disposal, revocation and reset remove access to previous measurements', () => {
  for (const reset of [
    f => f.ask('off'), f => f.ask('on'), f => { f.plan.revision = Symbol() },
    f => f.hooks['session/disposed']({ id: 'a' }), f => f.hooks['llm/adapters-updated'](),
    f => f.hooks['loader/volatile-update'](), f => f.hooks['llm/models-updated'](),
    f => { f.plan.routes[1].allowed = false }, f => { f.plan.validUntil = Date.now() - 1 },
  ]) {
    const f = scenario()
    f.ask('on'); f.ask('on', 'b')
    f.both()
    assert.match(f.ask(), faster)
    assert.match(f.ask('compare 1000', 'b'), notRanked)
    reset(f)
    assert.match(f.ask(), notRanked)
    f.cleanup()
  }
})
test('recent evidence stays bounded to at most 128 successful turns in the session', () => {
  const f = scenario()
  f.ask('on')
  for (let i = 0; i < 31; i++) f.both()
  const result = f.ask()
  assert.match(result, faster)
  assert.equal(result.match(/64 件・最新/g).length, 2)
  f.cleanup()
})

test('missing owner facts and policy errors cannot trigger dispatch or disturb a user turn', () => {
  const f = scenario()
  f.ask('on')
  f.both()
  assert.match(f.ask(), faster)
  Object.defineProperty(f.plan, 'validUntil', { get() { throw Error('private owner diagnostic') } })
  f.sample('regular')
  assert.equal(f.calls.downstream, 7)
  assert.match(f.ask(), /計測が無効/)
  assert.doesNotMatch(f.ask('on'), /private owner diagnostic/)
  assert.equal(f.calls.selections, 0)
  f.cleanup()
})

function missingOne() {
  const f = scenario()
  f.ask('on')
  for (let i = 0; i < 3; i++) f.sample('regular')
  for (let i = 0; i < 2; i++) f.sample('alternative')
  return f
}

test('only a direct user turn counts, not a mixed injection; normal loop context is not a second user', () => {
  const f = missingOne()
  for (const additional of [{ kind: 'goal', round: 1 }, { kind: 'unknown' }, { kind: 'user' }]) {
    f.sample('alternative', { additional })
    assert.match(f.ask(), /alternative：直近 2\/3 件/)
  }
  f.sample('alternative', { additional: { kind: 'runtime-context', form: 'snapshot' } })
  assert.match(f.ask(), faster)
  assert.equal(f.calls.selections, 0)
  f.cleanup()
})

test('a non-empty whitespace token is not a successful visible text answer', () => {
  const f = missingOne()
  f.sample('alternative', { adjust: rows => { rows[0].texts = [' \t\n'] } })
  assert.match(f.ask(), /alternative：直近 2\/3 件/)
  f.sample('alternative', { adjust: rows => { rows[0].texts = ['', 'OK']; rows[0].dt = [1] } })
  assert.match(f.ask(), faster)
  f.cleanup()
})

test('clock reversals inside packed deltas, boundary events and future stream members are excluded', () => {
  const f = missingOne()
  for (const opt of [
    { adjust: rows => { rows[0].texts.push('OK'); rows[0].dt = [-1] } },
    { adjust: rows => { rows[1].time = rows[0].time0 - 1 } },
    { adjust: rows => { rows[2].time++ } },
    { closeOffset: -1 }, { closeOffset: 1 }, { inputDelay: 101 },
  ]) {
    f.sample('alternative', opt)
    assert.match(f.ask(), /alternative：直近 2\/3 件/)
  }
  f.sample('alternative')
  assert.match(f.ask(), faster)
  f.cleanup()
})

test('only measurements started after opt-in count', () => {
  const f = missingOne()
  f.sample('alternative', { backdate: 10_000 })
  assert.match(f.ask(), /alternative：直近 2\/3 件/)
  f.sample('alternative')
  assert.match(f.ask(), faster)
  f.cleanup()
})

test('measurements cannot outlive opt-in even if timer callbacks are delayed', () => {
  const g = scenario()
  g.plan.validUntil = clock + 7_200_000
  g.ask('on')
  clock += 3_600_000
  g.both()
  assert.match(g.ask(), /計測が無効/)
  assert.equal(g.calls.listings, 0)
  assert.equal(g.calls.selections, 0)
  g.cleanup()
})

test('the whole measurement must fit in the recent window, not just the end timestamp', () => {
  const boundary = (a, offset) => {
    const s = a.samples[3]
    s.at = a.now - windowMs + s.first + s.decode + offset
  }
  assert.match(run({ alter: a => boundary(a, -1) }), /alternative：直近 2\/3 件/)
  assert.match(run({ alter: a => boundary(a, 0) }), faster)
})

test('missing cost evidence cannot be priced as free, revoked identities do not appear, a lone outlier cannot win', () => {
  for (const value of [undefined, null, NaN, 0.01]) {
    const text = run({ alter: a => { a.plan.routes[0].outputNanoUSD = value } })
    assert.match(text, notRanked)
    assert.match(text, /regular：単価不明/)
    assert.match(text, /速度や請求額を保証しません/)
  }
  const denied = run({ alter: a => { a.plan.routes[0].allowed = false } })
  assert.match(denied, notRanked)
  assert.doesNotMatch(denied, /regular/)
  assert.match(run({ alter: a => {
    a.samples[3].decode = 1
    a.samples[4].decode = a.samples[5].decode = 2000
  } }), /現モデルが最短/)
})
