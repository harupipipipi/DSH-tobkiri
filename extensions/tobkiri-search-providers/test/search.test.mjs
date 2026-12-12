import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { providers } from '../src/adapters.js'
import { budget } from '../src/budget.js'
import { ownerRoute } from '../src/http.js'
import { router } from '../src/router.js'

const row = { url: 'https://docs.example.org/info', title: 'Synthetic', content: 'RAW_BODY' }
const good = (rows = [row]) => Response.json({ results: rows, web: { results: rows } })
const error = status => Response.json({ error: 'PRIVATE_RESPONSE' }, { status })
const primary = { primary: 'brave', query: 'Synthetic test', count: 2, mode: 'one', attempts: 1 }
const alternate = { ...primary, mode: 'on429', second: 'tavily', attempts: 2 }
const pair = { ...alternate, mode: 'both' }
const config = { allow: ['brave', 'tavily'], dailyLimit: 10, pair: true }
const token = ref => ref === providers.brave.ref ? 'fixture-brave-001' : 'fixture-tavily-001'
const invalid = (promise, message) => assert.rejects(promise, { message })

function fixture(t, policy = config, primaryName = 'brave') {
  const directory = mkdtempSync(join(tmpdir(), 'search-test-'))
  const calls = [], refs = [], controller = new AbortController()
  const state = { id: providers[primaryName].id, revision: 4, time: 20, reply: () => good() }
  const host = {
    directory, signal: controller.signal,
    pin() { return state },
    async describe() { return { configured: true, source: 'file', masked: 'HIDDEN' } },
    async resolve(ref) {
      refs.push(ref)
      return { source: 'file', value: token(ref) }
    },
  }
  const previous = globalThis.fetch
  // Never perform network I/O. Record exactly what would reach the transport.
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, params: JSON.parse(init.body) })
    return state.reply(calls.length, init)
  }
  t.after(() => {
    controller.abort()
    globalThis.fetch = previous
    rmSync(directory, { recursive: true, force: true })
  })
  const api = router(host, policy, () => state.time)
  const owner = (body, peer = 'test') => api.owner(body, peer, controller.signal)
  const preview = (input = primary, peer) => owner({ op: 'preview', input }, peer)
  const approve = (review, peer) => owner({ op: 'confirm', ticket: review.ticket }, peer)
  const launch = async input => approve(await preview(input))
  return { api, state, host, calls, refs, controller, owner, preview, approve, launch }
}

test('registration alone enables no credential reads, health requests or sends', async t => {
  const f = fixture(t, {})
  f.host.describe = async () => { assert.fail('credential lookup') }
  const status = await f.owner({ op: 'status' })
  assert.equal(status.rows.length, 2)
  assert(status.rows.every(r => !r.enabled && !r.ready && r.status === null))
  assert(!f.api.entries.brave.available())
  await invalid(f.preview(), 'pin')
  assert.equal(f.refs.length + f.calls.length, 0)
})

test('preview freezes destination, query and filters; one peer, one click, no ticket replay', async t => {
  const { state, calls, refs, preview, approve } = fixture(t)
  const request = { ...primary, region: 'JP', from: '2024-02-29', to: '2024-03-01' }
  const ticket = await preview(request)
  await invalid(approve(ticket, 'other'), 'invalidated')
  assert.deepEqual(ticket.destinations, [providers.brave.endpoint])
  assert.equal(calls.length + refs.length, 0)
  request.query = 'Edited later'
  state.time++
  const [a, b] = await Promise.allSettled([approve(ticket), approve(ticket)])
  assert.equal(a.status, 'fulfilled')
  assert.equal(b.status, 'rejected')
  assert.equal(calls.length, 1)
  const { url, params, init } = calls[0]
  assert.equal(url, 'https://api.search.brave.com/res/v1/web/search')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers['X-Subscription-Token'], token(providers.brave.ref))
  assert(!init.headers.Authorization)
  assert.deepEqual(params, { q: primary.query, count: 2, country: 'JP', result_filter: ['web'],
    operators: false, operators_fallback: false, spellcheck: false, text_decorations: false,
    safesearch: 'strict', freshness: '2024-02-29to2024-03-01' })
})

