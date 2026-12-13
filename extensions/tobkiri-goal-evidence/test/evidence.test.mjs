import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'
import { criterion, fingerprint, judge, observe, pilot, toolName, version } from '../src/evidence.js'
import { evidenceService } from '../src/service.js'
import { currentEvidence } from '../src/current.js'

const count = { id: 'pages', requirement: 'Two chapters', fixture: 'array-count',
  field: 'chapters', expected: 2, limit: 8 }
const title = { id: 'title', requirement: 'Title', fixture: 'exact-text',
  field: 'name', expected: '見本', limit: 3 }
const human = { id: 'check', requirement: 'Visual review', fixture: 'human',
  field: '', expected: '', limit: 2 }
const v1 = '{"chapters":["a","b"]}', v2 = '{"chapters":["a"]}', v3 = '{"chapters":["c","d"]}'
const last = book => book.entries[0].trials.at(-1)

function testHost() {
  const ref = { sessionId: 'session-1', goalId: 'goal-1', revision: 4, turn: 3 }
  const agent = { id: ref.sessionId, session: { id: ref.sessionId, header: {}, seq: 29 } }
  const goal = { id: ref.goalId, revision: ref.revision, phase: 'active', roundsStarted: 1 }
  const boundary = { lastTurn: ref.turn, openTurnStartSeq: 24 }
  const state = { goal, boundary, agent, mode: 'normal', calls: [], listeners: {} }
  const context = {
    agents: { get: id => id === agent.id ? state.agent : undefined, turnBoundaryOf: () => state.boundary },
    goals: { get: () => state.goal },
    workingDirectory: { host: () => state.host },
    workspaceRegistry: { archivedSessionIds: [] },
    on(event, callback) { state.listeners[event] = callback },
    tools: {
      include(registry) { state.registry = registry },
      get(name, scope) { return state.mode === 'absent' ? undefined : state.registry.get(name, scope) },
      async execute(input) {
        assert.equal(input.log, undefined)
        assert.equal(input.agent, agent)
        assert.equal(input.calls.length, 1)
        const [call] = input.calls
        assert.equal(call.name, toolName)
        assert.equal(call.arguments, '{}')
        state.calls.push(call.id)
        const definition = state.registry.get(call.name, input.agent)
        const exec = { agent, callId: call.id, rootCallId: call.id, signal: input.signal, definition }
        if (state.mode === 'denied') return { results: [{ callId: call.id, result: { isError: true } }] }
        if (state.mode === 'forged') return { results: [{ callId: call.id, result: { isError: false, value: { proof: 'ok' } } }] }
        if (state.mode === 'race') await state.barrier
        if (state.mode === 'unauthorized') {
          await assert.rejects(definition.execute({}, { ...exec, callId: 'wrong' }), /NOT_SELECTED/)
          await assert.rejects(definition.execute({}, { ...exec, parent: {} }), /NOT_SELECTED/)
          await assert.rejects(definition.execute({ target: v1 }, exec), /NOT_SELECTED/)
        }
        const value = await definition.execute({}, exec)
        if (state.mode === 'await-receipt') {
          state.observed.resolve()
          await state.barrier
        }
        if (state.mode === 'unauthorized') await assert.rejects(definition.execute({}, exec), /NOT_SELECTED/)
        if (state.mode === 'altered') value.proof = 'mismatch'
        if (state.mode === 'revise') state.goal.revision++
        return { results: [{ callId: state.mode === 'wrong-call' ? 'wrong' : call.id, result: { isError: false, value } }] }
      },
    },
  }
  const service = evidenceService(context)
  const send = (action, signal = new AbortController().signal) => service({ ref, ...action }, signal)
  const read = () => send({ op: 'read' })
  const mutate = (book, request, signal) => send({ epoch: book.epoch, revision: book.revision, ...request }, signal)
  const prepare = (book, plan = count) => mutate(book, { op: 'prepare', plan })
  const trial = (book, text, criterionId = count.id, review = '') => mutate(book, { op: 'test', text, criterionId, review })
  return { context, state, ref, agent, service, send, read, mutate, prepare, trial }
}

