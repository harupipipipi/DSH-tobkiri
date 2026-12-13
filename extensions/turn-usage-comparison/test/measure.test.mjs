import assert from 'node:assert/strict';
import test from 'node:test';
import { measure, scan } from '../lib/measure.js';
import contract from '../lib/client.cjs';

const limits = { seconds: 2, models: 2, tools: 2 };
const inspect = events => scan(events, events[0].seq, events.at(-1).seq, events.at(-1).seq, limits);
function log(first = 20) {
  const events = [];
  function add(type, time, data, extra = {}) {
    const seq = first + events.length;
    events.push({ type, time, data, seq, ...extra });
    return seq;
  }
  function begin(turn, time) {
    add('turn/start', time, { turn });
    add('step/start', time, { turn, step: 1 });
  }
  function end(turn, time, reason = { kind: 'completed' }) {
    add('step/end', time, { turn, step: 1 });
    return add('turn/end', time, { turn, reason });
  }
  return { events, add, begin, end };
}
const place = { turn: 1, step: 1 };
const append = { surfaceOp: 'append' };
function full() {
  const t = log();
  t.begin(1, 100);
  t.add('assistant/attempt', 200, place);
  t.add('llm/retry', 201, place);
  t.add('llm/retry-started', 250, place);
  const model = t.add('assistant/message', 350, { ...place, usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } }, append);
  const a = t.add('tool/call', 400, place);
  const b = t.add('tool/call', 401, place);
  t.add('tool/result', 450, place, { ...append, sourceEventSeqs: [a] });
  t.add('tool/result', 500, { ...place, error: { code: 'ABORTED_BEFORE_DISPATCH' } }, { ...append, sourceEventSeqs: [b] });
  const first = t.end(1, 1100);
  t.begin(2, 50000);
  t.add('assistant/message', 50300, { turn: 2, step: 1, interrupted: true }, append);
  const last = t.end(2, 51000, { kind: 'aborted', reason: { kind: 'user' } });
  return { ...t, model, b, first, last };
}

test('first observed crossings persist across selected turns, not the gap or a parallel sum', () => {
  const { events, model, b, last, first } = full();
  const report = inspect(events);
  assert.deepEqual(report.marks, { seconds: last, models: model, tools: b });
  const [r, s] = report.rows;
  assert.deepEqual([r.elapsed, s.elapsed, s.cancel, s.cut], [1000, 1000, 'user', 1]);
  assert.deepEqual([r.attempts, r.messages, r.retryWait, r.retryEdge, r.peak, r.linked, r.skipped], [1, 1, 1, 1, 2, 1, 1]);
  assert.deepEqual([r.tokens, r.samples, s.tokens, s.samples], [7, 1, 0, 0]);
  const earlier = scan(events.slice(0, first - 19), 20, first, last, limits);
  assert.deepEqual(earlier.marks, { seconds: null, models: model, tools: b });
  const later = inspect(events.slice(first - 19));
  assert.deepEqual(later.marks, { seconds: null, models: null, tools: null });
});

test('only the first assembled message per step contributes counts, usage and model crossings', () => {
  const t = log();
  const usage = { inputTokens: 3, outputTokens: 4, totalTokens: 7 };
  t.begin(1, 1000);
  t.add('assistant/message', 1100, { ...place, usage }, append);
  t.add('assistant/message', 1150, { ...place, usage }, append);
  const single = inspect(t.events);
  const [row] = single.rows;
  assert.deepEqual([row.messages, row.samples, row.tokens, single.marks.models], [1, 1, 7, null]);
  assert(!contract.valid({ ...single, rows: [{ ...row, messages: 2 }], marks: { ...single.marks, models: row.last } }));
  t.add('step/end', 1200, place);
  const second = { turn: 1, step: 2 };
  t.add('step/start', 1300, second);
  const at = t.add('assistant/message', 1400, { ...second, usage }, append);
  t.add('step/end', 1500, second);
  t.add('turn/end', 1600, { turn: 1, reason: { kind: 'completed' } });
  const { rows: [both], marks } = inspect(t.events);
  assert.deepEqual([both.messages, both.samples, both.tokens, marks.models], [2, 2, 14, at]);
});

test('a duplicate cannot fill missing usage or overwrite the original interruption marker', () => {
  const t = log();
  t.begin(1, 1000);
  t.add('assistant/message', 1100, place, append);
  t.add('assistant/message', 1150, { ...place, interrupted: true, get usage() { throw Error('duplicate'); } }, append);
  t.end(1, 1200);
  const [row] = inspect(t.events).rows;
  assert.deepEqual([row.messages, row.samples, row.tokens, row.cut], [1, 0, 0, 0]);
});

