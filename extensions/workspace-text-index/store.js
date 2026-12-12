import { closeSync, constants as C, fstatSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { child, directory, identity, requireValid } from './scope.js'

function privateFile(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (stat) requireValid(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid())
    && !(stat.mode & 0o077n), 'UNSAFE_STORAGE')
  return stat
}

// A receipt outside SQLite binds removal to this owner's original file even if
// its contents have become unreadable. Never adopt, reset or delete a stranger's DB.
function location(scope, create) {
  const dir = directory(scope.storage)
  try {
    const stat = fstatSync(dir, { bigint: true })
    scope.storageId ??= identity(stat)
    requireValid(scope.storageId === identity(stat), 'UNSAFE_STORAGE')
    requireValid(stat.uid === BigInt(process.getuid()) && !(stat.mode & 0o077n), 'UNSAFE_STORAGE')
    const file = child(dir, 'text-index-' + scope.owner + '.sqlite')
    const receipt = file + '.owner'
    for (const suffix of ['-wal', '-shm', '-journal']) requireValid(!privateFile(file + suffix), 'UNSAFE_STORAGE')
    let data = privateFile(file)
    const proof = privateFile(receipt)
    if (!data && !proof) {
      if (!create) return { dir, absent: true }
      writeFileSync(file, '', { mode: 0o600, flag: 'wx' })
      data = privateFile(file)
      writeFileSync(receipt, scope.owner + ':' + identity(data), { mode: 0o600, flag: 'wx' })
      return { dir, file, receipt, fresh: true }
    }
    requireValid(data && proof && proof.size < 256, 'UNSAFE_STORAGE')
    const fd = openSync(receipt, C.O_RDONLY | C.O_NOFOLLOW)
    try {
      requireValid(readFileSync(fd, 'utf8') === scope.owner + ':' + identity(data), 'UNSAFE_STORAGE')
    } finally { closeSync(fd) }
    return { dir, file, receipt, fresh: false }
  } catch (error) {
    closeSync(dir)
    throw error
  }
}

export function removeStore(scope) {
  const loc = location(scope, false)
  try {
    if (loc.absent) return { removed: false, reason: 'absent' }
    unlinkSync(loc.file)
    unlinkSync(loc.receipt)
    return { removed: true, owner: scope.owner }
  } finally { closeSync(loc.dir) }
}

export function openStore(scope) {
  // A missing SQLite/FTS5 implementation must not disable the host grep path.
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const { dir, file, fresh } = location(scope, true)
  let db
  function close() {
    try { db?.close() } finally { closeSync(dir) }
  }
  try {
    db = new DatabaseSync(file, { allowExtension: false })
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
    if (fresh) {
      db.exec(`
        PRAGMA application_id=1415072049;
        CREATE TABLE meta(owner TEXT NOT NULL, policy TEXT, generation INTEGER NOT NULL);
        CREATE TABLE docs(path TEXT PRIMARY KEY, stamp TEXT, sha256 TEXT, modifiedMs INTEGER, size INTEGER, lineCount INTEGER);
        CREATE VIRTUAL TABLE lines USING fts5(body, path UNINDEXED, line UNINDEXED, tokenize='trigram case_sensitive 1');
        INSERT INTO lines(lines,rank) VALUES('secure-delete',1);
      `)
      db.prepare('INSERT INTO meta VALUES (?, NULL, 0)').run(scope.owner)
    }
    requireValid(db.prepare('PRAGMA application_id').get().application_id === 1415072049 &&
      db.prepare('SELECT owner FROM meta').get()?.owner === scope.owner, 'UNSAFE_STORAGE')
    requireValid(db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok', 'CORRUPT')
    db.exec(`
      PRAGMA secure_delete=ON; PRAGMA journal_mode=MEMORY;
      INSERT INTO lines(lines) VALUES ('integrity-check');
    `)
    function version() {
      const parent = fstatSync(dir)
      requireValid(parent.uid === process.getuid() && !(parent.mode & 0o077), 'UNSAFE_STORAGE')
      const data = privateFile(file)
      requireValid(data, 'UNSAFE_STORAGE')
      return [data.dev, data.ino, data.size, data.ctimeNs, data.mtimeNs].join(':')
    }
    return { close, ...queries(db, scope, version) }
  } catch (error) {
    close()
    throw error
  }
}

function queries(db, scope, version) {
  let expected = version()
  function verify() { requireValid(expected === version(), 'CACHE_CHANGED') }
  const insertDoc = db.prepare('INSERT INTO docs VALUES (?, ?, ?, ?, ?, ?)')
  const insertLine = db.prepare('INSERT INTO lines VALUES (?, ?, ?)')
  return {
    snapshot() {
      verify()
      const { policy, generation } = db.prepare('SELECT policy, generation FROM meta').get()
      const docs = new Map(db.prepare('SELECT * FROM docs').all().map(doc => [doc.path, doc]))
      return { policy, generation, docs }
    },

    commit(previous, drop, changes) {
      verify()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (drop.length) {
          const paths = JSON.stringify(drop)
          db.prepare('DELETE FROM lines WHERE path IN (SELECT value FROM json_each(?))').run(paths)
          db.prepare('DELETE FROM docs WHERE path IN (SELECT value FROM json_each(?))').run(paths)
        }
        for (const doc of changes) {
          insertDoc.run(doc.path, doc.stamp, doc.sha256, doc.modifiedMs, doc.size, doc.lines.length)
          doc.lines.forEach((line, index) => {
            if (line) insertLine.run(line, doc.path, index + 1)
          })
        }
        const saved = db.prepare('UPDATE meta SET policy=?, generation=generation+1 WHERE generation=?')
          .run(scope.policy, previous.generation)
        requireValid(saved.changes === 1, 'CONCURRENT_UPDATE')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      expected = version()
    },

    page(paths, query, limit, offset) {
      verify()
      // FTS5 trigram is a literal substring index. Short Japanese queries and
      // acronyms need an exact scan, not an empty FTS response.
      const short = [...query].length < 3
      const clause = short ? 'instr(body, ?) > 0' : 'lines MATCH ?'
      const phrase = short ? query : '"' + query.replaceAll('"', '""') + '"'
      return db.prepare(`
        SELECT d.path, d.sha256, d.modifiedMs, lines.line, lines.body
        FROM lines JOIN docs d ON d.path=lines.path
        WHERE ${clause} AND d.path IN (SELECT value FROM json_each(?))
        ORDER BY d.path, lines.line LIMIT ? OFFSET ?
      `).all(phrase, JSON.stringify(paths), limit + 1, offset)
    },
  }
}
