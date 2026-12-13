import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { domain, ledger } from '../src/ledger.js'

const root = id => ({ id, session: { id, header: { createdAt: 1000 } } })
const task = (id = 'task-1', ownerId = 'member', revision = 1) => ({ id, ownerId, revision })
const def = (name = 'Studio', roles = ['Edit', 'Review'], limit = 1) => ({ op: 'define', definition: { name, roles, limit } })
const use = team => ({ op: 'use', team: team.id })
const run = d => d.runs.at(-1)
const assigned = d => run(d).assignments.at(-1)
const last = d => assigned(d).attempts.at(-1)
const record = (d, item = d.tasks[0]) => ({ op: 'record', task: item, role: 'Edit', run: run(d).id })
const step = (d, event) => ({ op: 'step', run: run(d).id, assignment: assigned(d).id, attempt: last(d).id, event })
const conflict = message => e => e.message === message

function setup() {
  const rows = new Map()
  const listeners = new Map()
  const agents = new Map(['a', 'b', 'c'].map(id => [id, root(id)]))
  const spaces = [{ id: 'one', createdAt: 't1', sessionIds: ['a', 'b'] }, { id: 'two', createdAt: 't2', sessionIds: ['c'] }]
  const options = { allowed: true, enabled: true, archived: [], fail: false, tasks: [task(), task('task-2')] }
  const ctx = {
    on(name, callback) { listeners.set(name, callback) },
    agents, sessions: { get: id => agents.get(id)?.session },
    workspaceRegistry: { list: () => spaces, archivedSessionIds: options.archived },
    sandboxPolicy: { resolve: () => ({ mode: options.allowed ? 'workspace-write' : 'read-only' }) },
    subagents: { rootOf: agent => agent },
    agentTeams: {
      isEnabled: () => options.enabled,
      listTasks: () => options.tasks.map(item => ({ ...item, status: 'in_progress', description: 'NOT STORED' })),
    },
  }
  const table = {
    get: key => rows.get(key),
    put: async (key, value) => {
      if (options.fail) throw Error('disk')
      rows.set(key, domain.tables.books.valueSchema.parse(value))
      options.afterSave?.()
    },
  }
  let service = ledger(ctx, table)
  const list = (sessionId = 'a') => service.handle({ op: 'list', sessionId })
  const act = (d, change, sessionId = 'a') => service.handle({ sessionId, version: d.version, stamp: d.stamp, ...change })
  const start = async (limit = 1) => {
    const data = await act(await list(), def('Studio', ['Edit', 'Review'], limit))
    const chosen = await act(data, use(data.teams[0]))
    return act(chosen, record(chosen))
  }
  return { act, list, start, options, agents, rows, restart() { service = ledger(ctx, table) },
    dispose(agent) { listeners.get('agent/disposed')?.({ agent }) } }
}

test('reuse a fixed definition across distinct roots, not across workspaces; record only metadata', async () => {
  const { start, act, list, rows } = setup()
  const a = await start(2)
  const b = await list('b')
  assert.deepEqual(b.runs, [])
  assert.deepEqual((await list('c')).teams, [])
  const selected = await act(b, use(a.teams[0]), 'b')
  assert.equal(selected.teams[0].hash, a.teams[0].hash)
  assert.equal(run(selected).generation, 2)
  assert.notEqual(run(a).id, run(selected).id)
  const other = await act(selected, record(selected), 'b')
  assert.notEqual(assigned(a).id, assigned(other).id)
  assert.notEqual(last(a).id, last(other).id)
  assert.equal(other.teams[0].occupied, 2)
  assert(!JSON.stringify([...rows]).includes('NOT STORED'))
})

test('reject unsupported references, duplicate names, roles and assignment bindings', async () => {
  const { act, list, start } = setup()
  const d = await list()
  for (const change of [def('name', ['e', 'e']), def('n', ['a'], 9),
    { op: 'define', definition: { ...def().definition, profile: 'unverified' } }]) {
    await assert.rejects(act(d, change), conflict('invalid'))
  }
  const a = await start()
  await assert.rejects(act(a, def()), conflict('duplicate'))
  await assert.rejects(act(a, record(a)), conflict('duplicate'))
  await assert.rejects(act(a, { ...record(a), role: 'Unknown' }), conflict('changed'))
  await assert.rejects(act(a, record(a, task('task-2', 'other'))), conflict('changed'))
  await assert.rejects(act(a, use(a.teams[0])), conflict('pending'))
  assert.equal((await list()).version, a.version)
})

