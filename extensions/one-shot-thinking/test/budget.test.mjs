import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Llm from '@deepseek-ai/dsh-llm'
import { contractOf, readTokens } from '../budget.js'
import { declaration, provider, model, install, fixture, transport } from './receiver.mjs'

const budget = n => readTokens(n, contractOf(declaration))
test('decimal SI uses integer arithmetic, bounded by the declared minimum, maximum and step', () => {
  for (const [input, tokens] of [['500', 500], ['1.5k', 1500], ['32k', 32000], ['1.500k', 1500], ['0.5k', 500]]) {
    assert.deepEqual(budget(input), { tokens })
  }
  for (const value of ['1.5', '1.0001k', ' 1k', '2K', '1ki', '1m', '1e4', '1,500', '-5', '+500',
    '05k', '1k ', '1 500', '1.2.3k', '１２', 'Infinity', '99999999999999999999', '', 1500, null]) {
    assert(budget(value).error)
  }
  assert.match(budget('2.001k').error, /刻み/)
  assert.match(budget('499').error, /範囲/)
  assert.match(budget('32.001k').error, /範囲/)
  for (const invalid of [{ step: 0 }, { min: 0 }, { max: 0 }, { max: 32001 },
    { provider: '*' }, { model: '*' }, { field: 'custom.path' }]) {
    assert.throws(() => contractOf({ ...declaration, ...invalid }))
  }
})

async function setup(t, onSend = () => {}, before = () => {}) {
  const runtime = new Context()
  t.after(() => runtime.fiber.dispose())
  await runtime.plugin(Llm)
  const data = fixture()
  before(data)
  let command
  const ctx = {
    effect: runtime.effect.bind(runtime), llm: runtime.llm,
    commands: { register(c) { command = c; return () => {} } },
  }
  const wires = []
  const fake = transport(request => { wires.push(request); return onSend(request) })
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (init.redirect) assert.equal(init.redirect, 'error')
    return fake(input, init)
  })
  const dispose = install(ctx, data)
  const choice = { provider, model }
  const agent = { model: { current: () => ({ ...choice }) } }
  const invoke = (rawInput, state = {}) => command.handler({
    agent, commandId: 'cmd-sample-1', rawInput, signal: new AbortController().signal, attachments: [], ...state,
  })
  async function ordinary(id = model) {
    const request = { provider, model: id, messages: [{ role: 'user', content: [{ type: 'text', text: 'Normal' }] }] }
    const chunks = await Array.fromAsync(ctx.llm.stream(request))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  }
  return { ...data, invoke, ctx, wires, choice, agent, command, dispose, ordinary }
}

const send = 'send cmd-sample-1'
test('preview then single explicit send via official DSH LlmRuntime + PiAiAdapter + pi-ai, then defaults', async t => {
  const f = await setup(t)
  assert.equal(f.command.recordInput, false)
  assert.match((await f.invoke('')).text, /500〜32000/)
  const preview = await f.invoke('1.5k -- Personal message')
  for (const label of ['1500', 'fixture.invalid', 'example-model', 'Personal message', '500〜32000', send]) {
    assert(preview.text.includes(label))
  }
  assert.equal(f.wires.length, 0)
  const result = await f.invoke(send)
  assert.equal(result.kind, 'success')
  assert.match(result.text, /1500.*指定値を送信/)
  assert.match(result.text, /Offline reply/)
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 1)
  assert.deepEqual(f.wires[0].messages, [{ role: 'user', content: [{ type: 'text', text: 'Personal message' }] }])
  assert.equal(f.wires[0].tools, undefined)
  assert.equal(f.wires[0].reasoning_effort, 'medium')
  await f.ordinary()
  await f.ordinary('named-only')
  assert.deepEqual(f.wires.map(r => r.thinking_token_budget), [1500, 4000, undefined])
  assert.deepEqual(f.profile.thinkingBudgets, { medium: 4000, high: 5000 })
})

