import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Llm from '@deepseek-ai/dsh-llm'
import { contractOf, matchesPreview, readTokens } from '../budget.js'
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
    { provider: '*' }, { model: '*' }, { field: 'custom.path' }, { revision: 'a b' }, { revision: 1 }, { unknown: true }]) {
    assert.throws(() => contractOf({ ...declaration, ...invalid }))
  }
})

test('both checks require one exact wire ceiling, budget, effort, destination and one user text', () => {
  const job = { ceiling: 3000, tokens: 1500, wireEffort: 'medium', model, text: 'Test' }
  const body = { max_completion_tokens: 3000, thinking_token_budget: 1500, reasoning_effort: 'medium', model,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Test' }] }], stream: true }
  assert(matchesPreview(job, body))
  for (const change of [{ max_tokens: 3000 }, { max_completion_tokens: 512 }, { thinking_token_budget: 1000 },
    { reasoning_effort: 'high' }, { model: 'other' }, { tools: [] }, { provider: {} }, { reasoning: {} },
    { messages: [...body.messages, ...body.messages] }, { messages: [{ ...body.messages[0], role: 'assistant' }] }]) {
    assert(!matchesPreview(job, { ...body, ...change }))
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
  const blocked = await f.invoke('32k -- Hi')
  assert.equal(blocked.kind, 'error')
  assert.match(blocked.text, /500〜29500/)
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 0)
  const quote = await f.invoke('29.5k -- Hi')
  assert.match(quote.text, /500〜29500.*出力枠：30903/)
  assert.equal((await f.invoke(send)).kind, 'success')
  assert.equal(f.wires[0].thinking_token_budget, 29500)
  assert.equal(f.wires[0].max_completion_tokens, 30903)
  assert.equal((await f.invoke('29.5k -- ' + 'a'.repeat(4000))).kind, 'error')
  assert.equal(f.wires.length, 1)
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
  assert.match(result.text, /送信処理は開始済み.*料金は確認できません/)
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

test('a smaller cap exposes only whole supported steps; exact boundary reserves answer room', async t => {
  const f = await setup(t, undefined, data => {
    Object.assign(data.declaration, { min: 125, max: 32125 })
    data.profile.configuredMaxTokens.set(model, 3024)
    data.selected.compat.maxTokensField = 'max_tokens'
  })
  assert.match((await f.invoke('')).text, /125〜1625/)
  assert.equal((await f.invoke('2125 -- Test')).kind, 'error')
  assert.match((await f.invoke('1.625k -- Test')).text, /125〜1625.*出力枠：3024/)
  assert.equal((await f.invoke(send)).kind, 'success')
  assert.equal(f.wires[0].max_tokens, 3024)
  assert.equal(f.wires[0].max_completion_tokens, undefined)
  assert.equal(f.wires[0].thinking_token_budget, 1625)
  f.profile.configuredMaxTokens.set(model, 1149)
  assert.match((await f.invoke('125 -- Hi')).text, /125〜125/)
  f.profile.configuredMaxTokens.set(model, 1148)
  assert.match((await f.invoke('125 -- Hi')).text, /出力枠/)
  assert.equal(f.wires.length, 1)
})

test('disclose the SDK effort alias or absence on both preview and receipt; reject unsupported mappings', async t => {
  const f = await setup(t)
  f.selected.thinkingLevelMap = { medium: 'high' }
  assert.match((await f.invoke('1.5k -- Test')).text, /offline-v1.*medium（送出：high）・1500/)
  assert.match((await f.invoke(send)).text, /medium（送出：high）・1500/)
  assert.equal(f.wires[0].reasoning_effort, 'high')
  assert.equal(f.wires[0].thinking_token_budget, 1500)
  f.selected.thinkingLevelMap.medium = 'none'
  assert.equal((await f.invoke('1.5k -- Test')).kind, 'error')
  f.selected.thinkingLevelMap = {}
  f.selected.compat.supportsReasoningEffort = false
  assert.match((await f.invoke('1.5k -- Numeric')).text, /送出：数値のみ/)
  assert.match((await f.invoke(send)).text, /送出：数値のみ/)
  assert.equal(f.wires[1].reasoning_effort, undefined)
  assert.equal(f.wires[1].thinking_token_budget, 1500)
})

test('late SDK sampling overlays cannot override the preview; ordinary sampling is still supported', async t => {
  const f = await setup(t)
  for (const invalid of [{ max_completion_tokens: 512 }, { max_tokens: 512 }, { thinking_token_budget: 500 },
    { reasoning_effort: 'high' }, { messages: [] }, { tools: [] }]) {
    f.selected.samplingParamsByThinkingLevel = { medium: invalid }
    assert.equal((await f.invoke('1.5k -- Test')).kind, 'error')
    assert.equal((await f.invoke(send)).kind, 'error')
  }
  f.selected.samplingParamsByThinkingLevel = undefined
  f.selected.samplingParams = { max_completion_tokens: 512 }
  assert.equal((await f.invoke('1.5k -- Test')).kind, 'error')
  assert.equal(f.wires.length, 0)
  f.selected.samplingParams = { temperature: 0.5 }
  await f.invoke('1.5k -- Test')
  assert.equal((await f.invoke(send)).kind, 'success')
  assert.equal(f.wires[0].temperature, 0.5)
})

test('changed limits, contract revision, SDK effort, provider or snapshot cannot redeem a confirmation', async t => {
  const f = await setup(t)
  for (const [object, key, changed] of [
    [f.profile, 'piProvider', { ...f.source }],
    [f.options, 'profiles', () => new Map(f.routes)],
    [f.selected, 'maxTokens', 40000], [f.selected, 'contextWindow', 100000],
    [f.selected, 'thinkingLevelMap', { medium: 'low' }],
    [f.declaration, 'revision', 'offline-v2'], [f.declaration, 'max', 1000], [f.declaration, 'step', 250],
  ]) {
    const original = object[key]
    assert.equal((await f.invoke('1.5k -- Quote')).kind, 'success')
    object[key] = changed
    assert.equal((await f.invoke(send)).kind, 'error')
    object[key] = original
    assert.equal((await f.invoke(send)).kind, 'error')
  }
  await f.invoke('1.5k -- Quote')
  f.profile.configuredMaxTokens.set(model, 40000)
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 0)
  assert.match((await f.invoke('1.5k -- Revised')).text, /出力枠：40000/)
  assert.equal((await f.invoke(send)).kind, 'success')
  assert.equal(f.wires[0].max_completion_tokens, 40000)
})

test('provider change during asynchronous preparation is rechecked before the transport', async t => {
  const release = Promise.withResolvers(), entered = Promise.withResolvers()
  const f = await setup(t, undefined, data => {
    const resolve = data.options.resolveApiKey
    data.options.resolveApiKey = async (...args) => {
      entered.resolve()
      await release.promise
      return resolve(...args)
    }
  })
  await f.invoke('1k -- Test')
  const pending = f.invoke(send)
  await entered.promise
  f.profile.piProvider = { ...f.source }
  release.resolve()
  assert.equal((await pending).kind, 'error')
  assert.equal((await f.invoke(send)).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('one outstanding send per conversation; cancelling a consumed preview never reports unsent', async t => {
  const release = Promise.withResolvers(), entered = Promise.withResolvers()
  const f = await setup(t, async () => { entered.resolve(); await release.promise })
  await f.invoke('1k -- Test')
  const pending = f.invoke(send)
  await entered.promise
  try {
    const cancel = await f.invoke('cancel')
    assert.equal(cancel.kind, 'error')
    assert.doesNotMatch(cancel.text, /送信していません/)
    assert.equal((await f.invoke(send)).kind, 'error')
    assert.equal((await f.invoke('1k -- New')).kind, 'error')
  } finally { release.resolve() }
  assert.equal((await pending).kind, 'success')
  assert.equal((await f.invoke('cancel')).kind, 'error')
  assert.equal(f.wires.length, 1)
})
