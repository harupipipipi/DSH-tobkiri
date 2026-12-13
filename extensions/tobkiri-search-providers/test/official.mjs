// Real Cordis, @deepseek-ai/dsh-web and extension entry. No sockets or live profile.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const modules = process.env.DSH_MODULES
assert(modules, 'DSH_MODULES must point to the installed 0.3.0-rc.1 node_modules')
const dsh = join(modules, '@deepseek-ai')
const load = name => import(pathToFileURL(join(dsh, name, 'lib/index.js')))
assert.equal(JSON.parse(readFileSync(join(dsh, 'dsh-web/package.json'))).version, '0.3.0-rc.1')
const { Context } = await load('cordis')
const { default: WebRuntime, WebError } = await load('dsh-web')
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'tobkiri-provider-'))
const previous = globalThis.fetch
let sends = 0, keys = 0
try {
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(dsh, join(root, 'node_modules/@deepseek-ai'), 'junction')
  for (const file of ['package.json', ...pkg.files]) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    copyFileSync(file, join(root, file))
  }
  const plugin = await import(pathToFileURL(join(root, 'index.js')))
  for (const service of ['brave', 'tavily']) {
    const brave = service === 'brave'
    const id = 'tobkiri-' + service
    let selected = id
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: id })
      ctx.provide('profileContext', { dir: root, name: 'synthetic' })
      ctx.provide('settings', { describe(options) {
        assert.deepEqual(options, { redactSecrets: true })
        return [{ ns: 'web', value: { searchProvider: selected }, revision: 3 }]
      } })
      ctx.provide('credentials', {
        async describe() { return { configured: true, source: 'file' } },
        async resolve(ref) {
          assert.equal(ref, 'TOBKIRI_' + service.toUpperCase() + '_SEARCH_API_KEY')
          keys++
          return { source: 'file', value: 'fixture-' + service + '-001' }
        },
      })
      const fiber = await ctx.plugin(plugin, { allow: ['brave', 'tavily'], pair: true, dailyLimit: 10, standard: service })
      const list = ctx.web.listProviders()
      assert.deepEqual(list.search.map(p => p.id), ['tobkiri-brave', 'tobkiri-tavily'])
      assert.equal(await ctx.web.searchReady(), true)
      globalThis.fetch = async (url, options) => {
        sends++
        assert.equal(url, brave ? 'https://api.search.brave.com/res/v1/web/search' : 'https://api.tavily.com/search')
        assert.equal(options.redirect, 'error')
        const spec = JSON.parse(options.body)
        if ((spec.q ?? spec.query) === 'Failure') return Response.json({ error: 'not-for-display' }, { status: 429 })
        const results = [{ title: 'Synthetic', url: 'https://docs.example.org/item' }]
        return Response.json(brave ? { web: { results } } : { results })
      }
      const before = sends
      const good = await ctx.web.search({ query: 'Official fixture', maxResults: 1 })
      assert.equal(good.sources.length, 1)
      assert.equal(good.sources[0].title, (brave ? 'Brave Search' : 'Tavily') + ' · Synthetic')
      await assert.rejects(ctx.web.search({ query: 'Failure' }), error =>
        error instanceof WebError && error.code === 'TOBKIRI_SEARCH_RATE' &&
        error.message.includes('送信開始 1 件') && !error.message.includes('not-for-display'))
      // Pair permission does not enable a second standard request. Neither
      // unknown controls nor a vanished pin can initiate a request.
      await assert.rejects(ctx.web.search({ query: 'Rejected', extraFilter: true }))
      selected = undefined
      await assert.rejects(ctx.web.search({ query: 'No pin' }), { code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' })
      assert.equal(sends, before + 2)
      await fiber.dispose()
      assert.equal(ctx.web.listProviders().search.length, 0)
      console.log('PASS official registration, selection, single POST, 429 no fallback, pin revocation and disposal:', service)
    } finally { await ctx.fiber.dispose() }
  }
  assert.equal(keys, 4)
  assert.equal(sends, 4)
} finally {
  globalThis.fetch = previous
  rmSync(root, { recursive: true, force: true })
}
