import assert from 'node:assert/strict';
import test from 'node:test';
import { createReader } from '../lib/plan.js';
import contract from '../lib/client.cjs';

const { targets, review, valid, comparison } = contract;
const sid = 'synthetic', last = 19;
function fixture() {
  const workspace = { id: 'work-a', sessionIds: [sid], getSessionHeaders: () => [{ id: sid }] };
  const live = { header: { id: sid, isSeeded: false }, seq: last + 1, inheritedEventCount: 0 };
  const agent = { id: sid, session: live };
  const goal = { id: 'goal-a', revision: 1, objective: '合成目標', phase: 'active' };
  const values = {
    goal: { goal },
    todos: [{ content: '同名', status: 'in_progress' }, { content: '同名', status: 'completed' }],
    agentTeam: { enabled: true, tasks: [
      { id: 'task-1', revision: 1, status: 'in_progress', subject: '担当分', ownerId: sid,
        description: 'PRIVATE_DESCRIPTION', writeScopes: ['PRIVATE_SCOPE'], blockedBy: [], ready: false },
    ] },
  };
  const meta = Object.fromEntries(Object.keys(values).map(k => [k, { seq: last, error: false }]));
  const snap = { asOfSeq: last, meta, values };
  const pending = [{ agentId: 'other', event: 'approval/request' }];
  const subscriptions = {};
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } } },
    remoteAccess: { allows: () => true },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    agents: { get: () => agent }, sessions: { get: () => live },
    goals: { get: a => { assert.equal(a, agent); return { ...goal, activation: 'disarmed' }; } },
    sessionProjections: { getProjections: (s, keys) => {
      assert.equal(s, live);
      assert.deepEqual(keys, ['goal', 'todos', 'agentTeam']);
      return snap;
    } },
    typertGateway: { getPendingRemoteEvents: () => pending },
    get: key => key === 'schedule' ? {} : undefined,
    waterfall: async (event, request) => {
      assert.equal(event, 'workspace/session-activity');
      assert.deepEqual(request, { sessionId: sid });
      return [{ kind: 'job', items: [{ id: 'PRIVATE_JOB' }] },
        { kind: 'schedule', items: [{ id: 'PRIVATE_SCHEDULE', label: 'PRIVATE_TITLE' }] }];
    },
    on: (event, fn) => { subscriptions[event] = fn; },
  };
  const read = createReader(ctx);
  return { ctx, workspace, live, agent, goal, values, snap, pending, subscriptions, get: () => read(ctx, sid, last) };
}

test('same-session allowlist, versioned row targets, scoped schedules and a stable seal', async () => {
  const f = fixture();
  const r = await f.get();
  assert(valid(r) && r.kind === 'ready');
  assert.equal(r.schedules, 1);
  assert.deepEqual(r.pending, { approval: 0, question: 0, other: 0 });
  assert.deepEqual(targets(r).map(t => t.ref), ['Goal v1', 'Todo #19 / 1', 'Todo #19 / 2', 'Team task-1 v1']);
  assert.equal(r.team.tasks[0].owner, 'この会話');
  assert(!JSON.stringify(r).includes('PRIVATE'));
  assert.deepEqual(await f.get(), r);
  f.ctx.get = () => undefined;
  assert.equal((await f.get()).schedules, null);
});

test('reject non-owner, lost resource access, archived and ambiguous/forked Sessions before activity lookup', async () => {
  for (const mutate of [
    f => { f.ctx.invocation.peer.principal.kind = 'shared'; },
    f => { f.ctx.invocation.signal = { aborted: true }; },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'session'; },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'workspace'; },
    f => { f.ctx.workspaceRegistry.archivedSessionIds.push(sid); },
    f => { f.ctx.workspaceRegistry.list = () => [f.workspace, { ...f.workspace, id: 'work-b' }]; },
    f => { f.live.header.origin = 'subagent'; },
    f => { f.live.header.isSeeded = true; },
    f => { f.live.inheritedEventCount = 3; },
    f => { f.live.header.parentSession = 'root'; },
    f => { f.ctx.agents.get = () => undefined; },
    f => { f.live.seq++; },
  ]) {
    const f = fixture();
    let sampled = false;
    f.ctx.waterfall = () => { sampled = true; return []; };
    mutate(f);
    assert.deepEqual(await f.get(), { kind: 'unknown' });
    assert.equal(sampled, false);
  }
});

