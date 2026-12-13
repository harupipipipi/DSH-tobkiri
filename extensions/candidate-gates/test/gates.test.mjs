import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import contract from '../lib/client.cjs';
import { store, valid } from '../lib/store.js';

const { replay, inspect, stamp } = contract;
const session = 'synthetic';
const answer = (text = '第一案') => ({ kind: 'candidate', answer: text });
const vote = (gate = '文体', result = 'pass', reason = '合成の目視記録') =>
  ({ gate, result, reason, receipt: randomUUID() });
const change = text => ({ receipt: randomUUID(), result: 'change', body: answer(text) });
const active = book => replay(book).current;
const cursor = book => active(book).cursor;
const digest = text => createHash('sha256').update(text).digest('hex');

function fixture(options = {}) {
  const plan = { id: randomUUID(), target: '合成の案内', names: ['文体', '例'], marker: false, limit: 3, ...options };
  const rows = new Map();
  const f = { writes: 0, time: 1000, allowed: true };
  const table = {
    get: id => structuredClone(rows.get(id)), entries: () => rows.entries(),
    async put(id, row) {
      assert.equal(valid(row), true);
      if (f.before) await f.before();
      rows.set(id, structuredClone(row));
      f.writes++;
      if (f.after) await f.after();
    },
  };
  const controller = new AbortController();
  const workspace = { id: 'one', sessionIds: [session, 'other'],
    getSessionHeaders: () => workspace.sessionIds.map(id => ({ id })) };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } }, signal: controller.signal },
    remoteAccess: { allows: () => f.allowed },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    get agents() { assert.fail('must not activate agents'); },
    get goals() { assert.fail('must not modify goals'); },
    get sessionData() { assert.fail('must not read conversations'); },
    get tools() { assert.fail('must not invoke tools'); },
  };
  const start = () => store(table, () => f.time);
  let db = start();
  return Object.assign(f, {
    plan, rows, ctx, controller, workspace, restart() { db = start(); },
    create: (b = answer(), p = plan) => db.create(ctx, session, p, b, 2000),
    read: (sid = session) => db.read(ctx, sid, plan.id),
    list: (sid = session) => db.list(ctx, sid),
    save: (c, a, expiry = 2000) => db.record(ctx, session, c, a, expiry),
    step: (book, command) => db.record(ctx, session, cursor(book), command, 2000),
  });
}

test('only an explicit completed public candidate, bounded unique names, no approval flags', async () => {
  const f = fixture();
  for (const b of [answer(''), answer('   '), answer('a'.repeat(4097)), answer('<ThInk>非表示</tHinK>'),
    answer('</THOUGHT>'), { ...answer(), kind: 'waiting' }, { ...answer(), tools: [] },
    { ...answer(), approved: true }, { ...answer(), kind: 'unknown' }]) await assert.rejects(f.create(b));
  for (const names of [[], ['a', 'Ａ'], ['末尾マーカー'], ['a\nb'], ['  '], Array(9).fill('a')]) {
    await assert.rejects(f.create(answer(), { ...f.plan, names }));
  }
  for (const limit of [0, 9, 1.5, null]) await assert.rejects(f.create(answer(), { ...f.plan, limit }));
  assert.equal(f.writes, 0);
  const book = await f.create();
  assert.equal(active(book).state, 'pending');
  assert.equal(active(book).preview.status, 'off');
  await assert.rejects(f.create(answer('別の内容')));
  assert.deepEqual(await f.read(), book);
});

test('exact order, evidence required, unknown gates/results fail closed, no skipped or surplus pass', async () => {
  const f = fixture();
  const b = await f.create();
  for (const a of [vote('例'), vote('不明'), vote('文体', 'ok'), vote('文体', 'pass', '  '),
    vote('文体', 'resume'), { ...vote(), approval: true }, { ...vote(), receipt: f.plan.id }]) {
    await assert.rejects(f.step(b, a));
  }
  const one = await f.step(b, vote());
  assert.equal(active(one).state, 'pending');
  assert.equal(active(one).index, 1);
  await assert.rejects(f.step(one, vote()));
  const two = await f.step(one, vote('例'));
  assert.equal(active(two).state, 'pass');
  await assert.rejects(f.step(two, vote('例')));
  assert.equal(f.writes, 3);
});

