import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, inspect, keys, validId } from './flow.js'

const hash = text => createHash('sha256').update(text).digest('hex')
const positive = n => Number.isSafeInteger(n) && n > 0
const schema = `
  CREATE TABLE IF NOT EXISTS owner (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1), profile TEXT NOT NULL, epoch TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS versions (
    id TEXT NOT NULL, revision INTEGER NOT NULL, savedAt INTEGER NOT NULL,
    body TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (id, revision)
  ) STRICT;`

function verify(input) {
  if (input?.op === 'catalog') return keys(input, ['op'])
  const fields = ['op', 'epoch', 'id', 'revision']
  if (input?.op === 'read') {
    keys(input, fields)
    check(input.revision === null || positive(input.revision))
  } else {
    keys(input, [...fields, 'digest', 'text'])
    check(input.op === 'save' && typeof input.text === 'string' &&
      (input.revision === 0 ? input.digest === null : positive(input.revision) &&
        typeof input.digest === 'string' && /^[a-f0-9]{64}$/.test(input.digest)))
  }
  check(typeof input.epoch === 'string' && input.epoch.length === 36 && validId(input.id))
}

function unpack(row) {
  check(row && hash(row.body) === row.digest, 'corrupt')
  const { definition } = inspect(row.body, row.id)
  check(JSON.stringify(definition) === row.body, 'corrupt')
  const { changes, ...base } = definition
  return { ...row, title: definition.title, definitionHash: hash(JSON.stringify(base)),
    changesHash: hash(JSON.stringify(changes)), count: changes.actions.length }
}

function latest(db, id) {
  return db.prepare('SELECT * FROM versions WHERE id=? ORDER BY revision DESC LIMIT 1').get(id)
}

function operation(db, input, profile) {
  const owner = db.prepare('SELECT * FROM owner WHERE singleton=1').get()
  check(owner?.profile === profile, 'denied')
  const { epoch } = owner
  const { op, id, revision, digest, text } = input
  if (op === 'catalog') {
    const ids = db.prepare('SELECT DISTINCT id FROM versions ORDER BY id').all()
    const rows = ids.map(({ id }) => {
      const { title, revision } = unpack(latest(db, id))
      return { id, title, revision }
    })
    return { epoch, rows }
  }
  check(input.epoch === epoch, 'stale')
  const before = latest(db, id)
  if (before) unpack(before)
  if (op === 'save') {
    check((before?.revision ?? 0) === revision && (before?.digest ?? null) === digest, 'stale')
    const { definition } = inspect(text, id)
    const body = JSON.stringify(definition)
    if (before?.body !== body) {
      check(revision < 40 && (before || db.prepare('SELECT COUNT(DISTINCT id) AS n FROM versions').get().n < 16), 'size')
      db.prepare('INSERT INTO versions VALUES (?,?,?,?,?)').run(id, revision + 1, Date.now(), body, hash(body))
    }
  }
  const rows = db.prepare('SELECT * FROM versions WHERE id=? ORDER BY revision DESC').all(id).map(unpack)
  const selected = op === 'read' && revision !== null ? rows.find(r => r.revision === revision) : rows[0]
  check(selected, 'stale')
  const history = rows.map(({ body, ...metadata }) => metadata)
  return { epoch, id, revision: selected.revision, digest: selected.digest, text: selected.body, history }
}

// Only the injected profile directory is authoritative. No file path from the browser.
export function store({ dir, name }) {
  if (!isAbsolute(dir) || !name) throw Error('Missing DSH profile')
  const folder = join(dir, '.tobkiri-flow-studio')
  const file = join(folder, 'versions.sqlite')
  const initial = randomUUID()
  const stat = path => lstatSync(path, { throwIfNoEntry: false })
  return input => {
    verify(input)
    const container = stat(folder)
    check(stat(dir)?.isDirectory() && (!container || container.isDirectory()), 'denied')
    const existing = stat(file)
    check(!existing || existing.isFile() && existing.nlink === 1, 'denied')
    if (!existing?.size) {
      if (input.op === 'catalog') return { epoch: initial, rows: [] }
      check(input.op === 'save' && input.epoch === initial && input.revision === 0, 'stale')
      inspect(input.text, input.id)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      if (!existing) closeSync(openSync(file, 'wx', 0o600))
    }
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      db.exec(input.op === 'save' ? 'BEGIN IMMEDIATE' : 'BEGIN')
      if (!existing?.size) {
        db.exec(schema)
        db.prepare('INSERT OR IGNORE INTO owner VALUES (1,?,?)').run(name, initial)
      }
      const answer = operation(db, input, name)
      db.exec('COMMIT')
      return answer
    } finally {
      // Closing an uncommitted transaction rolls it back, including a failed first insert.
      db.close()
    }
  }
}
