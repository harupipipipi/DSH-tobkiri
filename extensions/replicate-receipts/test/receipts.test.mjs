import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@deepseek-ai/dsh-commands'
import Sessions from '@deepseek-ai/dsh-session-store'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import Storage from '@deepseek-ai/dsh-storage'
import * as Json from '@deepseek-ai/dsh-storage-json'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import { registerPredictionReceipts } from '../index.js'
import { catalog, request } from '../protocol.js'

const endpoint = 'https://api.replicate.com/v1/predictions'
const id = 's'.repeat(26)
const account = 'acct-demonstration'
const route = { kind: 'public', alias: 'tiny', model: 'fixture/rating', version: 'a'.repeat(64),
  field: 'text', output: 'score', seconds: 15 }
const alternate = { ...route, alias: 'batch', model: 'fixture/list', version: 'b'.repeat(64),
  field: 'prompt', output: 'scores', seconds: 45 }
const deployment = { ...route, kind: 'deployment', alias: 'live', deployment: 'org/sample', release: 3 }
const config = { account, routes: [route, alternate, deployment] }
const reply = (status, extra = {}, selected = route) => ({
  status: status === 'starting' ? 201 : 200,
  body: { id, source: 'api', status, model: selected.model, version: selected.version, ...extra },
})

class EmptySessions extends SessionDataService {
  createData(header) { return new ArraySessionData({ header, events: [], inheritedEventCount: 0 }, this) }
}

