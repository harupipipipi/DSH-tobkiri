import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export class Refusal extends Error {}
export function check(condition, code = 'INVALID') {
  if (!condition) throw new Refusal(code)
}

const text = (s, max) => typeof s === 'string' && s.length <= max && s.isWellFormed() && !s.includes('\0')
const label = (s, max) => text(s, max) && !!s.trim() && !/[\r\n]/.test(s)
const only = (args, keys) => Object.keys(args).every(key => keys.includes(key))
const fields = ['title', 'priority', 'due', 'checklist', 'dependsOn', 'blockedBy', 'blockReason', 'sessionLink']

function validDay(value) {
  if (value === '') return true
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
}

function validateCard(card, cards) {
  check(label(card.title, 160) && ['normal', 'low', 'high'].includes(card.priority) &&
    validDay(card.due) && text(card.blockReason, 320) && text(card.sessionLink, 256))
  check(Array.isArray(card.checklist) && card.checklist.length <= 24 &&
    card.checklist.every(item => item && only(item, ['text', 'done']) &&
      label(item.text, 120) && typeof item.done === 'boolean'))
  for (const links of [card.dependsOn, card.blockedBy]) {
    check(Array.isArray(links) && links.length <= 24 && new Set(links).size === links.length &&
      links.every(id => id !== card.id && cards.some(c => c.id === id)), 'DEPENDENCY')
  }
}

// Linkage is metadata only. Neither graph traversal nor marking a column
// complete assigns work, resolves other cards, or contacts a Session.
function acyclic(cards) {
  const byId = new Map(cards.map(card => [card.id, card]))
  const done = new Set()
  const stack = new Set()
  function visit(id) {
    if (done.has(id)) return
    check(!stack.has(id), 'DEPENDENCY')
    stack.add(id)
    const { dependsOn, blockedBy } = byId.get(id)
    for (const target of [...dependsOn, ...blockedBy]) visit(target)
    stack.delete(id)
    done.add(id)
  }
  for (const c of cards) visit(c.id)
}

// Never partially repair or overwrite a damaged board on an ordinary edit.
function decode(data, workspaceId) {
  try {
    check(Buffer.byteLength(data) <= 96 * 1024)
    const board = JSON.parse(data)
    const { id, columns, version, cards } = board
    const stable = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
    check(only(board, ['id', 'workspaceId', 'columns', 'cards', 'version']) && board.workspaceId === workspaceId &&
      stable(id) && Number.isSafeInteger(version) && version >= 0 && version < Number.MAX_SAFE_INTEGER &&
      Array.isArray(columns) && columns.length > 0 && columns.length <= 16 && Array.isArray(cards) && cards.length <= 100)
    const ids = new Set(columns.map(c => c.id))
    check(ids.size === columns.length && new Set(columns.map(c => c.name)).size === columns.length)
    for (const c of columns) {
      check(only(c, ['name', 'id', 'done']) && stable(c.id) && label(c.name, 48) && typeof c.done === 'boolean')
    }
    check(new Set(cards.map(c => c.id)).size === cards.length)
    for (const card of cards) {
      check(only(card, ['id', 'columnId', ...fields]) && stable(card.id) && ids.has(card.columnId))
      validateCard(card, cards)
    }
    acyclic(cards)
    return board
  } catch { throw new Refusal('STORAGE') }
}

function fresh(workspaceId) {
  return {
    id: randomUUID(), workspaceId, version: 0, cards: [],
    columns: ['未着手', '進行中', 'レビュー', '完了'].map((name, i) =>
      ({ id: randomUUID(), name, done: i === 3 })),
  }
}

const actions = {
  read: [], columnAdd: ['name', 'done'], columnEdit: ['columnId', 'name', 'done'],
  columnMove: ['columnId', 'position'], add: ['columnId', ...fields], edit: ['cardId', ...fields],
  move: ['cardId', 'columnId'], delete: ['cardId'],
}
export const operations = Object.keys(actions)