test('a clock reversal between turns cannot add overlapping time or move the cutoff back', () => {
  const t = log();
  const read = () => scan(t.events, 20, t.events.at(-1).seq, t.events.at(-1).seq, { ...limits, seconds: 4 });
  t.begin(1, 1000); t.end(1, 3000);
  t.begin(2, 2000); t.end(2, 4000);
  assert.deepEqual(read().rows.map(r => r.elapsed), [2000, null]);
  assert.equal(read().marks.seconds, null);
  t.add('session/title', 6000, {});
  t.begin(3, 5000); t.end(3, 5500);
  t.begin(4, 5500); t.end(4, 6000);
  t.begin(5, 6000); const last = t.end(5, 8000);
  assert.deepEqual(read().rows.map(r => r.elapsed), [2000, null, null, null, 2000]);
  assert.equal(read().marks.seconds, last);
  // A separately selected interval must not look outside its own boundaries.
  assert.equal(inspect(t.events.slice(4, 8)).rows[0].elapsed, 2000);
});

test('attempts can carry a first delta and max-token messages can have no text', () => {
  const t = log();
  t.begin(1, 1000);
  const stream = [{ type: 'text-chunks', time0: 1040, index: 0, dt: [], texts: ['SYNTHETIC'] }];
  t.add('assistant/attempt', 1200, { ...place, stream });
  t.add('assistant/message', 1600, { ...place, message: { content: [] }, stream: [] }, append);
  t.end(1, 1700, { kind: 'max-tokens' });
  const report = inspect(t.events);
  assert.equal(contract.modelSummary(report.rows), 'メッセージ記録 1（うち中断 0）· メッセージを残さず終えた試行 1');
  assert(!JSON.stringify(report).includes('SYNTHETIC'));
  stream.length = 0;
  assert.deepEqual(inspect(t.events), report);
});

test('do not inspect message/stream/tool bodies, identifiers, error text or replacement records', () => {
  const t = full();
  let touched = false;
  for (const e of t.events) {
    const data = { ...e.data };
    for (const key of ['message', 'stream', 'name', 'arguments', 'callId', 'meta', 'provider', 'failure', 'retryId']) {
      Object.defineProperty(data, key, { get() { touched = true; throw Error('body'); } });
    }
    e.data = data;
  }
  t.add('tool/result', 51001, {}, { surfaceOp: { op: 'replace' } });
  t.add('assistant/message', 51002, {}, { surfaceOp: { op: 'replace' } });
  t.add('user/message', 51003, null);
  t.add('turn/start', 52000, { turn: 3 });
  t.add('turn/end', 52001, { turn: 3, reason: { kind: 'blocked' } });
  const report = inspect(t.events);
  assert.equal(touched, false);
  assert.deepEqual(report.rows.map(r => [r.messages, r.tools]), [[1, 2], [1, 0], [0, 0]]);
});

test('missing, partial, conflicting and over-counted usage never become exact token samples', () => {
  for (const usage of [
    undefined, { inputTokens: 1, outputTokens: 3 }, { inputTokens: 3, outputTokens: 4, totalTokens: 3 },
    { inputTokens: 1, outputTokens: 1, reasoningTokens: 2, totalTokens: 2 },
    { inputTokens: 1, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 5 },
    { inputTokens: -1, outputTokens: 2, totalTokens: 1 },
  ]) {
    const { events, model } = full();
    events[model - 20].data.usage = usage;
    assert.equal(inspect(events).rows[0].samples, 0);
  }
  const { events, model } = full();
  events[model - 20].data.usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  assert.equal(inspect(events).rows[0].samples, 1);
});

test('unclosed, interrupted, clock-reversed, and extension-specific endings are not measured durations', () => {
  const t = log();
  t.begin(1, 200);
  const a = t.add('tool/call', 400, place);
  const open = inspect(t.events).rows[0];
  assert.deepEqual([open.reason, open.elapsed, open.missing, open.closed], ['open', null, 1, 0]);
  assert.throws(() => scan(t.events, 20, a, a + 1, limits)); // artificial truncation
  t.add('tool/result', 400, { ...place, error: { code: 'TOOL_OUTCOME_UNKNOWN' } }, { ...append, sourceEventSeqs: [a] });
  t.add('tool/result', 400, { ...place, error: { code: 'TOOL_NOT_STARTED' } }, append);
  t.end(1, 400, { kind: 'interrupted' });
  const restored = inspect(t.events).rows[0];
  assert.deepEqual([restored.elapsed, restored.uncertain, restored.noStart, restored.linked], [null, 1, 1, 0]);
  t.begin(2, 1000);
  t.add('assistant/attempt', 400, { turn: 2, step: 1 });
  t.end(2, 9900);
  t.begin(3, 12000);
  t.end(3, 19000, { kind: 'PRIVATE_CUSTOM' });
  const r = inspect(t.events);
  assert.deepEqual(r.rows.map(t => t.elapsed), [null, null, null]);
  assert.equal(r.marks.seconds, null);
  assert(!JSON.stringify(r).includes('PRIVATE'));
});

