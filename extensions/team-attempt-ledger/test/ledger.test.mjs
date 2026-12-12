import assert from 'node:assert/strict'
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
  const agents = new Map(['a', 'b', 'c'].map(id => [id, root(id)]))
  const spaces = [{ id: 'one', createdAt: 't1', sessionIds: ['a', 'b'] }, { id: 'two', createdAt: 't2', sessionIds: ['c'] }]
  const options = { allowed: true, enabled: true, archived: [], fail: false, tasks: [task(), task('task-2')] }
  const ctx = {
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
  return { act, list, start, options, agents, rows, restart() { service = ledger(ctx, table) } }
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
