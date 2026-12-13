import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { apply } from '../index.js'
import { domain, queue } from '../src/queue.js'

const draft = { title: 'A', reason: 'B', instruction: '確認する', checkpoint: 'idle' }
const sessionId = 'fixture'
function fixture() {
  const session = { id: sessionId, header: { createdAt: 9000, cwd: '/fixture' }, seq: 7 }
  const agent = { session, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
  const proposal = { cardId: 'note', title: '例', brief: 'メモ', turn: 1, details: { instruction: 'never inserted' } }
  const cards = { proposals: { note: proposal }, decisions: {} }
  let reads = 0
  const ctx = {
    sessions: { get: () => session }, agents: { get: () => agent },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    workspaceRegistry: { archivedSessionIds: [] }, actionCards: { view() { reads++; return cards } },
  }
  const files = new Map()
  const table = {
    get: key => files.get(key),
    async put(key, state) { files.set(key, structuredClone(state)) },
  }
  let service = queue(ctx, table)
  const id = randomUUID()
  const handle = raw => service.handle({ sessionId, ...raw })
  const read = () => handle({ op: 'list' })
  const send = (op, view, extra = {}) => handle({ id, version: view.version, stamp: view.generation, op, ...extra })
  return { session, agent, ctx, table, cards, views: () => reads, id, files, read, handle, send,
    reboot() { service = queue(ctx, table) } }
}

test('register while running; select only trusted metadata fields, never decide, start or enqueue', async () => {
  const f = fixture()
  f.agent.status = 'running'
  const view = await f.read()
  assert.equal(f.views(), 0)
  const { cards } = await f.handle({ op: 'cards' })
  assert.deepEqual(cards, [{ cardId: 'note', title: '例', brief: 'メモ', turn: 1 }])
  const added = await f.send('add', view, { draft, cardId: 'note' })
  assert.equal(added.idle, false)
  assert.equal(added.entries[0].draft.instruction, draft.instruction)
  await assert.rejects(f.send('review', added), /busy/)
  assert.equal(f.agent.status, 'running')
  assert.deepEqual(f.agent.inbox, { nextStep: [], nextTurn: [] })
  assert.deepEqual(f.cards.decisions, {})
  f.agent.status = 'idle'
  f.agent.inbox.nextTurn.push({})
  await assert.rejects(f.send('review', added), /busy/)
  f.agent.inbox.nextTurn.pop()
  f.cards.decisions.note = { phase: 'accepted' }
  await assert.rejects(f.send('review', added), /conflict/)
})

test('reopen persisted board; reject stale generation, stale revision, sequence change and repeat card', async () => {
  const f = fixture()
  const added = await f.send('add', await f.read(), { draft, cardId: 'note' })
  await assert.rejects(f.send('add', added, { id: randomUUID(), draft, cardId: 'note' }), /conflict/)
  const review = await f.send('review', added)
  f.session.seq++
  await assert.rejects(f.send('select', added, { stamp: review.stamp }), /conflict/)
  f.reboot()
  const reopened = await f.read()
  assert.deepEqual(reopened.entries, added.entries)
  await assert.rejects(f.send('dismiss', added), /conflict/)
  await assert.rejects(f.send('review', added), /conflict/)
  await assert.rejects(f.send('select', reopened, { stamp: review.stamp }), /conflict/)
  await f.send('edit', reopened, { draft: { ...draft, instruction: '改訂' } })
  await assert.rejects(f.send('later', reopened), /conflict/)
  assert.equal((await f.read()).entries[0].rev, 2)
})

test('concurrent reads never consume, stage, enqueue, or write anything', async () => {
  const f = fixture()
  const added = await f.send('add', await f.read(), { draft, cardId: 'note' })
  const before = structuredClone(f.files)
  f.table.put = async () => assert.fail('unexpected write')
  const review = await f.send('review', added)
  assert.ok(review.prompt.includes(f.id + '・第1版・カード note・ターン 1'))
  assert.ok(!review.prompt.includes('never inserted'))
  const select = () => f.send('select', added, { stamp: review.stamp })
  for (const result of await Promise.all([select(), select()])) assert.deepEqual(result, review)
  assert.deepEqual(f.files, before)
  assert.deepEqual(await f.read(), added)
  assert.deepEqual(f.agent.inbox, { nextStep: [], nextTurn: [] })
  assert.deepEqual(f.cards.decisions, {})
  f.cards.decisions.note = { phase: 'accepted' }
  await assert.rejects(select(), /conflict/)
})

test('a rejected storage write leaves the previous version and note intact', async () => {
  const f = fixture()
  const added = await f.send('add', await f.read(), { draft })
  f.table.put = async () => { throw Error('simulated failure') }
  await assert.rejects(f.send('edit', added, { draft: { ...draft, instruction: '変更' } }), /simulated failure/)
  assert.deepEqual(await f.read(), added)
})

test('a lost write acknowledgement is not retried; the id and version guard another add', async () => {
  const f = fixture()
  const before = await f.read()
  const put = f.table.put
  let writes = 0
  f.table.put = async (...args) => { writes++; await put(...args); throw Error('lost acknowledgement') }
  await assert.rejects(f.send('add', before, { draft }), /lost acknowledgement/)
  await assert.rejects(f.send('add', before, { draft }), /conflict/)
  const after = await f.read()
  await assert.rejects(f.send('add', after, { draft }), /conflict/)
  assert.equal(writes, 1)
  assert.equal(after.entries.length, 1)
  assert.equal(after.entries[0].phase, 'pending')
})

test('legacy reservations and placement records survive restart; neither can be reopened or acknowledged', async () => {
  for (const phase of ['reserved', 'staged']) {
    const f = fixture()
    const added = await f.send('add', await f.read(), { draft })
    const [bucket] = f.files.keys()
    const legacy = domain.tables.queues.valueSchema.parse({
      version: 3, entries: [{ ...added.entries[0], phase }],
    })
    await f.table.put(bucket, legacy)
    f.reboot()
    const old = await f.read()
    assert.deepEqual(old.entries, legacy.entries)
    for (const op of ['review', 'select', 'edit', 'restore', 'later', 'separate', 'reserve', 'receipt']) {
      await assert.rejects(f.send(op, old, { draft }))
    }
    await assert.rejects(f.send('receipt', old, { placed: false }))
    assert.deepEqual(await f.read(), old)
    const another = await f.send('add', old, { id: randomUUID(), draft })
    assert.deepEqual(another.entries[0], legacy.entries[0])
    const cleared = await f.send('dismiss', another)
    const tombstone = cleared.entries.find(item => item.id === f.id)
    assert.equal(tombstone.phase, 'dismissed')
    assert.ok(!Object.hasOwn(tombstone, 'draft'))
  }
})

test('foreign, inherited, archived and read-only targets are not admitted', async () => {
  const f = fixture()
  await assert.rejects(f.handle({ op: 'list', sessionId: 'other' }), /unavailable/)
  f.session.header.origin = { kind: 'subagent' }
  await assert.rejects(f.read(), /unavailable/)
  delete f.session.header.origin
  f.ctx.workspaceRegistry.archivedSessionIds.push(sessionId)
  await assert.rejects(f.read(), /unavailable/)
  f.ctx.workspaceRegistry.archivedSessionIds.pop()
  f.ctx.sandboxPolicy.resolve = () => ({ mode: 'read-only' })
  await assert.rejects(f.read(), /unavailable/)
  assert.equal(f.files.size, 0)
})

test('strict schema rejects unexpected fields, commands, references and invisible formatting', async () => {
  const f = fixture()
  const initial = await f.read()
  for (const instruction of ['/example', '添付 @file', 'a\u202eb', '~~~', '']) {
    await assert.rejects(f.send('add', initial, { draft: { ...draft, instruction } }))
  }
  await assert.rejects(f.send('add', initial, { draft, decision: true }))
  assert.equal(f.files.size, 0)
})

test('the selection check belongs to the exact session, board, item, revision and policy', async () => {
  const f = fixture()
  const first = await f.send('add', await f.read(), { draft })
  const other = randomUUID()
  const current = await f.send('add', first, { id: other, draft })
  const { stamp } = await f.send('review', current)
  const select = (params = {}) => f.send('select', current, { stamp, ...params })
  await assert.rejects(select({ id: other }), /conflict/)
  await assert.rejects(select({ stamp: current.generation }), /conflict/)
  await assert.rejects(select({ sessionId: 'elsewhere' }), /unavailable/)
  f.agent.inbox.nextStep.push({})
  await assert.rejects(select(), /busy/)
  f.agent.inbox.nextStep.pop()
  f.session.header.cwd = '/elsewhere'
  await assert.rejects(select(), /conflict/)
  f.session.header.cwd = '/fixture'
  f.ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  await assert.rejects(select(), /conflict/)
  f.ctx.sandboxPolicy.resolve = () => ({ mode: 'workspace-write' })
  const edited = await f.send('edit', current, { draft: { ...draft, instruction: '変更' } })
  await assert.rejects(select(), /conflict/)
  await assert.rejects(select({ version: edited.version }), /conflict/)
  const reviewed = await f.send('review', edited)
  assert.ok(reviewed.prompt.includes(f.id + '・第2版・本人'))
  assert.deepEqual(await f.send('select', edited, { stamp: reviewed.stamp }), reviewed)
  const changed = await f.send('later', edited, { id: other })
  await assert.rejects(f.send('select', changed, { stamp: reviewed.stamp }), /conflict/)
})

test('the bridge rejects old clients and old actions under either protocol', async () => {
  const f = fixture()
  let route
  await apply({
    ...f.ctx, storageDomain: { open: async () => ({ table: () => f.table }) },
    effect() {}, connection: { fetch: { register(value) { route = value } } },
  })
  const call = (body, protocol) => route.fetch(new Request('http://dsh.internal' + route.path, {
    method: 'POST', headers: {
      host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
      'content-type': 'application/json', 'x-tobkiri-checkpoint': protocol,
    }, body: JSON.stringify({ sessionId, ...body }),
  }))
  assert.equal((await call({ op: 'list' }, 'draft-1')).status, 409)
  const initial = await call({ op: 'list' }, 'selection-2')
  assert.equal(initial.status, 200)
  const { generation, version } = await initial.json()
  const add = { op: 'add', id: f.id, draft, stamp: generation, version }
  assert.equal((await call(add, 'draft-1')).status, 409)
  const added = await (await call(add, 'selection-2')).json()
  const item = { id: f.id, version: added.version, stamp: generation }
  const review = await (await call({ ...item, op: 'review' }, 'selection-2')).json()
  assert.ok(review.stamp)
  const before = structuredClone(f.files)
  for (const protocol of ['draft-1', 'selection-2']) {
    for (const op of ['reserve', 'receipt']) {
      const result = await call({ ...item, op, stamp: review.stamp }, protocol)
      assert.equal(result.status, 409)
      assert.equal(result.headers.get('cache-control'), 'no-store')
    }
  }
  assert.equal((await call({ ...item, op: 'select', stamp: review.stamp, placed: true }, 'selection-2')).status, 409)
  assert.equal((await call({ ...item, op: 'select', stamp: review.stamp }, 'selection-2')).status, 200)
  assert.deepEqual(f.files, before)
})