test('reject access, cursor, schedule or agent changes across the async boundary', async () => {
  for (const mutate of [
    f => { f.ctx.remoteAccess.allows = () => false; },
    f => { f.live.seq++; },
    f => { f.ctx.agents.get = () => ({ ...f.agent }); },
    f => { f.subscriptions['schedule/changed'](); },
    f => { f.workspace.id = 'work-b'; },
  ]) {
    const f = fixture();
    f.ctx.waterfall = async () => { mutate(f); return []; };
    assert.deepEqual(await f.get(), { kind: 'unknown' });
  }
});

test('reject incomplete, corrupt, inconsistent or overly large projections instead of using partial data', async () => {
  for (const mutate of [
    f => { f.snap.asOfSeq--; },
    f => { f.snap.meta.todos.seq--; },
    f => { f.snap.meta.goal.error = true; },
    f => { delete f.values.todos; },
    f => { f.values.agentTeam.failure = 'PRIVATE_ERROR'; },
    f => { f.values.agentTeam.tasks.push(f.values.agentTeam.tasks[0]); },
    f => { f.values.todos[0].status = ['completed']; },
    f => { f.values.todos[0].content = 'X'.repeat(4097); },
    f => { f.values.todos = Array(257).fill(f.values.todos[0]); },
    f => { f.ctx.goals.get = () => ({ ...f.goal, activation: 'disarmed', revision: 9 }); },
    f => { f.ctx.typertGateway.getPendingRemoteEvents = () => { throw Error('PRIVATE'); }; },
  ]) {
    const f = fixture();
    mutate(f);
    assert.deepEqual(await f.get(), { kind: 'unknown' });
  }
});

test('even at one cursor, revision, replacement, activation, pending state, schedules and restart invalidate', async () => {
  for (const mutate of [
    f => { f.goal.revision++; },
    f => { f.values.todos[0].content = '別の作業'; },
    f => { f.values.agentTeam.tasks[0].revision++; },
    f => { f.ctx.goals.get = () => ({ ...f.goal, activation: 'armed' }); },
    f => { f.pending.push({ event: 'approval/request', agentId: sid }); },
    f => { f.subscriptions['schedule/changed'](); },
    f => { f.ctx.waterfall = () => [{ kind: 'schedule', items: [{ id: 'replacement' }] }]; },
    f => { const newAgent = { ...f.agent }; f.ctx.agents.get = () => newAgent;
      f.ctx.goals.get = () => ({ ...f.goal, activation: 'disarmed' }); },
  ]) {
    const f = fixture();
    const first = await f.get();
    assert.equal(first.kind, 'ready');
    mutate(f);
    const next = await f.get();
    assert.equal(next.kind, 'ready');
    assert.notEqual(next.seal, first.seal);
  }
  const f = fixture();
  assert.notEqual((await f.get()).seal, (await createReader(f.ctx)(f.ctx, sid, last)).seal);
});

function compared(r, overrides = {}) {
  const f = { target: 1, outcome: 'progress', observation: '合成データで確認', evidence: '合成試験',
    currentVersion: 'v1', evidenceVersion: 'v1', ...overrides };
  return { ...f, confirmed: comparison(r, f) };
}

test('human outcomes require a real subject, explicit rationale and appropriate evidence', async () => {
  const f = fixture();
  const r = await f.get();
  const form = compared(r);
  assert.equal(review(r, form), '');
  for (const patch of [{ target: 99 }, { target: 2 }, { observation: '' }, { confirmed: null }, { evidence: '' },
    { outcome: 'waiting' }, { outcome: 'drift' }, { outcome: 'unknown' }]) {
    assert(review(r, { ...form, ...patch }));
  }
  assert.equal(review(r, compared(r, { outcome: 'drift', correction: '未反映の仕様を修正' })), '');
  assert.equal(review(r, { target: 1, outcome: 'insufficient', observation: '試験記録なし' }), '');
  for (const event of ['approval/request', 'user-questions/request']) {
    f.pending.push({ event, agentId: sid });
    const waiting = await f.get();
    assert.equal(review(waiting, { target: 1, outcome: 'waiting', observation: '依頼への回答待ち' }), '');
    assert(review(waiting, form));
    f.pending.pop();
  }
  f.goal.phase = 'paused';
  assert(review(await f.get(), form));
  f.values.todos = null;
  f.values.goal = null;
  f.ctx.goals.get = () => undefined;
  assert(review(await f.get(), { ...form, target: 0, outcome: 'insufficient' }));
});

