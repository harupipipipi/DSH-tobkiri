import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { queue } from '../src/queue.js'

const draft = { title: 'A', reason: 'B', instruction: '確認する', checkpoint: 'idle' }
const sessionId = 'fixture'
function fixture() {
  const session = { id: sessionId, header: { createdAt: 9000 }, seq: 7 }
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
  await assert.rejects(f.send('reserve', added, { stamp: review.stamp }), /conflict/)
  f.reboot()
  const reopened = await f.read()
  assert.deepEqual(reopened.entries, added.entries)
  await assert.rejects(f.send('dismiss', added), /conflict/)
  await assert.rejects(f.send('review', added), /conflict/)
  await f.send('edit', reopened, { draft: { ...draft, instruction: '改訂' } })
  await assert.rejects(f.send('later', reopened), /conflict/)
  assert.equal((await f.read()).entries[0].rev, 2)
})

test('a durable write failure cannot grant placement, concurrent reservations cannot both win', async () => {
  const f = fixture()
  const added = await f.send('add', await f.read(), { draft })
  const { stamp, prompt } = await f.send('review', added)
  const put = f.table.put
  f.table.put = async () => { throw Error('simulated failure') }
  await assert.rejects(f.send('reserve', added, { stamp }), /simulated failure/)
  assert.equal((await f.read()).entries[0].phase, 'pending')
  f.table.put = put
  const [a, b] = await Promise.allSettled([f.send('reserve', added, { stamp }), f.send('reserve', added, { stamp })])
  assert.equal(a.status, 'fulfilled')
  assert.equal(a.value.prompt, prompt)
  assert.equal(b.status, 'rejected')
  assert.equal(b.reason.message, 'conflict')
  f.reboot()
  const reopened = await f.read()
  assert.equal(reopened.entries[0].phase, 'reserved')
  await assert.rejects(f.send('reserve', reopened, { stamp }), /conflict/)
  await assert.rejects(f.send('restore', reopened), /conflict/)
  await assert.rejects(f.send('receipt', a.value, { placed: false, stamp: a.value.receiptStamp }), /conflict/)
})

test('receipt records placement, prior draft rev stays in prompt, no replay on success', async () => {
  const f = fixture()
  const view = await f.send('add', await f.read(), { draft })
  const checked = await f.send('review', view)
  const reserved = await f.send('reserve', view, { stamp: checked.stamp })
  assert.ok(reserved.prompt.includes(f.id + '・第1版・本人'))
  await assert.rejects(f.send('receipt', reserved, { placed: false }), /conflict/)
  const saved = await f.send('receipt', reserved, { placed: true, stamp: reserved.receiptStamp })
  assert.equal(saved.entries[0].phase, 'staged')
  await assert.rejects(f.send('receipt', reserved, { placed: true, stamp: reserved.receiptStamp }), /conflict/)
  await assert.rejects(f.send('review', saved), /conflict/)
  const cleared = await f.send('dismiss', saved)
  assert.ok(!Object.hasOwn(cleared.entries[0], 'draft'))
})

test('session switch during durable write withholds placement grant even when commit succeeded', async () => {
  const f = fixture()
  const view = await f.send('add', await f.read(), { draft })
  const checked = await f.send('review', view)
  const put = f.table.put
  f.table.put = async (...args) => { await put(...args); f.session.seq++ }
  await assert.rejects(f.send('reserve', view, { stamp: checked.stamp }), /conflict/)
  assert.equal((await f.read()).entries[0].phase, 'reserved')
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

test('one confirmation covers only the reviewed item, version and editor outcome', async () => {
  const f = fixture()
  const first = await f.send('add', await f.read(), { draft })
  const other = randomUUID()
  const current = await f.send('add', first, { id: other, draft })
  const { stamp } = await f.send('review', current)
  await assert.rejects(f.send('reserve', current, { id: other, stamp }), /conflict/)
  const edited = await f.send('edit', current, { draft: { ...draft, instruction: '変更' } })
  await assert.rejects(f.send('reserve', edited, { stamp }), /conflict/)
  const reviewed = await f.send('review', edited)
  const reserved = await f.send('reserve', edited, { stamp: reviewed.stamp })
  assert.equal((await f.read()).receiptStamp, undefined)
  const notPlaced = await f.send('receipt', reserved, { stamp: reserved.receiptStamp, placed: false })
  assert.equal(notPlaced.entries.find(item => item.id === f.id).phase, 'pending')
  await assert.rejects(f.send('reserve', notPlaced, { stamp: reviewed.stamp }), /conflict/)
  assert.equal((await f.send('review', notPlaced)).prompt, reviewed.prompt)
})

