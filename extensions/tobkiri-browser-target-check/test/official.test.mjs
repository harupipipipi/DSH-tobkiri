// Pinned DSH lifecycle only. No browser provider implementation, profile or user Agent.
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const pkg = join(process.env.DSH_SOURCE, 'packages')
const registry = pathToFileURL(join(pkg, 'browser-use/browser-use/src/index.ts')).href
const runtime = pathToFileURL(join(pkg, 'experimental/browser-use-runtime/src/index.ts')).href
const mcp = new URL('mcp.ts', runtime).href
const status = pathToFileURL(join(pkg, 'mcp/mcp-client/src/status.ts')).href
const sources = new Map([
  [mcp, '14181faae264f87544ee4db6c5e72b8fb95f7011a9b1dc5b200a2ba9beddf269'],
  [status, 'f0179a14a720a59ade14d2c269fe6c27e524586c9b2fa48fa38f7f4d7616d8ff'],
  [registry, 'e7e70d39c3b3230e447d15e46d0387d51d944e9f8357dbdb6ed8aa3f8c5f2d50'],
  [runtime, 'f2d3e95b67060852fd9bb26d9061ec869ee8a472fe35a687e170869b35889ce9'],
  [new URL('error.ts', runtime).href, '5388a7976c31370dcb35e55ffd8a9a979379e1784f21d07bbb47baa2be5fa291'],
])
const fixture = new URL('./client.fixture.mjs', import.meta.url).href
const libs = new Map([['@deepseek-ai/dsh-mcp-client', fixture]])
for (const [name, version] of [['@deepseek-ai/cordis', '4.2.0'], ['@deepseek-ai/schemastery', '3.20.0'],
  ...['dsh-error', 'dsh-brand', 'dsh-scope', 'dsh-tools'].map(lib => ['@deepseek-ai/' + lib, '0.3.0-rc.1'])]) {
  const dir = join(process.env.DSH_MODULES, name)
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'))).version, version)
  libs.set(name, pathToFileURL(join(dir, name.endsWith('schemastery') ? 'lib/index.cjs' : 'lib/index.js')).href)
}
const hooks = registerHooks({
  resolve(id, context, next) {
    if (sources.has(context.parentURL) && libs.has(id)) return { url: libs.get(id), shortCircuit: true }
    return next(id, context)
  },
  load(url, context, next) {
    if (!sources.has(url)) return next(url, context)
    const source = readFileSync(new URL(url), 'utf8')
    assert.equal(createHash('sha256').update(source).digest('hex'), sources.get(url))
    return { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(source, { mode: 'transform' }) }
  },
})
const { Context } = await import(libs.get('@deepseek-ai/cordis'))
const { BrowserUseRegistry } = await import(registry)
const { scopeTarget } = await import(libs.get('@deepseek-ai/dsh-scope'))
const { McpStatusCell } = await import(status)
const { mountSessionMcp } = await import(mcp)
const { attempts } = await import(fixture)
hooks.deregister()

test('MCP status is not an origin grant, fresh browser heartbeat or revocation receipt', () => {
  const cell = new McpStatusCell(assert.fail)
  const states = []
  cell.onChange(value => states.push(value.state))
  assert.equal(cell.current().state, 'connecting')
  cell.opened()
  cell.update({ state: 'connected', connectedAt: 1, toolCount: 2 })
  assert.deepEqual(cell.current(), { state: 'connected', connectedAt: 1, toolCount: 2 })
  cell.update({ state: 'failed', reason: 'reconnect-disabled' })
  assert.equal(cell.closure().closeConfirmed, false)
  cell.recordClosure({ closeConfirmed: true })
  assert.equal(cell.current().state, 'failed')
  assert.deepEqual(states, ['connected', 'failed'])
})

test('pinned MCP mount waits at creation; busy owner stays excluded; new activation can retry',
  { timeout: 5000 }, async () => {
    const ctx = new Context()
    const live = new Map()
    const sessions = []
    const service = new BrowserUseRegistry(ctx)
    ctx.provide('agents', { get: id => live.get(id) })
    ctx.provide('workingDirectory', { ensure: async () => 'synthetic' })
    ctx.provide('tools', { getAll: () => [] })
    function start(id) {
      const agent = { id, ctx: ctx.plugin(() => {}).ctx }
      live.set(id, agent)
      sessions.push(agent)
      const announced = ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'create' })
      return { agent, announced }
    }
    let dispatches = 0
    const check = agent => ctx.waterfall(scopeTarget(ctx.tools, agent), 'tools/execute', {
      agent, name: 'mcp__fixture__noOperation', signal: new AbortController().signal,
    }, async () => ++dispatches)
    const settle = () => new Promise(resolve => setImmediate(resolve))
    try {
      mountSessionMcp(ctx, { name: 'fixture', exclusive: true, command: '', args: [] })
      assert.equal(service.providerName, 'fixture')
      assert.equal(attempts.length, 0)
      const a = start('A')
      let created = false
      const waiting = a.announced.then(() => { created = true })
      await settle()
      assert.equal(created, false)
      assert.equal(attempts.length, 1)
      attempts[0].resolve(new McpStatusCell(assert.fail))
      await waiting
      const b = start('B')
      await b.announced
      assert.equal(attempts.length, 1)
      await assert.rejects(check(b.agent), { code: 'BROWSER_FOREIGN_SESSION' })
      assert.equal(await check(a.agent), 1)
      await a.agent.ctx.fiber.dispose()
      assert.equal(attempts[0].closed, true)
      await assert.rejects(check(b.agent), { code: 'BROWSER_FOREIGN_SESSION' })
      assert.equal(attempts.length, 1)
      await b.agent.ctx.fiber.dispose()

      const failed = start('B')
      const observes = assert.rejects(failed.announced, /fixture unavailable/)
      await settle()
      assert.equal(attempts.length, 2)
      attempts[1].reject(new Error('fixture unavailable'))
      await observes
      await failed.agent.ctx.fiber.dispose()
      assert.equal(attempts[1].closed, true)
      const resumed = start('B')
      await settle()
      assert.equal(attempts.length, 3)
      attempts[2].resolve(new McpStatusCell(assert.fail))
      await resumed.announced
      assert.equal(await check(resumed.agent), 2)
      await assert.rejects(check(b.agent), { code: 'BROWSER_FOREIGN_SESSION' })
      assert.equal(dispatches, 2)
      await resumed.agent.ctx.fiber.dispose()
      assert.equal(attempts[2].closed, true)
    } finally {
      for (const entry of attempts) entry.resolve(new McpStatusCell(assert.fail))
      for (const agent of sessions) await agent.ctx.fiber.dispose()
      await ctx.fiber.dispose()
    }
  })