test('pilot exercises a fresh positive and negative; no interpretation of dates, paths or code', () => {
  for (const plan of [count, title, { ...count, expected: 0 }, { ...count, expected: 500 }]) {
    assert.deepEqual(pilot(criterion(plan)), { verdict: 'pass', reason: 'controls', positive: 'pass', negative: 'fail' })
  }
  assert.equal(observe(count, '{}').reason, 'missing')
  assert.equal(observe(count, '{"chapters":2}').reason, 'type')
  assert.equal(observe(title, '{"name":"見本"}').verdict, 'pass')
  assert.equal(observe(title, '{"name":"見本 " }').verdict, 'fail')
  assert.equal(observe(title, '{"name":true}').verdict, 'fail')
  assert.equal(observe(human, v1).verdict, 'unknown')
  assert.equal(version('    '), null)
  assert.notEqual(version(v1), version(v1 + '\n'))
})

test('malformed or ambiguous documents never pass; plans have a finite grammar and size', () => {
  for (const input of ['', 'no', '[]', 'null', '{"chapters":[0,1],"chapters":[1,2]}',
    '{"ch\\u0061pters":[2],"chapters":[1,2]}', '{"chapters":[0,1],"n":1e999}',
    '{"chapters":' + '['.repeat(14) + ']'.repeat(14) + '}',
    '{"chapters":' + JSON.stringify(Array(2048).fill(1)) + '}']) {
    assert.equal(observe(count, input).verdict, 'unknown')
  }
  for (const change of [{ id: '../a' }, { field: 'constructor' }, { fixture: 'command' }, { command: 'no' },
    { expected: '2' }, { expected: 501 }, { limit: 0 }, { limit: 9 }, { requirement: '' }]) {
    assert.throws(() => criterion({ ...count, ...change }), /INVALID/)
  }
  assert.throws(() => version('a'.repeat(16385)), /INVALID/)
  assert.throws(() => version('\udfff'), /INVALID/)
  assert.equal(observe(count, '{"nested":{"chapters":[1,2]}}').reason, 'missing')
})

test('same open turn: old pass, current tool success but semantic fail, missing version, repair and rerun', async () => {
  const { read, prepare, trial, ref, state } = testHost()
  const book = await prepare(await read())
  const { plan, pilot: smoke } = book.entries[0]
  assert.equal(smoke.status, 'pass')
  assert.equal(judge(ref, plan, version(v1)), 'not-run')
  assert.equal(judge(ref, plan, smoke.artifactHash, smoke), 'unknown')
  const old = await trial(book, v1)
  assert.equal(last(old).status, 'pass')
  const current = await trial(old, v2)
  assert.equal(last(current).invocation, 'ok')
  assert.equal(last(current).status, 'fail')
  assert.equal(judge(ref, plan, version(v2), last(old)), 'unknown')
  const unknown = await trial(current, '')
  assert.equal(last(unknown).status, 'unknown')
  assert.equal(last(unknown).callId, null)
  const fixed = await trial(unknown, v3)
  assert.equal(last(fixed).status, 'pass')
  const rerun = await trial(fixed, v3)
  assert.equal(last(rerun).status, 'pass')
  assert.notEqual(last(fixed).callId, last(rerun).callId)
  assert.equal(last(fixed).artifactHash, last(rerun).artifactHash)
  assert.equal(new Set(state.calls).size, 5)
  assert(rerun.entries[0].trials.every(row => row.turn === 3 && row.open && row.cursor === 29 && row.round === 1))
})

