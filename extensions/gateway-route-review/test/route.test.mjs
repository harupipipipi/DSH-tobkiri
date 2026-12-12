import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Llm from '@deepseek-ai/dsh-llm'
import { catalog, plan } from '../routes.js'
import { fixture, install, model, offline, router, specs, vercel } from './receiver.mjs'

async function setup(t, response = () => [{}]) {
  const runtime = new Context()
  t.after(() => runtime.fiber.dispose())
  await runtime.plugin(Llm)
  const data = fixture()
  const wires = []
  t.mock.method(globalThis, 'fetch', offline(wire => { wires.push(wire); return response(wire) }))
  let command
  const ctx = {
    effect: runtime.effect.bind(runtime), llm: runtime.llm,
    commands: { register(c) { command = c; return () => {} } },
  }
  install(ctx, data)
  const choice = { provider: router, model }
  const agent = { id: 'sample', status: 'idle', model: { current: () => ({ ...choice }) } }
  const invoke = (rawInput = '', args = {}) => command.handler({
    agent, rawInput, commandId: 'cmd-1', signal: new AbortController().signal, ...args,
  })
  function apply(input) {
    assert.equal(invoke(input).kind, 'success')
    assert.equal(invoke('apply cmd-1').kind, 'success')
  }
  async function send(overrides = {}) {
    const request = { ...choice, sessionId: agent.id, ...overrides,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Synthetic' }] }] }
    const chunks = await Array.fromAsync(runtime.llm.stream(request))
    return chunks.at(-1).reason.kind
  }
  return { ...data, invoke, apply, wires, choice, agent, command, send }
}

test('preview, cancel and rejection do not dispatch; only the current registered destination may confirm', async t => {
  const f = await setup(t)
  assert.equal(f.command.recordInput, false)
  assert.match(f.invoke().text, /second\/variant\/us/)
  assert.match(f.invoke('order 1,2').text, /未確定/)
  assert.match(f.invoke().text, /現在の希望：自動/)
  assert.equal(f.invoke('cancel').kind, 'success')
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  f.invoke('only 1')
  f.choice.provider = vercel
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  f.invoke('only 2')
  assert.equal(f.invoke('apply cmd-1', { agent: { ...f.agent, id: 'other' } }).kind, 'error')
  f.agent.status = 'running'
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('OpenRouter SDK request carries exact slugs + scope, response provider is not the first preference', async t => {
  const f = await setup(t, () => [{ provider: 'Second' }])
  f.apply('order 1,2')
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  assert.equal(f.wires.length, 0)
  assert.equal(await f.send(), 'stop')
  const order = ['first', 'second/variant/us']
  assert.deepEqual(f.wires, [{ gateway: router, id: model, redirect: 'error',
    providerOptions: undefined, provider: { order, only: order, allow_fallbacks: false } }])
  assert.match(f.invoke().text, /応答で確認できた上流：Second（応答の provider）/)
  assert.equal(f.profiles.get(router).piProvider.getModels()[0].compat.openRouterRouting, undefined)
  f.apply('only 1')
  assert.match(f.invoke().text, /現在の希望：限定：first\n直近の指定付き要求：限定：first、second/)
})

test('Vercel only and order retain the same subset; only finalProvider is evidence, not planned order or resolvedProvider', async t => {
  const replies = [
    { provider: 'first', providerMetadata: { gateway: { routing: { resolvedProvider: 'first' } } } },
    { providerMetadata: { gateway: { routing: { finalProvider: 'second', resolvedProvider: 'first' } } } },
  ]
  const f = await setup(t, () => [replies.shift()])
  f.choice.provider = vercel
  assert.match(f.invoke('sort price 1,2').text, /非対応/)
  f.apply('order 1,2')
  assert.equal(await f.send(), 'stop')
  assert.match(f.invoke().text, /上流：不明/)
  assert.equal(await f.send(), 'stop')
  const order = ['first', 'second']
  assert.deepEqual(f.wires[0], { gateway: vercel, id: model, redirect: 'error',
    provider: undefined, providerOptions: { gateway: { order, only: order } } })
  assert.match(f.invoke().text, /上流：second（応答の providerMetadata.gateway.routing.finalProvider）/)
})

test('automatic defaults, another conversation, sibling model, gateway and auxiliary calls remain unchanged', async t => {
  const f = await setup(t)
  await f.send()
  f.apply('only 1')
  await f.send({ sessionId: 'other' })
  await f.send({ model: 'example/other' })
  await f.send({ provider: vercel })
  await f.send({ purpose: 'auxiliary' })
  f.apply('auto')
  await f.send()
  assert.equal(f.wires.length, 6)
  for (const wire of f.wires) {
    assert.equal(wire.provider, undefined)
    assert.equal(wire.providerOptions, undefined)
  }
})

test('no raw metadata, conflicting evidence, provider error or answer text can masquerade as observed routing', async t => {
  const hidden = 'never-display-this'
  const responses = [
    [{ provider: 'First' }, { provider: 'Second' }],
    [{ provider: hidden, request: hidden }],
    [{ model: 'First' }],
    new Response(hidden, { status: 503 }),
  ]
  const f = await setup(t, () => responses.shift())
  f.apply('sort throughput 1,2')
  assert.match(f.invoke().text, /性能保証ではありません/)
  for (const reason of ['stop', 'stop', 'stop', 'error']) {
    assert.equal(await f.send(), reason)
    assert.match(f.invoke().text, /上流：不明/)
    assert(!f.invoke().text.includes(hidden))
  }
  assert.equal(f.wires.length, 4)
  assert.deepEqual(f.wires[0].provider, { only: ['first', 'second/variant/us'], sort: 'throughput', allow_fallbacks: false })
})

test('stale catalog refuses dispatch without defaulting to a new destination', async t => {
  const f = await setup(t)
  f.apply('only 2')
  f.profiles.set(router, { ...f.profiles.get(router) })
  assert.equal(await f.send(), 'error')
  assert.equal(f.wires.length, 0)
  assert.match(f.invoke().text, /失効/)
})

test('unrecognized fields, raw slugs, unknown indices, duplicate entries, overrides and unsupported sorts are rejected', () => {
  const route = catalog(specs[0])
  for (const input of ['sort tps 1', 'order 0', 'only 3', 'ignore 1', 'only first', 'order 1,1', 'only 2 1',
    'order 1, 2', 'baseURL example', 'auto now', 'only -1', 'sort price', 'only 1\nextra']) {
    assert(plan(route, input).error)
  }
  assert.throws(() => catalog({ ...specs[0], gateway: 'unlisted' }))
  assert.throws(() => catalog({ ...specs[0], model: 'example/synthetic:nitro' }))
  assert.throws(() => catalog({ ...specs[1], upstreams: specs[0].upstreams }))
})

test('confirmation expires, a canceled command cannot apply and no preview changes defaults', async t => {
  const f = await setup(t)
  const start = Date.now()
  f.invoke('only 1')
  const now = t.mock.method(Date, 'now', () => start + 121000)
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  now.mock.restore()
  f.invoke('only 2')
  assert.equal(f.invoke('apply cmd-1', { signal: AbortSignal.abort() }).kind, 'error')
  assert.equal(f.invoke('apply cmd-1').kind, 'error')
  assert.match(f.invoke().text, /現在の希望：自動/)
  assert.equal(f.wires.length, 0)
})

test('Vercel only has no implicit order; observed mismatch is visible and never retried', async t => {
  const f = await setup(t, () => [{ providerMetadata: { gateway: { routing: { finalProvider: 'second' } } } }])
  f.choice.provider = vercel
  f.apply('only 1')
  assert.equal(await f.send(), 'stop')
  assert.deepEqual(f.wires[0].providerOptions, { gateway: { only: ['first'] } })
  assert.equal(f.wires.length, 1)
  const status = f.invoke().text
  assert.match(status, /上流：second（応答の .*finalProvider） ※指定した候補と一致しません/)
  assert.match(status, /現在の希望：限定：first/)
})

test('an older overlapping request cannot overwrite the more recent observation', async t => {
  const first = Promise.withResolvers()
  const pending = Promise.withResolvers()
  let count = 0
  const f = await setup(t, () => {
    if (count++ > 0) return [{ provider: 'Second' }]
    pending.resolve()
    return first.promise
  })
  f.apply('only 1,2')
  const earlier = f.send()
  await pending.promise
  assert.equal(await f.send(), 'stop')
  first.resolve([{ provider: 'First' }])
  assert.equal(await earlier, 'stop')
  assert.match(f.invoke().text, /上流：Second/)
  assert.equal(f.wires.length, 2)
})

test('preconfigured policy, redirected destination or competing sampling policy cannot be replaced', () => {
  const ctx = { effect() { assert.fail('should reject before side effects') } }
  for (const edit of [
    p => { p.retryPolicy.maxRetries = 1 },
    (p, m) => { m.compat.openRouterRouting = { only: ['first'] } },
    (p, m) => { m.baseUrl = 'https://example.invalid' },
    (p, m) => { m.samplingParamsByThinkingLevel = { off: { provider: { only: ['first'] } } } },
  ]) {
    const data = fixture()
    const profile = data.profiles.get(router)
    edit(profile, profile.piProvider.getModels()[0])
    assert.throws(() => install(ctx, data), /Unsupported gateway route/)
  }
  assert.throws(() => catalog({ ...specs[0], model: 'openrouter/auto' }))
  assert.throws(() => catalog({ ...specs[0], baseUrl: 'https://example.invalid' }))
})
