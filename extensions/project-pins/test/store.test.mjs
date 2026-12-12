import assert from 'node:assert/strict';
import test from 'node:test';
import wire from '../lib/client.cjs';
import { projectPins } from '../lib/store.js';

function fixture() {
  const workspaces = new Map();
  const denied = new Set();
  const add = (name, ...ids) => workspaces.set(name, {
    title: 'Project', sessionIds: ids,
    getSessionHeaders() {
      return this.sessionIds.map(id => ({ id, origin: id === 'worker' ? 'subagent' : id === 'note' ? 'side' : undefined }));
    },
  });
  add('A', 'alpha', 'shared', 'worker', 'note');
  add('B', 'beta', 'shared');
  const registry = {
    get: name => workspaces.get(name),
    archivedSessionIds: [], pinnedSessionIds: ['alpha'],
  };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } } },
    workspaceRegistry: registry,
    remoteAccess: { allows: ({ kind, id }) => !denied.has(kind + '/' + id) },
  };
  const storage = {
    data: { revision: 0, pairs: [] },
    get() { return structuredClone(this.data); },
    async set(next) { this.data = structuredClone(next); },
  };
  const api = projectPins(storage);
  const read = (id = 'A') => api.read(ctx, id);
  const write = (...args) => api.change(ctx, ...args);
  return { ctx, storage, registry, workspaces, read, write, denied, api };
}

test('wire requires an explicit workspace and validates ids, boolean and revision', () => {
  const [read, change] = wire.descriptors;
  assert.equal(read.namespace, 'tobkiriProjectPins');
  assert.deepEqual(change.parameters.map(p => p.name), ['workspaceId', 'sessionId', 'pinned', 'revision']);
  for (const parameter of [read.parameters[0], ...change.parameters.slice(0, 2)]) {
    for (const invalid of [undefined, null, '', ' ', 'x\n', 'a'.repeat(257)]) {
      assert.throws(() => parameter.codec.create().parse(invalid));
    }
  }
  for (const invalid of ['false', 0, null]) assert.throws(() => change.parameters[2].codec.create().parse(invalid));
  for (const invalid of [-1, null, 0.1, NaN, 2 ** 54]) assert.throws(() => change.parameters[3].codec.create().parse(invalid));
  assert.throws(() => read.result.create().parse({ sessionIds: ['alpha'] }));
});

test('local and global are independent; identical names and a common id do not cross scopes', async () => {
  const { ctx, storage, registry, read, write } = fixture();
  assert.deepEqual((await read()).sessionIds, []);
  await write('A', 'alpha', true, 0);
  await write('A', 'shared', true, 1);
  assert.deepEqual((await read('B')).sessionIds, []);
  assert.deepEqual(registry.pinnedSessionIds, ['alpha']);
  registry.pinnedSessionIds = [];
  assert.deepEqual((await read()).sessionIds, ['shared', 'alpha']);
  registry.pinnedSessionIds = ['alpha'];
  await write('A', 'alpha', false, 2);
  assert.deepEqual(registry.pinnedSessionIds, ['alpha']);
  await write('B', 'shared', true, 3);
  await write('A', 'shared', false, 4);
  const fresh = projectPins(structuredDocument(storage.data));
  assert.deepEqual((await fresh.read(ctx, 'A')).sessionIds, []);
  assert.deepEqual((await fresh.read(ctx, 'B')).sessionIds, ['shared']);
  assert.deepEqual(storage.data, { revision: 5, pairs: [['B', 'shared']] });
});

function structuredDocument(value) {
  const data = JSON.parse(JSON.stringify(value));
  return { get: () => data };
}

test('missing, out-of-scope and denied resources never fall back to a global operation', async () => {
  const { ctx, read, write, denied, storage } = fixture();
  await assert.rejects(read('removed'));
  for (const id of ['beta', 'not-found', 'worker', 'note']) await assert.rejects(write('A', id, true, 0));
  ctx.invocation.peer.principal.kind = 'guest';
  await assert.rejects(read());
  await assert.rejects(write('A', 'alpha', true, 0));
  ctx.invocation.peer.principal.kind = 'owner';
  denied.add('workspace/A');
  await assert.rejects(read());
  denied.clear();
  denied.add('session/alpha');
  await assert.rejects(write('A', 'alpha', true, 0));
  assert.equal(storage.data.revision, 0);
  denied.clear();
  await write('A', 'alpha', true, 0);
  denied.add('session/alpha');
  assert.deepEqual((await read()).sessionIds, []);
  await assert.rejects(write('A', 'alpha', false, 1));
  assert.equal(storage.data.revision, 1);
});

test('archived is temporarily hidden; detach/move/delete never transfers a local pair', async () => {
  const { registry, workspaces, storage, read, write } = fixture();
  await write('A', 'alpha', true, 0);
  registry.archivedSessionIds.push('alpha');
  assert.deepEqual((await read()).sessionIds, []);
  await assert.rejects(write('A', 'alpha', false, 1));
  await write('B', 'beta', true, 1);
  registry.archivedSessionIds = [];
  assert.deepEqual((await read()).sessionIds, ['alpha']);
  workspaces.get('A').sessionIds = ['shared'];
  workspaces.get('B').sessionIds.push('alpha');
  assert.deepEqual((await read()).sessionIds, []);
  assert.deepEqual((await read('B')).sessionIds, ['beta']);
  await write('A', 'shared', true, 2);
  assert.deepEqual(storage.data.pairs, [['A', 'shared'], ['B', 'beta']]);
  workspaces.delete('A');
  await assert.rejects(read());
  await write('B', 'beta', false, 3);
  assert.deepEqual(storage.data.pairs, []);
  assert.deepEqual(registry.pinnedSessionIds, ['alpha']);
});

test('two clients: one durable write, one conflict and a new read queued behind both', async () => {
  const { write, read, storage } = fixture();
  const [first, second, after] = await Promise.all([
    write('A', 'alpha', true, 0), write('A', 'shared', true, 0), read(),
  ]);
  assert.equal(first.conflict, false);
  assert.deepEqual(second, { ...first, conflict: true });
  assert.deepEqual(after, first);
  assert.deepEqual(await write('A', 'alpha', true, 1), first);
  assert.equal(storage.data.revision, 1);
  assert.equal((await write('A', 'shared', true, 1)).revision, 2);
});

test('writes recheck membership on their turn, not when the menu opened', async () => {
  const { workspaces, write, read } = fixture();
  const pending = write('A', 'alpha', true, 0);
  workspaces.get('A').sessionIds = [];
  await assert.rejects(pending);
  assert.deepEqual((await read()).sessionIds, []);
});

test('failed storage commit is never reflected or counted and the queue can recover', async () => {
  const { storage, read, write, api } = fixture();
  const commit = storage.set;
  storage.set = async () => { throw Error('storage unavailable'); };
  await assert.rejects(write('A', 'alpha', true, 0));
  await api.settled();
  assert.deepEqual(await read(), { revision: 0, sessionIds: [], conflict: false });
  storage.set = commit;
  assert.deepEqual((await write('A', 'alpha', true, 0)).sessionIds, ['alpha']);
});
