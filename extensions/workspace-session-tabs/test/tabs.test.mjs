import { test } from 'node:test'
import assert from 'node:assert/strict'
import { current, describe, navigate, reconcile, transition } from '../src/tabs.js'

function fixture() {
  const byId = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(id =>
    [id, { id, retainedBy: {}, title: id.toUpperCase(), running: false }]))
  const list = { phase: 'ready', byId, projectionsBySession: {} }
  const workspaces = { phase: 'ready', archivedSessionIds: [], items: [
    { workspaceId: 'one', sessionIds: ['a', 'b', 'c'] },
    { workspaceId: 'two', sessionIds: ['d', 'e'] },
  ] }
  const book = new Map()
  const view = () => current(list, workspaces)
  const state = () => reconcile(book, view())
  const select = id => {
    for (const row of Object.values(byId)) row.retainedBy = row.id === id ? { mainView: 1 } : {}
  }
  function visit(id) {
    select(id)
    book.set(view().workspaceId, state())
  }
  const act = (action, id) => navigate(book, view(), view(), action, id, select)
  return { list, byId, workspaces, book, view, state, visit, act }
}

test('open in encounter order, close to the right then the left, restore position and LIFO', () => {
  const t = fixture()
  for (const id of ['a', 'b', 'c', 'b']) t.visit(id)
  assert.deepEqual(t.state().ids, ['a', 'b', 'c'])
  t.act('close')
  assert.equal(t.view().active, 'c')
  t.act('close')
  assert.equal(t.view().active, 'a')
  assert.equal(t.act('close'), false)
  t.act('reopen')
  assert.equal(t.view().active, 'c')
  t.act('reopen')
  assert.equal(t.view().active, 'b')
  assert.deepEqual(t.state(), { ids: ['a', 'b', 'c'], closed: [] })
  assert.equal(t.act('reopen'), false)
})

test('a background close never navigates and direct history selection prevents duplicate reopening', () => {
  const t = fixture()
  t.visit('a'); t.visit('b')
  navigate(t.book, t.view(), t.view(), 'close', 'a', () => assert.fail('unexpected navigation'))
  assert.equal(t.view().active, 'b')
  t.visit('a')
  assert.deepEqual(t.state(), { ids: ['b', 'a'], closed: [] })
})

test('workspaces have separate stacks; archived, absent and nested rows cannot be restored', () => {
  const t = fixture()
  t.visit('a'); t.visit('b'); t.visit('c')
  t.act('close', 'a'); t.act('close', 'b')
  t.visit('d'); t.visit('e'); t.act('close', 'e')
  t.workspaces.archivedSessionIds.push('b')
  t.visit('c')
  t.act('reopen')
  assert.equal(t.view().active, 'a')
  assert.deepEqual(t.state().ids, ['a', 'c'])
  t.visit('d')
  assert.deepEqual(t.state().closed, [{ id: 'e', index: 1 }])
  delete t.byId.e
  assert.equal(t.act('reopen'), false)
  t.byId.d.origin = 'subagent'
  assert.equal(t.view(), undefined)
  t.byId.d.origin = 'side'
  assert.equal(t.view(), undefined)
})

test('no stale, ambiguous, pending or failed navigation commits', () => {
  const t = fixture()
  t.visit('a'); t.visit('b')
  const old = t.view()
  const before = t.state()
  assert.throws(() => navigate(t.book, old, old, 'close', 'b', () => { throw Error('refused') }))
  assert.deepEqual(t.state(), before)
  t.visit('a')
  assert.equal(navigate(t.book, old, t.view(), 'close', 'b', () => assert.fail()), false)
  t.byId.b.retainedBy.mainView = 1
  assert.equal(t.view(), undefined)
  t.byId.b.retainedBy = {}
  t.list.phase = 'pending'
  assert.equal(t.view(), undefined)
  t.list.phase = 'ready'
  t.workspaces.items[1].sessionIds.push('a')
  assert.equal(t.view(), undefined)
})

test('title, running, pending, subagent progress, failure and unread use live DSH facts', () => {
  const t = fixture()
  t.visit('a')
  const statuses = new Map()
  const read = () => describe(t.list, statuses, 'a')
  t.byId.a.running = true
  assert.equal(read().activity, '実行中')
  t.byId.a.title = '  新しいタイトル '
  statuses.set('a', { running: false, pendingInteraction: { kind: 'question' }, completionUnread: true })
  t.list.projectionsBySession.a = { values: { subagentCatalog: [{ id: 'b' }] } }
  statuses.set('b', { running: true })
  assert.deepEqual(read(), { title: '新しいタイトル', activity: '入力待ち', waiting: true, unread: '未読', childCount: 1 })
  statuses.set('a', { running: false, pendingInteraction: { kind: 'approval' } })
  assert.equal(read().activity, '承認待ち')
  statuses.set('a', { pendingInteraction: { kind: 'plan-review' } })
  assert.equal(read().activity, '計画の確認待ち')
  statuses.set('a', { running: false, completionFailed: true, completionUnread: true })
  assert.equal(read().activity, '')
  assert.equal(read().unread, '未読のエラー')
  statuses.set('a', { running: false, completionFailed: true, completionUnread: false })
  assert.equal(read().unread, '')
  assert.equal(JSON.stringify([...t.book]).includes('タイトル'), false)
})

test('closing a running tab leaves the session and draft untouched', () => {
  const t = fixture()
  t.visit('a'); t.visit('b')
  t.byId.b.running = true
  Object.defineProperty(t.byId.b, 'draft', { get: () => assert.fail('draft was accessed') })
  const next = transition(t.state(), 'b', 'close')
  assert.deepEqual(next.ids, ['a'])
  t.act('close')
  assert.equal(t.byId.b.running, true)
  assert.equal(t.workspaces.archivedSessionIds.length, 0)
})
