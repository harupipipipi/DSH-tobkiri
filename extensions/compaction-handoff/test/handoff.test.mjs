import test from 'node:test';
import assert from 'node:assert/strict';
import { project, sample } from '../lib/sample.js';
import contract from '../lib/client.cjs';

const sid = 'synthetic';
const unknown = { kind: 'unknown' };
const append = { surfaceOp: 'append' };
const replace = (startSeq, endSeq) => ({ op: 'replace', startSeq, endSeq });
const tool = { turn: 1, step: 1 };
const ask = { id: 'SYNTHETIC_APPROVAL' };
const owner = { compactionId: 'SYNTHETIC_CUT', turn: 1 };

function fixture() {
  const events = [];
  function put(type, data = {}, fields = {}) {
    events.push({ seq: events.length, type, data: { ...data }, ...fields });
  }
  put('user/message', {}, append); // 0
  put('tool/call', tool);
  put('approval/asked', { id: 'older' });
  put('approval/decided', { id: 'older' });
  put('tool/result', tool, { ...append, sourceEventSeqs: [1] }); // 4
  put('user/message', {}, append);
  put('compaction/prune', { shadowedRange: { start: 4, end: 4 }, shadowedSeqs: [4] });
  put('tool/result', tool, { surfaceOp: replace(4, 4), sourceEventSeqs: [4] });
  put('tool/call', tool);
  put('approval/asked', ask);
  put('compaction/start', owner); // 10
  // Surface positions, not ascending numeric order.
  put('compaction/summary', { compactionId: owner.compactionId,
    shadowedRange: { start: 7, end: 5 }, shadowedSeqs: [7, 5] });
  put('user/message', {}, { surfaceOp: replace(7, 5), sourceEventSeqs: [10, 11, 7, 5] });
  put('compaction/end', owner); // 13
  put('approval/decided', ask);
  put('tool/result', tool, { ...append, sourceEventSeqs: [8] });
  return events;
}
const view = (events, first = 0) => project(events.slice(first), first, events.length - 1);

function host(events = fixture()) {
  const f = { events, reads: [], allowed: true, forwarded: [] };
  const data = { async readEvents(from, end) {
    f.reads.push([from, end]);
    f.during?.();
    return events.slice(from, end);
  } };
  const live = { header: { id: sid, isSeeded: false }, inheritedEventCount: 0, seq: events.length,
    readonlyView: () => data, append: () => assert.fail('read-only') };
  const workspace = { id: 'synthetic-work', sessionIds: [sid], getSessionHeaders: () => [{ id: sid }] };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    remoteAccess: { allows: () => f.allowed },
    sessions: { get: id => id === sid ? live : undefined },
    typertGateway: { getPendingRemoteEvents: () => f.forwarded },
  };
  return Object.assign(f, { ctx, live, workspace, sample: (first = 0) => sample(ctx, sid, first, events.length - 1) });
}

test('a real span is positional: only the exact pruned replacement is linked', () => {
  const report = view(fixture());
  assert.equal(report.kind, 'ready');
  assert.deepEqual(report.pruned, [{ source: 4, marker: 6, replacement: 7 }]);
  assert.deepEqual(report.rows, [{ kind: 'tool', at: 8, later: 15 }, { kind: 'approval', at: 9, later: 14 }]);
  const unrelated = fixture();
  unrelated[11].data.shadowedSeqs = [0, 5];
  unrelated[11].data.shadowedRange.start = 0;
  unrelated[12].surfaceOp = replace(0, 5);
  unrelated[12].sourceEventSeqs = [10, 11, 0, 5];
  assert.deepEqual(view(unrelated).pruned, []);
});

test('failure, open, missing and mismatched brackets do not fall back to a prior report', () => {
  assert.deepEqual(view(fixture().slice(0, 10)), { kind: 'absent' });
  assert.deepEqual(view(fixture().slice(0, 13)), { kind: 'incomplete' });
  const old = fixture();
  old.push({ seq: 16, type: 'compaction/start', data: { compactionId: 'new', turn: null } });
  assert.deepEqual(view(old), { kind: 'incomplete' });
  old.push({ seq: 17, type: 'compaction/end', data: { compactionId: 'new', turn: null, get error() {
    assert.fail('must not read the error message');
  } } });
  assert.deepEqual(view(old), { kind: 'failed' });
  for (const mutate of [
    e => { e[10].data.compactionId = 'other'; },
    e => { e[13].data.turn = null; },
    e => { e[12].sourceEventSeqs = [10, 11, 5, 7]; },
    e => { e[12].surfaceOp = replace(0, 5); },
    e => { e[11].data.shadowedSeqs = [7, 7]; },
    e => { e[11].type = 'other'; },
    e => { e[7].seq = 8; },
  ]) {
    const e = fixture();
    mutate(e);
    assert.deepEqual(view(e), unknown);
  }
});