test('never request a correction on pause, stop, inactive work or outstanding input', async () => {
  for (const mutate of [
    ...['approval/request', 'user-questions/request', 'other'].map(event => f => f.pending.push({ agentId: sid, event })),
    ...['paused', 'blocked', 'complete'].map(phase => f => { f.goal.phase = phase; }),
    f => { f.values.todos[0].status = 'pending'; },
    f => { f.values.todos[0].status = 'completed'; },
  ]) {
    const f = fixture();
    mutate(f);
    const r = await f.get();
    assert.equal(r.kind, 'ready');
    for (const outcome of ['progress', 'drift']) {
      const rejected = review(r, compared(r, { outcome }));
      assert(rejected && !rejected.includes('修正案'));
      assert(review(r, compared(r, { outcome, correction: '不要' })));
    }
  }
});

test('acknowledgment, partial failure and missing evidence are distinct, non-decisive observations', async () => {
  const r = await fixture().get();
  for (const outcome of ['accepted', 'partial', 'insufficient']) {
    const f = { target: 0, outcome, observation: '処理未確定' };
    assert.equal(review(r, f), '');
    assert(review(r, { ...f, correction: '不要' }));
    assert(review(r, { ...f, evidence: '過去の証拠' }));
  }
  assert(review(r, { ...compared(r), correction: '不要' }));
});

test('manual evidence must match both versions and the current comparable snapshot', async () => {
  const f = fixture();
  const r = await f.get();
  const form = compared(r, { outcome: 'drift', correction: '合成提案' });
  for (const patch of [
    { currentVersion: 'v2' }, { evidenceVersion: 'v2' }, { target: 0 }, { evidence: '別の試験' },
    { currentVersion: 'v2', evidenceVersion: 'v2' }, { currentVersion: 'v1 ', evidenceVersion: 'v1 ' },
    { currentVersion: 'a'.repeat(97), evidenceVersion: 'a'.repeat(97) }, { confirmed: true },
  ]) assert(review(r, { ...form, ...patch }));
  assert.match(review(r, compared(r, { outcome: 'drift', evidenceVersion: 'v0' })), /版が異な/);
  assert.match(review(r, compared(r, { outcome: 'drift' })), /修正案/);
  assert(review({ ...r, goal: { ...r.goal, revision: 2 } }, form));
  assert(review({ ...r, last: r.last + 1 }, form));
  f.goal.revision++;
  const changed = await f.get();
  assert.notEqual(r.seal, changed.seal);
  assert(review(changed, form));
  assert.equal(review(changed, compared(changed, { outcome: 'drift', correction: '最新版の提案' })), '');
  const restart = await createReader(f.ctx)(f.ctx, sid, last);
  assert(review(restart, compared(changed, { outcome: 'drift', correction: '最新版の提案' })));
});

test('read-only RPC accepts only scope + cursor; strict result rejects extra payloads', async () => {
  const r = await fixture().get();
  assert.deepEqual(contract.wire.descriptors.map(m => m.method), ['read']);
  const [d] = contract.wire.descriptors;
  assert.deepEqual(d.parameters.map(p => p.name), ['sessionId', 'last']);
  assert.throws(() => d.parameters[1].codec.create().parse(-1));
  assert.throws(() => d.result.create().parse({ ...r, text: 'PRIVATE' }));
  assert.throws(() => d.result.create().parse({ kind: 'unknown', reason: 'PRIVATE' }));
  r.team.tasks[0].description = 'PRIVATE';
  assert(!valid(r));
});

test('an opinion or pending reply belongs only to the currently ready connection generation', () => {
  const { isCurrentGeneration } = contract;
  let snapshot;
  const source = { getSnapshot: () => snapshot };
  assert.equal(isCurrentGeneration(source, undefined), false);
  snapshot = { id: 1 };
  const original = snapshot.id;
  assert.equal(isCurrentGeneration(source, original), true);
  snapshot = undefined;
  assert.equal(isCurrentGeneration(source, original), false);
  snapshot = { id: 2 };
  assert.equal(isCurrentGeneration(source, original), false);
  assert.equal(isCurrentGeneration(source, snapshot.id), true);
});
