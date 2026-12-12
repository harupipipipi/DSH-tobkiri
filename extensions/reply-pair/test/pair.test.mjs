import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../index.js'
import { inspect, match } from '../src/pair.js'
import { current } from '../src/view.js'

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const sessionId = 'session-' + id(100)
const messageId = id(1)
const unknown = { status: 'unknown' }
const ev = (type, data, append = false) => ({ type, data, ...(append ? { surfaceOp: 'append' } : {}) })
const log = events => events.map((e, seq) => ({ ...e, seq }))
const text = text => [{ type: 'text', text }]
function sequence(turn = 1, n = 1) {
  const msg = { id: id(n), role: 'user', source: { kind: 'user', rpcId: id(n + 1) }, content: text('same text') }
  const place = { turn, step: 1 }
  return log([
    ev('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [structuredClone(msg)] }),
    ev('turn/start', { turn }),
    ev('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
    ev('step/start', place),
    ev('user/message', msg, true),
    ev('user/message', { ...msg, id: id(n + 2), source: { kind: 'runtime-context' } }, true),
    ev('assistant/message', {
      ...place, message: { id: id(n + 3), role: 'assistant', source: { kind: 'model' }, content: text('synthetic answer') },
      stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    }, true),
    ev('step/end', { ...place }),
    ev('turn/end', { turn, reason: { kind: 'completed' } }),
  ])
}
const yes = { status: 'matched', turn: 1, startSeq: 1, answerSeq: 6, endSeq: 8, answerId: id(4) }

test('one exact adjacent admission, no message text or rpcId retained', () => {
  const records = sequence()
  const before = structuredClone(records)
  assert.deepEqual(match(records, messageId), yes)
  assert.deepEqual(match(records, id(20)), unknown)
  assert.deepEqual(match([...records, ...sequence(2, 10)], messageId), unknown)
  assert.deepEqual(records, before)
})

test('owner and turn claim are mandatory, including the exact admitted body', () => {
  for (const change of [
    r => { for (const msg of [r[0].data.inserted[0], r[4].data]) msg.source.principal = { kind: 'peer' } },
    r => { for (const msg of [r[0].data.inserted[0], r[4].data]) delete msg.source.rpcId },
    r => { r[0].data.target = 'next-step' },
    r => { r[2].data.outcome = 'canceled' },
    r => { r[0].data.inserted[0].content = text('old') },
    r => { r[0].data.inserted.push(structuredClone(r[4].data)) },
    r => { r[4].surfaceOp = 'replace' },
    r => { r[5].data.source = { kind: 'retry' } },
    r => { r[5].data.source = { kind: 'user', rpcId: id(52) } },
    r => { r[5].data.source = { kind: 'goal' } },
    r => { r[5].data.source = { kind: 'unknown' } },
    r => { for (const msg of [r[0].data.inserted[0], r[4].data]) msg.content.push({ type: 'image' }) },
  ]) {
    const rows = sequence()
    change(rows)
    assert.deepEqual(match(rows, messageId), unknown)
  }
})

test('missing or duplicate evidence must not bind a later answer', () => {
  for (const index of [0, 1, 2, 3, 4, 6, 7, 8]) {
    const rows = sequence()
    rows.splice(index, 1)
    assert.deepEqual(match(log([...rows, ...sequence(2, 10)]), messageId), unknown)
  }
  const events = sequence()
  events[5] = { ...events[4], seq: 5 }
  assert.deepEqual(match(events, messageId), unknown)
})

test('no completed badge during approval, error, interruption, empty turn or unfinished answer', () => {
  for (const count of [6, 7, 8]) assert.deepEqual(match(sequence().slice(0, count), messageId), unknown)
  for (const kind of ['aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked']) {
    const rows = sequence()
    rows[8].data.reason.kind = kind
    assert.equal(match(rows, messageId).status, 'not-completed')
  }
  assert.deepEqual(match(log([sequence()[1], sequence()[8]]), messageId), unknown)
  for (const change of [
    r => { r[6].data.interrupted = true },
    r => { r[6].data.message.content = text(' ') },
    r => { r[6].data.message.content.push({ type: 'tool-call' }) },
    r => { r[6].data.stream[0].chunk.reason.kind = 'length' },
    r => { r[6].data.message.source.kind = 'context' },
    r => { r[6].data.turn = 2 },
    r => { r[6].type = 'assistant/attempt' },
    r => { r[7].data.step = 3 },
    r => { r[8].seq = 10 },
  ]) {
    const rows = sequence()
    change(rows)
    assert.deepEqual(match(rows, messageId), unknown)
  }
})

test('a tool step is not the final reply, but a subsequent settled step can be', () => {
  const rows = sequence()
  const end = rows.pop()
  const next = structuredClone(rows[6])
  next.data.step = 2
  next.data.message.id = id(88)
  rows[6].data.message.content.push({ type: 'tool-call' })
  const at = { turn: 1, step: 1 }
  rows.splice(7, 0, ev('tool/call', at), ev('tool/result', at))
  const extra = structuredClone(next)
  extra.data.step = 1
  const conflicting = [...rows]
  conflicting.splice(-1, 0, extra)
  assert.deepEqual(match(log([...conflicting, end]), messageId), unknown)
  const final = { turn: 1, step: 2 }
  assert.deepEqual(match(log([...rows, end]), messageId), unknown)
  assert.equal(match(log([...rows, ev('step/start', final), next, ev('step/end', final), end]), messageId).answerId, id(88))
})

function displayed() {
  const records = log([...sequence(), ...sequence(2, 10)])
  const entries = records.map(event => ({ type: 'event', event }))
  const items = [0, 9].map(index => {
    const data = records[index + 4].data
    const final = records[index + 6]
    const tail = { branchUnavailable: false, closing: { status: 'settled',
      finalNode: { messageId: final.data.message.id, seq: final.seq } } }
    const turn = { status: 'closed', turn: index ? 2 : 1, start: records[index + 1], end: records[index + 8],
      data: { get: key => key === 'turn-tail' ? tail : undefined } }
    return { kind: 'user', visibility: 'visible', data: { messageId: data.id, source: data.source, content: data.content, seq: index + 4 },
      location: { kind: 'step', step: { step: 1 }, turn } }
  })
  return { items, nodes: { values: () => items }, window: { entries, revision: 1 } }
}

test('same text in two turns: only inspect the selected interval, not earlier message contents', () => {
  const { nodes, window } = displayed()
  assert.deepEqual(inspect(window, nodes, messageId), yes)
  const expected = { status: 'matched', turn: 2, startSeq: 10, answerSeq: 15, endSeq: 17, answerId: id(13) }
  let older = 0
  for (const entry of window.entries.slice(0, 9)) {
    Object.defineProperty(entry.event, 'data', { get() { older++; throw Error('unrelated') } })
  }
  assert.deepEqual(inspect(window, nodes, id(10)), expected)
  assert.equal(older, 0)
  const short = { entries: window.entries.slice(9) }
  assert.deepEqual(inspect(short, nodes, id(10)), expected)
  assert.deepEqual(inspect(short, nodes, messageId), unknown)
})

test('never extend, infer, or use another displayed answer on partial, stale, repeated or unconfirmed evidence', () => {
  for (const change of [
    f => f.window.entries.shift(),
    f => f.window.entries.splice(4, 1),
    f => { f.window.entries[6].type = 'transient' },
    f => { f.items[0].visibility = 'hidden' },
    f => { f.items[0].location.kind = 'session' },
    f => { f.items[0].location.turn.start = undefined },
    f => { f.items[0].location.turn.end = undefined },
    f => { f.items[0].location.turn.status = 'open' },
    f => { f.items[0].location.turn.data = f.items[1].location.turn.data },
    f => { f.items[0].location.turn.data.get('turn-tail').closing.status = 'interrupted' },
    f => { f.items[0].location.turn.data.get('turn-tail').branchUnavailable = true },
    f => { f.items[0].data.seq++ },
    f => { f.items[0].data.content = text('stale') },
    f => { f.items[1].data.messageId = messageId },
    f => { f.items[0].data.source = { kind: 'user' } },
  ]) {
    const f = displayed()
    change(f)
    assert.deepEqual(inspect(f.window, f.nodes, messageId), unknown)
  }
})

function setup() {
  const baseline = { type: 'baseline', owner: true }
  const grant = { sessionId, workspaceId: 'one', allowed: true }
  const row = { id: sessionId, blank: false, formatStatus: 'current', retainedBy: { mainView: 1 }, cwd: '/w' }
  const area = { workspaceId: 'one', sessionIds: [sessionId], path: '/w' }
  const list = { ids: [sessionId], byId: { [sessionId]: row }, phase: 'ready' }
  const workspaces = { items: [area], archivedSessionIds: [], phase: 'ready', state: 'idle', error: null }
  const snapshot = { sessionId, openState: 'open', openError: null, blank: false, subagent: null,
    removed: false, loadingOlder: false, historyLoadStatus: 'idle' }
  const source = value => ({ getSnapshot: () => value })
  let reads = 0
  const binding = { sessionId, session: source(snapshot), eventSource: { getSnapshot() { reads++; return { revision: 1 } } } }
  grant.binding = new WeakRef(binding)
  const connection = { isLoopback: true, interactions: 'answer', state: source('connected'), generation: source({ id: 1 }) }
  const scope = { sessions: { binding: () => binding, list: source(list) }, workspaces: { list: source(workspaces) },
    remote: { $host: { isLoopback: true } }, connection }
  const page = { baseline, active: () => true }
  return { area, row, list, workspaces, snapshot, scope, page, grant, binding, read: () => current(scope, page, grant),
    count: () => reads }
}

test('no event-window read on denied or unknown owner, scope, workspace, generation, archive, child, cold or stale binding', () => {
  try {
    for (const change of [
      f => { f.grant.allowed = false },
      f => { f.page.baseline.owner = false },
      () => { delete globalThis.__DSH_REMOTE_ACCESS__ },
      f => { globalThis.__DSH_REMOTE_ACCESS__ = { ...f.page.baseline } },
      f => { f.page.active = () => false },
      f => { f.scope.connection.isLoopback = false },
      f => { f.scope.remote.$host.isLoopback = false },
      f => { f.scope.connection.interactions = 'observe' },
      f => { f.scope.connection.generation.getSnapshot = () => ({ id: 2 }) },
      f => { f.scope.connection.state.getSnapshot = () => 'disconnected' },
      f => { f.grant.workspaceId = 'two' },
      f => { f.area.path = '/other' },
      f => { f.workspaces.items.push({ ...f.area, workspaceId: 'two' }) },
      f => { f.workspaces.archivedSessionIds.push(sessionId) },
      f => { f.workspaces.state = 'loading' },
      f => { f.list.ids = [] },
      f => { f.list.byId.other = { ...f.row, id: 'other' } },
      f => { f.row.parentId = 'parent' },
      f => { f.row.formatStatus = undefined },
      f => { f.row.origin = 'side' },
      f => { f.row.retainedBy = { recent: 1 } },
      f => { f.snapshot.removed = true },
      f => { f.snapshot.subagent = {} },
      f => { f.snapshot.openState = 'cold' },
      f => { f.snapshot.historyLoadStatus = 'loading' },
      f => { f.binding.sessionId = 'another' },
      f => { f.grant.binding = new WeakRef({ ...f.binding }) },
      f => { f.scope.sessions.binding = () => undefined },
    ]) {
      const f = setup()
      globalThis.__DSH_REMOTE_ACCESS__ = f.page.baseline
      change(f)
      assert.equal(f.read(), undefined)
      assert.equal(f.count(), 0)
    }
    const ok = setup()
    globalThis.__DSH_REMOTE_ACCESS__ = ok.page.baseline
    assert.equal(ok.read().binding, ok.binding)
    assert.equal(ok.count(), 1)
  } finally {
    delete globalThis.__DSH_REMOTE_ACCESS__
  }
})

test('the package Host entry accesses no service and registers no route', () => {
  let access = 0
  apply(new Proxy({}, { get() { access++; throw Error('Host access') } }))
  assert.equal(access, 0)
})