test('mismatched attempt, call, version, session, observation, plan or goal cannot certify a condition', async () => {
  const { read, prepare, trial, ref } = testHost()
  const updated = await trial(await prepare(await read()), v1)
  const attempt = last(updated)
  const plan = updated.entries[0].plan
  const hash = version(v1)
  assert.equal(judge(ref, plan, hash, attempt), 'pass')
  for (const patch of [{ attemptId: 'trial-other' }, { callId: 'call-other' }, { criterionId: 'other' },
    { artifactHash: null }, { sessionId: 'other' }, { goalId: 'other' }, { revision: 1 }, { turn: 1 },
    { planHash: 'other' }, { proof: null }, { invocation: 'unverified' }, { tool: 'other' }, { observation: null }]) {
    assert.equal(judge(ref, plan, hash, { ...attempt, ...patch }), 'unknown')
  }
  const inconsistent = { ...attempt, observation: { verdict: 'pass', reason: 'count', count: 55 } }
  inconsistent.proof = fingerprint(inconsistent)
  assert.equal(judge(ref, plan, hash, inconsistent), 'unknown')
  assert.equal(judge(ref, criterion({ ...count, expected: 3 }), hash, attempt), 'unknown')
  assert.equal(judge(ref, plan, null, attempt), 'unknown')
})

test('blocked, missing and mismatched dispatch are unknown even after an earlier pass for the same bytes', async () => {
  for (const mode of ['denied', 'absent', 'forged', 'wrong-call', 'altered']) {
    const { state, prepare, trial, read } = testHost()
    const old = await trial(await prepare(await read()), v1)
    state.mode = mode
    const result = await trial(old, v1)
    assert.equal(last(result).status, 'unknown')
    assert.equal(last(result).proof, null)
    assert.equal(last(result).observation.reason, 'tool')
  }
})

test('a failed pilot cannot authorize an artifact run, or be retried with a new condition under the same ID', async () => {
  const { state, prepare, trial, read } = testHost()
  state.mode = 'absent'
  const book = await prepare(await read())
  assert.equal(book.entries[0].pilot.status, 'unknown')
  state.mode = 'normal'
  await assert.rejects(trial(book, v1), /PILOT/)
  await assert.rejects(prepare(book, { ...count, expected: 1 }), /DUPLICATE/)
  assert.equal(state.calls.length, 0)
})

test('no visible tool for the idle Agent, no nested, guessed or second use; no raw payload in receipts', async () => {
  const { state, agent, prepare, trial, read } = testHost()
  assert.deepEqual(state.registry.getAll(agent), [])
  const definition = state.registry.get(toolName)
  await assert.rejects(definition.execute({}, { agent }), /NOT_SELECTED/)
  state.mode = 'unauthorized'
  const book = await trial(await prepare(await read()), '{"chapters":["private-example",2]}')
  assert.equal(last(book).status, 'pass')
  assert(!JSON.stringify(book).includes('private-example'))
  assert.equal(state.registry.get(toolName, agent), undefined)
  await assert.rejects(definition.execute({}, { agent, callId: last(book).callId }), /NOT_SELECTED/)
})

test('human review stores a bounded note for the version, never substitutes for a real check', async () => {
  const { read, prepare, trial, state } = testHost()
  const initial = await prepare(await read(), human)
  assert.equal(initial.entries[0].pilot, null)
  await assert.rejects(trial(initial, v1, 'check', ' '), /INVALID/)
  const reviewed = await trial(initial, v1, 'check', 'Check the actual view')
  assert.equal(last(reviewed).status, 'unknown')
  assert.equal(last(reviewed).observation.note, 'Check the actual view')
  assert.equal(last(reviewed).artifactHash, version(v1))
  assert.equal(state.calls.length, 0)
})

test('criterion limits, stale copies, cancellation, remote/archived Sessions and Goal changes fail closed', async () => {
  const { state, context, prepare, read, trial, send } = testHost()
  const book = await prepare(await read(), { ...count, limit: 1 })
  const updated = await trial(book, v1)
  await assert.rejects(trial(book, v1), /CONFLICT/)
  await assert.rejects(trial(updated, v1), /LIMIT/)
  await assert.rejects(send({ op: 'read' }, AbortSignal.abort()), /abort/i)
  state.host = 'remote'
  await assert.rejects(read(), /SESSION/)
  state.host = undefined
  context.workspaceRegistry.archivedSessionIds.push(state.agent.id)
  await assert.rejects(read(), /SESSION/)
  context.workspaceRegistry.archivedSessionIds.length = 0
  state.goal.phase = 'complete'
  await assert.rejects(read(), /STALE/)
  state.goal.phase = 'active'
  state.boundary.lastTurn++
  await assert.rejects(read(), /STALE/)
  state.boundary.lastTurn--
  state.goal.revision++
  await assert.rejects(read(), /STALE/)
})