async function setup(t, original, created = 22) {
  const root = original?.root ?? await mkdtemp(join(tmpdir(), 'replicate-receipt-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    if (!original) await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(Storage)
  await ctx.plugin(Json, { root })
  await ctx.plugin(Domain, { backend: 'json' })
  await ctx.plugin(Commands)
  await ctx.plugin(Sessions)
  await ctx.plugin(EmptySessions)
  async function create(key) {
    const session = ctx.sessions.prepare(await ctx.sessionData.create(key, { createdAt: created }), { mode: 'create' })
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    return { id: key, session, status: 'idle', detach }
  }
  const a = await create('first')
  const b = await create('second')
  const all = []
  const disk = async () => JSON.parse(await readFile(join(root, 'tobkiri_replicate_receipts.json'), 'utf8')).tables.calls
  const wires = []
  const control = { permitted: true, response: () => reply('starting') }
  let fiber
  async function mount(settings = config) {
    if (fiber) {
      await fiber.dispose()
      assert.equal(ctx.commands.find(a, 'rpred'), undefined)
    }
    fiber = await ctx.plugin({
      name: 'synthetic-replicate',
      inject: ['commands', 'sessions', 'storageDomain'],
      apply: async host => registerPredictionReceipts(host, settings, {
        authorize: () => control.permitted,
        exchange: async (wire, signal) => {
          wires.push(wire)
          return control.response(wire, signal)
        },
      }),
    })
    assert.equal(ctx.commands.find(a, 'rpred')?.definitionId, 'tobkiri/replicate-receipts')
  }
  await mount()
  const run = async (line, agent = a, signal = new AbortController().signal) => {
    const { result } = await ctx.commands.execute(agent, '/rpred ' + line, [], signal)
    all.push(result)
    return result
  }
  async function plan(agent = a, alias = 'tiny', message = 'fixture-input') {
    const result = await run('plan ' + alias + ' ' + message, agent)
    assert.equal(result.kind, 'success', result.text)
    const id = /submit ([0-9a-f]{24})/.exec(result.text)?.[1]
    assert.ok(id)
    return id
  }
  async function submit(agent = a, alias) {
    const call = await plan(agent, alias)
    return { call, result: await run('submit ' + call, agent) }
  }
  return { root, ctx, a, b, all, run, plan, submit, mount, wires, control, disk }
}

test('real DSH CommandRuntime, receipt domain, public wire, recovery and numeric result only on success', async t => {
  const f = await setup(t)
  const list = (await f.run('')).text
  assert.match(list, /公開版 fixture\/rating:/)
  assert.match(list, /deployment org\/sample #3/)
  const call = await f.plan()
  assert.equal(f.wires.length, 0)
  let reserved
  f.control.response = async () => {
    reserved = (await f.disk())[call]
    return reply('starting', { output: 0.72, input: 'response-echo', logs: 'private-log',
      urls: { get: 'https://ignored.invalid/hint', cancel: 'https://ignored.invalid/again' } })
  }
  const result = await f.run('submit ' + call)
  assert.equal(reserved.state, 'unknown')
  assert.equal(reserved.prediction, null)
  assert.match(result.text, /受付済み/)
  assert.doesNotMatch(result.text, /0\.72/)
  assert.deepEqual(f.wires, [{ call, account, url: endpoint, method: 'POST',
    redirect: 'error', retries: 0, maxResponseBytes: 65536,
    headers: { 'Content-Type': 'application/json', 'Cancel-After': '15s' },
    body: { version: route.model + ':' + route.version, input: { text: 'fixture-input' } } }])
  await f.mount()
  assert.match((await f.run('show')).text, new RegExp(id))
  assert.equal(f.wires.length, 1)
  f.control.response = () => reply('processing', { output: 0.72 })
  const running = await f.run('refresh ' + call)
  assert.match(running.text, /実行中/)
  assert.doesNotMatch(running.text, /成果物|0\.72/)
  f.control.response = () => reply('succeeded', { output: 0.96 })
  const done = await f.run('refresh ' + call)
  assert.match(done.text, /完了/)
  assert.match(done.text, /成果物（application\/json）：0.96/)
  assert.deepEqual(f.wires.slice(1).map(w => [w.method, w.url]), Array(2).fill(['GET', endpoint + '/' + id]))
  await f.mount()
  assert.match((await f.run('show ' + call)).text, /0\.96/)
  for (const op of ['cancel', 'submit', 'refresh']) assert.equal((await f.run(op + ' ' + call)).kind, 'error')
  assert.equal(f.wires.length, 3)
  const events = f.a.session.snapshotEvents()
  assert.ok(events.every(e => ['command/run', 'command/done'].includes(e.type) && !Object.hasOwn(e.data, 'args')))
  assert.doesNotMatch(JSON.stringify([events, await f.disk(), f.all]), /private-log|fixture-input|response-echo|ignored\.invalid/)
})

test('no implicit defaults or deployment send, including alias/URL/config injection and byte limits', async t => {
  const f = await setup(t)
  for (const input of ['plan missing text', 'plan tiny ', 'plan tiny foo\nbar', 'plan tiny https://discard.invalid',
    'plan tiny data:text/plain,no', 'plan tiny ' + '三'.repeat(342), 'plan tiny \ud800']) {
    assert.equal((await f.run(input)).kind, 'error')
  }
  const admitted = await f.plan(f.a, 'tiny', '四'.repeat(341) + '!')
  assert.match((await f.run('plan live example')).text, /作成時に版を固定できない/)
  assert.equal((await f.run('submit ' + admitted)).kind, 'error')
  for (const routes of [[route, route], [{ ...route, url: 'https://ignored.invalid' }],
    [{ ...route, seconds: 4 }], [{ ...route, model: 'owner/../item' }], [{ ...route, version: 'latest' }],
    [{ ...route, field: 'webhook' }], [{ ...route, output: 'url' }]]) {
    assert.throws(() => catalog({ account, routes }), /Invalid Replicate/)
  }
  assert.throws(() => request({ route: deployment }, 'submit', 'fixture'))
  assert.equal(f.wires.length, 0)
})

test('explicit discard, stale, cross-session, disposed, non-idle and revoked confirmations do not send', async t => {
  const f = await setup(t)
  const call = await f.plan()
  await f.run('discard')
  assert.equal((await f.run('submit ' + call)).kind, 'error')
  const stale = await f.plan()
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 121000)
  assert.equal((await f.run('submit ' + stale)).kind, 'error')
  clock.mock.restore()
  const next = await f.plan()
  assert.equal((await f.run('submit ' + next, f.b)).kind, 'error')
  f.control.permitted = false
  assert.equal((await f.run('submit ' + next)).kind, 'error')
  f.control.permitted = true
  const dead = await f.plan()
  await f.mount()
  assert.equal((await f.run('submit ' + dead)).kind, 'error')
  f.a.status = 'running'
  assert.equal((await f.run('plan tiny test')).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('double submit, pending replacement, repeated cancellation, duplicate prediction ID and isolation', async t => {
  const f = await setup(t)
  const key = await f.plan()
  const results = await Promise.all([f.run('submit ' + key), f.run('submit ' + key)])
  assert.deepEqual(results.map(r => r.kind).sort(), ['error', 'success'])
  assert.equal((await f.run('plan tiny test')).kind, 'error')
  assert.equal((await f.run('refresh ' + key, f.b)).kind, 'error')
  assert.equal((await f.run('show', f.b)).kind, 'error')
  assert.match((await f.submit(f.b)).result.text, /不一致/)
  f.control.response = () => ({ status: 202 })
  const canceled = await f.run('cancel ' + key)
  assert.equal(canceled.kind, 'error')
  assert.match(canceled.text, /取消は未確認/)
  assert.equal(f.wires.at(-1).url, endpoint + '/' + id + '/cancel')
  assert.equal(f.wires.at(-1).method, 'POST')
  await f.mount()
  assert.equal((await f.run('cancel ' + key)).kind, 'error')
  f.control.response = () => reply('canceled')
  assert.match((await f.run('refresh ' + key)).text, /取消確認済み/)
  assert.equal(f.wires.length, 4)
})

test('an accepted cancellation loses to an observed success; no inference from local deadline', async t => {
  const f = await setup(t)
  const { call } = await f.submit()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 16000)
  assert.match((await f.run('show')).text, /期限超過.*未確認/)
  f.control.response = () => { throw Error('raw-interruption') }
  assert.match((await f.run('cancel ' + call)).text, /取消は未確認/)
  f.control.response = () => reply('succeeded', { output: 0 })
  assert.match((await f.run('refresh ' + call)).text, /成果物（application\/json）：0/)
  assert.doesNotMatch(JSON.stringify(f.all), /raw-interruption|取消確認済み/)
  assert.equal(f.wires.length, 3)
})

test('lost creation response blocks resubmission after restart and never accepts a caller-supplied id', async t => {
  const f = await setup(t)
  f.control.response = () => { throw Error('never-return-raw') }
  const { call, result } = await f.submit()
  assert.equal(result.kind, 'error')
  assert.match(result.text, /状態不明.*応答喪失/)
  await f.mount()
  for (const input of ['submit ' + call, 'plan tiny test', 'refresh ' + call, 'cancel ' + call, 'refresh ' + id]) {
    assert.equal((await f.run(input)).kind, 'error')
  }
  assert.equal(f.wires.length, 1)
  assert.doesNotMatch(JSON.stringify([f.all, await f.disk()]), /never-return-raw/)
})

test('disconnect in flight: late provider response is not a second commit', async t => {
  const f = await setup(t)
  const controller = new AbortController()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  f.control.response = () => { started.resolve(); return gate.promise }
  const call = await f.plan()
  const pending = f.run('submit ' + call, f.a, controller.signal)
  await Promise.race([started.promise, pending.then(() => assert.fail('expected a request'))])
  controller.abort()
  await assert.rejects(pending)
  gate.resolve(reply('succeeded', { output: 0.86 }))
  await f.mount()
  assert.match((await f.run('show')).text, /状態不明/)
  assert.equal((await f.disk())[call].output, null)
  assert.equal(f.wires.length, 1)
})

test('refresh preserves the first ID and charge counts through transport, redirects, mismatch and exhaustion', async t => {
  const f = await setup(t)
  const { call } = await f.submit()
  const malformed = [
    () => { throw Error('no connection') },
    () => ({ status: 302, headers: { location: 'https://ignored.invalid/again' } }),
    () => reply('succeeded', { output: 1, id: 'x'.repeat(26) }),
    () => reply('succeeded', { output: 1, model: 'other/place' }),
    () => reply('succeeded', { output: 1, version: 'f'.repeat(64) }),
    () => reply('succeeded', { output: 1, source: 'web' }),
    () => reply('succeeded', { output: 1, error: 'not a real success' }),
    () => reply('other', { output: 1 }),
    () => ({ status: 404 }),
  ]
  for (let i = 0; i < 12; i++) {
    f.control.response = malformed[i % malformed.length]
    const status = await f.run('refresh ' + call)
    assert.match(status.text, /状態不明/)
    assert.doesNotMatch(status.text, /成果物|ignored\.invalid|not a real success/)
    assert.equal(f.wires.at(-1).url, endpoint + '/' + id)
  }
  await f.mount()
  assert.match((await f.run('refresh ' + call)).text, /照合上限/)
  assert.equal(f.wires.length, 13)
})

test('exact public version, account change, revocation and array result', async t => {
  const f = await setup(t)
  f.control.response = () => reply('processing', {}, alternate)
  const { call } = await f.submit(f.a, 'batch')
  assert.deepEqual(f.wires[0].body, { version: alternate.model + ':' + alternate.version,
    input: { prompt: 'fixture-input' } })
  const op = 'refresh ' + call
  await f.mount({ ...config, account: 'acct-other' })
  assert.equal((await f.run(op)).kind, 'error')
  await f.mount({ account, routes: [{ ...alternate, version: route.version }] })
  assert.equal((await f.run(op)).kind, 'error')
  await f.mount()
  f.control.permitted = false
  assert.equal((await f.run(op)).kind, 'error')
  f.control.permitted = true
  f.control.response = () => reply('succeeded', { output: [1, 0.5, 0] }, alternate)
  assert.match((await f.run(op)).text, /\[1,0.5,0\]/)
  assert.equal(f.wires.length, 2)
})

for (const [label, response, expected] of [
  ['permission', { status: 403 }, /要求拒否.*権限/],
  ['quota', { status: 429 }, /要求拒否.*上限/],
  ['input', { status: 422 }, /要求拒否.*形式/],
  ['service', { status: 503 }, /状態不明.*サービス/],
  ['failed', reply('failed', { error: 'service details', output: 0.51 }), /予測失敗/],
  ['aborted', reply('aborted', { output: 0.51 }), /開始前の期限切れ/],
  ['removed', reply('succeeded', { output: 0.51, data_removed: true }), /サービス完了・成果物なし/],
  ['foreign URL', reply('succeeded', { output: 'https://ignored.invalid/stub' }), /サービス完了・成果物なし/],
  ['wrong version', reply('succeeded', { version: alternate.version, output: 0.51 }), /不一致/],
  ['invalid ID', reply('succeeded', { id: 'other/subpath', output: 0.51 }), /不一致/],
  ['outside schema', reply('succeeded', { output: 1.51 }), /対象外の形式/],
]) test('no usable result for ' + label, async t => {
  const f = await setup(t)
  f.control.response = () => response
  const { result } = await f.submit()
  assert.equal(result.kind, 'error')
  assert.match(result.text, expected)
  assert.doesNotMatch(JSON.stringify([f.all, await f.disk()]), /成果物（|service details|ignored\.invalid|0\.51|1\.51/)
  assert.equal(f.wires.length, 1)
})

test('fresh Host restores the exact same session receipt, not another generation with the same id', async t => {
  const first = await setup(t)
  const { call } = await first.submit()
  await first.ctx.fiber.dispose()
  const foreign = await setup(t, first, 31)
  assert.equal((await foreign.run('show ' + call)).kind, 'error')
  assert.equal((await foreign.run('cancel ' + call)).kind, 'error')
  assert.equal(foreign.wires.length, 0)
  await foreign.ctx.fiber.dispose()
  const restored = await setup(t, first)
  assert.equal(restored.wires.length, 0)
  restored.control.response = () => reply('succeeded', { output: 1 })
  assert.match((await restored.run('refresh ' + call)).text, /成果物（application\/json）：1/)
  assert.deepEqual(restored.wires.map(w => w.method), ['GET'])
})

test('persistence failure before reservation cannot dispatch a prediction', async t => {
  const f = await setup(t)
  const call = await f.plan()
  // Make only this throwaway synthetic JSON unit unable to publish.
  await mkdir(join(f.root, 'tobkiri_replicate_receipts.json'))
  assert.equal((await f.run('submit ' + call)).kind, 'error')
  assert.equal((await f.run('submit ' + call)).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('approval revoked during the durable reservation blocks even the first exchange', async t => {
  const f = await setup(t)
  const call = await f.plan()
  f.ctx.on('domain/changed', () => { f.control.permitted = false })
  assert.equal((await f.run('submit ' + call)).kind, 'error')
  assert.equal(f.wires.length, 0)
  assert.equal((await f.disk())[call].state, 'unsent')
})

test('regression in the remote lifecycle is not confirmation of a cancellation', async t => {
  const f = await setup(t)
  f.control.response = () => reply('processing')
  const { call } = await f.submit()
  f.control.response = () => reply('aborted')
  const canceled = await f.run('cancel ' + call)
  assert.equal(canceled.kind, 'error')
  assert.match(canceled.text, /未対応または矛盾/)
  f.control.response = () => reply('succeeded', { output: 0.2 })
  assert.match((await f.run('refresh ' + call)).text, /成果物（application\/json）：0\.2/)
})

test('ten-second request timeout is not a remote cancellation; the same ID is still refreshable', async t => {
  const f = await setup(t)
  const { call } = await f.submit()
  const timed = new AbortController()
  let delay
  const clock = t.mock.method(AbortSignal, 'timeout', ms => { delay = ms; return timed.signal })
  f.control.response = () => { timed.abort(); return new Promise(() => {}) }
  const result = await f.run('refresh ' + call)
  assert.equal(delay, 10000)
  assert.equal(result.kind, 'error')
  assert.match(result.text, /状態不明/)
  clock.mock.restore()
  f.control.response = () => reply('canceled')
  assert.match((await f.run('refresh ' + call)).text, /取消確認済み/)
  assert.deepEqual(f.wires.map(w => w.method), ['POST', 'GET', 'GET'])
})

test('expiry while waiting for storage never crosses the Host transport boundary', async t => {
  const f = await setup(t)
  const call = await f.plan()
  const now = Date.now()
  f.ctx.on('domain/changed', () => { t.mock.method(Date, 'now', () => now + 121000) }, { once: true })
  assert.equal((await f.run('submit ' + call)).kind, 'error')
  assert.equal(f.wires.length, 0)
})

test('oversized output and unknown status cannot produce artifacts or redirect requests', async t => {
  const f = await setup(t)
  f.control.response = () => reply('other', { output: [1] }, alternate)
  const { call, result } = await f.submit(f.a, 'batch')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /状態不明/)
  f.control.response = () => reply('succeeded', { output: Array(17).fill(1) }, alternate)
  assert.match((await f.run('refresh ' + call)).text, /成果物なし/)
  assert.equal((await f.disk())[call].output, null)
})

test('stale confirmation cannot consume a replacement plan or send stale text', async t => {
  const f = await setup(t)
  const first = await f.plan()
  const second = await f.plan(f.a, 'tiny', 'replacement')
  assert.equal((await f.run('submit ' + first)).kind, 'error')
  assert.match((await f.run('submit ' + second)).text, /受付済み/)
  assert.deepEqual(f.wires.map(w => w.body.input), [{ text: 'replacement' }])
})

test('detaching and re-entering the same Session invalidates an in-flight result, not the receipt', async t => {
  const f = await setup(t)
  const { call } = await f.submit()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  f.control.response = () => { started.resolve(); return gate.promise }
  const pending = f.run('refresh ' + call)
  await Promise.race([started.promise, pending.then(() => assert.fail('expected a refresh'))])
  f.a.detach()
  f.a.detach = f.ctx.sessions.enter(f.a.session)
  f.ctx.sessions.announce(f.a.session)
  gate.resolve(reply('succeeded', { output: 0.86 }))
  const stale = await pending
  assert.equal(stale.kind, 'error')
  assert.match(stale.text, /非表示.*再送せず.*show/)
  assert.doesNotMatch(stale.text, /完了|成果物|0\.86/)
  assert.match((await f.run('show ' + call)).text, /成果物（application\/json）：0\.86/)
  assert.deepEqual(f.wires.map(w => w.method), ['POST', 'GET'])
})

test('an unrelated detach does not hide an unconfirmed cancellation with the wrong version', async t => {
  const f = await setup(t)
  const { call } = await f.submit()
  f.control.response = () => {
    f.b.detach()
    return reply('canceled', { version: alternate.version, output: 0.51 })
  }
  const result = await f.run('cancel ' + call)
  assert.equal(result.kind, 'error')
  assert.match(result.text, /状態不明.*不一致/)
  assert.match(result.text, /取消は未確認/)
  assert.doesNotMatch(result.text, /非表示|取消確認済み|成果物|0\.51/)
  f.control.response = () => reply('canceled')
  assert.match((await f.run('refresh ' + call)).text, /取消確認済み/)
  assert.deepEqual(f.wires.map(w => w.method), ['POST', 'POST', 'GET'])
})

test('show retains the latest terminal receipt when four requests share one millisecond', async t => {
  const f = await setup(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const calls = []
  for (const [key, status] of [['s', 'succeeded'], ['t', 'failed'], ['u', 'aborted'], ['v', 'canceled']]) {
    f.control.response = () => reply(status, { id: key.repeat(26), output: 0.72 })
    calls.push((await f.submit()).call)
  }
  const summary = (await f.run('show')).text
  assert.match(summary, /取消確認済み/)
  assert.doesNotMatch(summary, /成果物|0\.72/)
  assert.deepEqual([...summary.matchAll(/受付 ([a-f0-9]{24})/g)].map(m => m[1]), calls.slice(1).reverse())
  assert.match((await f.run('show ' + calls[0])).text, /成果物（application\/json）：0\.72/)
  assert.equal(f.wires.length, 4)
})