test('single Host serializes competing requests; ignored reply and fresh duplicate do not add attempts', async () => {
  const { act, list, start } = setup()
  const a = await start(2)
  const op = record(a, a.tasks[1])
  const pair = await Promise.allSettled([act(a, op), act(a, op)])
  assert.deepEqual(pair.map(p => p.status), ['fulfilled', 'rejected'])
  assert.equal(pair[1].reason.message, 'changed')
  const current = await list()
  await assert.rejects(act(current, op), conflict('duplicate'))
  assert.equal(run(current).assignments.length, 2)
})

test('lost contact and elapsed deadline keep slots until the owner acknowledges cancellation', async t => {
  let now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const { act, list, start } = setup()
  const a = await start()
  const lost = await act(a, step(a, 'lost'))
  assert.equal(assigned(lost).reason, 'lost')
  await assert.rejects(act(lost, step(lost, 'retry')), conflict('changed'))
  await assert.rejects(act(lost, step(lost, 'reported')), conflict('uncertain'))
  const stopped = await act(lost, step(lost, 'cancelled'))
  assert.equal(last(stopped).lostAt, now)
  const second = await act(stopped, step(stopped, 'retry'))
  assert.equal(assigned(second).id, assigned(a).id)
  assert.notEqual(last(second).id, last(a).id)
  await assert.rejects(act(second, step(a, 'accept')), conflict('changed'))
  now += 1800000
  const expired = await list()
  assert.equal(assigned(expired).reason, 'expired')
  await assert.rejects(act(expired, step(expired, 'accept')), conflict('uncertain'))
  now -= 1250000
  assert.equal(assigned(await list()).reason, 'expired')
  await assert.rejects(act(expired, record(expired, a.tasks[1])), conflict('limit'))
})

test('earlier task ownership cannot finish or alter a replacement assignment', async () => {
  const { act, list, start, options } = setup()
  const a = await start()
  const active = await act(a, step(a, 'accept'))
  options.tasks[0] = task('task-1', 'other', 2)
  const moved = await list()
  assert.equal(assigned(moved).reason, 'task')
  await assert.rejects(act(active, step(active, 'reported')), conflict('uncertain'))
  await assert.rejects(act(moved, record(moved)), conflict('duplicate'))
  const stopped = await act(moved, step(moved, 'cancelled'))
  const next = await act(stopped, record(stopped))
  assert.notEqual(assigned(next).id, assigned(a).id)
  await assert.rejects(act(next, step(a, 'reported')), conflict('changed'))
  const accepted = await act(next, step(next, 'accept'))
  const receipt = await act(accepted, step(accepted, 'reported'))
  assert.equal(last(receipt).phase, 'reported')
  assert.equal(receipt.teams[0].occupied, 0)
  await assert.rejects(act(receipt, step(receipt, 'retry')), conflict('changed'))
})

test('cold start with an active trial requires manual reconciliation; never infers failure or completion', async () => {
  const { act, list, start, restart, options } = setup()
  const a = await start()
  const active = await act(a, step(a, 'accept'))
  restart()
  const restored = await list()
  assert.equal(assigned(restored).reason, 'restart')
  assert.equal(last(restored).id, last(active).id)
  await assert.rejects(act(active, step(active, 'failed')), conflict('changed'))
  await assert.rejects(act(restored, step(active, 'failed')), conflict('uncertain'))
  options.tasks = []
  const missing = await list()
  assert.equal(assigned(missing).reason, 'task')
  assert.equal(missing.teams[0].occupied, 1)
})

