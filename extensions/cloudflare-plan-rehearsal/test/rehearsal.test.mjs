import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { rehearsal, validFixture, validJournal } from '../lib/rehearsal.js';
import contract from '../lib/client.cjs';

function table(valid) {
  const data = new Map(), writes = [], reads = [];
  return {
    data, writes, reads,
    get(k) { reads.push(k); return structuredClone(data.get(k)); },
    async put(k, value) {
      assert(valid(value));
      assert.equal(value.slot, k);
      await this.before?.(k);
      data.set(k, structuredClone(value));
      writes.push(structuredClone(value));
      await this.after?.(k);
    },
  };
}

function exercise(slot = 'normal') {
  const journals = table(validJournal), fixtures = table(validFixture);
  const call = new AbortController(), peer = new AbortController();
  const ctx = { invocation: { signal: call.signal, peer: { signal: peer.signal, principal: { kind: 'owner' } } } };
  let now = 100000, engine = rehearsal(journals, fixtures, () => now);
  const run = (type, args = {}) => engine.review(ctx, { slot, type, ...args });
  const read = () => run('read');
  const prepare = async () => (await run('prepare', { cursor: (await read()).cursor })).review;
  const confirm = plan => run('confirm', { plan, accepted: true });
  const check = plan => run('check', { operation: plan.operation });
  async function restart() {
    await engine.close();
    engine = rehearsal(journals, fixtures, () => now);
  }
  return { journals, fixtures, call, peer, ctx, run, read, prepare, confirm, check, restart, advance: n => { now += n; } };
}

test('only a live owner may even read a synthetic case, never external input', async () => {
  for (const deny of [
    e => { e.ctx.invocation.peer.principal.kind = 'share-viewer'; },
    e => { e.ctx.invocation = undefined; }, e => e.peer.abort(), e => e.call.abort(),
  ]) {
    const e = exercise();
    deny(e);
    await assert.rejects(e.read());
    assert.deepEqual(e.journals.reads, []);
    assert.deepEqual(e.fixtures.reads, []);
  }
  const e = exercise();
  await assert.rejects(e.run('read', { account: 'demo-B' }));
  await assert.rejects(e.run('read', { slot: 'other' }));
  assert.deepEqual(e.journals.reads, []);
  assert.deepEqual(e.fixtures.writes, []);
});

test('read and preview are non-durable; consent, displayed contents and expiry bind confirmation', async () => {
  const e = exercise(), plan = await e.prepare();
  assert.equal(e.journals.writes.length, 0);
  await assert.rejects(e.run('confirm', { accepted: false, plan }));
  for (const change of [{ account: 'demo-B' }, { billing: 'other' }, { revision: 2 }, { install: 'other' }]) {
    await assert.rejects(e.confirm({ ...plan, ...change }));
  }
  for (const change of [{ operation: randomUUID() }, { expires: plan.expires + 1 }, { digest: 'a'.repeat(64) }]) {
    assert.equal((await e.confirm({ ...plan, ...change })).notice, 'stale');
  }
  e.advance(60000);
  assert.equal((await e.confirm(plan)).notice, 'stale');
  assert.equal(e.journals.writes.length, 0);
  assert.equal(e.fixtures.writes.length, 0);
});

test('cancel, supersession and host restart retire unsubmitted plans without durable effects', async () => {
  const e = exercise(), a = await e.prepare();
  assert.equal((await e.run('cancel', { plan: a, accepted: false })).notice, 'cancelled');
  assert.equal((await e.confirm(a)).notice, 'stale');
  const b = await e.prepare(), c = await e.prepare();
  assert.equal((await e.confirm(b)).notice, 'stale');
  await e.restart();
  assert.equal((await e.confirm(c)).notice, 'stale');
  assert.equal(e.journals.writes.length, 0);
  assert.equal(e.fixtures.writes.length, 0);
});

test('simultaneous confirmation applies once; stop preserves creation and requires new consent', async () => {
  const e = exercise(), create = await e.prepare();
  const [a, stale] = await Promise.all([e.confirm(create), e.confirm(create)]);
  assert.equal(a.state, 'running');
  assert.equal(stale.notice, 'stale');
  assert.deepEqual(a.rows[0].plan, create);
  assert.equal(e.fixtures.writes.length, 1);
  const cancel = await e.prepare();
  await e.run('cancel', { plan: cancel, accepted: false });
  assert.equal((await e.read()).state, 'running');
  const stop = await e.prepare();
  assert.equal(stop.previous, create.operation);
  assert.equal(stop.action, 'stop');
  assert.equal((await e.confirm(stop)).state, 'stopped');
  assert.equal(await e.prepare(), null);
  assert.equal((await e.confirm(stop)).notice, 'stale');
  assert.deepEqual(e.fixtures.writes.map(r => [r.revision, r.creation, r.state]), [
    [1, create.operation, 'running'], [2, create.operation, 'stopped'],
  ]);
});

