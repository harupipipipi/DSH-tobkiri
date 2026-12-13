import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// DSH's JSON backend does not serialize writers from two Host processes.
// This bounded, per-workspace row is read and replaced inside one SQLite
// transaction. Never recreate a missing ledger under an existing receiver.
function check(ok) {
  if (!ok) throw Error('Receipt ledger unavailable');
}

function checked(path, directory) {
  const file = lstatSync(path);
  check(file.uid === process.getuid() && (file.mode & 0o777) === (directory ? 0o700 : 0o600));
  check(directory ? file.isDirectory() : file.isFile() && file.nlink === 1);
}

export function transaction({ directory, workspace }, op, run) {
  let db, pending = false;
  try {
    check(process.platform === 'linux' && isAbsolute(directory) && realpathSync(directory) === directory);
    const profile = lstatSync(directory);
    check(profile.isDirectory() && profile.uid === process.getuid() && (profile.mode & 0o022) === 0);
    check(/^[a-f0-9-]{36}$/.test(workspace));
    const root = join(directory, '.tobkiri-notices-v1-' + workspace);
    const file = join(root, 'receipts.sqlite');
    const fresh = !lstatSync(root, { throwIfNoEntry: false });
    if (fresh) {
      if (op !== 'initialize') return { status: 'off', view: null, preview: null };
      pending = true;
      mkdirSync(root, { mode: 0o700 });
      closeSync(openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600));
    }
    checked(root, true);
    checked(file, false);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      if (lstatSync(file + suffix, { throwIfNoEntry: false })) checked(file + suffix, false);
    }
    const readOnly = op === 'inspect' || op === 'preview';
    db = new DatabaseSync(file, { readOnly, allowExtension: false, timeout: 2000 });
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
    db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    if (fresh) db.exec('CREATE TABLE mailbox(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL) STRICT');
    const current = fresh ? null : JSON.parse(db.prepare(
      'SELECT body FROM mailbox WHERE id=1 AND length(body) BETWEEN 1 AND 262144'
    ).get().body);
    if (!fresh) check(current !== null && typeof current === 'object' && !Array.isArray(current));
    const { result, save, checkCurrent } = run(current);
    if (save) {
      check(!readOnly);
      const text = JSON.stringify(save);
      check(text.length <= 262144);
      const sql = fresh ? 'INSERT INTO mailbox(id,body) VALUES(1,?)' : 'UPDATE mailbox SET body=? WHERE id=1';
      check(db.prepare(sql).run(text).changes === 1);
    }
    checkCurrent();
    pending = pending || !!save;
    db.exec('COMMIT');
    checkCurrent();
    return result;
  } catch {
    return { status: pending ? 'unknown' : 'unavailable', view: null, preview: null };
  } finally {
    // Closing an uncommitted connection rolls back its transaction.
    try { db?.close(); }
    catch { return { status: pending ? 'unknown' : 'unavailable', view: null, preview: null }; }
  }
}
