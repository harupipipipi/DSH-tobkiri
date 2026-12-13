// In-process only. No credentials, transport, WebServer, network model or external sender.
import test from 'node:test'
import { compare } from '../src/receipt.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'

const modules = process.env.DSH_MODULES
const root = process.env.DSH_SOURCE
assert(modules && root, 'Set DSH_MODULES and DSH_SOURCE (see README).')
function runtime(name) {
  const folder = join(modules, '@deepseek-ai', name)
  const pkg = JSON.parse(readFileSync(join(folder, 'package.json')))
  assert.equal(pkg.version, name === 'cordis' ? '4.2.0' : '0.3.0-rc.1')
  return pathToFileURL(join(folder, 'lib/index.js')).href
}
const load = name => import(runtime(name))
async function loadWebhook() {
  const dir = join(root, 'packages/experimental/webhook/src')
  const expected = {
    'index.ts': '523f28559db3a8092a2f364a18e7fc327f3b077f4ba7dd27e254714e85606ab7',
    'brand.ts': 'bf7d64289316ecaaa8e1142d95d6da0615457288e7dfc9aa0bd981206f51943a',
    'session.ts': 'feacbc47940d95ffdb2cca20c9e051a80cbf76e68d03db501b13bf5a594847c7',
  }
  const files = new Set()
  for (const [file, digest] of Object.entries(expected)) {
    assert.equal(createHash('sha256').update(readFileSync(join(dir, file))).digest('hex'), digest)
    files.add(pathToFileURL(join(dir, file)).href)
  }
  const hooks = registerHooks({ resolve(name, context, next) {
    if (files.has(context.parentURL) && name.startsWith('@deepseek-ai/')) {
      return { url: runtime(name.split('/')[1]), shortCircuit: true }
    }
    return next(name, context)
  } })
  try { return (await import(pathToFileURL(join(dir, 'index.ts')))).default }
  finally { hooks.deregister() }
}
const Webhook = await loadWebhook()
const { Context } = await load('cordis')
const { LlmAdapter } = await load('dsh-llm')

class Fixture extends LlmAdapter {
  calls = 0
  async resolveModel(provider, id) { return { provider, id, name: id } }
  async *stream() {
    ++this.calls
    this.started.resolve()
    await this.release.promise
    if (this.mode === 'error') throw Error('private-failure')
    const text = 'private-fixture-result'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function host(dir, adapter) {
  const ctx = new Context()
  try {
    for (const name of ['typert-registry', 'api-remote-access', 'api-gateway', 'client-connection', 'llm',
      'session-store', 'session-data-persisted', 'session-projection', 'session-query', 'system-prompt',
      'tools', 'tool-registry-native', 'agent', 'agent-loop']) {
      const plugin = await load('dsh-' + name)
      await ctx.plugin(plugin.default ?? plugin, {})
    }
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(dir, 'logs'), compression: 'none' })
    ctx.llm.registerAdapter(['fixture'], adapter)
    // Fixed substitutes for services not under test. No files or tools from any profile.
    const workspace = { path: dir, async attachSession() {}, async detachSession() {} }
    ctx.provide('workspaceRegistry', { archivedSessionIds: [], create: async () => workspace, list: () => [workspace] })
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'fixture', model: 'fixed' }) })
    ctx.provide('permissionPresets', { resolve: () => ({}), set() {} })
    ctx.provide('sessionTitle', { rename() {} })
    ctx.provide('agentPresets', { resolve: async id => ({ id }), acquireScope: async () =>
      ({ async [Symbol.asyncDispose]() {} }), mount: async () => {} })
    ctx.provide('attachments', { imageLimits: { maxImageBytes: 16, maxImagesPerMessage: 1, maxMessageImageBytes: 16,
      maxImagePixels: 16, maxImageDimension: 4, mediaTypes: [] } })
    ctx.provide('fileUploads', { registerAgentResolver: () => () => {} })
    await ctx.plugin((await load('dsh-api-session-controller')).default, {})
    await ctx.plugin(Webhook)
    for (const name of ['webServer', 'credentials']) assert.equal(ctx.get(name), undefined)
    const reader = kind => {
      const peer = ctx.connection.createPeer({ principal: { kind }, interactions: 'none' })
      return async function* (request, signal) {
        assert.equal(request.activate, false)
        yield* await ctx.typertGateway.stream({ peer, namespace: 'session', method: 'follow', args: { request }, signal })
      }
    }
    const follow = reader('owner')
    return { ctx, read: (ids, open = follow) => compare(ids, open, new AbortController().signal),
      denied: reader('fixture-viewer') }
  } catch (e) {
    await ctx.fiber.dispose()
    throw e
  }
}