test('changed answer invalidates even a full pass, reverting text cannot revive old verdicts', async () => {
  const f = fixture();
  const b = await f.create();
  const pass = await f.step(await f.step(b, vote()), vote('例'));
  await assert.rejects(f.step(pass, change('第一案')));
  const v2 = await f.step(pass, change('第二案'));
  assert.equal(cursor(v2).version, 2);
  assert.equal(cursor(v2).digest, digest('第二案'));
  assert.equal(active(v2).index, 0);
  assert.equal(active(v2).state, 'pending');
  assert.deepEqual(v2.versions[0], pass.versions[0]);
  await assert.rejects(f.save(cursor(b), vote()));
  await assert.rejects(f.save({ ...cursor(v2), digest: cursor(b).digest }, vote()));
  const revise = await f.step(v2, vote('文体', 'revise'));
  await assert.rejects(f.step(revise, vote()));
  const v3 = await f.step(revise, change('第一案'));
  assert.deepEqual(replay(v3).history.map(h => h.state), ['pass', 'revise', 'pending']);
  await assert.rejects(f.step(v3, change('上限超過')));
  await assert.rejects(f.step(b, vote()));
  await assert.rejects(f.step(v3, v2.versions[0].log[0]));
  f.restart();
  assert.deepEqual(await f.read(), v3);
  assert.equal(f.writes, 6);
});

test('receipts prove the original plan, body, ordered action and reason, not just membership in history', async () => {
  const { receiptVersion } = contract;
  const f = fixture(), first = await f.create();
  const one = vote(), second = vote('例'), edit = change('改訂案');
  const partial = await f.step(first, one);
  const passed = await f.step(partial, second);
  const revised = await f.step(passed, edit);
  const reverted = await f.step(revised, change('第一案'));
  const create = { receipt: f.plan.id, plan: f.plan, body: answer() };
  const check = (before, { receipt, ...action }) => receiptVersion(reverted, { before, action, receipt });
  assert.equal(receiptVersion(reverted, create), 1);
  assert.equal(receiptVersion(reverted, { ...create, body: answer('改訂案') }), null);
  assert.equal(receiptVersion(reverted, { ...create, plan: { ...f.plan, names: ['例', '文体'] } }), null);
  assert.equal(check(first, one), 1);
  assert.equal(check(partial, second), 1);
  assert.equal(check(passed, edit), 2);
  assert.equal(check(first, { ...one, reason: '異なる記録' }), null);
  assert.equal(check(first, { ...one, result: 'unknown' }), null);
  assert.equal(check(first, { ...one, gate: '例' }), null);
  assert.equal(check(partial, one), null);
  assert.equal(check(reverted, one), null, 'A → B → A does not reconfirm the original receipt at v3');
  assert.equal(check({ ...first, workspaceId: 'other' }, one), null);
  assert.equal(check({ ...first, sessionId: 'other' }, one), null);
  assert.equal(check(passed, { ...edit, body: answer('異なる改訂案') }), null);
  assert.equal(check(partial, edit), null, 'a later intervening log entry cannot be skipped');
  const changed = structuredClone(partial);
  changed.versions[0].log[0].reason = '異なる先行記録';
  assert.equal(check(changed, second), null);
  assert.equal(active(reverted).state, 'pending');
  assert.equal(f.writes, 5);
});