test('a missing prune origin or malformed citation is never inferred from nearby events', () => {
  const partial = view(fixture(), 5);
  assert.deepEqual(partial.pruned, []);
  assert.equal(partial.partial, true);
  for (const mutate of [
    e => { e[6].data.shadowedRange.start = 0; },
    e => { e[6].type = 'other'; },
    e => { e[7].sourceEventSeqs = [1]; },
    e => { e[7].surfaceOp = replace(4, 5); },
  ]) {
    const e = fixture();
    mutate(e);
    assert.deepEqual(view(e).pruned, []);
    assert.equal(view(e).partial, true);
  }
});

test('no pending receipt or decision is guessed from a missing result reference', () => {
  const before = fixture().slice(0, 14);
  assert.deepEqual(view(before).rows, [{ kind: 'tool', at: 8, later: null }, { kind: 'approval', at: 9, later: null }]);
  const unlinked = fixture();
  delete unlinked[15].sourceEventSeqs;
  assert.equal(view(unlinked).rows[0].later, null);
  assert.equal(view(unlinked).partial, true);
  const wrongStep = fixture();
  wrongStep[15].data.step = 2;
  assert.deepEqual(view(wrongStep), unknown);
  const duplicate = fixture();
  duplicate[9].data.id = 'older';
  assert.deepEqual(view(duplicate), unknown);
});

test('interrupted repair is not a normal tool receipt; a forwarded count cannot identify an old approval', async () => {
  const e = fixture();
  e[15].data.error = { code: 'TOOL_OUTCOME_UNKNOWN', get reason() { assert.fail('reason'); } };
  const f = host(e);
  f.forwarded.push({ event: 'approval/request', agentId: sid }, { event: 'approval/request', agentId: 'other' },
    { event: 'user-questions/request', agentId: sid });
  const r = await f.sample();
  assert.deepEqual(r.rows, [{ kind: 'recovery', at: 8, later: 15 }, { kind: 'approval', at: 9, later: 14 }]);
  assert.equal(r.pending, 1);
  f.forwarded = [];
  assert.equal((await f.sample()).pending, 0);
  f.ctx.typertGateway.getPendingRemoteEvents = () => { throw Error('offline'); };
  assert.equal((await f.sample()).pending, null);
});

test('an unresolved interrupted result from before this compaction remains unknown', async () => {
  const e = fixture();
  e[4].data.error = { code: 'TOOL_OUTCOME_UNKNOWN' };
  const report = await host(e).sample();
  assert.deepEqual(report.rows[0], { kind: 'recovery', at: 1, later: 4 });
  assert.equal(contract.valid(report), true);
});

test('only the specific loaded slice is read; never read messages, outcomes, raw summaries, tool data or paths', async () => {
  const events = fixture();
  let touched = 0;
  const trap = { get() { touched++; throw Error('SYNTHETIC_PRIVATE'); } };
  for (const event of events) {
    for (const field of ['message', 'content', 'meta', 'reason', 'outcome', 'summary', 'rawOutput', 'arguments',
      'name', 'text', 'spillPath', 'callId', 'command', 'toolName', 'cwd', 'stdout', 'stderr', 'output']) {
      Object.defineProperty(event.data, field, trap);
    }
    Object.freeze(event.data);
    Object.freeze(event);
  }
  const f = host(Object.freeze(events));
  for (const key of ['agents', 'tools', 'sessionData', 'sessionQuery', 'sessionPersistence', 'approval', 'storageDomain']) {
    Object.defineProperty(f.ctx, key, trap);
  }
  const r = await f.sample(4);
  assert.deepEqual(f.reads, [[4, 16]]);
  assert.equal(touched, 0);
  assert.equal(contract.valid(r), true);
  assert.equal(r.kind, 'ready');
  assert(!JSON.stringify(r).includes('SYNTHETIC_'));
  assert.equal(contract.valid({ ...r, command: 'inert' }), false);
  assert.equal(contract.valid({ ...r, rows: [{ ...r.rows[0], arguments: 'inert' }] }), false);
  assert.equal(contract.valid({ ...r, rows: [{ kind: 'approved', at: 8, later: 15 }] }), false);
  assert.equal(contract.valid({ ...r, version: 2 }), false);
  assert.equal(contract.valid({ ...r, pending: 'none' }), false);
});

