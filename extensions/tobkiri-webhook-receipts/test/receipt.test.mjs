import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { candidates, compare, inspect } from '../src/receipt.js'
import { sessions, fixture, spaces, catalog, output, finish } from './fixture.mjs'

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
    input: 4, end: 9, cursor: 9, duplicates: [], siblings: [] })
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
  original.records.at(-1).event.data.turn = 1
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
    f => { f.records.at(-2).event.data.step++ }, f => { f.records[2].event.data.removedCount = 2 },
    f => {
      f.records.splice(3, 0, structuredClone(f.records[2]))
      f.records.forEach((r, i) => { r.event.seq = i })
      ++f.cursor
    },
    f => { f.records[4].event.data.content[0].text = 'other' },
    f => { f.records[4].event.data.id = 'other' },
    f => { f.records[4].event.data.source.deliveryId = 'other' },
    f => { f.records[4].event.data.source.summary = 'other' },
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

const text = { type: 'text', text: 'private-output' }
function withOutput(content = [text], index = 0) {
  const frame = fixture(index)
  frame.records[7].event.data = output(content)
  return frame
}

function insert(frame, at, ...events) {
  frame.records.splice(at, 0, ...events.map(event => ({ type: 'event', event: { time: 1, ...event } })))
  frame.records.forEach((r, i) => { r.event.seq = i })
  frame.cursor = frame.records.length - 1
}

function failedAttempt() {
  const failure = finish('error')
  failure.chunk.reason.failure = { code: 'UNKNOWN', message: 'private-error' }
  return { type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [failure] } }
}

test('only a committed text response counts; no interrupted prefix, reasoning, attempt or tool request', async () => {
  const [committed] = await run(withOutput([text]))
  assert.equal(committed.reply, 7)
  const aborted = withOutput()
  aborted.records[7].event.data.interrupted = true
  aborted.records.at(-1).event.data.reason = { kind: 'aborted', reason: { kind: 'user' } }
  assert.equal(await status(aborted), 'aborted')
  const reasoning = withOutput([{ type: 'reasoning', text: 'private-reasoning' }])
  assert.equal(await status(reasoning), 'completed')
  for (const frame of [aborted, reasoning, withOutput([text, { type: 'tool-call' }])]) {
    assert.equal((await run(frame))[0].reply, undefined)
  }
})

test('a nominal completed close cannot settle an attempt, cap, or a later steering instruction', async () => {
  const [normal, attempt, capped, steered] = [0, 1, 2, 3].map(i => withOutput([text], i))
  attempt.records[7].event = { ...failedAttempt(), seq: 7, time: 1 }
  capped.records[7].event.data.stream[1] = finish('max-tokens')
  const steer = { role: 'user', source: { kind: 'user' }, id: 'opaque-steer', content: [text] }
  const splice = { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [steer] } }
  insert(steered, 7, splice)
  const step2 = { turn: 1, step: 2 }
  insert(steered, 10,
    { type: splice.type, data: { target: 'next-step', start: 0, inserted: [], removedCount: 1 } },
    { type: 'step/start', data: step2 }, { type: 'user/message', data: steer, surfaceOp: 'append' },
    { type: 'assistant/message', data: output([text], 2), surfaceOp: 'append' }, { type: 'step/end', data: step2 })
  const [good, ...unclear] = await run(normal, attempt, capped, steered)
  assert.equal(good.status, 'completed')
  assert.equal(good.reply, 7)
  for (const r of unclear) {
    assert.equal(r.status, 'unknown')
    assert.equal(r.reply, undefined)
    assert.deepEqual([r.inbox, r.start, r.claim, r.input, r.end], [0, 1, 2, 4, r.cursor])
  }
})

test('do not infer a clean stop or output from missing, contradictory, or reordered evidence', async () => {
  for (const change of [
    (d, f) => { f.records.splice(7, 1); insert(f, 0) },
    d => { d.interrupted = true }, d => { delete d.stream }, d => { d.stream.pop() },
    d => { d.stream.shift() }, d => { d.stream[1].chunk.reason.failure = { code: 'UNKNOWN' } },
    d => { d.stream[0] = { type: 'text-chunks', texts: [] } }, d => { d.stream.unshift({ type: 'unknown' }) },
    d => { d.stream.push(finish('stop')) }, d => { d.stream.push({ type: 'chunk', chunk: { type: 'usage' } }) },
    d => { d.stream[1] = finish('aborted') }, d => { d.stream[1] = finish('unsupported') },
    d => { d.message.source.model = 'different' }, d => { delete d.message.id },
    (d, f) => { f.records[5].event.data.header.config.provider = 'different' },
    (d, f) => { f.records[6].event.data.model = 'different' },
    (d, f) => { f.records[7].event.surfaceOp = { op: 'replace', startSeq: 4, endSeq: 4 } },
    (d, f) => { f.records.at(-1).event.data.reason.error = { message: 'private-error' } },
    (d, f) => insert(f, 8, failedAttempt()),
    (d, f) => insert(f, 8, structuredClone(f.records[7].event)),
  ]) {
    const frame = withOutput()
    change(frame.records[7].event.data, frame)
    const [result] = await run(frame)
    assert.equal(result.status, 'unknown')
    assert.equal(result.reply, undefined)
  }
})

test('a different message substituted after the claim is not the webhook input or its reply', async () => {
  const frame = withOutput()
  frame.records[4].event.data = { role: 'user', source: { kind: 'user' }, id: 'opaque-new', content: [text] }
  const [r] = await run(frame)
  assert.equal(r.status, 'notEntered')
  assert.deepEqual([r.inbox, r.claim, r.input, r.reply, r.end], [0, 2, undefined, undefined, 9])
})

test('a later turn is not a continuation of a settled webhook response', async () => {
  const frame = withOutput()
  const next = { turn: 2, step: 1 }
  insert(frame, 10, { type: 'turn/start', data: { turn: 2 } }, { type: 'step/start', data: next },
    { type: 'user/message', data: { role: 'user', id: 'opaque-new', source: { kind: 'user' }, content: [text] },
      surfaceOp: 'append' },
    { type: 'assistant/message', data: { ...output([text]), ...next }, surfaceOp: 'append' },
    { type: 'step/end', data: next }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  const [r] = await run(frame)
  assert.equal(r.status, 'completed')
  assert.deepEqual([r.reply, r.end, r.cursor], [7, 9, 15])
  frame.records[13].event.data.turn = 1
  assert.equal(await status(frame), 'ambiguous')
})

test('runtime context and a failed retry before a real stop do not hide a valid receipt', async () => {
  const frame = withOutput()
  frame.records[7].event.data.stream[0] = { type: 'text-chunks', index: 0, time0: 1, texts: [text.text], dt: [] }
  insert(frame, 7, failedAttempt())
  insert(frame, 5, { type: 'user/message', surfaceOp: 'append', data: {
    role: 'user', id: 'opaque-context', source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
    content: [text],
  } })
  const [receipt] = await run(frame)
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.reply, 9)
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
