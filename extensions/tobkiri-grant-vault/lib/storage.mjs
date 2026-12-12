import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { check, fixed, grant, seal, unseal, VaultError } from './seal.mjs';

const privateMode = (stat, mode) => stat.uid === process.getuid() && (stat.mode & 0o7777) === mode;
function location() {
  check(process.platform === 'linux' && constants.O_NOFOLLOW, 'UNSUPPORTED_PLATFORM');
  return join(process.cwd(), '.tobkiri-grant-v1');
}
function identity(dir) {
  const s = lstatSync(dir);
  check(s.isDirectory() && privateMode(s, 0o700) && realpathSync(dir) === dir, 'UNSAFE_LOCATION');
  return s.dev + ':' + s.ino;
}
function read(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && privateMode(stat, 0o600) && stat.nlink === 1, 'UNSAFE_LOCATION');
    check(stat.size > 0 && stat.size <= 32768, 'UNKNOWN_FORMAT');
    const bytes = readFileSync(fd);
    check(bytes.length === stat.size, 'CHANGED');
    return bytes;
  } finally { closeSync(fd); }
}

// Old ciphertext and the replacement MUST use a single key handle. A
// backend change in the middle cannot silently rekey a successful refresh.
// The staged copy must then open with a fresh acquisition of that same key.
function lease(binding) {
  let acquired;
  return { ids: binding.ids, key: () => (acquired ??= binding.key()) };
}
function syncDirectory(dir) {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

async function publish(store, binding, before, bytes, revision, live) {
  const { dir, file, serial } = store;
  const temp = join(dir, 'sealed-' + randomUUID() + '.tmp');
  let staged = false, replaced = false;
  try {
    check(identity(dir) === serial, 'CHANGED');
    const fd = openSync(temp, 'wx', 0o600);
    staged = true;
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    const stagedBytes = read(temp);
    check(stagedBytes.equals(bytes), 'VERIFY_FAILED');
    const checked = await unseal(binding, stagedBytes);
    check(checked.revision === revision, 'VERIFY_FAILED');
    check(live() && identity(dir) === serial && read(temp).equals(bytes), 'CHANGED');
    if (before) check(read(file).equals(before), 'CHANGED');
    else check(!lstatSync(file, { throwIfNoEntry: false }), 'CHANGED');
    renameSync(temp, file);
    replaced = true;
    syncDirectory(dir);
  } catch (error) {
    if (replaced) throw new VaultError('COMMIT_UNKNOWN');
    if (error instanceof VaultError) throw error;
    throw new VaultError('WRITE_FAILED');
  } finally {
    if (staged && !replaced) {
      try { if (identity(dir) === serial) unlinkSync(temp); } catch { /* ciphertext only */ }
    }
  }
}

export async function initialize(source) {
  const binding = fixed(source), dir = location(), file = join(dir, 'sealed.json');
  check(!lstatSync(dir, { throwIfNoEntry: false }), 'CREATE_REFUSED');
  const bytes = await seal(binding, 0, null);
  // Independent new deployment only. A partial or existing directory is
  // not a fresh vault, even when its sealed document cannot be found.
  try { mkdirSync(dir, { mode: 0o700 }); } catch { throw new VaultError('CREATE_REFUSED'); }
  const serial = identity(dir);
  await publish({ dir, file, serial }, binding, null, bytes, 0, () => true);
}

export function storage(source, live) {
  const binding = fixed(source), dir = location(), serial = identity(dir);
  const file = join(dir, 'sealed.json');
  let uncertain = false, wrote = false;
  function snapshot() {
    check(!uncertain, 'COMMIT_UNKNOWN');
    check(live() && identity(dir) === serial, 'UNAVAILABLE');
    try { return read(file); }
    catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError('UNAVAILABLE');
    }
  }
  async function load() {
    const opened = await unseal(binding, snapshot());
    check(live(), 'UNAVAILABLE');
    return opened;
  }
  async function update(mutate, erase = false) {
    let published = false;
    try {
      check(live() && !uncertain && identity(dir) === serial, 'UNAVAILABLE');
      const lock = lstatSync(file + '.lock', { throwIfNoEntry: false });
      if (lock) check(lock.isFile() && privateMode(lock, 0o600) && lock.nlink === 1, 'UNSAFE_LOCATION');
      return await withFileLock(file, async () => {
        const before = snapshot(), held = lease(binding);
        const { record, revision } = await unseal(held, before);
        check(live(), 'UNAVAILABLE');
        let next;
        if (erase) next = record ? null : undefined;
        else {
          try { next = await mutate(record ? structuredClone(record) : undefined); }
          catch { throw new VaultError('MUTATION_FAILED'); }
        }
        // The official contract: undefined means the caller declined a
        // change. Do not increment revision or notify a successful commit.
        if (next === undefined) return { changed: false, value: record ?? undefined };
        const value = erase ? null : grant(next);
        const bytes = await seal(held, revision + 1, value);
        await publish({ dir, file, serial }, binding, before, bytes, revision + 1, live);
        published = wrote = true;
        return { changed: true, value: value ?? undefined };
      }, { waitMs: 30000 });
    } catch (error) {
      if (published || (error instanceof VaultError && error.code === 'COMMIT_UNKNOWN')) {
        uncertain = true;
        throw new VaultError('COMMIT_UNKNOWN');
      }
      if (error instanceof VaultError) throw error;
      throw new VaultError(error?.code === 'FILE_LOCK_TIMEOUT' ? 'BUSY' : 'UNAVAILABLE');
    }
  }
  return { load, update, get wrote() { return wrote; } };
}
