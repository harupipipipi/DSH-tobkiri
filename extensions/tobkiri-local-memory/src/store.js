import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const schema = `
  CREATE TABLE IF NOT EXISTS settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), profile TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), epoch TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS notebooks (
    id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, version INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS records (
    notebook TEXT NOT NULL REFERENCES notebooks(id), id TEXT NOT NULL,
    text TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (notebook, id)
  ) STRICT;
`

const valid = (value, max) => typeof value === 'string' && value.length <= max &&
  value.isWellFormed() && !value.includes('\0')
const uuid = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)
const fold = s => s.normalize('NFKC').toLowerCase()

function accepts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const { op, epoch, group, version, id, text, name, query } = input
  const keys = (...fields) => fields.length === Object.keys(input).length &&
    fields.every(key => Object.hasOwn(input, key))
  if (op === 'status') return keys('op')
  if (!uuid(epoch)) return false
  if (op === 'enable' || op === 'disable') return keys('op', 'epoch')
  if (op === 'create') return keys('op', 'epoch', 'name') && valid(name, 40) &&
    !!name.trim() && !/[\p{Cc}\p{Cf}\/\\]/u.test(name)
  if (!uuid(group)) return false
  if (op === 'search') return keys('op', 'epoch', 'group', 'query') && valid(query, 128)
  if (!Number.isSafeInteger(version) || version < 0) return false
  const base = ['op', 'epoch', 'group', 'version']
  if (op === 'export' || op === 'remove') return keys(...base)
  if (op === 'delete') return keys(...base, 'id') && uuid(id)
  if (!valid(text, 4096) || !text.trim()) return false
  return op === 'add' ? keys(...base, 'text') : op === 'edit' && keys(...base, 'id', 'text') && uuid(id)
}

function catalog(db, profile, enabled, epoch) {
  return { profile, enabled, epoch,
    groups: enabled ? db.prepare('SELECT id, name FROM notebooks ORDER BY name').all() : [] }
}

function selection(db, group, query = '') {
  const rows = db.prepare(
    'SELECT id, text, updated FROM records WHERE notebook=? ORDER BY updated DESC, id'
  ).all(group.id)
  const needle = fold(query)
  return { group, total: rows.length, query,
    rows: needle ? rows.filter(row => fold(row.text).includes(needle)) : rows }
}

const stale = [409, { error: 'stale' }]
function execute(db, profile, input) {
  const { op, epoch, group, version, id, text } = input
  const state = db.prepare('SELECT * FROM settings WHERE singleton=1').get()
  if (state?.profile !== profile) return [403, { error: 'profile' }]
  const enabled = !!state.enabled
  if (op === 'status') return [200, catalog(db, profile, enabled, state.epoch)]
  if (epoch !== state.epoch) return stale
  if (op === 'enable' || op === 'disable') {
    if (enabled === (op === 'enable')) return stale
    // Invalidate every form opened before this change, even after re-enabling.
    const next = randomUUID()
    db.prepare('UPDATE settings SET enabled=?, epoch=? WHERE singleton=1').run(enabled ? 0 : 1, next)
    return [200, catalog(db, profile, !enabled, next)]
  }
  if (!enabled) return [403, { error: 'disabled' }]
  if (op === 'create') {
    if (db.prepare('SELECT count(*) AS n FROM notebooks').get().n >= 32) return [422, { error: 'full' }]
    const created = db.prepare(
      'INSERT INTO notebooks VALUES (?, ?, 0) ON CONFLICT(name) DO NOTHING RETURNING *'
    ).get(randomUUID(), input.name.trim().normalize('NFC'))
    return created ? [200, selection(db, created)] : [409, { error: 'duplicate' }]
  }
  const selected = db.prepare('SELECT * FROM notebooks WHERE id=?').get(group)
  if (!selected) return stale
  if (op === 'search') return [200, selection(db, selected, input.query)]
  // All edits, deletions and exports are tied to the exact group snapshot the
  // user reviewed. A deleted record cannot be re-created by a late edit.
  const conflict = () => [409, { error: 'conflict', current: selection(db, selected) }]
  if (version !== selected.version) return conflict()
  if (op === 'export') {
    return [200, { format: 'tobkiri-local-memory/1', name: selected.name,
      records: selection(db, selected).rows.map(({ text, updated }) =>
        ({ text, updatedAt: new Date(updated).toISOString() })) }]
  }
  if (op === 'remove') {
    if (db.prepare('SELECT 1 FROM records WHERE notebook=? LIMIT 1').get(group)) return [409, { error: 'nonempty' }]
    db.prepare('DELETE FROM notebooks WHERE id=?').run(group)
    return [200, catalog(db, profile, true, epoch)]
  }
  if (op === 'add') {
    const count = db.prepare('SELECT count(*) AS n FROM records WHERE notebook=?').get(group)
    if (count.n >= 128) return [422, { error: 'full' }]
    db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)').run(group, randomUUID(), text, Date.now())
  } else {
    const result = op === 'edit'
      ? db.prepare('UPDATE records SET text=?, updated=? WHERE notebook=? AND id=?').run(text, Date.now(), group, id)
      : db.prepare('DELETE FROM records WHERE notebook=? AND id=?').run(group, id)
    if (!result.changes) return conflict()
  }
  db.prepare('UPDATE notebooks SET version=version+1 WHERE id=?').run(group)
  return [200, selection(db, { ...selected, version: version + 1 })]
}

// The launcher owns the profile. Never infer it from process.cwd(), a port,
// a browser-provided path, the current session, or an environment fallback.
export function memoryStore({ dir, name }) {
  if (!isAbsolute(dir) || !name) throw Error('Missing DSH profile')
  const folder = join(dir, '.tobkiri-local-memory')
  const file = join(folder, 'memory.sqlite')
  const initial = randomUUID()
  return input => {
    if (!accepts(input)) return [400, { error: 'invalid' }]
    const stat = path => lstatSync(path, { throwIfNoEntry: false })
    const folderInfo = stat(folder)
    if (!stat(dir)?.isDirectory() || (folderInfo && !folderInfo.isDirectory())) throw Error('Invalid profile')
    const existing = stat(file)
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw Error('Invalid database')
    if (!existing?.size) {
      if (input.op === 'status') return [200, catalog(null, name, false, initial)]
      if (input.op !== 'enable' || input.epoch !== initial) return stale
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      if (!existing) closeSync(openSync(file, 'wx', 0o600))
    }
    const db = new DatabaseSync(file)
    try {
      const read = ['status', 'search', 'export'].includes(input.op)
      db.exec('PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON')
      db.exec(read ? 'BEGIN' : 'BEGIN IMMEDIATE')
      if (input.op === 'enable' && input.epoch === initial) {
        db.exec(schema)
        db.prepare('INSERT OR IGNORE INTO settings VALUES (1, ?, 0, ?)').run(name, initial)
      }
      const result = execute(db, name, input)
      db.exec(result[0] === 200 ? 'COMMIT' : 'ROLLBACK')
      return result
    } finally {
      db.close()
    }
  }
}
