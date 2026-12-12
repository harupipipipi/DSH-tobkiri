import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'
import { access, toolName } from '../src/access.js'
import { boardStore } from '../src/board.js'

const read = { op: 'read' }
const change = (board, command) => ({ boardId: board.id, version: board.version, ...command })
const add = (board, title, details) => change(board, { op: 'add', columnId: board.columns[0].id, title, ...details })

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shared-kanban-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const work = join(root, 'work'), alias = join(root, 'alias'), other = join(root, 'other', 'work')
  mkdirSync(work)
  mkdirSync(other, { recursive: true })
  symlinkSync(work, alias, 'junction')
  const headers = [{ id: 'a', cwd: work }, { id: 'b', cwd: alias }, { id: 'c', cwd: other }]
    .map((h, i) => ({ ...h, createdAt: 10 + i }))
  const sessions = new Map(headers.map(h => [h.id, { id: h.id, header: { ...h } }]))
  const state = { mode: 'workspace-write', plan: {}, tool: true, policy: true }
  const agent = { id: 'b', session: sessions.get('b'), ctx: { get(key) {
    if (key === 'sandboxPolicy' && state.policy) {
      return { resolve: () => ({ workspaceRoot: state.root ?? alias, mode: state.mode }) }
    }
    if (key === 'planMode') return { get: () => state.plan }
  } } }
  const space = (id, path, list) => ({
    id, title: 'work', path, sessionIds: list.map(h => h.id), getSessionHeaders: () => list,
  })
  const spaces = [space('one', work, headers.slice(0, 2)), space('two', other, headers.slice(2))]
  const listeners = {}
  const sessionOwner = new AbortController()
  const owner = { principal: { kind: 'owner' }, signal: sessionOwner.signal }
  const ctx = {
    profileContext: { dir: root, name: 'web' },
    on(event, fn) { listeners[event] = fn },
    workspaceRegistry: { list: () => spaces, archivedSessionIds: [] },
    sessions: { get: id => sessions.get(id) },
    agents: { get: id => id === 'b' ? agent : undefined },
    tools: { get: (name, a) => name === toolName && a === agent && state.tool },
    workingDirectory: { host: () => state.host, get: session => state.cwd ?? session.header.cwd },
  }
  const service = access(ctx)
  const ui = (id, input = read) => service.ui(id, input, owner)
  const tool = (input = read, extra) => service.tool(input, { agent, signal: new AbortController().signal, ...extra })
  function grant() {
    const { board, permission } = ui('b')
    return ui('b', change(board, { op: 'grant', nonce: permission.nonce }))
  }
  return { root, ctx, state, spaces, headers, service, listeners, owner, sessionOwner, agent, ui, tool, grant }
}

test('shared SQLite identity through aliases; different profile and same-name Workspace isolated', t => {
  const { ctx, ui, tool, owner, grant } = fixture(t)
  const board = ui('a').board
  const saved = ui('a', add(board, 'Alpha')).board
  assert.deepEqual(saved, ui('b').board)
  assert.notEqual(saved.id, ui('c').board.id)
  assert.deepEqual(ui('c').board.cards, [])
  assert.throws(() => ui('c', add(saved, 'Not yours')), /WORKSPACE/)
  const separate = access({ ...ctx, profileContext: { ...ctx.profileContext, name: 'another' } })
  assert.deepEqual(separate.ui('a', read, owner).board.cards, [])
  assert.throws(() => tool(), /DENIED/)
  grant()
  assert.deepEqual(tool(), saved)
  assert.deepEqual(access(ctx).ui('a', read, owner).board, saved)
  assert.throws(() => tool({ op: 'read', workspaceId: 'one' }), /INVALID/)
  assert.throws(() => tool({ op: 'grant' }), /INVALID/)
  assert.throws(() => tool({ op: 'read', sessionId: 'b' }), /INVALID/)
})

test('column rename/reorder and completion use the stable ID, not translated labels', t => {
  const { ui, grant, tool } = fixture(t)
  const initial = ui('a').board
  const added = ui('a', change(initial, { op: 'columnAdd', name: '出荷', done: true })).board
  const columnId = added.columns.at(-1).id
  grant()
  const saved = tool(add(added, '公開', { columnId, due: '2028-02-29', priority: 'high', sessionLink: 'a',
    checklist: [{ text: '読んだ', done: false }] }))
  assert.equal(saved.cards[0].done, true)
  const moved = tool(change(saved, { op: 'columnMove', columnId, position: 0 }))
  const edited = tool(change(moved, { op: 'columnEdit', columnId, name: '見直し', done: false }))
  assert.deepEqual(edited.columns[0], { id: columnId, name: '見直し', done: false })
  assert.deepEqual(edited.cards[0], { ...saved.cards[0], done: false })
  assert.throws(() => tool(change(edited, { op: 'move', cardId: saved.cards[0].id, columnId: 'missing' })), /COLUMN/)
  assert.throws(() => tool(change(edited, { op: 'columnAdd', name: ' 見直し ', done: false })), /DUPLICATE/)
  assert.deepEqual(ui('a').board, edited)
})

