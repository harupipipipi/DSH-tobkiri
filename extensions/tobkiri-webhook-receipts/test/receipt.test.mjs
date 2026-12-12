import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { candidates, compare, inspect } from '../src/receipt.js'
import { sessions, fixture, spaces, catalog } from './fixture.mjs'

async function run(...snapshots) {
  const ids = sessions.slice(0, snapshots.length)
  let closed = 0
  const result = await compare(ids, async function* (request, cut) {
    try {
      assert.equal(cut.aborted, false)
      assert.deepEqual(request, { address: { kind: 'session', sessionId: ids[closed] }, maxMessages: 128, activate: false })
      yield snapshots[closed]
      assert.fail('Must not follow increments')
    } finally { ++closed }
  }, new AbortController().signal)
  assert.equal(closed, snapshots.length)
  assert.doesNotMatch(JSON.stringify(result), /opaque-|private-|\/\//)
  return result
}
async function status(frame) { return (await run(frame))[0].status }
function cut(frame, n) { frame.records.length = n; frame.cursor = n - 1; return frame }

test('inbox vs claim vs step vs completion: no idle or stale HTTP success', async () => {
  assert.equal(await status(cut(fixture(), 0)), 'unconfirmed')
  assert.equal(await status(cut(fixture(), 1)), 'inbox')
  assert.equal(await status(cut(fixture(), 4)), 'claimed')
  assert.equal(await status(cut(fixture(), 6)), 'entered')
  const [result] = await run(fixture())
  assert.deepEqual(result, { sessionId: sessions[0], status: 'completed', inbox: 0, start: 1, claim: 2,
    input: 4, end: 6, cursor: 6, duplicates: [], siblings: [] })
})

test('canceled before entry, edit, aborted in turn, no-message completion', async () => {
  const removed = cut(fixture(), 3)
  removed.records[2].event.data.outcome = 'canceled'
  assert.equal(await status(removed), 'removed')
  removed.records[2].event.data.inserted = [{ id: 'edited' }]
  assert.equal(await status(removed), 'ambiguous')
  const empty = cut(fixture(), 3)
  empty.records.push({ type: 'event', event: { ...fixture().records.at(-1).event, seq: ++empty.cursor } })
  assert.equal(await status(empty), 'notEntered')
  for (const reason of ['error', 'aborted', 'blocked', 'interrupted', 'max-tokens']) {
    assert.equal(await status(fixture(0, reason)), reason)
  }
  for (const unknown of ['execution', 'forked', '__proto__']) assert.equal(await status(fixture(0, unknown)), 'unknown')
})

test('a later successful turn does not change an earlier failure', async () => {
  const original = fixture(0, 'error')
  for (const type of ['turn/start', 'turn/end']) {
    original.records.push({ type: 'event', event: { type, seq: ++original.cursor,
      data: { turn: 2, reason: { kind: 'completed' } } } })
  }
  assert.equal(await status(original), 'error')
  original.records[8].event.data.turn = 1
  assert.equal(await status(original), 'ambiguous')
})

test('compare all four source dimensions exactly, keep both outcomes, never expose a raw key', async () => {
  const [a, b, c, d] = await run(fixture(), fixture(1, 'error'), fixture(2, 'completed', { ruleId: 'different' }),
    fixture(3, 'completed', { source: 'elsewhere' }))
  assert.deepEqual(a.duplicates, [2])
  assert.deepEqual(b.duplicates, [1])
  assert.equal(b.status, 'error')
  assert.deepEqual(c.siblings, [1, 2])
  assert.deepEqual(c.duplicates, [])
  assert.deepEqual(d.siblings, [])
  assert.deepEqual(d.duplicates, [])
  for (const changes of [{ provider: 'elsewhere' }, { deliveryId: 'opaque-delivery ' },
    { provider: 'example:opaque-source', source: 'opaque-delivery' }]) {
    assert.deepEqual((await run(fixture(), fixture(1, 'completed', changes)))[0].duplicates, [])
  }
})

test('visible ID is not proof: refuse forks, wrong remote replies, incomplete pages and malformed traces', async () => {
  for (const modify of [
    f => { f.header.isSeeded = true }, f => { f.header.parentSession = 'parent' },
    f => { f.header.origin = 'side' }, f => { f.header.id = sessions[1] },
    f => { f.header.version = 3 }, f => { f.hasMore = true }, f => { f.cursor = 4096 },
    f => { f.records[4].event.seq++ }, f => { f.records[4].event.surfaceOp = {} },
    f => { f.records[5].event.data.step++ }, f => { f.records[2].event.data.removedCount = 2 },
    f => {
      f.records.splice(3, 0, structuredClone(f.records[2]))
      f.records.forEach((r, i) => { r.event.seq = i })
      ++f.cursor
    },
    f => { f.records[4].event.data.content[0].text = 'other' },
    f => { f.records[4].event.data.id = 'other' },
    f => { f.records[4].event.data.source.deliveryId = 'other' },
    f => { f.records[4].event.data.source.kind = 'user' },
    f => { f.records[0].event.data.inserted[0].source.ruleId = ' ' },
    f => { f.records.push({ type: 'event', event: { ...f.records[0].event, seq: ++f.cursor } }) },
  ]) {
    const frame = fixture()
    modify(frame)
    assert.ok(['unknown', 'partial', 'excluded', 'ambiguous'].includes(await status(frame)))
  }
  assert.equal(await status(fixture(0, 'completed', { kind: 'user' })), 'excluded')
})

test('require distinct explicitly selected UUIDs in the current local catalog', async () => {
  for (const selection of [[], [sessions[0], sessions[0]], sessions, ['webhook-chosen'], ['ordinary']]) {
    await assert.rejects(compare(selection, () => assert.fail(), new AbortController().signal), /invalid selection/)
  }
  const list = structuredClone(catalog)
  list.byId[sessions[0]].formatStatus = 'migration-required'
  list.byId[sessions[1]].parentId = 'old'
  assert.deepEqual(candidates(list, { ...spaces, archivedSessionIds: [sessions[2]] }), sessions.slice(3))
  assert.deepEqual(candidates(list, { ...spaces, state: 'loading' }), [])
})

function local() {
  const results = [], signals = [], observers = new Set()
  let reads = 0
  function subscribe(fn) { const call = () => fn(); observers.add(call); return () => observers.delete(call) }
  const gate = Promise.withResolvers()
  const api = {
    permitted: () => true,
    list: { getSnapshot: () => catalog, subscribe },
    spaces: { getSnapshot: () => spaces, subscribe }, reset: subscribe,
    watch: (_, callback) => subscribe(callback()),
    async *follow(req, signal) {
      ++reads
      signals.push(signal)
      await gate.promise
      yield fixture(sessions.indexOf(req.address.sessionId))
    },
  }
  return { api, gate, results, signals, observers, reads: () => reads,
    start: () => inspect(api, sessions.slice(0, 2), value => results.push(value)) }
}

test('when any selected grant is missing, no snapshot opens even for the other selection', async () => {
  const h = local()
  h.api.watch = (id, grant) => { if (id === sessions[0]) grant(); return () => {} }
  h.start()
  assert.equal(h.reads(), 0)
  assert.deepEqual(h.results, [null])
  assert.equal(h.observers.size, 0)
})

test('archive, disconnect or loss of a follow grant discards even an in-flight read', async () => {
  for (const event of [0, 1, 2, 3, 4]) {
    const h = local()
    const stop = h.start()
    h.api.list.getSnapshot = () => ({ ...catalog, ids: [] })
    h.api.spaces.getSnapshot = () => ({ ...spaces, archivedSessionIds: [sessions[1]] })
    ;[...h.observers][event]()
    h.gate.resolve()
    await tick()
    assert.equal(h.reads(), 1)
    assert.equal(h.signals[0].aborted, true)
    assert.deepEqual(h.results, [null])
    assert.equal(h.observers.size, 0)
    stop()
  }
})

test('grant loss after publication clears the view, no automatic read on reconnect', async () => {
  const h = local()
  h.start()
  h.gate.resolve()
  await tick()
  assert.deepEqual(h.results[0][0].duplicates, [2])
  assert.ok(h.signals.every(signal => signal.aborted))
  ;[...h.observers].at(-1)()
  assert.equal(h.results.at(-1), null)
  assert.equal(h.observers.size, 0)
  assert.equal(h.reads(), 2)
})

test('only a committed text response counts; no interrupted prefix, reasoning, attempt or tool request', async () => {
  function withOutput(content, { interrupted, reason = 'completed', eventType = 'assistant/message' } = {}) {
    const frame = fixture(0, reason)
    const message = { role: 'assistant', source: { kind: 'model' }, content }
    frame.records.splice(5, 0, { type: 'event', event: { type: eventType, seq: 5, surfaceOp: 'append',
      data: { turn: 1, step: 1, message, interrupted } } })
    ++frame.cursor
    ++frame.records[6].event.seq
    ++frame.records[7].event.seq
    return frame
  }
  const text = { type: 'text', text: 'private-output' }
  const [committed] = await run(withOutput([text]))
  assert.equal(committed.reply, 5)
  for (const frame of [withOutput([text], { interrupted: true }), withOutput([text], { reason: 'aborted' }),
    withOutput([text, { type: 'tool-call' }]), withOutput([{ type: 'reasoning', text: 'private-reasoning' }]),
    withOutput([text], { eventType: 'assistant/attempt' })]) {
    assert.equal((await run(frame))[0].reply, undefined)
  }
})

test('an empty or failed stream never fabricates a receipt or exposes the error', async () => {
  for (const follow of [async function* () {}, async function* () { throw Error('private-failure') }]) {
    const h = local()
    h.api.follow = follow
    h.start()
    await tick()
    assert.deepEqual(h.results, [null])
    assert.equal(h.observers.size, 0)
  }
})
