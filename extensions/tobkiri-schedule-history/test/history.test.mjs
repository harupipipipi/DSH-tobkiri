import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { history, observe, readTurn, tasks } from '../src/history.js'

const receipt = {
  id: 'task-1', targetSessionId: 'A', messageId: 'message-1',
  scheduledAt: '2026-09-10T05:00:00.000Z', deliveredAt: '2026-09-10T05:01:00.000Z',
}
const ok = value => ({ ok: true, value })
function list(records, options = {}) {
  return history(ok({ id: receipt.id, records, earlierRecordsPruned: true,
    earlierRecordsUnavailable: false, ...options }), receipt.id)
}
const event = (type, data) => ({ type, data })
const input = (id = receipt.messageId, source = 'schedule') => ({
  ...event('user/message', { id, role: 'user', source: { kind: source }, content: ['private'] }),
  surfaceOp: 'append',
})
function turn(number = 1, kind = 'completed', messages = [input()]) {
  const step = { turn: number, step: 1 }
  const events = [event('turn/start', { turn: number }), event('step/start', step), ...messages]
  if (kind) events.push(event('step/end', step),
    event('turn/end', { turn: number, reason: { kind, error: { message: 'timeout private' } } }))
  return events
}
function wire(events, first = 0, end = events.length, cursor = events.length - 1) {
  return ok({ cursor, hasMore: first > 0, records: events.slice(first, end).map((e, i) => ({
    type: 'event', event: { ...e, seq: first + i },
  })) })
}
function read(events, state, selected = receipt) {
  return readTurn({
    events(request) {
      assert.deepEqual(request, { address: { kind: 'session', sessionId: selected.targetSessionId }, maxMessages: 64 })
      return wire(events)
    },
    state(request) {
      assert.deepEqual(request, { sessionId: selected.targetSessionId })
      return ok(state)
    },
  }, selected, new AbortController().signal)
}

test('drop task instructions, receipt prompts and execution flags; reject a mismatched page', () => {
  const items = [{ id: receipt.id, title: 'Nightly', executionActive: true, prompt: 'private' }]
  assert.deepEqual(tasks(ok({ items, offset: 0, total: 2 }), 0),
    { items: [{ id: receipt.id, title: 'Nightly' }], offset: 0, more: true })
  assert.throws(() => tasks(ok({ items, offset: 2, total: 5 }), 0))
  assert.throws(() => list([], { id: 'other' }))
  assert.throws(() => list([], { code: 'schedule_not_found' }))
  const page = list([{ ...receipt, prompt: 'private' }], { nextBefore: receipt.messageId })
  assert.deepEqual(page.rows, [receipt])
  assert(page.pruned && !page.missing && page.before === receipt.messageId)
  assert.throws(() => list([receipt], { nextBefore: 'another-id' }))
})

test('a repeated same-task message is never attributable, even when the projected fields agree', () => {
  const other = { ...receipt, messageId: 'message-2' }
  assert.deepEqual(list([receipt, other]).rows, [receipt, other])
  for (const fields of [{}, { prompt: 'private' }, { targetSessionId: 'B' },
    { deliveredAt: receipt.scheduledAt }, { deliveredAt: '' }, { id: 'wrong' }]) {
    const second = { ...receipt, ...fields }
    assert.deepEqual(list([receipt, second, other]).rows, [null, null, other])
    assert.deepEqual(list([second, receipt]).rows, [null, null])
  }
  for (const fields of [{ id: 'wrong' }, { deliveryId: 'unknown' }, { deadline: 1 }, { owner: 'other' }]) {
    assert.deepEqual(list([{ ...receipt, ...fields }]).rows, [null])
  }
  for (const field of Object.keys(receipt).filter(key => key !== 'id')) {
    assert.deepEqual(list([{ ...receipt, [field]: '' }]).rows, [null])
  }
})