test('Tavily restricts domains and rejects out-of-scope results without following them', async t => {
  const { state, calls, launch } = fixture(t, config, 'tavily')
  state.reply = () => good([row, { ...row, url: 'https://example.org.other.com/info' }])
  const result = await launch({ ...primary, primary: 'tavily', include: 'example.org', exclude: 'other.com',
    from: '2025-01-01', to: '2025-01-03' })
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].provider, 'tavily')
  assert(result.truncated)
  const { url, params, init } = calls[0]
  assert.equal(url, 'https://api.tavily.com/search')
  assert.equal(init.headers.Authorization, 'Bearer ' + token(providers.tavily.ref))
  assert(!init.headers['X-Subscription-Token'])
  assert.deepEqual(params, { query: primary.query, max_results: 2, topic: 'general', search_depth: 'basic',
    safe_search: true, auto_parameters: false, include_answer: false, include_raw_content: false,
    start_date: '2025-01-01', end_date: '2025-01-03', filter_by_published_date: true,
    include_domains: ['example.org'], include_domains_mode: 'restrict', exclude_domains: ['other.com'] })
})

test('all candidates must support every condition, including a standby; reject foreign fields and unsafe inputs', async t => {
  const { calls, refs, preview } = fixture(t)
  for (const detail of [{ include: 'example.org' }, { from: '2023-02-29', to: '2023-03-01' },
    { region: 'DE' }, { ...pair, region: 'JP' }, { ...pair, include: 'example.org' },
    { ...alternate, second: 'brave' }, { ...alternate, second: 'other' },
    { second: 'tavily' }, { attempts: 3 }, { count: 0 }, { count: 11 }, { query: 'Bearer synthetic' },
    { query: 'https://example.org' }, { query: 'secret fragment' }, { endpoint: 'https://example.org/' }]) {
    await assert.rejects(preview({ ...primary, ...detail }))
  }
  assert.equal(calls.length + refs.length, 0)
})

test('an explicit 429 alternate can run exactly once; source and usage are attributed', async t => {
  const { calls, state, launch } = fixture(t)
  state.reply = n => n === 1 ? error(429) : good()
  const result = await launch(alternate)
  assert.deepEqual(calls.map(c => c.url), [providers.brave.endpoint, providers.tavily.endpoint])
  assert.deepEqual(result.trace.map(r => [r.status, r.received]), [['rate', true], ['ok', true]])
  assert.deepEqual(result.sources.map(r => r.provider), ['tavily'])
  assert.equal(result.remaining, 8)
  assert(!/PRIVATE_RESPONSE|RAW_BODY|fixture-|Synthetic test/.test(JSON.stringify(result)))
})

test('no implicit retry on empty or short results, 5xx, redirect, unknown delivery, oversized response or wrong MIME', async t => {
  const { calls, state, launch } = fixture(t)
  const samples = [
    [() => good([]), 'ok'], [() => good(), 'ok'], [() => error(502), 'rejected'],
    [() => error(302), 'rejected'], [() => { throw Error('PRIVATE_RESPONSE') }, 'unknown'],
    [() => Response.json({ data: 'x'.repeat(300000) }), 'invalid'], [() => new Response('{}'), 'invalid'],
  ]
  for (const [reply, status] of samples) {
    state.reply = reply
    const result = await launch(alternate)
    assert.deepEqual(result.trace.map(r => r.status), [status])
    assert(!JSON.stringify(result).includes('PRIVATE_RESPONSE'))
  }
  assert.equal(calls.length, samples.length)
})

test('normal success only triggers a second service with separate compare consent; keep the first source on failure', async t => {
  const { state, launch } = fixture(t)
  state.reply = n => n === 1 ? good() : error(503)
  const result = await launch(pair)
  assert(result.partial)
  assert.equal(result.sources[0].provider, 'brave')
  assert.deepEqual(result.trace.map(r => r.status), ['ok', 'rejected'])
  assert(!result.summary.includes('PRIVATE_RESPONSE'))
})

test('per-request limit stops even a permitted 429 alternate before resolving the second key', async t => {
  const { calls, refs, state, launch } = fixture(t)
  state.reply = () => error(429)
  const result = await launch({ ...alternate, attempts: 1 })
  assert.equal(result.stop, 'limit')
  assert.equal(calls.length, 1)
  assert.deepEqual(refs, [providers.brave.ref])
})

test('a missing or replaced pin, rotation, cancellation and expiry invalidate a preview', async t => {
  const { api, state, owner, preview, approve, calls } = fixture(t)
  let item = await preview()
  state.revision++
  await invalid(approve(item), 'invalidated')
  item = await preview()
  api.changed(providers.brave.ref)
  await invalid(approve(item), 'invalidated')
  item = await preview()
  await owner({ op: 'cancel', ticket: item.ticket })
  await invalid(approve(item), 'invalidated')
  item = await preview()
  state.time += 60000
  await invalid(approve(item), 'invalidated')
  item = await preview()
  state.id = undefined
  await invalid(approve(item), 'invalidated')
  assert.equal(calls.length, 0)
})