test('explicit definition change starts a separate round; new round cannot accept an old trial', async () => {
  const { act, start } = setup()
  const first = await start()
  const changed = await act(first, def('Research'))
  await assert.rejects(act(changed, use(changed.teams[1])), conflict('pending'))
  const closed = await act(changed, step(changed, 'failed'))
  const second = await act(closed, use(closed.teams[1]))
  assert.equal(second.runs.length, 2)
  assert.equal(second.runs[0].team, first.teams[0].id)
  assert.equal(run(second).team, second.teams[1].id)
  await assert.rejects(act(second, step(first, 'retry')), conflict('changed'))
  await assert.rejects(act(second, record(second)), conflict('duplicate'))
})

test('failed storage acknowledgement, restricted session, wrong root and malformed stored definition fail closed', async () => {
  const { act, list, start, options, agents, rows } = setup()
  const a = await start()
  options.fail = true
  await assert.rejects(act(a, step(a, 'accept')), /disk/)
  assert.equal(last(await list()).phase, 'waiting')
  options.allowed = false
  await assert.rejects(list(), conflict('unavailable'))
  options.allowed = true
  options.archived.push('a')
  await assert.rejects(list(), conflict('unavailable'))
  options.archived.pop()
  agents.get('a').session.header.origin = 'subagent'
  await assert.rejects(list(), conflict('unavailable'))
  delete agents.get('a').session.header.origin
  rows.values().next().value.teams[0].name = 'edited without a new definition'
  await assert.rejects(list(), e => e.name === 'ZodError')
})

test('same Session and id, replacement root: old acceptance is stale and the slot remains occupied', async () => {
  const { start, agents, act, list, dispose } = setup()
  const waiting = await start()
  const first = agents.get('a')
  const replacement = { ...first }
  agents.set('a', replacement)
  await assert.rejects(act(waiting, step(waiting, 'accept')), conflict('changed'))
  const fresh = await list()
  assert.notEqual(fresh.stamp, waiting.stamp)
  assert.equal(fresh.version, waiting.version)
  assert.equal(assigned(fresh).reason, 'restart')
  assert.equal(fresh.teams[0].occupied, 1)
  await assert.rejects(act(fresh, step(fresh, 'accept')), conflict('uncertain'))
  dispose(first)
  assert.equal((await list()).stamp, fresh.stamp, 'a late disposal cannot retire a newer registration')
  const stopped = await act(fresh, step(fresh, 'cancelled'))
  const next = await act(stopped, step(stopped, 'retry'))
  await assert.rejects(act(next, step(waiting, 'accept')), conflict('changed'))
  assert.equal(last(await act(next, step(next, 'accept'))).phase, 'active')
})

test('observed disposal retires the exact registration even on object reuse; wrong root ids are unavailable', async () => {
  const { start, agents, act, list, dispose } = setup()
  const data = await start()
  const old = agents.get('a')
  dispose(old)
  await assert.rejects(act(data, step(data, 'accept')), conflict('changed'))
  assert.equal(assigned(await list()).reason, 'restart')
  agents.set('a', { ...old, id: 'b' })
  await assert.rejects(list(), conflict('unavailable'))
})

test('replacement during storage acknowledgement does not acknowledge or retry a committed step', async () => {
  const { start, agents, act, list, options } = setup()
  const data = await start()
  let writes = 0
  options.afterSave = () => { writes++; agents.set('a', { ...agents.get('a') }) }
  await assert.rejects(act(data, step(data, 'accept')), conflict('changed'))
  const restored = await list()
  assert.equal(restored.version, data.version + 1)
  assert.equal(last(restored).phase, 'active')
  assert.equal(assigned(restored).reason, 'restart')
  await assert.rejects(act(restored, step(restored, 'reported')), conflict('uncertain'))
  assert.equal(writes, 1)
})

test('owner changes while awaiting storage never confirm the result against the replacement', async () => {
  const { start, act, list, options } = setup()
  const data = await start()
  const active = await act(data, step(data, 'accept'))
  let writes = 0
  options.afterSave = () => { writes++; options.tasks[0] = task('task-1', 'other', 2) }
  await assert.rejects(act(active, step(active, 'reported')), conflict('changed'))
  const fresh = await list()
  assert.equal(writes, 1)
  assert.equal(fresh.version, active.version + 1)
  assert.equal(assigned(fresh).current, false)
  assert.equal(assigned(fresh).task.ownerId, 'member')
  assert.equal(last(fresh).phase, 'reported')
  const replacement = await act(fresh, record(fresh))
  assert.equal(assigned(replacement).task.ownerId, 'other')
  assert.equal(last(replacement).phase, 'waiting')
  await assert.rejects(act(replacement, step(active, 'reported')), conflict('changed'))
})

