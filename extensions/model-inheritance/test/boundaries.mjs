// Contract checks against the official 0.3.0-rc.1 modules. None of these fakes
// publish an Agent, start a guest process, grant permissions or execute a tool.
import test from 'node:test'
import assert from 'node:assert/strict'
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import { resolveChildAgentOptions } from '@deepseek-ai/dsh-subagent'
import { apply as mountDelegate } from '@deepseek-ai/dsh-tool-subagent'
import { apply as mountReview } from '@deepseek-ai/dsh-experimental-auto-review'
import { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import Workflow from '@deepseek-ai/dsh-workflow-ptc'
import { compare, selection } from '../policy.js'

const a = { provider: 'offline', model: 'alpha', reasoningEffort: 'low' }
const b = { provider: 'offline', model: 'beta', reasoningEffort: 'high' }
const c = { provider: 'offline', model: 'gamma' }
const toolProvider = { name: 'spawn', continuable: true, inheritsParentContext: false,
  capabilities: { depthLimit: true, agentOptions: true, agentPreset: true } }
const agent = (current = b) => ({ session: {}, options: { ...a, maxTokens: 128 }, model: { current: () => current } })
const report = (extra = {}) => compare({ current: b, snapshot: a, fixed: c, header: a,
  allowed: [a, b, c], providers: ['offline'], ...extra })
const detached = options => {
  assert.equal(options.maxTokens, 128)
  assert.equal(options.subagentDepth, 1)
  return selection(options)
}

test('official delegation tool and in-process merger: explicit, settings, preset, unavailable and fork', async () => {
  const requests = []
  let settings, allowed, definition
  const service = { allowedRoutes: () => allowed, defaultRoute: () => settings }
  const fork = { ...toolProvider, name: 'fork', inheritsParentContext: true }
  const ctx = {
    get: name => name === 'subagentModelSelection' ? service : undefined,
    on() {}, effect: install => install(),
    subagents: {
      resolveMaxDepth: () => 2, getProvider: name => name === 'fork' ? fork : toolProvider,
      async startActivation(request) {
        requests.push(detached(resolveChildAgentOptions(request.parent, request.agentOptions, 1)))
        return { name: 'inert' }
      },
    },
    tools: { register: tool => { definition = tool; return () => {} } },
    systemPrompt: { context() {}, getContextOrder: () => 0 },
  }
  mountDelegate(ctx, { provider: 'spawn', modelSelection: true })
  const parent = agent()
  const exec = { agent: parent, signal: new AbortController().signal }
  const invoke = args => definition.execute({ description: 'sample', prompt: 'example', ...args }, exec)
  await invoke()
  assert.deepEqual(requests.at(-1), report().inherit.child.route)
  await invoke({ provider: b.provider, model: b.model })
  assert.deepEqual(requests.at(-1), report({ fixed: { provider: b.provider, model: b.model } }).fixed.child.route)
  await assert.rejects(invoke({ provider: c.provider, model: c.model }), { code: 'MODEL_ROUTE_NOT_ALLOWED' })
  assert.equal(report({ allowed: undefined }).fixed.child.status, 'denied')
  settings = c
  await invoke()
  assert.deepEqual(requests.at(-1), report({ childDefault: c }).inherit.child.route)
  allowed = [a]
  await invoke({ provider: a.provider, model: a.model, reasoning_effort: a.reasoningEffort })
  assert.deepEqual(requests.at(-1), report().snapshot.child.route)
  await assert.rejects(invoke({ agent_preset: 'unverified' }), { code: 'PRESET_SELECTION_DISABLED' })
  mountDelegate(ctx, { provider: 'spawn', modelSelection: true, agentOptions: c })
  settings = a
  await invoke()
  assert.deepEqual(requests.at(-1), c)
  mountDelegate(ctx, { provider: 'fork', modelSelection: false })
  await assert.rejects(invoke({ provider: b.provider, model: b.model }), { code: 'MODEL_SELECTION_DISABLED' })
  assert.equal(requests.length, 5)
  assert.deepEqual(parent.model.current(), b)
})

test('official Workflow host: resolve each child when requested, not at phase declaration', async () => {
  const ctx = new Context()
  let current = a
  const parent = agent()
  parent.model.current = () => current
  const log = []
  const values = {
    workingDirectory: { ensure: async () => '/synthetic' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) },
    subagents: {
      getProvider: () => toolProvider,
      async startActivation(request) {
        log.push(detached(resolveChildAgentOptions(request.parent, request.agentOptions, 1)))
        return { childId: 'inert-' + log.length, async dispose() {} }
      },
    },
    ptcRuntime: {
      language: 'typescript', sandboxMode: 'mock', programFormat: 'script',
      resolve: ({ bindings }) => bindings[0].functions,
      async run({ startChild }) {
        await startChild({ prompt: '1' })
        current = b
        await startChild({ prompt: '2' })
        await startChild({ prompt: '3', provider: a.provider, model: a.model })
        await startChild({ prompt: '4', provider: b.provider, model: b.model })
        return { value: { stopReason: 'completed', agentsStarted: 4, value: null } }
      },
    },
  }
  try {
    for (const [key, value] of Object.entries(values)) ctx.provide(key, value)
    const engine = new Workflow(ctx, Workflow.Config({ provider: 'spawn' }))
    const meta = { name: 'test', description: 'comparison',
      phases: [{ title: 'not an override', provider: c.provider, model: c.model }] }
    const run = engine.start({ parent, meta, script: '' })
    const result = await run.result
    await run.dispose()
    assert.equal(result.stopReason, 'completed')
    assert.deepEqual(log, [a, report().inherit.workflow.route, report().snapshot.workflow.route,
      report({ fixed: { provider: b.provider, model: b.model } }).fixed.workflow.route])
    assert.equal(report().snapshot.workflow.status, 'effort')
  } finally { await ctx.fiber.dispose() }
})