test('reject a detached, forked, archived, foreign, child or no-longer-authorized Session before reading', async () => {
  for (const deny of [
    f => { f.ctx.sessions.get = () => undefined; },
    f => { f.live.header.isSeeded = true; },
    f => { f.live.inheritedEventCount = 1; },
    f => { f.workspace.getSessionHeaders = () => [{ id: sid, origin: 'side' }]; },
    f => { f.ctx.invocation.peer.principal.kind = 'guest'; },
    f => { f.ctx.workspaceRegistry.archivedSessionIds.push(sid); },
    f => { f.ctx.workspaceRegistry.list = () => [f.workspace, f.workspace]; },
    f => { f.ctx.invocation.signal = AbortSignal.abort(); },
    f => { f.allowed = false; },
    f => { f.live.seq++; },
  ]) {
    const f = host();
    deny(f);
    assert.deepEqual(await f.sample(), unknown);
    assert.deepEqual(f.reads, []);
  }
});

test('reject scope, permission, source, log or cursor changes between read and emission', async () => {
  for (const change of [
    f => { f.allowed = false; }, f => { f.live.seq++; }, f => { f.workspace.id = 'moved'; },
    f => { f.live.readonlyView = () => ({}); }, f => { f.ctx.sessions.get = () => undefined; },
    f => { throw Error('SYNTHETIC_ERROR'); },
  ]) {
    const f = host();
    f.during = () => change(f);
    assert.deepEqual(await f.sample(), unknown);
    assert.equal(f.reads.length, 1);
  }
});

test('caps input and returned occurrence count; oversized and broken records have no partial success result', async () => {
  const f = host();
  assert.deepEqual(await sample(f.ctx, sid, 0, contract.maxEntries), { kind: 'limit' });
  assert.equal(f.reads.length, 0);
  const many = fixture();
  const inserts = Array.from({ length: contract.maxRows }, (_, i) =>
    ({ type: 'approval/asked', data: { id: 'fixture-' + i } }));
  many.splice(11, 0, ...inserts);
  many.forEach((event, i) => { event.seq = i; });
  many[12 + inserts.length].sourceEventSeqs[1] += inserts.length;
  assert.deepEqual(view(many), { kind: 'limit' });
  const broken = host();
  broken.events[11].data = null;
  assert.deepEqual(await broken.sample(), unknown);
  assert.deepEqual(await sample(broken.ctx, sid, 0, -1), unknown);
});

test('a later orphan summary cannot make the previous complete cut look current', () => {
  const e = fixture();
  e.push({ type: 'compaction/summary', seq: 16, data: { compactionId: 'new' } });
  assert.deepEqual(view(e), unknown);
  assert.deepEqual(view(e, 16), unknown);
});

test('a prune from a different turn/step or with an unverified source is not a linked output', () => {
  for (const mutate of [
    e => { e[7].data.turn = 2; },
    e => { e[7].data.step = 2; },
    e => { delete e[7].data.turn; },
    e => { delete e[4].sourceEventSeqs; },
    e => { e[4].sourceEventSeqs = [0]; },
    e => { delete e[6].data.shadowedRange; },
  ]) {
    const e = fixture();
    mutate(e);
    const report = view(e);
    assert.deepEqual(report.pruned, []);
    assert.equal(report.partial, true);
  }
});

test('missing or impossible result and decision references are partial, never a clean unmatched scan', () => {
  for (const mutate of [
    e => { e[15].sourceEventSeqs = [777]; },
    e => { e[15].sourceEventSeqs = [5]; },
    e => { delete e[15].surfaceOp; },
    e => { e[15].data.error = {}; },
    e => { delete e[14].data.id; },
  ]) {
    const e = fixture();
    mutate(e);
    const report = view(e);
    assert.equal(report.partial, true);
    assert.ok(report.rows.some(r => r.later === null));
  }
});

test('a malformed Gateway list is not zero forwarded approvals', async () => {
  const f = host();
  for (const row of [{ event: 'approval/request' }, { agentId: sid }, { event: 'approval/request', agentId: '' }]) {
    f.forwarded = [row];
    assert.equal((await f.sample()).pending, null);
  }
});