test('same displayed name never substitutes for owner ID and a newer assignment cannot be rolled back', async () => {
  const { start, options, act, list } = setup()
  const named = (owner, revision) => ({ ...task('task-1', owner, revision), ownerName: 'same-name' })
  options.tasks = [named('member-a', 2)]
  const first = await start()
  const accepted = await act(first, step(first, 'accept'))
  options.tasks = [named('member-b', 2)]
  const inconsistent = await list()
  assert.equal(assigned(inconsistent).reason, 'task')
  assert.deepEqual(inconsistent.tasks, [])
  await assert.rejects(act(accepted, step(accepted, 'reported')), conflict('uncertain'))
  const stopped = await act(inconsistent, step(inconsistent, 'cancelled'))
  await assert.rejects(act(stopped, record(stopped, task('task-1', 'member-b', 2))), conflict('changed'))
  options.tasks = [named('member-b', 3)]
  const moved = await list()
  const current = await act(moved, record(moved))
  assert.notEqual(assigned(current).id, assigned(first).id)
  assert(!JSON.stringify(current).includes('same-name'))
  options.tasks = [named('member-a', 2)]
  const stale = await list()
  assert.deepEqual(stale.tasks, [])
  assert(!run(stale).assignments.some(a => a.current))
  await assert.rejects(act(stale, step(first, 'retry')), conflict('changed'))
  assert.equal((await list()).version, current.version)
})

test('ambiguous live tasks are unavailable even if one or both entries appear to match', async () => {
  const { start, options, act, list } = setup()
  const first = await start()
  for (const other of [task(), task('task-1', 'other', 2)]) {
    options.tasks = [task(), other, task('task-2')]
    const view = await list()
    assert.deepEqual(view.tasks, [task('task-2')])
    assert.equal(assigned(view).reason, 'task')
    await assert.rejects(act(first, step(first, 'accept')), conflict('uncertain'))
  }
  const stopped = await act(first, step(first, 'cancelled'))
  assert.equal(stopped.teams[0].occupied, 0)
})

const schema = domain.tables.books.valueSchema
const stored = rows => rows.values().next().value
function rejectEdits(book, edits) {
  assert.deepEqual(schema.parse(book), book)
  for (const [name, edit] of Object.entries(edits)) {
    const damaged = structuredClone(book)
    edit(damaged)
    assert.equal(schema.safeParse(damaged).success, false, name)
  }
}

test('restore refuses impossible receipts, bad clock order and deadline changes without rewriting the book', async () => {
  const { start, rows, list, act } = setup()
  const first = await start()
  const book = stored(rows)
  rejectEdits(book, {
    unacceptedResult(b) { last(b).phase = 'reported'; b.version++ },
    activeWithoutAcceptance(b) { last(b).phase = 'active' },
    waitingAfterAcceptance(b) { last(b).accepted = last(b).created; b.version++ },
    lossWithoutTime(b) { last(b).phase = 'lost' },
    lossBeforeCreation(b) { last(b).lostAt = last(b).created - 1; last(b).phase = 'lost'; b.version++ },
    extended(b) { last(b).until++ },
    changedWaiting(b) { last(b).changed++ },
    expiredResult(b) {
      const a = last(b)
      Object.assign(a, { phase: 'reported', accepted: a.created, changed: a.until })
      b.version += 2
    },
    acceptedAfterEnd(b) {
      const a = last(b)
      Object.assign(a, { phase: 'reported', accepted: a.changed + 1 })
      b.version += 2
    },
    failedAfterLoss(b) { last(b).phase = 'failed'; last(b).lostAt = last(b).changed; b.version += 2 },
    forgedVersion(b) { b.version++ },
  })
  last(book).phase = 'reported'
  book.version++
  const before = JSON.stringify(book)
  await assert.rejects(list(), e => e.name === 'ZodError')
  await assert.rejects(act(first, step(first, 'accept')), e => e.name === 'ZodError')
  assert.equal(JSON.stringify(stored(rows)), before)
  rows.set(rows.keys().next().value, null)
  await assert.rejects(list(), e => e.name === 'ZodError')
})

