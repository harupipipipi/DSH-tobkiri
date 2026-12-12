import assert from 'node:assert/strict'
import test from 'node:test'

// Capture exactly the slot registered by the production client. No DSH
// accounts, browser, controllers, credential stores, or network are required.
let bundle
globalThis.window = { __ModuleLoader__: { load(entry) { bundle = entry } } }
try { await import('../client.js') } finally { delete globalThis.window }

function request(overrides = {}) {
  return {
    kind: 'approval', key: 'render-a', sessionId: 'a', answerable: true,
    toolName: 'sample', callId: 'call', reason: 'original', displayReason: { ja: '例' },
    get result() { throw Error('Do not inspect the result') },
    get answer() { throw Error('Do not acquire a decision method') },
    ...overrides,
  }
}

function setup() {
  const queue = new Map([['a', request()], ['b', request({ sessionId: 'b', key: 'render-b' })]])
  const sessions = { phase: 'ready', ids: ['home', 'a', 'b', 'other'], byId: {} }
  for (const id of [...sessions.ids, 'detached']) sessions.byId[id] = { id, blank: false, displayTitle: 'Same name' }
  const space = { workspaceId: 'one', sessionIds: ['home', 'a', 'b', 'detached'] }
  const spaces = { phase: 'ready', state: 'idle', error: null, archivedSessionIds: [],
    items: [space, { workspaceId: 'two', sessionIds: ['other'] }] }
  const opened = []
  const denied = new Set()
  const guards = new Set()
  function whenAccess(id, action, effect) {
    assert.equal(action, id === 'one' ? 'workspace/follow' : 'session/follow')
    const remove = denied.has(id) ? undefined : effect()
    guards.add(id)
    return () => { remove?.(); guards.delete(id) }
  }
  let api
  const ctx = {
    inject: (_, setup) => setup(ctx),
    uiWorkspace: { whenAccess, openSession(id) { opened.push(id) } },
    uiSession: { whenAccess, pendingInteractions: { getSnapshot: () => queue } },
    sessions: { list: { getSnapshot: () => sessions } },
    workspaces: { list: { getSnapshot: () => spaces } },
    locale: { resolveText: text => text.ja },
    remoteAccess: { whenAccess: (action, fn) => { assert.equal(action, 'session/list'); return fn() } },
    slots: {
      inject: (name, fn) => { assert.equal(name, 'conversation.session.header.utilities'); return fn() },
      register(entry) { api = entry.inject('home'); return () => {} },
    },
  }
  bundle.factory(() => ({})).apply(ctx)
  const selected = api.describe('a', queue.get('a'))
  return { api, queue, space, sessions, spaces, opened, guards, denied, selected, ctx,
    view: () => api.reviewScope(sessions, spaces),
    go: () => api.reviewOne('one', selected) }
}

test('read-only selection, single explicit navigation, no residual access listeners', () => {
  const f = setup()
  assert.deepEqual([...f.view().members.keys()], ['home', 'a', 'b'])
  assert.equal(f.selected.text, '例')
  assert.equal(f.selected.tool, 'sample')
  assert.deepEqual(f.opened, [])
  assert.equal(f.go(), true)
  assert.deepEqual(f.opened, ['a'])
  assert.equal(f.guards.size, 0)
  assert.equal(f.queue.size, 2)
  assert.equal(f.queue.get('b').answerable, true)
})

test('incomplete or mismatched projections are not presented', () => {
  const { api } = setup()
  for (const patch of [
    { kind: 'question' }, { key: '' }, { toolName: undefined }, { sessionId: 'other' },
    { answerable: false }, { answerable: undefined },
  ]) assert.equal(api.describe('a', request(patch)), null)
  assert.equal(api.describe('a', request({ displayReason: undefined })).text, 'original')
})

test('stale-click guard catches replacement, in-place changes, settlement or withdrawal before rerender', () => {
  for (const change of [
    f => f.queue.set('a', request()), // new presentation, equal visible fields
    f => f.queue.get('a').key = 'render-new',
    f => f.queue.get('a').callId = 'different',
    f => f.queue.get('a').toolName = 'different',
    f => f.queue.get('a').displayReason.ja = '変更',
    f => f.queue.get('a').reason = 'different',
    f => f.queue.get('a').answerable = false,
    f => f.queue.set('a', f.queue.get('b')),
    f => f.queue.delete('a'),
  ]) {
    const f = setup()
    change(f)
    assert.equal(f.go(), false)
    assert.deepEqual(f.opened, [])
    assert.equal(f.guards.size, 0)
  }
})

test('membership and access rechecked at click; a later grant does not replay a stale click', () => {
  for (const change of [
    f => f.spaces.phase = 'pending',
    f => f.sessions.phase = 'pending',
    f => f.spaces.state = 'loading',
    f => f.spaces.state = 'error',
    f => f.space.workspaceId = 'other',
    f => f.space.sessionIds.shift(),
    f => f.spaces.items[1].sessionIds.push('a'),
    f => f.spaces.items[1].sessionIds.push('home'),
    f => f.sessions.ids.splice(1, 1),
    f => f.sessions.byId.a.blank = true,
    f => f.sessions.byId.a.origin = 'subagent',
    f => f.sessions.byId.a.origin = 'side',
    f => f.spaces.archivedSessionIds.push('a'),
    f => f.spaces.archivedSessionIds.push('home'),
    f => f.denied.add('one'),
    f => f.denied.add('a'),
    f => f.denied.add('home'),
  ]) {
    const f = setup()
    change(f)
    assert.equal(f.go(), false)
    assert.equal(f.guards.size, 0)
    f.denied.clear()
    assert.deepEqual(f.opened, [])
  }
})

test('navigation error is not reported as success and has no fallback or retry', () => {
  const f = setup()
  f.ctx.uiWorkspace.openSession = id => { f.opened.push(id); throw Error('fixture') }
  assert.equal(f.go(), false)
  assert.deepEqual(f.opened, ['a'])
})
