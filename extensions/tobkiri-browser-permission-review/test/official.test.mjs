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
const sources = new Map([
  [registry, 'e7e70d39c3b3230e447d15e46d0387d51d944e9f8357dbdb6ed8aa3f8c5f2d50'],
  [runtime, 'f2d3e95b67060852fd9bb26d9061ec869ee8a472fe35a687e170869b35889ce9'],
  [new URL('error.ts', runtime).href, '5388a7976c31370dcb35e55ffd8a9a979379e1784f21d07bbb47baa2be5fa291'],
])
const libs = new Map()
for (const [name, version] of [['@deepseek-ai/cordis', '4.2.0'], ['@deepseek-ai/dsh-error', '0.3.0-rc.1']]) {
  const dir = join(process.env.DSH_MODULES, name)
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'))).version, version)
  libs.set(name, pathToFileURL(join(dir, 'lib/index.js')).href)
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
const { SessionResources } = await import(runtime)
hooks.deregister()

test('DSH names one provider, and reserves the slot until its registration is disposed', async () => {
  const ctx = new Context()
  try {
    const service = new BrowserUseRegistry(ctx)
    assert.equal(service.providerName, undefined)
    const release = service.register('synthetic')
    assert.equal(service.providerName, 'synthetic')
    assert.throws(() => service.register('synthetic'), /already registered/)
    assert.throws(() => service.register('another'), /already registered/)
    await release()
    assert.equal(service.providerName, undefined)
  } finally { await ctx.fiber.dispose() }
})

test('the exclusive resource belongs to a live activation, not the durable Session ID', async () => {
  const owner = { id: 'A', ctx: new Context() }
  const other = { id: 'B', ctx: new Context() }
  const reactivated = { id: 'A', ctx: new Context() }
  const agents = new Map([[owner.id, owner], [other.id, other]])
  let count = 0, closed = 0
  const pool = new SessionResources({ get: key => key === 'agents' ? agents : undefined }, {
    label: 'test', exclusive: true,
    open: async () => ({ value: Object.freeze({ synthetic: ++count }), close: async () => { ++closed } }),
  })
  try {
    assert.equal(pool.available(owner), true)
    const handle = await pool.get(owner)
    assert.equal(handle, await pool.get(owner))
    assert.equal(pool.available(other), false)
    await assert.rejects(pool.get(other), { code: 'BROWSER_LOCKED' })
    agents.set(owner.id, reactivated)
    await assert.rejects(pool.get(owner), { code: 'BROWSER_OWNER_NOT_LIVE' })
    await assert.rejects(pool.get(reactivated), { code: 'BROWSER_LOCKED' })
    await owner.ctx.fiber.dispose()
    assert.equal(closed, 1)
    assert.notEqual(await pool.get(reactivated), handle)
    assert.equal(count, 2)
    await pool.dispose()
    assert.equal(closed, 2)
    assert.equal(pool.available(reactivated), false)
  } finally {
    await pool.dispose()
    for (const agent of [owner, other, reactivated]) await agent.ctx.fiber.dispose()
  }
})