test('concurrent submissions cannot skip budget or expose pending records; Goal edited in flight loses result', async () => {
  const { prepare, read, trial, state, ref } = testHost()
  const book = await prepare(await read())
  const { resolve, promise } = Promise.withResolvers()
  state.barrier = promise
  state.mode = 'race'
  const pending = trial(book, v1)
  await assert.rejects(trial(book, v1), /BUSY/)
  await assert.rejects(read(), /BUSY/)
  resolve()
  const next = await pending
  state.mode = 'revise'
  await assert.rejects(trial(next, v2), /STALE/)
  ref.revision++
  assert.equal((await read()).entries.length, 0)
})

test('cancellation after local observation cannot leave a positive observation or proof in the book', async () => {
  const { read, prepare, trial, mutate, state, ref } = testHost()
  const previous = await trial(await prepare(await read()), v1)
  const controller = new AbortController()
  const receipt = Promise.withResolvers()
  state.observed = Promise.withResolvers()
  state.barrier = receipt.promise
  state.mode = 'await-receipt'
  const running = mutate(previous, { op: 'test', criterionId: count.id, text: v1, review: '' }, controller.signal)
  await state.observed.promise
  controller.abort()
  receipt.resolve()
  await assert.rejects(running, /abort/i)
  const book = await read()
  assert.equal(book.entries[0].trials.length, 2)
  assert.equal(last(book).status, 'unknown')
  assert.equal(last(book).invocation, 'unverified')
  assert.deepEqual({ observation: last(book).observation, proofRetained: last(book).proof !== null },
    { observation: { verdict: 'unknown', reason: 'cancelled' }, proofRetained: false })
  assert.deepEqual(currentEvidence(book.entries[0], ref, version(v1)), { status: 'unknown', why: 'cancelled' })
  assert.equal(judge(ref, book.entries[0].plan, version(v1), last(book)), 'unknown')
  assert.equal(book.entries[0].trials[0].status, 'pass')
})

test('the panel compares the latest attempt only; accepted tool output is distinct from the condition result', async () => {
  const { read, prepare, trial, ref, state } = testHost()
  const classify = (book, text) => currentEvidence(book.entries[0], ref, version(text))
  const initial = await prepare(await read())
  assert.deepEqual(classify(initial, v1), { status: 'not-run', why: 'pending' })
  const old = await trial(initial, v1)
  assert.deepEqual(classify(old, v1), { status: 'pass', why: 'checked' })
  const changed = await trial(old, v2)
  assert.deepEqual(classify(changed, v1), { status: 'not-run', why: 'other-version' })
  assert.deepEqual(classify(changed, v2), { status: 'fail', why: 'checked' })
  const unclear = await trial(changed, '{')
  assert.equal(last(unclear).invocation, 'ok')
  assert.deepEqual(classify(unclear, '{'), { status: 'unknown', why: 'unreadable' })
  const repaired = await trial(unclear, v3)
  assert.deepEqual(classify(repaired, ''), { status: 'unknown', why: 'no-version' })
  assert.equal(classify(repaired, v3).status, 'pass')
  for (const patch of [{ callId: null }, { attemptId: null }, { proof: null }, { invocation: 'unverified' },
    { sessionId: 'another' }, { goalId: 'another' }, { revision: 999 }, { kind: 'pilot' },
    { observation: { verdict: 'unknown', reason: 'tool' } }]) {
    const incomplete = structuredClone(repaired)
    Object.assign(last(incomplete), patch)
    assert.equal(classify(incomplete, v3).status, 'unknown')
  }
  state.mode = 'denied'
  assert.deepEqual(classify(await trial(repaired, v3), v3), { status: 'unknown', why: 'tool' })
})

