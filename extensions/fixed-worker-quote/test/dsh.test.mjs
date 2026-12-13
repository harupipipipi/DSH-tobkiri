import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, optIn } from '../example/runtime.mjs'
import { decodeRequest, encodeReply, limits, target, tool, version } from '../src/protocol.mjs'
import { memoryWorker } from '../src/worker.mjs'

const args = { inputTokens: 1000, outputTokens: 200, inputRate: 3000, outputRate: 12000 }
const yes = async () => 'allowed-once'
const grant = { config: optIn, answer: yes }
async function setup(t, options = grant, handler) {
  const posts = []
  const binding = memoryWorker()
  const worker = Object.freeze({ target, version, post(data, policy) {
    assert.deepEqual(Object.keys(policy).sort(), ['redirect', 'signal'])
    assert.equal(policy.redirect, 'error')
    assert.ok(policy.signal instanceof AbortSignal)
    const request = decodeRequest(data, Date.now())
    posts.push(request)
    return (handler ?? binding.post)(data, policy)
  } })
  const f = await fixture({ ...options, worker })
  t.after(() => f.close())
  return { ...f, posts, last: () => f.instance.audit().at(-1) }
}
async function refused(promise, pattern) {
  const result = await promise
  assert.equal(result.isError, true)
  assert.equal(result.value, undefined)
  if (pattern) assert.match(result.error.message, pattern)
  return result
}