test('unsupported selection, bad grammar, attachment and cancellation never reach a receiver', async t => {
  const f = await setup(t)
  for (const change of [{ provider: 'other' }, { model: 'named-only' }, { reasoningEffort: 'off' }, { reasoningEffort: 'max' }]) {
    const reply = await f.invoke('32k -- Hi', { agent: { model: { current: () => ({ provider, model, ...change }) } } })
    assert.equal(reply.kind, 'error')
    assert.doesNotMatch(reply.text, /数値|トークン|32k/)
  }
  for (const value of ['bad', '0 -- Hi', '1.25k -- Hi', '32.1k -- Hi', '32k -- ', '32k -- Hi\nthere', '32k -- \u202EHi']) {
    assert.equal((await f.invoke(value)).kind, 'error')
  }
  assert.equal((await f.invoke('32k -- Hi', { attachments: [{}] })).kind, 'error')
  await f.invoke('32k -- Hi')
  await f.invoke('cancel')
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('expiry, stale preview ID, foreign agent, model, effort or registration change fail closed', async t => {
  const f = await setup(t)
  const clock = t.mock.method(Date, 'now', () => 1000)
  await f.invoke('32k -- Hi')
  clock.mock.mockImplementation(() => 121001)
  assert.equal((await f.invoke(send)).kind, 'error')
  clock.mock.restore()
  await f.invoke('1k -- New')
  assert.equal((await f.invoke(send, { agent: { ...f.agent } })).kind, 'error')
  await f.invoke('2k -- Newer', { commandId: 'cmd-sample-2' })
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal((await f.invoke('cancel')).kind, 'success')
  for (const [key, value] of [['model', 'named-only'], ['reasoningEffort', 'high']]) {
    await f.invoke('1k -- New')
    f.choice[key] = value
    assert.equal((await f.invoke(send)).kind, 'error')
    Object.assign(f.choice, { model, reasoningEffort: undefined })
  }
  await f.invoke('1k -- New')
  f.routes.set(provider, { ...f.profile })
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal((await f.invoke('1k -- New')).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('insufficient output or incompatible catalog; actual SDK context clamping never silently changes budget', async t => {
  const f = await setup(t)
  f.profile.configuredMaxTokens.set(model, 32000)
  assert.equal((await f.invoke('32k -- Hi')).kind, 'error')
  f.profile.configuredMaxTokens.clear()
  f.selected.compat.thinkingTokenBudgetField = 'thinking_budget'
  assert.equal((await f.invoke('32k -- Hi')).kind, 'error')
  f.selected.compat.thinkingTokenBudgetField = 'thinking_token_budget'
  f.selected.contextWindow = 35000
  assert.equal((await f.invoke('32k -- Hi')).kind, 'success')
  const blocked = await f.invoke(send)
  assert.equal(blocked.kind, 'error')
  assert.match(blocked.text, /出力枠/)
  assert.equal(f.wires.length, 0)
})

test('concurrent explicit sends do not capture ordinary calls; duplicate confirmation consumed synchronously', async t => {
  const f = await setup(t)
  const another = { model: { current: () => ({ provider, model, reasoningEffort: 'high' }) } }
  const second = { agent: another, commandId: 'cmd-sample-2' }
  await f.invoke('32k -- First')
  await f.invoke('1.5k -- Second', second)
  const [a, b, duplicate] = await Promise.all([
    f.invoke(send), f.invoke('send cmd-sample-2', second), f.invoke(send), f.ordinary(),
  ])
  assert.deepEqual([a.kind, b.kind, duplicate.kind], ['success', 'success', 'error'])
  assert.equal(f.wires.length, 3)
  assert.deepEqual(Object.fromEntries(f.wires.map(r => [r.messages[0].content[0].text,
    [r.thinking_token_budget, r.reasoning_effort]])), {
    First: [32000, 'medium'], Second: [1500, 'high'], Normal: [4000, 'medium'],
  })
})

test('cancel during preparation or unload: no sending to a fallback and no later implicit start', async t => {
  const controller = new AbortController()
  const f = await setup(t)
  await f.invoke('1k -- Hi')
  const pending = f.invoke(send, { signal: controller.signal })
  controller.abort()
  assert.equal((await pending).kind, 'error')
  assert.equal((await f.invoke(send)).kind, 'error')
  await f.invoke('32k -- Other')
  await f.dispose()
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('a 429 on the exact adapter request is not retried, disclosed or reported as success', async t => {
  const f = await setup(t, () => new Response('Private diagnostic', { status: 429 }))
  await f.invoke('1k -- New')
  const result = await f.invoke(send)
  assert.equal(result.kind, 'error')
  assert.doesNotMatch(result.text, /Private diagnostic/)
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 1)
  assert.equal(f.profile.thinkingBudgets.medium, 4000)
})

test('an unrecognized receiver or a different registered model generation cannot inherit an old contract', async t => {
  const f = await setup(t)
  const original = f.source.streamSimple
  f.source.streamSimple = () => { throw Error('Unrecognized adapter must never be called') }
  assert.equal((await f.invoke('1k -- New')).kind, 'error')
  f.source.streamSimple = original
  await f.invoke('1k -- New')
  f.source.getModels = () => [{ ...f.selected }]
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal((await f.invoke('1k -- New')).kind, 'error')
  assert.equal(f.wires.length, 0)
})