test('restore rejects duplicate entity IDs, duplicate definitions, nonsequential runs and retry after a result', async () => {
  const { start, rows, act, list } = setup()
  const first = await start(2)
  let d = await act(first, step(first, 'failed'))
  for (const ev of ['retry', 'accept', 'reported']) d = await act(d, step(d, ev))
  d = await act(d, record(d, d.tasks[1]))
  d = await act(d, step(d, 'cancelled'))
  const b = await list('b')
  await act(b, use(b.teams[0]), 'b')
  const a = book => book.runs[0].assignments[0]
  const second = book => book.runs[0].assignments[1]
  rejectEdits(stored(rows), {
    duplicateTeam(book) { book.teams.push(structuredClone(book.teams[0])); book.version++ },
    duplicateName(book) { book.teams.push({ ...book.teams[0], id: randomUUID() }); book.version++ },
    duplicateRun(book) { run(book).id = book.runs[0].id },
    duplicateAssignment(book) { second(book).id = a(book).id },
    duplicateAttempt(book) { a(book).attempts[1].id = a(book).attempts[0].id },
    sameTaskRevision(book) { second(book).task = { ...a(book).task, ownerId: 'other' } },
    generationGap(book) { run(book).generation++ },
    generationReuse(book) { run(book).generation-- },
    retryAfterResult(book) {
      const trial = a(book).attempts[0]
      trial.phase = 'reported'; trial.accepted = trial.created; book.version++
    },
  })
})

test('restore enforces occupied slots across roots and forbids a later run hiding an open trial', async () => {
  const { start, rows, act, list } = setup()
  await start()
  const other = await list('b')
  await act(other, use(other.teams[0]), 'b')
  rejectEdits(stored(rows), {
    hidden(book) { run(book).root = book.runs[0].root },
    overLimit(book) {
      const a = structuredClone(book.runs[0].assignments[0])
      a.id = randomUUID()
      a.attempts[0].id = randomUUID()
      a.attempts[0].host = other.stamp
      run(book).assignments.push(a)
      book.version++
    },
  })
})

test('restore enforces the 512-trial book limit, independently of per-run and per-assignment limits', async () => {
  const { start, rows } = setup()
  await start()
  const book = structuredClone(stored(rows))
  const sample = assigned(book)
  const build = (n, count) => ({ ...sample, id: randomUUID(), task: task('task-' + n),
    attempts: Array.from({ length: count }, () => ({ ...sample.attempts[0], id: randomUUID(), phase: 'failed' })) })
  run(book).assignments = Array.from({ length: 32 }, (_, i) => build(i + 1, 16))
  book.version = 2 + 512 * 2
  rejectEdits(book, {
    overBudget(b) {
      b.runs.push({ ...run(b), id: randomUUID(), generation: 2, assignments: [build(33, 1)] })
      b.version += 3
    },
  })
})

test('recovery keeps expiry nonterminal; cancellation may follow loss and expiry but not a clock rollback', async t => {
  let now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const { start, rows, list, act, restart } = setup()
  let d = await start()
  for (const ev of ['accept', 'lost']) { now += 10; d = await act(d, step(d, ev)) }
  restart()
  now -= 15
  const early = await list()
  await assert.rejects(act(early, step(early, 'cancelled')), conflict('uncertain'))
  now += 2000000
  const expired = await list()
  assert.equal(expired.teams[0].occupied, 1)
  const closed = await act(expired, step(expired, 'cancelled'))
  assert.equal(closed.teams[0].occupied, 0)
  assert.equal(last(closed).lostAt, last(d).lostAt)
  assert.deepEqual(schema.parse(stored(rows)), stored(rows))
})