test('official Native: default off, unknown tool, no approval or Worker', async t => {
  const f = await setup(t, {})
  assert.equal(f.ctx.tools.get(tool, f.owner), undefined)
  await refused(f.invoke(args))
  assert.deepEqual([f.posts, f.decisions], [[], []])
})
test('official Native: one scope, one-shot approval audit, one quote, no repeated call id', async t => {
  const f = await setup(t, { config: optIn, answer(req) {
    assert.equal(req.toolName, tool)
    assert.match(req.reason, /memory:token-quote v1.*1000.*200.*3000.*12000/)
    assert.equal(req.callId, 'chosen')
    return 'allowed-once'
  } })
  assert.equal(f.ctx.tools.get(tool), undefined)
  assert.equal(f.ctx.tools.get(tool, { session: f.session }), undefined)
  const result = await f.invoke(args, { id: 'chosen' })
  assert.equal(result.isError, false)
  assert.equal(result.value.microUsd, 5400)
  assert.equal(f.posts[0].id, result.value.id)
  assert.deepEqual(f.last(), { id: result.value.id, tool, target, version, status: 'success', dispatched: true })
  await refused(f.invoke(args, { id: 'chosen' }), /duplicate/)
  await refused(f.invoke({ ...args, outputRate: 1 }, { id: 'chosen' }), /duplicate/)
  assert.equal(f.posts.length, 1)
  assert.deepEqual(f.decisions, ['allowed-once'])
})
test('unsupported capability, destination override, wrong type and excess input never reach approvals or worker', async t => {
  const f = await setup(t)
  for (const name of ['other', 'dynamic', 'search', 'shell']) await refused(f.invoke(args, { name }))
  for (const patch of [{ target: 'other' }, { url: 'elsewhere' }, { code: 'stub' }, { headers: {} },
    { inputTokens: -7 }, { inputTokens: 2.5 }, { inputRate: limits.rate + 1 }, { outputRate: 'rate' }]) {
    await refused(f.invoke({ ...args, ...patch }))
  }
  assert.deepEqual([f.posts, f.decisions], [[], []])
})
test('official denial, missing and cancelled answerers fail closed', async t => {
  for (const status of ['rejected', 'unavailable', 'cancelled']) {
    const f = await setup(t, { config: optIn, answer: status === 'unavailable' ? undefined : async () => status })
    await refused(f.invoke(args), new RegExp('approval-' + status))
    assert.deepEqual(f.decisions, [status])
    assert.equal(f.posts.length, 0)
  }
})
test('changed Session while awaiting approval invalidates the grant', async t => {
  const f = await setup(t, { config: optIn, answer({ agent }) {
    agent.session.append('approval/policy', { policy: 'never' })
    return 'allowed-once'
  } })
  await refused(f.invoke(args), /approval-stale/)
  assert.equal(f.posts.length, 0)
})
test('overlap is busy; unloading aborts pending approval and ignores a late answer', async t => {
  const entered = Promise.withResolvers(), permit = Promise.withResolvers()
  const f = await setup(t, { config: optIn, answer() { entered.resolve(); return permit.promise } })
  const pending = f.invoke(args)
  await entered.promise
  await refused(f.invoke(args), /busy/)
  f.instance.dispose()
  permit.resolve('allowed-once')
  await refused(pending)
  assert.equal(f.posts.length, 0)
  assert.equal(f.ctx.tools.get(tool, f.owner), undefined)
})
test('30s permission TTL rejects late approval, no retry', async t => {
  const entered = Promise.withResolvers(), permit = Promise.withResolvers()
  const f = await setup(t, { config: optIn, answer() { entered.resolve(); return permit.promise } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = f.invoke(args)
  await entered.promise
  t.mock.timers.tick(limits.approvalMs + 1)
  permit.resolve('allowed-once')
  await refused(pending, /approval-expired/)
  assert.deepEqual(f.decisions, ['cancelled'])
  assert.equal(f.posts.length, 0)
})
test('bounded requests and approval attempts per activation', async t => {
  for (const accept of [false, true]) {
    const f = await setup(t, { config: optIn, answer: () => accept ? 'allowed-once' : 'rejected' })
    const bound = accept ? limits.dispatches : limits.attempts
    for (let i = 0; i < bound; i++) assert.equal((await f.invoke(args)).isError, !accept)
    await refused(f.invoke(args), /budget-exhausted/)
    assert.equal(f.posts.length, accept ? bound : 0)
    assert.equal(f.decisions.length, bound)
  }
})
test('auth denial / redirects / untrusted responses / lost receipt are distinct and never retried', async t => {
  const marker = 'UNTRUSTED_FIXTURE_TEXT'
  for (const [reply, expected] of [
    [{ status: 401 }, 'authentication-refused'], [{ status: 403 }, 'authentication-refused'],
    [{ status: 307, location: marker }, 'redirect-refused-unknown'],
    [{ get status() { throw Error(marker) } }, 'invalid-reply-unknown'],
    [{ status: 200, redirected: true }, 'redirect-refused-unknown'],
    [{ status: 200, redirected: false, body: new Uint8Array(limits.reply + 1) }, 'invalid-reply-unknown'],
    [{ status: 200, redirected: false, body: encodeReply(crypto.randomUUID(), 5400) }, 'invalid-reply-unknown'],
    [{ status: 200, redirected: false, body: new TextEncoder().encode(marker) }, 'invalid-reply-unknown'],
    [null, 'delivery-unknown'],
  ]) {
    const f = await setup(t, grant, async () => { if (!reply) throw Error(marker); return reply })
    const result = await refused(f.invoke(args), new RegExp(expected))
    assert.equal(f.last().status, expected)
    assert.ok(!JSON.stringify([result, f.instance.audit()]).includes(marker))
    if (expected.endsWith('unknown')) await refused(f.invoke(args), /prior-outcome-unknown/)
    assert.equal(f.posts.length, 1)
    assert.deepEqual(f.decisions, ['allowed-once'])
  }
})
test('1000ms transfer budget; stalled operation yields unknown, even after delayed success', async t => {
  const release = Promise.withResolvers()
  let signal
  const f = await setup(t, grant, async (data, policy) => {
    signal = policy.signal
    const answer = await memoryWorker().post(data, policy)
    await release.promise
    return answer
  })
  const pending = f.invoke(args)
  await refused(pending, /timeout-unknown/)
  assert.ok(signal.aborted)
  release.resolve()
  await refused(f.invoke(args), /prior-outcome-unknown/)
  assert.equal(f.posts.length, 1)
})
test('abort in flight is not equivalent to confirmed non-execution', async t => {
  const abort = new AbortController()
  const f = await setup(t, grant, async (data, policy) => {
    const answer = await memoryWorker().post(data, policy)
    abort.abort()
    return answer
  })
  await refused(f.invoke(args, { signal: abort.signal }))
  assert.equal(f.last().status, 'cancelled-unknown')
  assert.equal(f.posts.length, 1)
  await refused(f.invoke(args), /prior-outcome-unknown/)
})
test('cancelling before authorization and registry replacement during approval do not send', async t => {
  const controller = new AbortController()
  const f = await setup(t, { config: optIn, answer() { controller.abort(); return 'allowed-once' } })
  await refused(f.invoke(args, { signal: controller.signal }))
  assert.equal(f.last().status, 'cancelled-before-dispatch')
  assert.equal(f.posts.length, 0)
  const g = await setup(t, { config: optIn, answer() { g.instance.dispose(); return 'allowed-once' } })
  await refused(g.invoke(args))
  assert.equal(g.posts.length, 0)
})