test('dispatch → real Agent inbox → passive Gateway reads before/after settlement and cold restart',
  { timeout: 15000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tobkiri-receipts-'))
    const adapter = new Fixture(), ids = []
    let runtime, rules = 0
    try {
      runtime = await host(dir, adapter)
      const { ctx, read, denied } = runtime
      const unregister = ctx.webhookRuntime.register({
        kind: 'fixture', id: 'private-rule', run: input => {
          ++rules
          assert.ok(Object.isFrozen(input))
          return { workspacePath: dir, prompt: 'private-prompt', title: 'private-title',
            agentPreset: 'fixture', permissionPreset: 'read-only' }
        },
      })
      // A hook can remove a waking message after a claim. This yields a real
      // completed turn/end but spends no model call and is NOT a success here.
      ctx.on('agent/pre-step', (_, next) => adapter.mode === 'notEntered' ? { kind: 'enter', messages: [] } : next())
      for (const mode of ['completed', 'aborted', 'error', 'notEntered']) {
        const idle = Promise.withResolvers()
        const stop = ctx.on('agent/status', ({ status }) => { if (status === 'idle') idle.resolve() })
        const created = Promise.withResolvers()
        const off = ctx.on('agent/created', ({ agent }) => { created.resolve(agent) })
        Object.assign(adapter, { mode, started: Promise.withResolvers(), release: Promise.withResolvers() })
        ctx.webhookRuntime.dispatch({ kind: 'fixture', source: 'private-source',
          deliveryId: 'private-' + mode, receivedAt: 1, event: { kind: 'offline' } })
        assert.equal(adapter.calls, ids.length)
        const agent = await created.promise
        off()
        ids.push(agent.id)
        if (mode !== 'notEntered') {
          await adapter.started.promise
          try {
            assert.equal((await read([agent.id]))[0].status, 'entered')
            await assert.rejects(read([agent.id], denied), e => e.code === 'remote-access/denied')
            if (mode === 'aborted') agent.cancel({ kind: 'user' })
          } finally { adapter.release.resolve() }
        }
        await idle.promise
        stop()
        await agent.whenIdle()
        const [receipt] = await read([agent.id])
        assert.equal(receipt.status, mode)
        assert.equal(receipt.reply != null, mode === 'completed')
        assert.doesNotMatch(JSON.stringify(receipt), /private-/)
        if (mode === 'notEntered') {
          assert.equal(receipt.input, undefined)
          assert.equal(agent.session.snapshotEvents().findLast(e => e.type === 'turn/end').data.reason.kind, 'completed')
          assert.equal(adapter.calls, 3)
        } else {
          assert.ok(receipt.inbox < receipt.claim && receipt.claim < receipt.input && receipt.input < receipt.end)
          assert.equal(adapter.calls, ids.length)
        }
      }
      await unregister()
      const live = await read(ids)
      assert.equal(rules, 4)
      await ctx.fiber.dispose()
      runtime = await host(dir, adapter)
      const cold = await runtime.read(ids)
      assert.deepEqual(cold, live)
      assert.equal(adapter.calls, 3)
      assert.equal(rules, 4)
      for (const id of ids) {
        assert.equal(runtime.ctx.sessions.get(id), undefined)
        assert.equal(runtime.ctx.agents.get(id), undefined)
      }
    } finally {
      adapter.release?.resolve()
      try { await runtime?.ctx.fiber.dispose() }
      finally { rmSync(dir, { force: true, recursive: true }) }
    }
  })
