import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const child = fileURLToPath(new URL('child.mjs', import.meta.url));
const random = () => randomBytes(32).toString('hex');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-grant-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, '.tobkiri-grant-v1');
  const file = join(root, 'sealed.json');
  const pin = { vaultId: randomUUID(), slotId: randomUUID(), backendId: randomUUID() };
  const synthetic = { pin, seed: random(), access: 'synthetic-' + randomUUID(), refresh: 'synthetic-' + randomUUID() };
  const bytes = () => readFileSync(file);
  const unchanged = before => assert(bytes().equals(before), 'original ciphertext changed');
  function inspect() {
    assert.deepEqual(readdirSync(root), ['sealed.json']);
    assert.equal(statSync(root).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const data = bytes();
    assert(![synthetic.access, synthetic.refresh, synthetic.seed, Buffer.from(synthetic.seed, 'hex'),
      '"access"', '"refresh"', '"payload"'].some(x => data.includes(x)), 'plaintext or key on disk');
    const [header] = JSON.parse(data);
    assert(header[2] === pin.vaultId && header[3] === pin.backendId && header[4] === pin.slotId);
    return header[6];
  }
  function run(op, args = {}) {
    return new Promise((resolve, reject) => {
      const worker = spawn(process.execPath, [child], {
        cwd: dir, timeout: 12000, env: { HOME: dir, DSH_HOME: dir }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = false;
      worker.stdout.on('data', chunk => { stdout += chunk; });
      worker.stderr.on('data', () => { stderr = true; });
      const fail = () => reject(Error('isolated test failed: ' + op + (args.fault ? '/' + args.fault : '')));
      worker.on('error', fail);
      worker.stdin.on('error', fail);
      worker.on('close', code => {
        if (code !== 0 || stderr || stdout !== 'OK\n') fail();
        else resolve();
      });
      worker.stdin.end(JSON.stringify({ ...synthetic, op, ...args }));
    });
  }
  async function ready() {
    await run('create');
    const first = inspect();
    await run('authorize', { index: 1 });
    assert.notEqual(inspect(), first);
  }
  return { run, pin, ready, inspect, unchanged, bytes, root, file, dir };
}

test('official authorization.commit → provider → notification → fresh Host, cancel, noop, erase', async t => {
  const x = fixture(t);
  await x.ready();
  await x.run('check', { index: 1, revision: 1 });
  const before = x.bytes();
  await x.run('cancel', { index: 2, staged: false });
  await x.run('noop', { staged: false });
  x.unchanged(before);
  await x.run('erase');
  x.inspect();
  await x.run('check', { index: 0, revision: 2 });
});

test('independent Host refreshes serialize the complete read-modify-write cycle', async t => {
  const x = fixture(t);
  await x.ready();
  const nonce = x.inspect();
  await Promise.all([x.run('refresh', { side: 'left' }), x.run('refresh', { side: 'right' })]);
  assert.notEqual(x.inspect(), nonce);
  await x.run('check', { index: 3, revision: 3 });
});

test('missing or inaccessible key, wrong key, extractable handle and recovery at the original backend', async t => {
  const x = fixture(t);
  await x.run('create', { fault: 'offline', code: 'KEY_UNAVAILABLE' });
  assert(!existsSync(x.root));
  await x.ready();
  const before = x.bytes();
  for (const fault of ['missing', 'offline', 'extractable']) {
    await x.run('authorize', { index: 2, fault, code: 'KEY_UNAVAILABLE', noUse: true, staged: false });
    x.unchanged(before);
  }
  await x.run('authorize', { index: 2, seed: random(), code: 'UNREADABLE', noUse: true });
  x.unchanged(before);
  await x.run('check', { index: 1, revision: 1 });
  await x.run('refresh');
  await x.run('check', { index: 2, revision: 2 });
});

test('interrupted initialization never resumes an empty or pre-existing vault', async t => {
  const x = fixture(t);
  await x.run('create', { fault: 'lost', code: 'KEY_UNAVAILABLE', staged: true });
  assert(!existsSync(x.file));
  await x.run('create', { code: 'CREATE_REFUSED', noKey: true });
  await x.run('authorize', { index: 1, code: 'UNAVAILABLE', noKey: true, noUse: true });
  assert(!existsSync(x.file));
});

test('different vault, backend, slot or audience cannot write; do not ask another backend for a key', async t => {
  const x = fixture(t);
  await x.ready();
  const before = x.bytes();
  for (const field of ['vaultId', 'backendId', 'slotId']) {
    await x.run('authorize', { index: 2, pin: { ...x.pin, [field]: randomUUID() },
      code: 'BINDING_MISMATCH', noUse: true, noKey: true });
    x.unchanged(before);
  }
  await x.run('different', { code: 'OUT_OF_SCOPE' });
  await x.run('create', { code: 'CREATE_REFUSED', noKey: true });
  x.unchanged(before);
});

test('final verification catches loss or switch of key before replacement; old record survives', async t => {
  const x = fixture(t);
  await x.ready();
  const before = x.bytes();
  for (const [fault, code] of [['lost', 'KEY_UNAVAILABLE'], ['changed', 'UNREADABLE']]) {
    await x.run('authorize', { index: 2, fault, code, staged: true });
    x.unchanged(before);
    x.inspect();
  }
  await x.run('check', { index: 1, revision: 1 });
});

test('write, short write, rename and invalid grant failures never replace the old ciphertext', async t => {
  const x = fixture(t);
  await x.ready();
  const before = x.bytes();
  for (const [fault, code] of [['disk', 'WRITE_FAILED'], ['truncated', 'VERIFY_FAILED'],
    ['rename', 'WRITE_FAILED'], ['format', 'UNSUPPORTED_GRANT']]) {
    await x.run('authorize', { index: 2, fault, code, staged: fault !== 'format' });
    x.unchanged(before);
    x.inspect();
  }
  await x.run('exception', { code: 'MUTATION_FAILED' });
  x.unchanged(before);
  await x.run('check', { index: 1, revision: 1 });
});

test('error after replacement reports unknown instead of retry or rollback; verify by reopening', async t => {
  const x = fixture(t);
  await x.ready();
  await x.run('authorize', { index: 2, fault: 'sync', code: 'COMMIT_UNKNOWN' });
  x.inspect();
  await x.run('check', { index: 2, revision: 2 });
});

test('altered ciphertext, authenticated header, permissions, unknown format and loss do not bootstrap', async t => {
  const x = fixture(t);
  await x.ready();
  const good = x.bytes();
  const [header, cipher] = JSON.parse(good);
  const changed = (cipher[0] === 'a' ? 'b' : 'a') + cipher.slice(1);
  const mutated = [...header];
  mutated[5]++;
  for (const [contents, code] of [[JSON.stringify([header, changed]) + '\n', 'UNREADABLE'],
    [JSON.stringify([mutated, cipher]) + '\n', 'UNREADABLE'], ['unsupported-format\n', 'UNKNOWN_FORMAT']]) {
    writeFileSync(x.file, contents);
    const before = x.bytes();
    await x.run('authorize', { index: 2, code, noUse: true, staged: false });
    x.unchanged(before);
  }
  writeFileSync(x.file, good);
  chmodSync(x.file, 0o644);
  await x.run('authorize', { index: 2, code: 'UNSAFE_LOCATION', noKey: true });
  chmodSync(x.file, 0o600);
  renameSync(x.file, x.file + '.withheld');
  await x.run('authorize', { index: 2, code: 'UNAVAILABLE', noKey: true });
  assert(!existsSync(x.file));
  renameSync(x.file + '.withheld', x.file);
  await x.run('check', { index: 1, revision: 1 });
});