test('session replacement with the same cursor and view or newly inherited history invalidates a read', async () => {
  for (const mutate of [
    f => { const other = { ...f.live }; f.ctx.sessions.get = () => other; },
    f => { f.live.header.isSeeded = true; },
    f => { f.live.inheritedEventCount++; },
    f => { f.workspace.createdAt = 'new'; },
    f => { f.workspace.getSessionHeaders = () => [{ id: sid, createdAt: 99 }]; },
  ]) {
    const f = host();
    f.during = () => mutate(f);
    assert.deepEqual(await f.sample(), unknown);
  }
});

test('the Host must still have the same permission and cursor after reading forwarded counts', async () => {
  for (const mutate of [f => { f.allowed = false; }, f => { f.live.seq++; }]) {
    const f = host();
    f.ctx.typertGateway.getPendingRemoteEvents = () => { mutate(f); return []; };
    assert.deepEqual(await f.sample(), unknown);
  }
});

test('wire validation rejects duplicate, out-of-order or impossible event assignments', async () => {
  const report = await host().sample();
  const [a, b] = report.rows;
  for (const invalid of [
    { rows: [a, a] }, { rows: [b, a] }, { rows: [a, { ...b, later: a.later }] },
    { rows: [{ ...a, at: report.start }] }, { rows: [{ ...a, later: report.end }] },
    { pruned: [...report.pruned, ...report.pruned] }, { count: report.start + 1 },
    { first: 1, partial: false },
  ]) assert.equal(contract.valid({ ...report, ...invalid }), false);
});

test('a missing turn or step on a tool call cannot become an intact pending reference', () => {
  const e = fixture().slice(0, 14);
  delete e[8].data.step;
  assert.deepEqual(view(e), unknown);
});

test('a newer complete cut does not inherit the previous summary’s prunes or since-resolved items', () => {
  const events = fixture();
  const newer = { compactionId: 'later', turn: 2 };
  events.push(
    { seq: 16, type: 'compaction/start', data: newer },
    { seq: 17, type: 'compaction/summary', data: {
      ...newer, shadowedRange: { start: 5, end: 5 }, shadowedSeqs: [5],
    } },
    { seq: 18, type: 'user/message', data: {}, surfaceOp: replace(5, 5), sourceEventSeqs: [16, 17, 5] },
    { seq: 19, type: 'compaction/end', data: newer },
  );
  const result = view(events);
  assert.equal(result.kind, 'ready');
  assert.deepEqual([result.start, result.summary, result.end], [16, 17, 19]);
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.pruned, []);
  assert.equal(result.partial, false);
  events[17].data.turn = 1;
  assert.deepEqual(view(events), unknown);
});

test('unrelated new calls after the cut do not turn a complete scan into a partial scan', () => {
  const events = fixture();
  const earlier = view(events);
  events.push(
    { seq: 16, type: 'tool/call', data: { turn: 2, step: 1 } },
    { seq: 17, type: 'tool/result', data: { turn: 2, step: 1 }, ...append, sourceEventSeqs: [16] },
  );
  assert.deepEqual(view(events), { ...earlier, last: 17 });
});

test('malformed metadata is unavailable even when called directly without the Host wrapper', () => {
  for (const alter of [
    e => { e[11].data = null; }, e => { e[13].data = undefined; },
    e => { delete e[10]; }, e => { delete e[13].type; },
    e => { e[10].data = { compactionId: 'broken' }; },
  ]) {
    const e = fixture();
    alter(e);
    assert.deepEqual(view(e), unknown);
  }
});

test('ambiguous headers are refused and an oversized Gateway snapshot cannot imply zero pending', async () => {
  for (const change of [
    f => { f.workspace.getSessionHeaders = () => [{ id: sid }, { id: sid }]; },
    f => { f.live.header.createdAt = 1; f.workspace.getSessionHeaders = () => [{ id: sid, createdAt: 2 }]; },
    f => { f.live.header.origin = { kind: 'subagent' }; },
    f => { f.workspace.getSessionHeaders = () => [{ id: sid, origin: { kind: 'side' } }]; },
  ]) {
    const f = host();
    change(f);
    assert.deepEqual(await f.sample(), unknown);
    assert.equal(f.reads.length, 0);
  }
  const f = host();
  f.forwarded = new Array(contract.maxEntries + 1).fill({ event: 'other', agentId: sid });
  assert.equal((await f.sample()).pending, null);
});