test('UI and Tool require current version; no implicit overwrite or stale permission', t => {
  const { ui, tool, grant } = fixture(t)
  const { board: old, permission } = ui('b')
  const first = ui('a', add(old, 'first')).board
  assert.throws(() => ui('b', change(old, { op: 'grant', nonce: permission.nonce })), /CONFLICT/)
  grant()
  assert.throws(() => tool(add(old, 'oops')), /CONFLICT/)
  assert.throws(() => ui('b', add(old, 'oops')), /CONFLICT/)
  for (const version of [undefined, -1, 1.5, '1', null]) {
    assert.throws(() => tool({ ...add(first, 'oops'), version }), /INVALID/)
  }
  assert.deepEqual(tool(), first)
})

test('relink and blocker edits preserve dependencies; no cycles, dangling edges or silent removal', t => {
  const { ctx, ui } = fixture(t)
  const root = ui('a', add(ui('a').board, 'first')).board
  const dependsOn = [root.cards[0].id]
  const next = ui('a', add(root, 'second', { sessionLink: 'b', dependsOn })).board
  const cardId = next.cards[1].id
  const edit = (board, patch) => ui('a', change(board, { op: 'edit', cardId, ...patch })).board
  const updated = edit(next, { sessionLink: 'a', blockedBy: dependsOn, blockReason: 'waiting' })
  assert.deepEqual(updated.cards[1].dependsOn, dependsOn)
  assert.throws(() => edit(updated, { sessionLink: 'c' }), /LINK/)
  assert.throws(() => edit(updated, { cardId: dependsOn[0], blockedBy: [cardId] }), /DEPENDENCY/)
  assert.throws(() => edit(updated, { dependsOn: ['absent'] }), /DEPENDENCY/)
  assert.throws(() => edit(updated, { dependsOn: [cardId] }), /DEPENDENCY/)
  assert.throws(() => ui('a', change(updated, { op: 'delete', cardId: dependsOn[0] })), /REFERENCED/)
  ctx.workspaceRegistry.archivedSessionIds.push('a')
  const redacted = ui('b').board.cards[1]
  assert.equal(redacted.sessionLink, '')
  assert.equal(redacted.unavailableLink, true)
  assert.deepEqual(redacted.dependsOn, dependsOn)
  const deleted = ui('b', change(updated, { op: 'delete', cardId })).board
  assert.equal(deleted.cards.length, 1)
})

test('invalid dates, malformed fields and bounds fail atomically', t => {
  const { ui } = fixture(t)
  let board = ui('a').board
  for (const fields of [
    { due: '2027-02-29' }, { due: '2028-04-31' }, { due: '2028-2-2' }, { due: 42 },
    { title: ' ' }, { title: '\ud800' }, { title: 'a'.repeat(161) }, { priority: 'now' },
    { blockReason: 'a'.repeat(321) }, { checklist: [{ text: 'test', done: 1 }] },
    { checklist: Array(25).fill({ text: 'test', done: true }) }, { owner: 'unrelated' },
  ]) assert.throws(() => ui('a', add(board, 'unchanged', fields)), /INVALID/)
  assert.deepEqual(ui('a').board, board)
  for (let i = 4; i < 16; i++) board = ui('a', change(board, { op: 'columnAdd', name: 'test' + i, done: false })).board
  assert.throws(() => ui('a', change(board, { op: 'columnAdd', name: '17', done: false })), /LIMIT/)
  const items = Array(24).fill({ text: '合'.repeat(120), done: false })
  for (let n = 0; n < 10; n++) board = ui('a', add(board, String(n), { checklist: items })).board
  assert.throws(() => ui('a', add(board, 'excess', { checklist: items })), /LIMIT/)
  assert.deepEqual(ui('a').board, board)
})

test('unknown, ambiguous, archived, missing, remote and switched session roots fail shut', t => {
  const { ctx, spaces, ui, tool, headers, state, grant } = fixture(t)
  assert.throws(() => ui('unknown'), /WORKSPACE/)
  assert.throws(() => ui('../work'), /WORKSPACE/)
  spaces[1].sessionIds.push('b')
  assert.throws(() => ui('b'), /WORKSPACE/)
  spaces[1].sessionIds.pop()
  headers[1].origin = 'subagent'
  assert.throws(() => ui('b'), /WORKSPACE/)
  delete headers[1].origin
  const alias = headers[1].cwd
  headers[1].cwd = alias + '-missing'
  assert.throws(() => ui('b'), /WORKSPACE/)
  assert.deepEqual(ui('a').members, ['a'])
  headers[1].cwd = alias
  for (const patch of [{ host: { id: 'remote' } }, { cwd: headers[2].cwd }]) {
    grant()
    Object.assign(state, patch)
    assert.throws(() => tool(), /WORKSPACE/)
    for (const key of Object.keys(patch)) delete state[key]
    assert.throws(() => tool(), /DENIED/)
  }
  grant()
  ctx.workspaceRegistry.archivedSessionIds.push('b')
  assert.throws(() => tool(), /WORKSPACE/)
  assert.throws(() => ui('b'), /WORKSPACE/)
})