test('official Auto review: the last header wins over pending selection; effort is not forwarded', async () => {
  const pos = { turn: 1, step: 1 }
  const pending = { type: 'tool-call', id: 'stub', name: 'inert', arguments: '{}' }
  const events = [
    { seq: 0, type: 'step/start', data: pos },
    { seq: 1, type: 'assistant/message', data: { ...pos, message: { content: [pending] } } },
    { seq: 2, type: 'tool/call', data: { ...pos, name: pending.name, arguments: '{}', callId: pending.id } },
  ]
  const parent = agent()
  Object.assign(parent.session, {
    id: 'fixture', header: {}, snapshotEvents: () => events, surface: { nodes: [1] },
    requestHeader: () => ({ config: a, tools: [{ name: pending.name, description: 'inert', parameters: {} }] }),
  })
  let before
  const requests = []
  const fixture = {
    effect: setup => { const steps = setup(); steps.next(); steps.next() },
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); before = fn; return () => {} },
    permissionPresets: { current: () => AUTO_PRESET, registerAuto: () => () => {} },
    workingDirectory: { ensure: async () => '/synthetic' },
    approval: { overrideOf: () => 'never' },
    llm: { async *stream(options) {
      assert.equal(options.purpose, 'auto-review')
      assert(!Object.hasOwn(options, 'reasoningEffort'))
      requests.push(selection(options))
      const text = '{"risk":"high","decision":"deny"}'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  mountReview(fixture)
  const result = await before({ agent: parent, signal: new AbortController().signal,
    rootCallId: pending.id, callId: pending.id, arguments: {}, name: pending.name },
  () => assert.fail('must not reach a tool'))
  assert.equal(result.kind, 'deny')
  assert.equal(result.info.code, 'AUTO_REVIEW_DENIED')
  assert.deepEqual(requests, [report().inherit.review.route])
  assert.equal(report().inherit.review.status, 'header')
  assert.equal(report().snapshot.review.status, 'effort')
})

test('only the disconnected fixture performs exact effort validation, never the command', async () => {
  const ctx = new Context()
  const llm = new LlmRuntime(ctx)
  const adapter = new class extends LlmAdapter {
    async resolveModel(provider, id) {
      const info = { provider, id, name: id }
      return id === 'alpha' ? { ...info, reasoning: {
        efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low',
      } } : info
    }
    stream() { assert.fail('no model invocation') }
  }()
  try {
    const registration = llm.registerAdapter(['offline'], adapter)
    const row = report().snapshot
    assert.deepEqual(await llm.resolveCallConfig(row.review.route), a)
    // Equal resolved values here would not establish effort inheritance:
    // the same adapter-defaulted value was materialized from an omission.
    assert.equal(row.review.route.reasoningEffort, undefined)
    await assert.rejects(llm.resolveCallConfig(b), { code: 'UNSUPPORTED_REASONING_EFFORT' })
    registration.replace([])
    await assert.rejects(llm.resolveCallConfig(a), { code: 'NO_ADAPTER' })
    assert.equal(report({ providers: llm.listProviders().map(p => p.id) }).snapshot.child.status, 'unavailable')
  } finally { await ctx.fiber.dispose() }
})
