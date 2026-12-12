import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import contract from '../lib/client.cjs';
import { ledger, valid } from '../lib/store.js';

const { project } = contract;
const session = 'synthetic';
const goal = '合成の市場案';
const deadline = 1200;
const example = (phase = 'objective', fields = {}) => ({
  id: randomUUID(), phase, kind: 'manual', input: '確認対象', output: '明示した回答',
  tokens: null, microUsd: null, ...fields,
});

function fixture() {
  const runs = new Map();
  const f = { runs, writes: 0, time: 1000, allowed: true };
  const table = {
    get: id => structuredClone(runs.get(id)), entries: () => runs.entries(),
    async put(id, row) {
      assert.equal(valid(row), true);
      if (f.before) await f.before();
      runs.set(id, structuredClone(row));
      f.writes++;
      if (f.after) await f.after();
    },
  };
  const controller = new AbortController();
  const workspace = { id: 'market', sessionIds: [session, 'other'],
    getSessionHeaders: () => workspace.sessionIds.map(id => ({ id })) };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } }, signal: controller.signal },
    remoteAccess: { allows: () => f.allowed },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    get agents() { assert.fail('must not activate agents'); },
    get goals() { assert.fail('must not change Goal'); },
    get workflowEngine() { assert.fail('must not start Workflow'); },
    get sessionData() { assert.fail('no access to conversations'); },
  };
  const id = randomUUID();
  const start = () => ledger(table, () => f.time);
  let store = start();
  return Object.assign(f, {
    controller, workspace, ctx, id, restart() { store = start(); },
    list: (sid = session) => store.list(ctx, sid),
    begin: (text = goal) => store.begin(ctx, session, id, text, deadline),
    restore: (sid = session) => store.restore(ctx, sid, id),
    append: (revision, event, expires = deadline) => store.append(ctx, session, id, revision, event, expires),
  });
}

test('empty read, missing ID and repeated restoration never write or start work', async () => {
  const f = fixture();
  assert.deepEqual(await f.list(), []);
  await assert.rejects(f.restore());
  assert.equal(f.writes, 0);
  const initial = await f.begin();
  assert.deepEqual(await f.begin(), initial);
  await assert.rejects(f.begin('違う目標'));
  assert.deepEqual(await f.list(), [{ id: f.id, goal }]);
  f.restart();
  assert.deepEqual(await f.restore(), initial);
  assert.deepEqual(await f.restore(), initial);
  assert.equal(f.writes, 1);
});

test('restart after two phases: stable inputs, zero vs unknown, only the next phase enabled', async () => {
  const f = fixture();
  await f.begin();
  const first = example('objective', { tokens: 0, microUsd: 40 });
  const second = example('means', { kind: 'returned', output: '{"summary":"ローカル"}', tokens: 8 });
  await f.append(0, first);
  await f.append(1, second);
  f.restart();
  const run = await f.restore();
  assert.equal(run.id, f.id);
  assert.deepEqual(run.events, [first, second]);
  assert.deepEqual(project(run), { index: 2, revision: 2, state: 'ready', blocked: false,
    usage: { attempts: 2, tokens: 8, microUsd: 40, unknownTokens: 0, unknownCosts: 1 } });
  await assert.rejects(f.append(2, example()));
  await assert.rejects(f.append(2, example('review')));
  await f.append(2, example('plan'));
  await f.append(3, example('creation'));
  assert.equal(project(await f.append(4, example('review'))).state, 'complete');
  await assert.rejects(f.append(5, example()));
  assert.equal(f.writes, 6);
});

test('malformed returned text and its usage survive correction, no automatic regeneration', async () => {
  for (const payload of ['', ' \n', '{"summary":', 'null', '{}', '{"summary":20}', '{"summary":"ok","extra":true}']) {
    const f = fixture();
    await f.begin();
    const bad = example('objective', { kind: 'returned', output: payload, tokens: 17, microUsd: 0 });
    const run = await f.append(0, bad);
    assert.equal(project(run).state, 'repair');
    f.restart();
    assert.equal((await f.restore()).events[0].output, payload);
    await assert.rejects(f.append(1, example()));
    const correction = { id: randomUUID(), phase: bad.phase, kind: 'repair', target: bad.id, output: '補正' };
    await assert.rejects(f.append(1, { ...correction, target: randomUUID() }));
    const fixed = await f.append(1, correction);
    assert.deepEqual(fixed.events, [bad, correction]);
    assert.equal(project(fixed).index, 1);
    assert.deepEqual(project(fixed).usage, project(run).usage);
  }
});

test('failure keeps the phase; unknown outcome blocks all retries and success claims even after restart', async () => {
  const f = fixture();
  await f.begin();
  const failed = example('objective', { kind: 'failed', tokens: 21 });
  const missing = example('objective', { kind: 'unknown', output: '受領不明' });
  assert.equal(project(await f.append(0, failed)).state, 'failed');
  await assert.rejects(f.append(1, example('means')));
  await f.append(1, missing);
  f.restart();
  const snapshot = project(await f.restore());
  assert.equal(snapshot.state, 'unknown');
  assert.equal(snapshot.index, 0);
  assert.equal(snapshot.usage.tokens, 21);
  assert.equal(snapshot.usage.unknownTokens, 1);
  await assert.rejects(f.append(2, example()));
  await assert.rejects(f.append(2, { id: randomUUID(), phase: 'objective', kind: 'repair', target: missing.id, output: 'ok' }));
  assert.equal(f.writes, 3);
});