function mutate(board, input, linkable) {
  const { cards, columns } = board
  const { op, columnId, cardId, name, done, position } = input
  const column = columns.find(c => c.id === columnId)
  if (op === 'columnAdd' || op === 'columnEdit') {
    check(label(name, 48) && typeof done === 'boolean')
    if (op === 'columnEdit') check(column, 'COLUMN')
    else check(columns.length < 16, 'LIMIT')
    check(!columns.some(c => c !== column && c.name === name.trim()), 'DUPLICATE')
    if (column) Object.assign(column, { name: name.trim(), done })
    else columns.push({ id: randomUUID(), name: name.trim(), done })
    return
  }
  if (op === 'columnMove') {
    check(column, 'COLUMN')
    check(Number.isInteger(position) && position >= 0 && position < columns.length)
    columns.splice(columns.indexOf(column), 1)
    columns.splice(position, 0, column)
    return
  }
  let card = cards.find(c => c.id === cardId)
  if (op === 'add') {
    check(column, 'COLUMN')
    check(cards.length < 100, 'LIMIT')
    card = { id: randomUUID(), columnId, priority: 'normal', due: '', checklist: [],
      dependsOn: [], blockedBy: [], blockReason: '', sessionLink: '' }
    cards.push(card)
  } else check(card, 'CARD')
  if (op === 'delete') {
    check(!cards.some(c => c.dependsOn.includes(card.id) || c.blockedBy.includes(card.id)), 'REFERENCED')
    cards.splice(cards.indexOf(card), 1)
    return
  }
  if (op === 'move') {
    check(column, 'COLUMN')
    card.columnId = column.id
    return
  }
  check(fields.some(key => Object.hasOwn(input, key)))
  if (input.sessionLink && input.sessionLink !== card.sessionLink) check(linkable(input.sessionLink), 'LINK')
  for (const key of fields) if (Object.hasOwn(input, key)) card[key] = input[key]
  validateCard(card, cards)
  acyclic(cards)
}

// Only one database, keyed by DSH's Workspace entity ID. The title and the
// spelling of a checkout path are never part of the persistence key.
export function boardStore(profile) {
  check(typeof profile?.dir === 'string' && isAbsolute(profile.dir) && !!profile.name, 'PROFILE')
  const folder = join(profile.dir, '.tobkiri-workspace-kanban')
  const file = join(folder, 'boards.sqlite')
  return (workspaceId, input, linkable, { initialize = false, authorizedBoard } = {}) => {
    check(label(workspaceId, 256), 'WORKSPACE')
    check(input && typeof input === 'object' && typeof input.op === 'string' && Object.hasOwn(actions, input.op))
    const { op, boardId, version } = input
    const read = op === 'read'
    check(only(input, read ? ['op'] : ['op', 'boardId', 'version', ...actions[op]]))
    check(read || (typeof boardId === 'string' && Number.isSafeInteger(version) && version >= 0))
    check(lstatSync(profile.dir).isDirectory(), 'PROFILE')
    if (initialize) mkdirSync(folder, { recursive: true, mode: 0o700 })
    check(lstatSync(folder).isDirectory(), 'PROFILE')
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (info) check(info.isFile() && info.nlink === 1, 'PROFILE')
    else {
      check(initialize, 'WORKSPACE')
      closeSync(openSync(file, 'wx', 0o600))
    }
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA secure_delete=ON')
      db.exec(read && !initialize ? 'BEGIN' : 'BEGIN IMMEDIATE')
      if (initialize) db.exec('CREATE TABLE IF NOT EXISTS boards (profile TEXT, workspace TEXT, data TEXT NOT NULL, PRIMARY KEY(profile, workspace)) STRICT')
      const key = [profile.name, workspaceId]
      const saved = db.prepare('SELECT data FROM boards WHERE profile=? AND workspace=?').get(...key)
      check(saved || (initialize && read), 'WORKSPACE')
      const board = saved ? decode(saved.data, workspaceId) : fresh(workspaceId)
      check(!authorizedBoard || authorizedBoard === board.id, 'DENIED')
      if (!read) {
        check(board.id === boardId, 'WORKSPACE')
        check(board.version === version, 'CONFLICT')
        mutate(board, input, linkable)
        board.version++
      }
      if (!saved || !read) {
        const data = JSON.stringify(board)
        check(Buffer.byteLength(data) <= 96 * 1024, 'LIMIT')
        db.prepare('INSERT INTO boards VALUES (?, ?, ?) ON CONFLICT(profile, workspace) DO UPDATE SET data=excluded.data')
          .run(...key, data)
      }
      db.exec('COMMIT')
      return board
    } finally {
      // An exception closes the uncommitted transaction without publishing it.
      db.close()
    }
  }
}
