import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { local } from '../lib/receipt.js';
import rules from '../lib/client.cjs';
import { context, scope, senderFixture, workspaceId } from './synthetic.mjs';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'notice-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, '.tobkiri-notices-v1-' + workspaceId);
  const fixture = context(directory);
  const sender = senderFixture();
  const run = (op, fields = {}, host = fixture.ctx, target = scope) =>
    local(host, target, { op, ...(['inspect', 'preview'].includes(op) ? {} : { confirmed: true }), ...fields });
  const enroll = () => {
    const response = run('initialize');
    assert.equal(response.status, 'prepared');
    const { receiver, version } = response.view;
    const enabled = run('enroll', { version, ...sender.enroll(receiver) });
    assert.equal(enabled.status, 'enabled');
    return enabled.view;
  };
  return { root, directory, ...fixture, run, sender, enroll };
}

test('disabled, non-owner, remote authority, denied resource, archived, disconnected: no ledger', t => {
  const x = setup(t);
  assert.equal(x.run('inspect').status, 'off');
  for (const opts of [{ owner: false }, { remote: true }, { grants: false }, { archived: true }]) {
    assert.equal(x.run('initialize', {}, context(x.directory, opts).ctx).status, 'unavailable');
  }
  assert.equal(x.run('initialize', { confirmed: false }).status, 'unavailable');
  x.cancel();
  assert.equal(x.run('initialize').status, 'unavailable');
  assert.deepEqual(readdirSync(x.directory), []);
});

test('trust root binds both identities, workspace, key and generation', t => {
  const x = setup(t);
  const { receiver, version } = x.run('initialize').view;
  for (const binding of [x.sender.enroll(randomUUID()), x.sender.enroll(receiver, randomUUID()),
    x.sender.enroll(receiver, workspaceId, 2), { ...x.sender.enroll(receiver), sender: receiver },
    { ...x.sender.enroll(receiver), key: senderFixture().enroll(receiver).key }]) {
    assert.equal(x.run('enroll', { version, ...binding }).status, 'refused');
  }
  assert.equal(x.run('inspect').view.pin, null);
});

test('signed wrong lane, sender, key, purpose, generation, lifetime or tampered code: no receipt', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll();
  const sign = fields => x.sender.packet(receiver, workspaceId, fields);
  for (const raw of [sign({ from: randomUUID() }), sign({ to: randomUUID() }), sign({ workspace: randomUUID() }),
    sign({ tag: 'other' }), sign({ generation: 2 }), sign({ issued: Date.now() + 60000 }),
    sign({ issued: Date.now() - 40000, expires: Date.now() - 1 }), sign({ expires: Date.now() + 400000 }),
    senderFixture().packet(receiver), sign().replace('review', 'followup')]) {
    assert.ok(['refused', 'unavailable'].includes(x.run('preview', { version, raw }).status));
  }
  assert.equal(x.run('inspect').view.total, 0);
});

test('no arbitrary content, actions, authority flags, alternate encodings or oversized input', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), raw = x.sender.packet(receiver);
  for (const value of [raw + '\n', raw + ' '.repeat(2000), raw.replace('review', 'grant'),
    raw.replace('review', 'shell'), raw.replace('review', 'https://example.invalid/'),
    raw.replace('review', '\\u0072eview'), x.sender.packet(receiver, workspaceId, { permissions: 'extra' })]) {
    assert.equal(rules.unpack(value), null);
  }
  assert.equal(x.run('preview', { version, raw, approved: true }).status, 'unavailable');
  assert.equal(x.run('accept', { version, raw }).status, 'refused');
});

test('confirmation is local to the inspecting peer, active session, exact bytes and revision', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), request = { version, raw: x.sender.packet(receiver) };
  const verify = () => assert.equal(x.run('preview', request).status, 'verified');
  verify();
  assert.equal(x.run('accept', request, context(x.directory).ctx).status, 'refused');
  assert.equal(x.run('accept', request, x.ctx, { ...scope, sessionId: 'test-B' }).status, 'refused');
  verify();
  assert.equal(x.run('accept', { version, raw: x.sender.packet(receiver) }).status, 'refused');
  assert.equal(x.run('accept', request).status, 'refused');
  verify();
  assert.equal(x.run('accept', request).status, 'received');
  assert.equal(x.run('accept', request).status, 'changed');
});

