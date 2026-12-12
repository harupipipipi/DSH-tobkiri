import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { name, projection, reading } from '../clock.js'
import { apply } from '../index.js'

const root = { agentPreset: name, isSeeded: false }
const end = Date.parse('2030-11-03T01:30:00-04:00')
const hour = 3600000
const user = () => ({
  role: 'user', id: randomUUID(), source: { kind: 'user', rpcId: randomUUID(), clientTimeZone: 'untrusted value' },
  get content() { throw Error('Prompt body must not be accessed') },
})
const response = [{ type: 'text', text: 'Synthetic response' }]
const turn = { turn: 1 }
const step = { ...turn, step: 1 }

function log() {
  let state = projection.init(root, 0)
  const emit = (type, data, time = end) => { state = projection.apply(state, { type, data, time }) }
  const insert = (message, at, props) => emit('agent/inbox/spliced',
    { target: 'next-turn', start: 0, inserted: [message], ...props }, at)
  const answer = (content = response, interrupted = false, position = step) =>
    emit('assistant/message', { ...position, interrupted, message: {
      role: 'assistant', source: { kind: 'model' }, content,
    } }, end - 1500)
  function begin() {
    const first = user()
    insert(first, end - 5000)
    emit('turn/start', turn)
    emit('step/start', step)
    emit('user/message', first)
  }
  function finish(kind = 'completed', position = step) {
    emit('step/end', position)
    emit('turn/end', { turn: position.turn, reason: { kind } })
  }
  function complete() { begin(); answer(); finish() }
  function next(ms = hour) {
    const message = user()
    insert(message, end + ms)
    emit('turn/start', { turn: 2 })
    emit('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [], removedCount: 1 }, end + ms + 5 * hour)
    return message
  }
  function reboot() { state = projection.stateSchema.parse(JSON.parse(JSON.stringify(state))) }
  return { emit, insert, answer, begin, finish, complete, next, reboot, get state() { return state } }
}

test('millisecond threshold uses actual accepted time, never the claim or preparation clock', () => {
  for (const ms of [-1, 0, 3599000, 3599999, 3600000, 3600001, 6 * hour, 35 * hour + 975]) {
    const l = log()
    l.complete()
    l.reboot()
    const input = l.next(ms)
    l.reboot()
    const text = reading(l.state, 2, [input], [input])
    if (ms < hour) assert.equal(text, undefined)
    else {
      assert.equal(text, 'previous_completed_at: 2030-11-03T05:30:00.000+00:00\nuser_accepted_at: '
        + new Date(end + ms).toISOString().replace('Z', '+00:00') + '\nelapsed_seconds: ' + (ms / 1000))
    }
    assert.ok(!JSON.stringify(l.state).includes('untrusted'))
    assert.ok(!JSON.stringify(l.state).includes('Synthetic'))
  }
})

test('fall-back: identical local clock labels with different offsets still span an hour', () => {
  const l = log()
  l.complete()
  const input = l.next(Date.parse('2030-11-03T01:30:00-05:00') - end)
  assert.match(reading(l.state, 2, [input], [input]), /elapsed_seconds: 3600$/)
})

test('completed alone, absent steps, missing step endings and system-only work prove no answer', () => {
  for (const make of [
    l => { l.emit('turn/start', turn) },
    l => { l.begin(); l.answer() },
    l => { l.emit('turn/start', turn); l.emit('step/start', step); l.answer(); l.emit('step/end', step) },
  ]) {
    const l = log()
    make(l)
    l.emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
    assert.equal(l.state.completed, null)
  }
})

test('tool output, interrupted answers, empty anchors, unfinished and unsuccessful turns are not completions', () => {
  for (const kind of ['error', 'interrupted', 'aborted', 'blocked', 'max-tokens']) {
    const l = log()
    l.begin(); l.answer(); l.finish(kind)
    assert.equal(l.state.completed, null)
  }
  for (const produce of [
    l => l.answer([], false),
    l => l.answer([{ type: 'text', text: '' }]),
    l => l.answer(response, true),
    l => l.answer([...response, { type: 'tool-call' }]),
    l => { l.answer(); l.emit('tool/result', {}) },
    l => l.emit('assistant/attempt', {}),
  ]) {
    const l = log()
    l.begin(); produce(l); l.finish()
    assert.equal(l.state.completed, null)
  }
})

test('only the final step with an assistant answer can establish the baseline', () => {
  const l = log()
  l.begin()
  l.answer([{ type: 'tool-call' }])
  l.emit('tool/result', {})
  l.emit('step/end', step)
  const last = { ...turn, step: 2 }
  l.emit('step/start', last)
  l.answer(response, false, last)
  l.finish('completed', last)
  assert.equal(l.state.completed, end)
  const m = log()
  m.begin(); m.answer(); m.emit('step/end', step)
  m.emit('step/start', last); m.finish('completed', last)
  assert.equal(m.state.completed, null)
})

test('a message queued before completion never gains a gap on later dequeue or reordering', () => {
  const l = log()
  l.begin()
  const input = user()
  l.insert(input, end - 1)
  l.answer(); l.finish()
  l.insert(input, end + 2 * hour)
  l.emit('turn/start', { turn: 2 })
  assert.equal(reading(l.state, 2, [input], [input]), undefined)
})

test('only one exact owner RPC claimed and admitted, no replacement, cancellation or duplicate source', () => {
  for (const source of [{ kind: 'user' }, { kind: 'retry' }, { kind: 'schedule' }, { kind: 'webhook' },
    { kind: 'user', rpcId: randomUUID(), principal: { kind: 'other' } }]) {
    const l = log()
    l.complete()
    const input = { role: 'user', id: randomUUID(), source }
    l.insert(input, end + hour)
    l.emit('turn/start', { turn: 2 })
    assert.equal(reading(l.state, 2, [input], [input]), undefined)
  }
  const l = log()
  l.complete()
  const input = l.next()
  for (const other of [[], [user()], [input, user()], [input, { source: { kind: 'time-context' } }],
    [input, { source: { kind: name } }], [input, { source: { kind: 'retry' } }]]) {
    assert.equal(reading(l.state, 2, [input], other), undefined)
  }
  assert.equal(reading(l.state, 2, [], [input]), undefined)
  l.emit('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [], removedCount: 1, outcome: 'canceled' })
  assert.equal(reading(l.state, 2, [input], [input]), undefined)
})

test('returned unopened claim uses original receipt; once step opens, even a replay cannot re-add it', () => {
  const l = log()
  l.complete()
  const input = l.next()
  l.emit('turn/end', { turn: 2, reason: { kind: 'interrupted' } })
  l.reboot()
  l.insert(input, end + 9 * hour)
  l.emit('turn/start', { turn: 3 })
  assert.match(reading(l.state, 3, [input], [input]), /elapsed_seconds: 3600$/)
  l.emit('step/start', { turn: 3, step: 1 })
  l.reboot()
  assert.equal(reading(l.state, 3, [input], [input]), undefined)
})

test('ignore inherited histories and other presets; clear state on preset change', () => {
  for (const [header, inherited] of [[{ ...root, origin: 'subagent' }, 0],
    [{ ...root, isSeeded: true }, 2], [{ ...root, parentSession: 'other' }, 0], [root, 1]]) {
    assert.equal(projection.init(header, inherited), null)
  }
  const l = log()
  l.complete()
  l.emit('agent-preset/selected', { agentPreset: 'standard' })
  assert.equal(l.state, 'off')
  l.emit('agent-preset/selected', { agentPreset: name })
  assert.equal(l.state.completed, null)
})

test('pre-step checks durable participation, stale state, caller cancellation and exact mode; no other fields', async () => {
  const l = log()
  l.complete()
  const input = l.next()
  const accepted = { kind: 'enter', messages: [input] }
  const agent = { session: {} }
  const signal = new AbortController().signal
  const invoke = async (flush, modules = [name], more = {}, result = accepted) => {
    let listener
    const ctx = {
      sessionProjections: { register: () => ({ stateOf: () => l.state }) },
      agentPresets: { inspectCompositions: () => [{ id: name, modules: modules.map(moduleName => ({ moduleName })) }] },
      loader: { entries: () => [] }, fiber: { assertActive() {} },
      sessions: { flush, get: () => agent.session }, on: (type, fn) => { assert.equal(type, 'agent/pre-step'); listener = fn },
    }
    await apply(ctx)
    return listener({ agent, turn: 2, step: 1, messages: [input], signal, ...more }, async () => result)
  }
  const yes = async () => true
  const result = await invoke(yes)
  assert.equal(result.messages[0], input)
  assert.equal(accepted.messages.length, 1)
  assert.equal(result.messages[1].source.kind, name)
  assert.equal(result.messages[1].content[0].text, '<system-reminder>\nprevious_completed_at: 2030-11-03T05:30:00.000+00:00\nuser_accepted_at: 2030-11-03T06:30:00.000+00:00\nelapsed_seconds: 3600\n</system-reminder>')
  assert.equal(await invoke(async () => false), accepted)
  await assert.rejects(invoke(async () => { throw Error('checkpoint failed') }), /checkpoint failed/)
  assert.equal(await invoke(yes, [name, '@deepseek-ai/dsh-time-context']), accepted)
  assert.equal(await invoke(yes, [name], { step: 2 }), accepted)
  assert.equal(await invoke(yes, [name], { signal: AbortSignal.abort() }), accepted)
  const reject = { kind: 'reject' }
  assert.equal(await invoke(yes, [name], {}, reject), reject)
  assert.equal(await invoke(async () => { l.emit('step/start', { turn: 2, step: 1 }); return true }), accepted)
})