test('recheck immediately after credential resolution; a switch never reroutes the query', async t => {
  const { host, state, launch, calls } = fixture(t)
  host.resolve = async ref => {
    state.id = providers.tavily.id
    return { value: token(ref), source: 'file' }
  }
  const result = await launch(pair)
  assert.equal(result.stop, 'invalidated')
  assert.equal(calls.length, 0)
})

test('rotation or pin change between services stops the next attempt', async t => {
  const { api, calls, launch, state } = fixture(t)
  state.reply = () => { api.changed(providers.tavily.ref); return error(429) }
  const result = await launch(alternate)
  assert.equal(result.stop, 'invalidated')
  assert.equal(result.trace[0].status, 'rate')
  assert.equal(calls.length, 1)
})

test('the managed source is required before and after resolution; environment values never send', async t => {
  const { host, calls, preview, approve } = fixture(t)
  const item = await preview()
  host.resolve = async () => ({ source: 'env', value: 'fixture-brave-001' })
  assert.equal((await approve(item)).stop, 'credential')
  host.describe = async () => ({ source: 'project-env', configured: true })
  await invalid(preview(), 'credential')
  assert.equal(calls.length, 0)
})

test('a shared persistent daily limit survives simultaneous approvals, another instance and a clock rollback', async t => {
  const { preview, approve, calls, host } = fixture(t, { ...config, dailyLimit: 1 })
  const a = await preview(primary, 'first')
  const b = await preview(primary, 'second')
  const result = await Promise.all([approve(a, 'first'), approve(b, 'second')])
  assert.equal(calls.length, 1)
  assert.equal(result.filter(r => r.stop === 'limit').length, 1)
  assert.equal(budget(host.directory, 5)().remaining, 0)
  assert.throws(() => budget(host.directory, 1, () => '2000-01-01')())
  const file = join(host.directory, '.tobkiri-search-providers', 'attempts.sqlite')
  assert(existsSync(file))
  assert(!/fixture-|Synthetic test|example\.org/.test(readFileSync(file).toString()))
})

test('configuration, real observation and stale state are distinct without status probes', async t => {
  const { owner, state, launch, calls } = fixture(t)
  const read = async () => (await owner({ op: 'status' })).rows[0]
  assert((await read()).ready)
  assert.equal((await read()).status, null)
  await launch(primary)
  assert.equal((await read()).status, 'ok')
  state.time += 300000
  assert((await read()).stale)
  assert.equal(calls.length, 1)
})

test('return no unsafe URLs, echoed key, body, markup or duplicate link', async t => {
  const { state, launch } = fixture(t)
  const value = token(providers.brave.ref)
  state.reply = () => good([row, row, { ...row, url: 'https://127.0.0.1/' },
    { ...row, url: 'https://example.org/?key=fixture' }, { ...row, url: 'https://u:p@example.org/' },
    { ...row, url: 'https://docs.example.org/' + value }, { ...row, url: 'https://docs.example.org/2', title: value }])
  const result = await launch({ ...primary, count: 10 })
  assert.equal(result.sources.length, 2)
  assert(!/fixture-|RAW_BODY|127\.0\.0\.1|@example/.test(JSON.stringify(result)))
})

test('the manual endpoint requires a live owner, local socket, same origin and explicit POST', async () => {
  const origin = 'http://127.0.0.1:3456'
  const route = ownerRoute({ getOrigin: () => origin }, () => assert.fail('untrusted operation'))
  const peer = { id: 'local', principal: { kind: 'owner' }, signal: new AbortController().signal }
  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { origin, 'content-type': 'application/json' }, method: 'POST' }
  assert.equal(route.auth, 'required')
  for (const [request, actor] of [[{ ...req, method: 'GET' }, peer], [{ ...req, headers: {} }, peer],
    [{ ...req, socket: { remoteAddress: '192.0.2.3' } }, peer], [req, { ...peer, signal: AbortSignal.abort() }],
    [req, { ...peer, principal: { kind: 'guest' } }]]) {
    let status
    await route.handler(request, { writeHead(code) { status = code }, end() {} }, actor)
    assert.equal(status, 403)
  }
})
