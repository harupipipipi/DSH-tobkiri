import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { requireThat } from './adapters.js'

// The quota counts dispatch reservations, not vendor bills. Never refund an
// uncertain delivery. The row is shared by all service instances of this profile.
export function budget(directory, limit, date = () => new Date().toISOString().slice(0, 10)) {
  requireThat(isAbsolute(directory) && Number.isInteger(limit) && limit > 0 && limit <= 100)
  const folder = join(directory, '.tobkiri-search-providers')
  const file = join(folder, 'attempts.sqlite')
  const stat = path => lstatSync(path, { throwIfNoEntry: false })
  return (reserveDay = null) => {
    const container = stat(folder)
    const existing = stat(file)
    requireThat(stat(directory)?.isDirectory() && (!container || container.isDirectory()) &&
      (!existing || existing.isFile() && existing.nlink === 1), 'quota')
    const today = date()
    if (!existing && !reserveDay) return { day: today, remaining: limit, limit }
    if (!existing) {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      closeSync(openSync(file, 'wx', 0o600))
    }
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
      if (!existing) db.exec('CREATE TABLE tally (id INTEGER PRIMARY KEY CHECK(id=1), day TEXT NOT NULL, used INTEGER NOT NULL, cap INTEGER NOT NULL) STRICT')
      const row = db.prepare('SELECT * FROM tally WHERE id=1').get()
      requireThat(!existing || (row && row.day <= today && row.used >= 0 && row.cap >= row.used), 'quota')
      const sameDay = row?.day === today
      const used = sameDay ? row.used : 0
      // A higher new setting never restores quota on an already charged day.
      const cap = sameDay ? Math.min(limit, row.cap) : limit
      if (reserveDay) {
        requireThat(reserveDay === today && used < cap, 'limit')
        db.prepare('INSERT OR REPLACE INTO tally VALUES(1,?,?,?)').run(today, used + 1, cap)
      }
      db.exec('COMMIT')
      return { day: today, limit: cap, remaining: Math.max(0, cap - used - Number(!!reserveDay)) }
    } finally { db.close() }
  }
}