test('event or nonce alone cannot be replayed; only receipt hashes and fixed codes retained', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), raw = x.sender.packet(receiver);
  const { event, nonce, signature } = rules.unpack(raw);
  x.run('preview', { version, raw });
  const latest = x.run('accept', { version, raw }).view;
  const preview = bytes => x.run('preview', { version: latest.version, raw: bytes });
  assert.equal(preview(raw).status, 'recorded');
  for (const changed of [{ event }, { nonce }]) {
    assert.equal(preview(x.sender.packet(receiver, workspaceId, changed)).status, 'refused');
  }
  const stored = readFileSync(join(x.root, 'receipts.sqlite'));
  for (const text of [event, nonce, signature, raw, scope.sessionId]) assert(!stored.includes(text));
  assert.equal(x.run('inspect').view.total, 1);
});

test('revocation supersedes preview and restart; re-enrollment needs the next generation', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), raw = x.sender.packet(receiver);
  x.run('preview', { version, raw });
  const revoked = x.run('revoke', { version }, context(x.directory).ctx);
  assert.equal(revoked.status, 'revoked');
  assert.equal(x.run('accept', { version, raw }).status, 'changed');
  const next = x.run('inspect').view;
  assert.equal(next.generation, 2);
  assert.equal(x.run('enroll', { version: next.version, ...x.sender.enroll(receiver) }).status, 'refused');
  const active = x.run('enroll', { version: next.version, ...x.sender.enroll(receiver, workspaceId, 2) }).view;
  assert.equal(x.run('preview', { version: active.version, raw }).status, 'refused');
  assert.equal(x.run('preview', { version: active.version,
    raw: x.sender.packet(receiver, workspaceId, { generation: 2 }) }).status, 'verified');
});

test('post-commit acknowledgement failure stays unknown, new Host observes exactly one receipt', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), raw = x.sender.packet(receiver);
  x.run('preview', { version, raw });
  const exec = DatabaseSync.prototype.exec;
  const hook = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    const result = exec.call(this, sql);
    if (sql === 'COMMIT') throw Error('ack not received');
    return result;
  });
  assert.equal(x.run('accept', { version, raw }).status, 'unknown');
  hook.mock.restore();
  const host = context(x.directory).ctx;
  const state = x.run('inspect', {}, host).view;
  assert.equal(state.total, 1);
  assert.equal(x.run('preview', { version: state.version, raw }, host).status, 'recorded');
});

test('workspace ledger cannot be followed through a symlink or silently regenerated', t => {
  const x = setup(t);
  const other = join(x.directory, 'untouched');
  symlinkSync(other, x.root);
  assert.equal(x.run('initialize').status, 'unavailable');
  assert(!existsSync(other));
  const y = setup(t);
  y.enroll();
  chmodSync(y.root, 0o755);
  assert.equal(y.run('inspect').status, 'unavailable');
  chmodSync(y.root, 0o700);
  rmSync(join(y.root, 'receipts.sqlite'));
  assert.equal(y.run('initialize').status, 'unavailable');
});

test('expiry after a verified preview prevents a receipt', t => {
  const x = setup(t);
  const { receiver, version } = x.enroll();
  const raw = x.sender.packet(receiver);
  assert.equal(x.run('preview', { version, raw }).status, 'verified');
  const { expires } = rules.unpack(raw);
  t.mock.method(Date, 'now', () => expires);
  assert.equal(x.run('accept', { version, raw }).status, 'refused');
  assert.equal(x.run('inspect').view.total, 0);
});

test('two independent Node processes commit at most one receipt from a shared revision', { timeout: 7000 }, async t => {
  const x = setup(t);
  const { receiver, version } = x.enroll(), raw = x.sender.packet(receiver);
  const children = [0, 1].map(() => fork(new URL('synthetic.mjs', import.meta.url), ['receipt-race'], {
    cwd: x.directory, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    env: { HOME: x.directory, DSH_HOME: x.directory },
  }));
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
  async function both(message) {
    return Promise.all(children.map(async child => {
      const result = once(child, 'message');
      child.send(message);
      return (await result)[0];
    }));
  }
  assert.deepEqual(await both({ version, raw }), ['verified', 'verified']);
  assert.deepEqual((await both('commit')).sort(), ['changed', 'received']);
  assert.equal(x.run('inspect').view.total, 1);
});

test('invalid old ledger does not become a fresh enrollment', t => {
  const x = setup(t);
  x.enroll();
  const db = new DatabaseSync(join(x.root, 'receipts.sqlite'));
  try { db.exec("UPDATE mailbox SET body='null' WHERE id=1"); }
  finally { db.close(); }
  assert.equal(x.run('inspect').status, 'unavailable');
  assert.equal(x.run('initialize').status, 'unavailable');
});