test('exact candidate/version suffix required; absent, interior, stale, ambiguous or trailing marker cannot pass', async () => {
  const id = randomUUID();
  const right = stamp(id, 1);
  const inputs = [
    ['合成', 'missing'], ['合成\n' + right + '\n続き', 'interior'], ['合成' + right, 'interior'],
    ['合成\n' + right + ' ', 'interior'], ['合成\n' + right + '\n', 'interior'],
    ['合成\n' + right + '\n' + right, 'interior'], ['合成\n' + stamp(id, 2), 'stale'],
    ['合成\n' + stamp(randomUUID(), 1), 'stale'],
  ];
  for (const [raw, status] of inputs) {
    const f = fixture({ id, marker: true });
    const b = await f.create(answer(raw));
    assert.equal(active(b).preview.status, status);
    assert.equal(active(b).preview.answer.includes('TK-END'), false);
    await assert.rejects(f.step(b, vote('末尾マーカー')));
    await assert.rejects(f.step(b, vote()));
    assert.equal(f.writes, 1);
  }
  const f = fixture({ id, marker: true });
  assert.equal(inspect(f.plan, 1, answer(right)), null);
  assert.equal(inspect(f.plan, 1, answer('合成\n[[TK-END:unknown]]')), null);
  const b = await f.create(answer('合成\n' + right));
  assert.equal(active(b).preview.status, 'match');
  assert.equal(active(b).state, 'pending');
  const one = await f.step(b, vote('末尾マーカー'));
  assert.equal(active(one).state, 'pending', 'marker alone cannot certify the content');
  const v2 = await f.step(one, change('第二案\n' + right));
  assert.equal(active(v2).preview.status, 'stale');
  await assert.rejects(f.step(v2, vote('末尾マーカー')));
});

test('pause survives restart; explicit bounded resume leaves the same gate pending', async () => {
  const f = fixture();
  const paused = await f.step(await f.create(), vote('文体', 'pause'));
  f.restart();
  const restored = await f.read();
  assert.deepEqual(restored, paused);
  assert.equal(active(restored).state, 'pause');
  assert.equal(f.writes, 2);
  await assert.rejects(f.step(restored, vote()));
  await assert.rejects(f.step(restored, change('別案')));
  const resumed = await f.step(restored, vote('文体', 'resume'));
  assert.equal(active(resumed).state, 'pending');
  assert.equal(active(resumed).index, 0);
  await assert.rejects(f.step(resumed, vote('文体', 'pause')));
  const next = await f.step(resumed, vote());
  assert.equal(active(next).index, 1);
  assert.equal(active(await f.step(next, vote('例', 'pause'))).state, 'pause');
});

test('unknown allows only cancellation; cancel is terminal even after restart', async () => {
  const f = fixture();
  const unknown = await f.step(await f.create(), vote('文体', 'unknown'));
  f.restart();
  assert.deepEqual(active(await f.read()).allowed, ['cancel']);
  for (const a of [vote(), change('変更'), vote('文体', 'resume')]) await assert.rejects(f.step(unknown, a));
  const cancelled = await f.step(unknown, vote('文体', 'cancel'));
  f.restart();
  assert.deepEqual(active(await f.read()).allowed, []);
  assert.equal(active(cancelled).change, false);
  assert.deepEqual(cancelled.versions[0].log.map(e => e.result), ['unknown', 'cancel']);
  await assert.rejects(f.step(cancelled, change('変更')));
  await assert.rejects(f.step(cancelled, vote()));
  assert.equal(f.writes, 3);
});

test('concurrent duplicate and cancel/pass races resolve in admitted order, no extra writes', async () => {
  for (const first of ['cancel', 'pass']) {
    const f = fixture({ names: ['文体'] });
    const b = await f.create();
    const a = vote('文体', first);
    const results = await Promise.allSettled([f.step(b, a), f.step(b, a),
      f.step(b, vote('文体', first === 'pass' ? 'cancel' : 'pass'))]);
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'rejected']);
    assert.equal(active(await f.read()).state, first);
    assert.equal(f.writes, 2);
  }
});