test('grant bound to same live agent, owner, policy and tool; loss requires fresh approval', t => {
  const { grant, tool, agent, ui, state, listeners, service, sessionOwner } = fixture(t)
  assert.throws(() => service.ui('a', read, { principal: { kind: 'guest' } }), /DENIED/)
  grant()
  assert.throws(() => tool(read, { agent: { ...agent } }), /DENIED/)
  assert.throws(() => tool(read, { host: { id: 'remote' } }), /DENIED/)
  assert.throws(() => tool(read, { signal: AbortSignal.abort() }), /abort/i)
  for (const patch of [{ mode: 'read-only' }, { policy: false }, { tool: false }, { plan: { active: true } },
    { plan: { pending: true } }, { root: '/' }]) {
    const saved = { ...state }
    grant()
    Object.assign(state, patch)
    assert.throws(() => tool(), /DENIED/)
    assert.equal(ui('b').permission, null)
    Object.assign(state, saved)
    delete state.root
    assert.throws(() => tool(), /DENIED/)
  }
  for (const type of ['agent-preset/selected', 'workspace-root/change', 'plan/mode', 'sandbox/mode',
    'permission/preset', 'approval/policy']) {
    grant()
    listeners['session/event'](agent.session, { type })
    assert.throws(() => tool(), /DENIED/)
  }
  grant()
  state.tool = false
  listeners['tools/change']()
  state.tool = true
  assert.throws(() => tool(), /DENIED/)
  grant()
  sessionOwner.abort()
  assert.throws(() => tool(), /DENIED/)
  assert.throws(() => ui('b'), /DENIED/)
})

test('grants expire, cannot be replayed, and are not restored', t => {
  const { ui, ctx, agent, tool, owner } = fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const { board, permission } = ui('b')
  const input = change(board, { op: 'grant', nonce: permission.nonce })
  ui('b', input)
  assert.throws(() => ui('b', input), /DENIED/)
  assert.deepEqual(tool(), board)
  const restart = access(ctx)
  assert.deepEqual(restart.ui('b', read, owner).board, board)
  assert.throws(() => restart.tool(read, { agent, signal: owner.signal }), /DENIED/)
  t.mock.timers.tick(15 * 60_000)
  assert.throws(() => tool(), /DENIED/)
})

test('a corrupt row is not replaced, an unverified profile or symlink is refused', t => {
  const { root, ctx, ui, spaces } = fixture(t)
  assert.throws(() => boardStore({ dir: '.', name: 'web' }), /PROFILE/)
  const { board } = ui('a')
  const file = join(root, '.tobkiri-workspace-kanban', 'boards.sqlite')
  const db = new DatabaseSync(file)
  try {
    const stored = JSON.stringify({ ...board, columns: [...board.columns, board.columns[0]] })
    db.prepare('UPDATE boards SET data=?').run(stored)
    assert.throws(() => ui('a'), /STORAGE/)
    assert.throws(() => ui('a', add(board, 'no repair')), /STORAGE/)
    assert.equal(db.prepare('SELECT data FROM boards').get().data, stored)
  } finally { db.close() }
  const redirected = boardStore({ ...ctx.profileContext, dir: join(root, 'alias') })
  assert.throws(() => redirected(spaces[0].id, read, () => false, { initialize: true }), /PROFILE/)
})

test('real route definition requires local same-origin owner, bounded JSON, stale edits return 409', async t => {
  const { ctx, owner } = fixture(t)
  let route
  const origin = 'http://127.0.0.1:54321'
  ctx.tools.register = def => assert.equal(def.name, toolName)
  ctx.webServer = { getOrigin: () => origin, register: entry => { route = entry } }
  ctx.inject = (_keys, fn) => fn(ctx)
  ctx.effect = fn => fn()
  apply(ctx)
  assert.equal(route.auth, 'required')
  async function request({ peer = owner, method = 'POST', body, input = read, url = origin,
    address = '127.0.0.1', type = 'application/json' } = {}) {
    const req = Readable.from([Buffer.from(body ?? JSON.stringify({ sessionId: 'a', input }))])
    Object.assign(req, { method, headers: { origin: url, 'content-type': type }, socket: { remoteAddress: address } })
    const res = { writeHead(code, headers) { this.code = code; this.headers = headers }, end(s) { this.data = JSON.parse(s) } }
    await route.handler(req, res, peer)
    assert.equal(res.headers['Cache-Control'], 'no-store')
    return res
  }
  assert.equal((await request({ peer: null })).code, 403)
  assert.equal((await request({ url: 'https://not-local.invalid' })).code, 403)
  assert.equal((await request({ address: '192.0.2.1' })).code, 403)
  assert.equal((await request({ method: 'GET' })).code, 405)
  assert.equal((await request({ type: 'text/plain' })).code, 415)
  assert.equal((await request({ body: 'x'.repeat(32769) })).code, 413)
  assert.equal((await request({ body: 'bad json' })).code, 400)
  const { board } = (await request()).data
  const input = add(board, 'HTTP')
  assert.equal((await request({ input })).code, 200)
  const stale = await request({ input })
  assert.equal(stale.code, 409)
  assert.deepEqual(stale.data, { error: 'CONFLICT' })
})