test('racing duplicate and different requests with one revision cannot advance twice', async () => {
  const f = fixture();
  await f.begin();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  f.before = async () => { started.resolve(); await gate.promise; };
  const operation = example();
  const first = f.append(0, operation);
  await started.promise;
  const duplicate = f.append(0, operation);
  const other = assert.rejects(f.append(0, example()));
  const read = f.restore();
  assert.equal(f.writes, 1);
  gate.resolve();
  assert.deepEqual(await duplicate, await first);
  await other;
  assert.deepEqual((await read).events, [operation]);
  await assert.rejects(f.append(1, { ...operation, phase: 'means' }));
  assert.equal(f.writes, 2);
});

test('durable receipt survives a lost reply; restoring and resending the exact receipt are idempotent', async () => {
  const f = fixture();
  await f.begin();
  const first = example();
  f.after = () => { throw Error('simulated lost receipt'); };
  await assert.rejects(f.append(0, first));
  f.after = null;
  f.restart();
  const restored = await f.restore();
  assert.deepEqual(restored.events, [first]);
  assert.deepEqual(await f.append(0, first), restored);
  await assert.rejects(f.append(0, { ...first, output: 'changed' }));
  assert.equal(f.writes, 2);
});

test('failed writes, expired or cancelled requests leave the last durable revision untouched', async () => {
  const f = fixture();
  const initial = await f.begin();
  f.before = () => { throw Error('storage refused'); };
  await assert.rejects(f.append(0, example()));
  f.before = null;
  for (const time of [null, 80000, 0, 1000, NaN]) {
    await assert.rejects(f.append(0, example(), time));
  }
  f.controller.abort();
  await assert.rejects(f.append(0, example()));
  assert.equal(f.writes, 1);
  assert.deepEqual(f.runs.get(f.id).run, initial);
});

test('authority is checked again for queued writes and after commit, not copied from a saved Run', async () => {
  const f = fixture();
  await f.begin();
  const gate = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  f.before = async () => { waiting.resolve(); await gate.promise; };
  const earlier = assert.rejects(f.append(0, example()));
  await waiting.promise;
  const later = assert.rejects(f.append(1, example('means')));
  f.allowed = false;
  gate.resolve();
  await Promise.all([earlier, later]);
  await assert.rejects(f.restore());
  f.allowed = true;
  assert.equal((await f.restore()).events.length, 1);
  assert.equal(f.writes, 2);
});

test('cancellation and timeouts are distinct: an expired post-commit response requires read-back', async () => {
  const f = fixture();
  await f.begin();
  const event = { id: randomUUID(), phase: 'objective', kind: 'cancel' };
  f.after = () => { f.time = deadline + 1; };
  await assert.rejects(f.append(0, event));
  f.restart();
  const state = project(await f.restore());
  assert.equal(state.state, 'cancelled');
  assert.equal(state.index, 0);
  await assert.rejects(f.append(1, example(), 1300));
  assert.equal(f.writes, 2);
});

test('scoped to one authorized main Session; archived, moved, guest and side Sessions rejected', async () => {
  const f = fixture();
  await f.begin();
  assert.deepEqual(await f.list('other'), []);
  await assert.rejects(f.restore('other'));
  f.workspace.id = 'another';
  await assert.rejects(f.restore());
  f.workspace.id = 'market';
  f.ctx.invocation.peer.principal.kind = 'guest';
  await assert.rejects(f.list());
  await assert.rejects(f.append(0, example()));
  f.ctx.invocation.peer.principal.kind = 'owner';
  f.ctx.workspaceRegistry.archivedSessionIds = [session];
  await assert.rejects(f.restore());
  f.ctx.workspaceRegistry.archivedSessionIds = [];
  f.workspace.getSessionHeaders = () => [{ id: session, origin: 'subagent' }];
  await assert.rejects(f.restore());
  assert.equal(f.writes, 1);
});

test('bad schema, forged usage, reordered stages and digest mismatch fail closed', async () => {
  const f = fixture();
  await f.begin();
  for (const edit of [{ tokens: -1 }, { microUsd: 1.2 }, { tokens: '12' }, { microUsd: 1e18 },
    { input: '' }, { output: 'x'.repeat(4097) }, { phase: 'review' }, { action: 'tool' }]) {
    await assert.rejects(f.append(0, example('objective', edit)));
  }
  await f.append(0, example());
  const row = f.runs.get(f.id);
  row.run.events[0].output = 'unexpected edit';
  await assert.rejects(f.restore());
  await assert.rejects(f.append(1, example('means')));
  assert.equal(f.writes, 2);
});

test('bounded history never performs an extra attempt after the limit', async () => {
  const f = fixture();
  await f.begin();
  for (let n = 0; n < 16; n++) await f.append(n, example('objective', { kind: 'failed' }));
  assert.equal(project(await f.restore()).blocked, true);
  await assert.rejects(f.append(16, example()));
  assert.equal(f.writes, 17);
});