test('no cross-scope reads/writes, no duplicate origin, no archived or child Session', async () => {
  const f = fixture();
  const b = await f.create();
  await assert.rejects(f.read('other'));
  assert.deepEqual(await f.list('other'), []);
  f.workspace.id = 'two';
  await assert.rejects(f.read());
  assert.deepEqual(await f.list(), []);
  f.workspace.id = 'one';
  for (const changeScope of [
    () => { f.ctx.invocation.peer.principal.kind = 'guest'; },
    () => { f.allowed = false; },
    () => f.ctx.workspaceRegistry.archivedSessionIds.push(session),
    () => { f.ctx.workspaceRegistry.list = () => [f.workspace, f.workspace]; },
    () => { f.workspace.getSessionHeaders = () => [{ id: session, origin: 'subagent' }]; },
    () => f.controller.abort(),
  ]) {
    changeScope();
    await assert.rejects(f.read());
    await assert.rejects(f.step(b, vote()));
    f.ctx.invocation.peer.principal.kind = 'owner';
    f.allowed = true;
    f.ctx.workspaceRegistry.archivedSessionIds = [];
    f.ctx.workspaceRegistry.list = () => [f.workspace];
    f.workspace.getSessionHeaders = () => [{ id: session }];
  }
  assert.equal(f.writes, 1);
});

test('expiry, access loss and lost write replies require readback; no implicit resend', async () => {
  const f = fixture();
  const b = await f.create();
  for (const expiry of [null, 999, 1000, 70000]) await assert.rejects(f.save(cursor(b), vote(), expiry));
  f.before = () => { throw Error('storage failure'); };
  await assert.rejects(f.step(b, vote()));
  assert.deepEqual(await f.read(), b);
  f.before = undefined;
  f.after = () => { f.allowed = false; };
  const a = vote();
  await assert.rejects(f.step(b, a));
  await assert.rejects(f.read());
  f.allowed = true;
  f.restart();
  const saved = await f.read();
  assert.deepEqual(saved.versions[0].log, [a]);
  f.after = () => { throw Error('lost reply'); };
  await assert.rejects(f.step(saved, vote('例')));
  assert.equal(active(await f.read()).state, 'pass');
  assert.equal(f.writes, 3);
});

test('corruption is rejected, including digest substitution with a recomputed outer checksum', async () => {
  const f = fixture();
  await f.create();
  const row = f.rows.get(f.plan.id);
  row.book.versions[0].body.answer = 'changed';
  row.checksum = digest(JSON.stringify(row.book));
  assert.equal(valid(row), false);
  await assert.rejects(f.read());
  await assert.rejects(f.list());
  await assert.rejects(f.create());
  assert.equal(f.writes, 1);
});

test('unsupported freshness, tool and authority claims cannot be smuggled as policy or decisions', async () => {
  const f = fixture();
  for (const extra of [{ freshnessRequired: true }, { approvalRequired: true }, { grants: [] }]) {
    await assert.rejects(f.create(answer(), { ...f.plan, ...extra }));
  }
  const b = await f.create();
  for (const extra of [{ fresh: true }, { retrievedAt: 1000 }, { approved: true }, { code: 'inert' }]) {
    await assert.rejects(f.step(b, { ...vote(), ...extra }));
  }
  assert.equal(f.writes, 1);
  assert.equal(active(await f.read()).state, 'pending');
});

test('per-session limit preserves every old candidate, same title does not alias identity', async () => {
  const f = fixture();
  const original = await f.create();
  for (let i = 1; i < 24; i++) await f.create(answer(), { ...f.plan, id: randomUUID() });
  await assert.rejects(f.create(answer(), { ...f.plan, id: randomUUID() }));
  const ids = (await f.list()).map(r => r.id);
  assert.equal(new Set(ids).size, 24);
  assert.deepEqual(await f.read(), original);
  assert.equal(f.writes, 24);
});