test('cross-page duplicates stay ambiguous on navigation back; a normal page revisit is safe', () => {
  const older = { ...receipt, messageId: 'older' }
  const edge = { ...receipt, messageId: 'edge' }
  const page = (records, cursor, previous, id = receipt.id) => history(ok({
    id, records, earlierRecordsPruned: false, earlierRecordsUnavailable: false,
  }), id, cursor, previous)
  const first = page([receipt, edge])
  const normal = page([older], 'edge', first)
  assert.deepEqual(page([receipt, edge], undefined, normal).rows, [receipt, edge])
  const collision = page([receipt, edge, older], 'edge', first)
  assert.deepEqual(collision.rows, [null, null, older])
  assert.deepEqual(page([receipt, edge], undefined, collision).rows, [null, null])
  const unrelated = { ...receipt, id: 'other' }
  assert.deepEqual(page([unrelated], undefined, collision, unrelated.id).rows, [unrelated])
})

test('same shared delivery remains a separate receipt for each scheduled task', async () => {
  const second = { ...receipt, id: 'second' }
  const result = history(ok({ id: 'second', records: [second],
    earlierRecordsPruned: false, earlierRecordsUnavailable: true }), 'second')
  assert(result.missing)
  assert.notEqual(result.rows[0].id, receipt.id)
  const batch = turn(1, 'completed', [input('unrelated', 'user'), input()])
  assert.equal((await read(batch, null, second)).turn, 1)
  assert.equal((await read(batch)).turn, 1)
})

test('delivery alone, inbox splice, text/time coincidence and unrelated activity do not imply acceptance', async () => {
  for (const events of [[], [event('agent/inbox/spliced', { messages: [input().data] })],
    turn(1, 'completed', [input('different')])]) {
    const result = await read(events, { active: true, running: true, cursor: events.length - 1 })
    assert.equal(result.status, 'unconfirmed')
    assert.equal(result.turn, undefined)
  }
})

test('pin the matching step/turn, not a later successful one; return only safe evidence', async () => {
  const events = [...turn(1, 'aborted'), ...turn(2, 'completed', [input('later', 'user')])]
  assert.deepEqual(await read(events),
    { status: 'aborted', turn: 1, step: 1, start: 0, input: 2, end: 4, cursor: 9 })
  for (const kind of ['completed', 'error', 'blocked', 'interrupted', 'forked', 'max-tokens', 'future']) {
    const result = await read(turn(1, kind))
    assert.equal(result.status, kind === 'future' ? 'unknown' : kind)
    assert.doesNotMatch(JSON.stringify(result), /private|timeout/)
  }
})