test('lost receipts are unknown across restart; exact readback, not resubmission, resolves both operations', async () => {
  const e = exercise('missing');
  for (const [n, state] of ['running', 'stopped'].entries()) {
    const plan = await e.prepare();
    assert.equal((await e.confirm(plan)).state, 'unknown');
    await e.restart();
    assert.equal(await e.prepare(), null);
    assert.equal((await e.confirm(plan)).state, 'unknown');
    assert.equal((await e.run('check', { operation: randomUUID() })).state, 'unknown');
    const actual = e.fixtures.data.get('missing');
    e.fixtures.data.set('missing', { ...actual, operation: randomUUID() });
    assert.equal((await e.check(plan)).state, 'unknown');
    e.fixtures.data.set('missing', actual);
    const updated = await e.check(plan);
    assert.equal(updated.state, state);
    assert.deepEqual(updated.rows[n], { plan, result: 'recovered' });
    assert.equal(e.fixtures.writes.length, n + 1);
  }
});

test('same name or wrong ownership, creation marker or revision never authorizes changes', async () => {
  const other = exercise('foreign');
  assert.equal((await other.read()).state, 'blocked');
  assert.equal(await other.prepare(), null);
  assert.deepEqual(other.fixtures.reads, []);
  assert.deepEqual(other.fixtures.writes, []);
  for (const change of [{ account: 'demo-B' }, { install: 'demo-other' }, { workspace: 'demo-other' },
    { revision: 2 }, { resourceId: 'demo-id-other' }, { creation: randomUUID() }, { operation: randomUUID() }]) {
    const e = exercise();
    await e.confirm(await e.prepare());
    const stop = await e.prepare();
    Object.assign(e.fixtures.data.get('normal'), change);
    assert.equal((await e.confirm(stop)).state, 'blocked');
    assert.equal(e.fixtures.writes.length, 1);
    assert.equal(await e.prepare(), null);
  }
});

test('explicit rejection differs from uncertainty: no write, a fresh plan can resume', async () => {
  const e = exercise('refused'), plan = await e.prepare(), refused = await e.confirm(plan);
  assert.equal(refused.state, 'empty');
  assert.equal(refused.rows[0].result, 'refused');
  assert.deepEqual(e.fixtures.writes, []);
  assert.equal((await e.confirm(plan)).notice, 'stale');
  const next = await e.prepare();
  assert.notEqual(next.digest, plan.digest);
  assert.equal((await e.confirm(next)).state, 'running');
  assert.equal((await e.confirm(await e.prepare())).state, 'stopped');
});

test('reservation failure prevents fixture changes; post-reservation interruption blocks blind retry', async () => {
  const e = exercise(), plan = await e.prepare();
  e.journals.before = () => { throw Error('Simulated interruption'); };
  await assert.rejects(e.confirm(plan));
  assert.equal(e.fixtures.writes.length, 0);
  assert.equal((await e.confirm(plan)).notice, 'stale');
  const next = await e.prepare();
  e.journals.before = null;
  e.journals.after = () => { e.advance(60000); };
  assert.equal((await e.confirm(next)).state, 'unknown');
  await e.restart();
  assert.equal(await e.prepare(), null);
  assert.equal((await e.check(next)).state, 'unknown');
  assert.equal(e.fixtures.writes.length, 0);
});

test('authority loss after reservation leaves unknown; the fixture is never touched', async () => {
  const e = exercise();
  e.journals.after = () => e.peer.abort();
  await assert.rejects(e.confirm(await e.prepare()));
  assert.equal(e.journals.data.get('normal').rows[0].result, 'unknown');
  assert.equal(e.fixtures.writes.length, 0);
});

test('uncertain write acknowledgement recovers by operation ID without a second creation', async () => {
  const e = exercise(), p = await e.prepare();
  e.fixtures.after = () => { throw Error('Simulated lost acknowledgement'); };
  await assert.rejects(e.confirm(p));
  await e.restart();
  assert.equal((await e.read()).state, 'unknown');
  assert.equal(await e.prepare(), null);
  assert.equal((await e.check(p)).state, 'running');
  assert.equal(e.fixtures.writes.length, 1);
});

test('altered receipt or journal is not treated as an empty installation', async () => {
  const e = exercise();
  const active = await e.confirm(await e.prepare());
  assert(contract.response(active));
  e.journals.data.get('normal').rows[0].plan.digest = 'f'.repeat(64);
  await assert.rejects(e.read());
  e.journals.data.set('normal', null);
  await assert.rejects(e.read());
  e.journals.data.clear();
  assert.equal((await e.read()).state, 'blocked');
  assert.equal(await e.prepare(), null);
  assert.equal(e.fixtures.writes.length, 1);
});

test('ownership change while reserving a stop is not applied or reconciled', async () => {
  const e = exercise();
  await e.confirm(await e.prepare());
  const stop = await e.prepare();
  e.journals.after = () => { e.fixtures.data.get('normal').install = 'demo-other'; };
  assert.equal((await e.confirm(stop)).state, 'unknown');
  assert.equal((await e.check(stop)).state, 'unknown');
  assert.equal(await e.prepare(), null);
  assert.equal(e.fixtures.writes.length, 1);
  assert.equal(e.fixtures.data.get('normal').state, 'running');
});
