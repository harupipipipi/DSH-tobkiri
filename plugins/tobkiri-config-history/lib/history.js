import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const LIMIT = 50;
export const revisionOf = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

// Neither a user-supplied label nor a settings object ever crosses this
// boundary. Recheck disk rows as well as new receipts before displaying them.
export function receipt({ time, area, outcome, revision }) {
  if (!Number.isSafeInteger(time) || time < 0 || time > 8640000000000000 ||
      !['palette', 'typography'].includes(area) ||
      !['committed', 'unchanged', 'rejected', 'conflict', 'unknown'].includes(outcome) ||
      (revision !== null && revisionOf(revision) === null)) throw Error('invalid receipt');
  return Object.freeze({ time, area, outcome, revision });
}

function withHistory(profileDir, run) {
  if (!isAbsolute(profileDir)) throw Error('missing profile');
  const dir = join(profileDir, '.tobkiri-config-history');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'receipts.sqlite'));
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY, time INTEGER NOT NULL,
        area TEXT NOT NULL, outcome TEXT NOT NULL, revision INTEGER
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS trim_history AFTER INSERT ON history
      BEGIN
        DELETE FROM history WHERE id <= NEW.id - ${LIMIT};
      END;
    `);
    return run(db);
  } finally {
    db.close();
  }
}

export function list(profileDir) {
  return withHistory(profileDir, db => db.prepare(
    'SELECT time, area, outcome, revision FROM history ORDER BY id DESC LIMIT ?',
  ).all(LIMIT).map(receipt));
}

export function append(profileDir, event) {
  const { time, area, outcome, revision } = receipt(event);
  withHistory(profileDir, db => db.prepare(
    'INSERT INTO history (time, area, outcome, revision) VALUES (?, ?, ?, ?)',
  ).run(time, area, outcome, revision));
}