test('accepted versus running requires a live, running Agent at the exact open cut', async () => {
  const open = turn(1, null)
  const active = { cursor: 2, active: true, running: true, queue: ['private'], pendingInput: [] }
  for (const state of [undefined, { ...active, active: false }, { ...active, running: false }, { ...active, cursor: 3 }]) {
    assert.equal((await read(open, state)).status, 'accepted')
  }
  const result = await read(open, active)
  assert.equal(result.status, 'running')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('pending approval or question takes precedence over running at the exact open cursor only', async () => {
  const open = turn(1, null)
  const sample = { cursor: 2, active: true, running: true, pendingInput: ['approval'] }
  for (const pendingInput of [['approval'], ['question'], ['other'], ['approval', 'other']]) {
    for (const running of [false, true]) {
      const hit = await read(open, { ...sample, pendingInput, running })
      assert.equal(hit.status, 'waiting')
      assert.doesNotMatch(JSON.stringify(hit), /approval|question|other|pendingInput/)
    }
  }
  for (const patch of [{ cursor: 3 }, { active: false }, { pendingInput: undefined },
    { pendingInput: 'approval' }, { pendingInput: ['unsupported'] }]) {
    assert.equal((await read(open, { ...sample, ...patch })).status, 'accepted')
  }
  const later = [...turn(1, 'error'), ...turn(2, null, [input('later')])]
  assert.equal((await read(later, { ...sample, cursor: later.length - 1 })).status, 'error')
})

test('matching second step must follow the first without repeating or skipping a step', async () => {
  const twoSteps = n => [
    ...turn(1, 'completed', [input('other')]).slice(0, -1),
    event('step/start', { turn: 1, step: n }), input(), event('step/end', { turn: 1, step: n }),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  assert.equal((await read(twoSteps(2))).step, 2)
  for (const n of [1, 3]) await assert.rejects(read(twoSteps(n)))
})

test('refuse ambiguous origin, duplicate IDs, steps, turns and replacement messages', async () => {
  const wrongEnd = turn()
  wrongEnd.at(-1).data.turn = 2
  for (const events of [
    turn(1, 'completed', [input(receipt.messageId, 'user')]),
    turn(1, 'completed', [{ ...input(), surfaceOp: { op: 'replace' } }]),
    turn(1, 'completed', [input(), input()]),
    [...turn(), ...turn(2)], wrongEnd, [input(), ...turn()], turn().slice(1),
    turn().filter(e => e.type !== 'step/start'),
    [...turn(1, null), ...turn(2, 'completed', [input('other')])],
  ]) await assert.rejects(read(events))
  await assert.rejects(read([], null, { ...receipt, targetSessionId: '' }))
})

test('backward paging uses an immutable cursor and checks the whole chain', async () => {
  const events = turn()
  const request = pages => readTurn({ events: spec => pages(spec) }, receipt, new AbortController().signal)
  const result = await request(({ beforeSeq, throughSeq }) => {
    if (!beforeSeq) return wire(events, 2)
    assert.equal(throughSeq, 4)
    assert.equal(beforeSeq, 2)
    return wire(events, 0, 2)
  })
  assert.equal(result.status, 'completed')
  await assert.rejects(request(q => q.beforeSeq ? wire(events, 0, 2, 5) : wire(events, 2)))
  const gap = wire(events)
  gap.value.records.splice(2, 1)
  await assert.rejects(request(() => gap))
  assert.equal((await request(() => wire(events, 0, 5, 8192))).status, 'partial')
  assert.equal((await request(q => {
    const end = q.beforeSeq ?? 5
    return wire(events, end - 1, end)
  })).status, 'partial')
})

test('67 later successes across a page boundary do not replace the first failed turn', async () => {
  const events = turn(1, 'error')
  for (let i = 2; i <= 68; i++) events.push(...turn(i, 'completed', [input('other-' + i)]))
  const requests = []
  const result = await readTurn({
    events(spec) {
      requests.push(spec)
      return spec.beforeSeq ? wire(events, 0, 20) : wire(events, 20)
    },
  }, receipt, new AbortController().signal)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].beforeSeq, 20)
  assert.equal(requests[1].throughSeq, 339)
  assert.deepEqual(result, { status: 'error', turn: 1, step: 1, start: 0, input: 2, end: 4, cursor: 339 })
})

function fixture(denied) {
  let readCount = 0, finish, active
  const revoke = new Map()
  const session = { phase: 'ready', ids: ['A'], byId: { A: { id: 'A', cwd: '/a' } } }
  const owner = { workspaceId: 'W', path: '/a', sessionIds: ['A'] }
  const workspace = { phase: 'ready', state: 'idle', archivedSessionIds: [], items: [owner] }
  let generation = { id: 1 }
  function store(getSnapshot) {
    const updates = new Set()
    return { getSnapshot, updates, notify() { for (const fn of updates) fn() },
      subscribe(fn) { updates.add(fn); return () => updates.delete(fn) } }
  }
  const api = {
    when(id, action, mount) {
      assert.equal(id, 'A')
      if (action !== denied) revoke.set(action, mount())
      return () => revoke.get(action)?.()
    },
    generation: store(() => generation), sessions: store(() => session), workspaces: store(() => workspace),
    session: { events(request, signal) {
      readCount++
      active = signal
      return new Promise(resolve => { finish = (page = wire(turn())) => resolve(page) })
    } },
  }
  const published = []
  return {
    begin: expected => observe(api, receipt, value => published.push(value), expected), published, revoke,
    finish: page => finish(page), readCount: () => readCount, aborted: () => active.aborted,
    watchers: () => api.generation.updates.size + api.sessions.updates.size + api.workspaces.updates.size,
    archive() { workspace.archivedSessionIds.push('A'); api.workspaces.notify() },
    drop() { session.ids = []; api.sessions.notify() },
    move(notify = true) { workspace.items = [{ ...owner, workspaceId: 'W2' }]; if (notify) api.workspaces.notify() },
    orphan() { workspace.items = []; api.workspaces.notify() },
    conflict() { workspace.items.push({ ...owner, workspaceId: 'W2' }); api.workspaces.notify() },
    rename() { owner.title = 'renamed'; api.workspaces.notify() },
    cwd() { session.byId.A.cwd = '/b'; api.sessions.notify() },
    offline() { generation = undefined; api.generation.notify() },
    reconnect() { generation = { id: 2 }; api.generation.notify() },
  }
}

test('closed/archived sessions, grants missing, local fallback only: no request', () => {
  for (const kind of ['session/events', 'session/state', 'archive', 'drop', 'offline', 'conflict']) {
    const f = fixture(kind)
    f[kind]?.()
    f.begin()
    assert.equal(f.readCount(), 0)
    assert.deepEqual(f.published, [{ status: 'unavailable' }])
  }
})

test('withdrawal or unmount discards in-flight answers and clears old evidence', async () => {
  for (const kind of ['session/events', 'session/state', 'archive', 'drop', 'unmount',
    'offline', 'reconnect', 'move', 'orphan', 'conflict', 'cwd']) {
    const f = fixture()
    const stop = f.begin()
    if (kind === 'unmount') stop()
    else if (kind.startsWith('session/')) f.revoke.get(kind)()
    else f[kind]()
    assert(f.aborted())
    assert.equal(f.watchers(), 0)
    f.finish()
    await tick()
    assert.deepEqual(f.published, kind === 'unmount' ? [] : [{ status: 'unavailable' }])
  }
  const f = fixture()
  f.begin()
  f.finish()
  await tick()
  assert.equal(f.published[0].status, 'completed')
  f.archive()
  assert.equal(f.published.at(-1).status, 'unavailable')
})

test('disconnect and workspace movement withdraw displayed evidence and never auto-read on recovery', async () => {
  for (const kind of ['offline', 'reconnect', 'move', 'orphan', 'conflict', 'cwd']) {
    const f = fixture()
    f.begin()
    f.finish()
    await tick()
    f.rename()
    assert.equal(f.published.at(-1).status, 'completed')
    f[kind]()
    f.reconnect()
    await tick()
    assert.deepEqual(f.published.map(x => x.status), ['completed', 'unavailable'])
    assert.equal(f.watchers(), 0)
    assert.equal(f.readCount(), 1)
  }
})

test('a row rendered in an old generation cannot inspect the new Host; directory-only sessions remain valid', async () => {
  const old = fixture()
  old.reconnect()
  old.begin(1)
  assert.equal(old.readCount(), 0)
  assert.deepEqual(old.published, [{ status: 'unavailable' }])
  const f = fixture()
  f.orphan()
  const stop = f.begin()
  f.finish()
  await tick()
  assert.equal(f.published[0].status, 'completed')
  f.move()
  assert.deepEqual(f.published.at(-1), { status: 'unavailable' })
  stop()
})

test('a membership change before a delayed subscription blocks the next page and late results', async () => {
  for (const page of [wire(turn(), 2), wire(turn(1, 'error'))]) {
    const f = fixture()
    const stop = f.begin()
    f.move(false)
    f.finish(page)
    await tick()
    assert.equal(f.readCount(), 1)
    assert.deepEqual(f.published, [{ status: 'unavailable' }])
    assert.equal(f.watchers(), 0)
    stop()
  }
})