test('interrupted pilot and superseded turn leave no certifying receipt even after a re-read', async () => {
  for (const isPilot of [true, false]) {
    const { state, read, prepare, mutate, ref } = testHost()
    const book = isPilot ? await read() : await prepare(await read())
    const barrier = Promise.withResolvers()
    state.observed = Promise.withResolvers()
    state.barrier = barrier.promise
    state.mode = 'await-receipt'
    const running = isPilot ? prepare(book) : mutate(book, { op: 'test', criterionId: count.id, text: v1, review: '' })
    await state.observed.promise
    state.boundary.lastTurn++
    barrier.resolve()
    await assert.rejects(running, /STALE/)
    ref.turn++
    const result = await read()
    const record = isPilot ? result.entries[0].pilot : last(result)
    assert.equal(record.status, 'unknown')
    assert.equal(record.proof, null)
    assert.equal(record.invocation, 'unverified')
    assert.deepEqual(record.observation, { verdict: 'unknown', reason: 'stale' })
    assert.equal(currentEvidence(result.entries[0], ref, version(v1)).why, isPilot ? 'pilot' : 'previous-turn')
  }
})

test('human checks remain pending; another turn or a fresh service cannot inherit success', async () => {
  const { state, read, trial, prepare, ref, agent } = testHost()
  const passed = await trial(await prepare(await read()), v1)
  const both = await trial(await prepare(passed, human), v1, human.id, 'Manual check pending')
  assert.deepEqual(currentEvidence(both.entries[1], ref, version(v1)), { status: 'unknown', why: 'review' })
  state.boundary.lastTurn++
  ref.turn++
  const next = await read()
  assert.deepEqual(currentEvidence(next.entries[0], ref, version(v1)), { status: 'not-run', why: 'previous-turn' })
  state.listeners['agent/disposed']({ agent })
  assert.deepEqual((await read()).entries, [])
  const fresh = testHost()
  const book = await fresh.read()
  assert.deepEqual(book.entries, [])
  assert.notEqual(book.epoch, passed.epoch)
  await assert.rejects(fresh.trial(passed, v1), /CONFLICT/)
  assert.equal(fresh.state.calls.length, 0)
})

test('authenticated route accepts only same-origin owner POST; no request selects a command or supplies evidence', async () => {
  const { context, ref, state } = testHost()
  let route
  const origin = 'http://127.0.0.1:5678'
  context.inject = (_, fn) => fn(context)
  context.effect = fn => fn()
  context.webServer = { getOrigin: () => origin, register: entry => { route = entry } }
  apply(context)
  assert.equal(route.auth, 'required')
  async function request({ body = JSON.stringify({ op: 'read', ref }), kind = 'owner', method = 'POST',
    url = origin, address = '127.0.0.1', type = 'application/json' } = {}) {
    const req = Readable.from([Buffer.from(body)])
    Object.assign(req, { method, headers: { origin: url, 'content-type': type }, socket: { remoteAddress: address } })
    const res = { once() {}, writeHead(code, headers) { this.code = code; this.headers = headers }, end(s) { this.data = JSON.parse(s) } }
    await route.handler(req, res, { signal: new AbortController().signal, principal: { kind } })
    assert.equal(res.headers['Cache-Control'], 'no-store')
    return res.code
  }
  assert.equal(await request(), 200)
  assert.equal(await request({ kind: 'guest' }), 403)
  assert.equal(await request({ address: '192.0.2.1' }), 403)
  assert.equal(await request({ url: 'https://example.invalid' }), 403)
  assert.equal(await request({ type: 'text/plain' }), 415)
  assert.equal(await request({ method: 'GET' }), 405)
  assert.equal(await request({ body: 'a'.repeat(40961) }), 413)
  assert.equal(await request({ body: JSON.stringify({ ref, op: 'read', evidence: 'pass' }) }), 400)
  assert.equal(await request({ body: JSON.stringify({ ref, op: 'command' }) }), 400)
  assert.equal(state.calls.length, 0)
})
