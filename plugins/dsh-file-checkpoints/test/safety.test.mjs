import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { guarded, maxBytes, pathParts, plain, sha } from '../lib/files.js';
import { append, capacity, ttl, vaultFor } from '../lib/vault.js';

test('accept a single literal relative text path, never globs or hidden/credential paths', () => {
  assert.deepEqual(pathParts('資料/計画 1.md'), ['資料', '計画 1.md']);
  for (const name of ['../notes.md', '/local/file.js', '~/.ssh/id_rsa', 'C:/test.js', 'x\\a.js',
    '.env.txt', 'a/.hidden/b.py', 'a/token.js', '*.ts', 'docs/', 'x\0.txt', 'x.exe', 'dir//file.js']) {
    assert.throws(() => pathParts(name));
  }
});

test('bounded UTF-8 with exact CRLF and empty file; reject binary, control and sensitive content', () => {
  for (const value of ['', 'before\r\n日本語\n', '\uFEFFinput']) assert.equal(plain(Buffer.from(value)), value);
  for (const bad of [new Uint8Array([0xff]), Buffer.from('x\0y'), Buffer.alloc(maxBytes + 1, 32),
    Buffer.from('password = example'), Buffer.from('{"api_key": "example"}'), Buffer.from('x\u202Ey')]) {
    assert.throws(() => plain(bad));
  }
});

test('create cannot overwrite, replacement and deletion insist on the captured version', () => {
  assert.deepEqual(guarded('write', null), { kind: 'createIfAbsent' });
  const guard = { kind: 'replaceIfVersion', version: 'A' };
  assert.equal(guarded('write', 'A', guard), guard);
  assert.deepEqual(guarded('delete', 'A'), { version: 'A' });
  assert.throws(() => guarded('delete', null));
  assert.throws(() => guarded('write', 'B', guard));
  assert.throws(() => guarded('edit', 'A', { version: 'B' }));
});

const localOnly = { skip: !process.getuid && 'requires POSIX owner permissions' };
const side = content => ({ bytes: Buffer.from(content), hash: sha(content), version: sha(content), parents: 'lineage' });
async function fixture(t) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'dsh-file-store-')));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const scope = { key: sha('synthetic') };
  return { scope, profile, vault: vaultFor(profile) };
}

test('new process can recover a completed pair only; invalid, claimed or tampered records fail closed', localOnly, async t => {
  const { scope, profile, vault } = await fixture(t);
  const slot = await vault.begin(scope, 'doc.txt', side('old'));
  assert.equal((await lstat(slot.dir)).mode & 0o777, 0o700);
  assert.equal((await lstat(join(slot.dir, 'before'))).mode & 0o777, 0o600);
  await assert.rejects(vault.record(scope, slot.id));
  await vault.complete(slot, side('new'));
  assert.equal((await vaultFor(profile).record(scope, slot.id)).oldText, 'old');
  assert.deepEqual(await vault.list({ key: sha('other') }), []);
  await assert.rejects(vault.record(scope, '../not-a-key'));
  await writeFile(join(slot.dir, 'before'), 'changed');
  await assert.rejects(vault.record(scope, slot.id));
  await writeFile(join(slot.dir, 'before'), 'old');
  await append(slot.dir, 'claimed', { at: Date.now() });
  await assert.rejects(append(slot.dir, 'claimed', {}));
  assert.equal((await vault.list(scope))[0].state, 'uncertain');
  await assert.rejects(vault.record(scope, slot.id));
});

test('expired item cannot be read, still counts toward quota, and requires individual disposal', localOnly, async t => {
  const { scope, profile, vault } = await fixture(t);
  const saved = await vault.begin(scope, 'first.txt', side('retain'));
  await vault.complete(saved, side('edited'));
  const stale = String(Date.now() - ttl - 1000) + saved.id.slice(13);
  const folder = join(profile, 'tobkiri-file-checkpoints', scope.key, stale);
  await rename(saved.dir, folder);
  for (let n = 1; n < capacity; n++) await vault.begin(scope, 'test.txt', side('case ' + n));
  await assert.rejects(vault.begin(scope, 'extra.txt', side('no space')));
  const rows = await vault.list(scope);
  assert.equal(rows.length, capacity);
  assert.equal(rows.at(-1).state, 'expired');
  assert.equal(rows.at(-1).name, undefined);
  await assert.rejects(vault.record(scope, stale));
  assert.equal(await readFile(join(folder, 'before'), 'utf8'), 'retain');
  await vault.discard(scope, stale);
  assert.equal((await vault.list(scope)).length, capacity - 1);
});

test('vault refuses a linked or shared directory before writing any private records', localOnly, async t => {
  const { scope, profile, vault } = await fixture(t);
  const base = join(profile, 'tobkiri-file-checkpoints');
  const elsewhere = join(profile, 'untouched');
  await mkdir(elsewhere);
  await symlink(elsewhere, base);
  await assert.rejects(vault.begin(scope, 'note.md', side('blocked')));
  assert.deepEqual(await readdir(elsewhere), []);
  await rename(base, join(profile, 'old-link'));
  await mkdir(base);
  await chmod(base, 0o750);
  await assert.rejects(vault.list(scope));
});