test('no double count, cross-step receipt, missing start, forged ordinal or non-contiguous cursor', () => {
  for (const mutate of [
    t => { t.events[0].seq++; },
    t => { t.events[4].seq++; },
    t => { t.events[9].sourceEventSeqs = t.events[8].sourceEventSeqs; },
    t => { t.events[9].sourceEventSeqs = [99]; },
    t => { t.events[9].data.step = 2; },
    t => { t.events[10].data.turn = 3; },
    t => { t.events[12].data.turn = 6; },
    t => { t.events.shift(); },
  ]) {
    const t = full();
    mutate(t);
    assert.throws(() => inspect(t.events));
  }
});

test('invalid dimensions, overlarge windows and forged wire reports fail closed', () => {
  for (const seconds of [-1, 0.5, Infinity, '2', Number.MAX_SAFE_INTEGER]) {
    assert.equal(contract.thresholds({ ...limits, seconds }), false);
  }
  assert(!contract.thresholds({ models: 0, tools: 0, seconds: 0 }));
  assert(!contract.thresholds({ ...limits, external: 1 }));
  assert.equal(scan([], 0, 4096, 4096, limits).kind, 'limit');
  const t = log();
  for (let i = 1; i <= 33; i++) { t.begin(i, i); t.end(i, i); }
  assert.equal(inspect(t.events).kind, 'limit');
  const v = inspect(full().events);
  const [wire] = contract.wire.descriptors;
  assert.deepEqual(wire.parameters.map(p => p.name), ['sessionId', 'first', 'last', 'cursor', 'limits']);
  for (const mutate of [
    x => { x.rows[0].message = 'PRIVATE'; }, x => { x.rows[0].reason = 'PRIVATE'; },
    x => { x.rows[0].cancel = 'PRIVATE'; }, x => { x.marks.seconds = 10; }, x => { x.rows[0].tools++; },
  ]) {
    const altered = structuredClone(v);
    mutate(altered);
    assert.throws(() => wire.result.create().parse(altered));
  }
});

function host() {
  const { events, last, first } = full();
  const workspace = { id: 'w', sessionIds: ['s'], getSessionHeaders: () => [{ id: 's' }] };
  const ranges = [];
  const view = { async readEvents(from, to) {
    ranges.push([from, to]);
    return events.slice(from - 20, to - 20);
  } };
  const live = { header: { id: 's', isSeeded: false }, inheritedEventCount: 0, seq: last + 1, readonlyView: () => view };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } } }, remoteAccess: { allows: () => true },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    sessions: { get: sid => sid === 's' ? live : undefined },
  };
  return { view, ctx, workspace, live, ranges, first, get: () => measure(ctx, 's', 20, first, last, limits) };
}

test('only the explicitly selected interval, under current owner, workspace, session and cursor', async () => {
  const f = host();
  assert.equal((await f.get()).rows.length, 1);
  assert.deepEqual(f.ranges, [[20, f.first + 1]]);
  for (const mutate of [
    f => { f.ctx.invocation.peer.principal.kind = 'shared'; },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'workspace'; },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'session'; },
    f => { f.ctx.workspaceRegistry.list = () => [f.workspace, f.workspace]; },
    f => { f.ctx.workspaceRegistry.archivedSessionIds = ['s']; },
    f => { f.live.seq++; }, f => { f.live.header.origin = 'subagent'; },
    f => { f.live.inheritedEventCount = 1; }, f => { f.live.header.parentSession = 'child'; },
    f => { f.ctx.invocation.peer.signal = { aborted: true }; },
  ]) {
    const scoped = host();
    mutate(scoped);
    assert.deepEqual(await scoped.get(), { kind: 'unknown' });
    assert.deepEqual(scoped.ranges, []);
  }
});

test('no stale data if authorization, session object, cursor or workspace changes during read', async () => {
  for (const mutate of [
    f => { f.ctx.invocation.peer.principal.kind = 'guest'; },
    f => { f.live.seq++; }, f => { f.ctx.sessions.get = () => undefined; }, f => { f.workspace.id = 'other'; },
  ]) {
    const f = host(), original = f.view.readEvents;
    f.view.readEvents = async (...args) => { mutate(f); return original(...args); };
    assert.deepEqual(await f.get(), { kind: 'unknown' });
  }
});

test('selectors never make a leading fragment or a gap selectable as one full interval', () => {
  const { events, first, last } = full();
  const asEntries = values => values.map(event => ({ type: 'event', event }));
  const available = values => contract.available(asEntries(values)).choices;
  assert.deepEqual(available(events), [
    { turn: 1, first: 20, last: first }, { turn: 2, first: first + 1, last },
  ]);
  assert.deepEqual(available(events.filter(e => e.seq !== 24)), [{ turn: 2, first: first + 1, last }]);
  assert.deepEqual(available(events.slice(1)), [{ turn: 2, first: first + 1, last }]);
  assert.deepEqual(available(events.slice(0, -1)).at(-1), { turn: 2, first: first + 1, last: last - 1 });
  assert.deepEqual(available([]), []);
});
