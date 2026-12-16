import test from 'node:test';
import assert from 'node:assert/strict';

let plugin;
globalThis.window = { __ModuleLoader__: { load(entry) {
  assert.equal(entry.id, 'dsh-tobkiri-session-handoff');
  plugin = entry.factory(() => ({}));
} } };
await import('../lib/client.js');
delete globalThis.window;
const { flow, plain, observeGeneration } = plugin.handoff;
const observable = value => ({ getSnapshot: () => value });
const signal = new AbortController().signal;

function fixture() {
  const ids = ['from', 'a', 'b'];
  const byId = {}, bindings = {}, states = {}, status = new Map();
  const groups = { phase: 'ready', state: 'idle', archivedSessionIds: [] };
  const writes = [], opened = [], blocked = new Set();
  const rows = new Map();
  const changes = { check: undefined, returned: 'applied' };
  for (const id of ids) {
    rows.set(id, { id, place: '/project', title: '同じ名前', version: 'one' });
    byId[id] = { id, blank: false, running: false, formatStatus: 'current',
      retainedBy: id === 'from' ? { mainView: 1 } : { recentViews: 1 } };
    status.set(id, { running: false });
    const s = states[id] = { sessionId: id, openState: 'open', removed: false,
      running: false, subagent: null, pendingSubmissions: [] };
    const draft = s.input = { draft: '', draftRev: 1, phase: 'plain', occurrences: [], queue: [], attachmentIds: [] };
    const input = { state: observable(draft), canInsertReferences: () => !s.busy, notify() {},
      submit() { assert.fail('never submit'); } };
    const resolver = { for: () => input, requestDraftInitialization(binding, options) {
      assert.equal(binding, bindings[id]);
      assert.equal(options.whenDraftExists, 'keep');
      if (changes.returned !== 'applied') return changes.returned;
      writes.push([id, options.prompt]); draft.draft = options.prompt; draft.draftRev++;
      return 'applied';
    } };
    bindings[id] = { sessionId: id, session: { ...observable(s), prompt() { assert.fail('never prompt'); } },
      ctx: { get: () => ({ input: resolver }) } };
  }
  const ctx = {
    remote: { $host: { isLoopback: true } },
    remoteAccess: { source: (_, id, endpoint) => observable(!blocked.has(id + ':' + endpoint)) },
    workspaces: { list: observable(groups) },
    sessions: { list: observable({ phase: 'ready', ids, byId }), binding: id => bindings[id],
      retain() { assert.fail('never start a session'); } },
    uiSession: { sessionStatus: observable(status) },
    uiWorkspace: { openSession(id) { opened.push(id); } },
  };
  const api = flow(ctx, 'from', async (source, targets) => {
    assert.equal(source, 'from');
    await changes.check?.();
    return targets.map(id => rows.get(id)).filter(Boolean);
  });
  return { ctx, api, states, rows, groups, bindings, blocked, status, writes, opened, changes, byId };
}

test('only ordinary visible text, not a raw slash command, invisible payload or Session reference', () => {
  for (const s of [' ', '/abc', ' /goal', '見出し\n ／goal', '例\u0000', '\u200B/a', 'x\u202E', 'x'.repeat(4001),
    '@[chat](dsh-session:42)', '\uFFFC']) assert.equal(plain(s), false);
  assert.equal(plain('こんにちは\n図表 A/B を比較してください。'), true);
});

test('two same-title sessions: one immutable preview, one draft, no automatic send', async () => {
  const f = fixture();
  const rows = await f.api.list(signal);
  assert.deepEqual(rows.map(r => r.id), ['a', 'b']);
  const ticket = await f.api.review(rows[1], '宛先B\nのみ', signal);
  assert.throws(() => { ticket.text = 'another'; }, TypeError);
  assert.throws(() => { ticket.row.id = 'a'; }, TypeError);
  assert.deepEqual(f.writes, []);
  const first = f.api.place(ticket, signal);
  await assert.rejects(f.api.place(ticket, signal));
  await first;
  assert.deepEqual(f.writes, [['b', '宛先B\nのみ']]);
  assert.deepEqual(f.opened, ['b']);
  await assert.rejects(f.api.review(rows[1], 'retry', signal), /上書き/);
  assert.equal(f.writes.length, 1);
});

test('cancel or replaced confirmation cannot be replayed', async () => {
  for (const invalidate of [
    f => f.api.reset(), f => f.api.list(signal),
    f => f.api.review(f.rows.get('b'), 'different', signal),
  ]) {
    const f = fixture();
    const view = await f.api.review(f.rows.get('a'), 'draft', signal);
    await invalidate(f);
    await assert.rejects(f.api.place(view, signal));
    assert.deepEqual(f.writes, []);
  }
});

test('changes while confirmation is in flight never write or navigate', async () => {
  for (const edit of [
    f => f.blocked.add('a:session/prompt'), f => f.blocked.add('from:session/list'),
    f => f.groups.archivedSessionIds.push('a'), f => { f.states.a.removed = true; },
    f => { f.states.a.busy = true; }, f => { f.byId.a.formatStatus = 'migration-required'; },
    f => { f.states.a.input.draftRev++; }, f => { f.states.a.input.draft = 'existing'; },
    f => f.states.a.input.attachmentIds.push('image'), f => f.states.a.input.queue.push('queued'),
    f => { f.states.a.input.phase = 'claimed'; }, f => { f.status.get('a').pendingInteraction = {}; },
    f => { f.bindings.a = { ...f.bindings.a }; }, f => { f.byId.from.retainedBy = {}; },
    f => f.rows.delete('a'), f => f.rows.set('a', { ...f.rows.get('a'), version: 'two' }),
    f => { f.ctx.remote.$host.isLoopback = false; }, f => { f.changes.returned = 'preserved'; },
    f => { f.changes.returned = 'blocked'; }, f => f.controller.abort(),
  ]) {
    const f = fixture();
    f.controller = new AbortController();
    const view = await f.api.review(f.rows.get('a'), 'draft', signal);
    f.changes.check = () => edit(f);
    await assert.rejects(f.api.place(view, f.controller.signal));
    await assert.rejects(f.api.place(view, signal));
    assert.deepEqual(f.opened, []);
    assert.deepEqual(f.writes, []);
  }
});

test('expired confirmation, including a clock crossing during recheck', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 5 });
  const f = fixture();
  const view = await f.api.review(f.rows.get('a'), 'draft', signal);
  f.changes.check = () => t.mock.timers.tick(60000);
  await assert.rejects(f.api.place(view, signal), /期限/);
  assert.deepEqual(f.writes, []);
});

test('local grants and eligibility are required before offering a candidate', async () => {
  const f = fixture();
  f.blocked.add('a:session/prompt');
  f.states.b.openState = 'cold';
  assert.deepEqual(await f.api.list(signal), []);
  f.blocked.add('from:tobkiri-session-handoff');
  await assert.rejects(f.api.list(signal), /権限/);
});

test('a withdrawn connection retires confirmation before notifying the UI; replacement needs fresh selection', () => {
  let value = { id: 1 };
  const listeners = new Set(), calls = [];
  let pending = true;
  const source = {
    getSnapshot: () => value,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const store = observeGeneration(source, () => { pending = false; calls.push('retired'); });
  const off = store.subscribe(() => calls.push(['notify', pending, store.snapshot()]));
  assert.equal(store.snapshot(), 1);
  assert.equal(store.current(1), true);

  value = undefined;
  assert.equal(store.current(1), false); // Even before the render subscriber runs.
  assert.equal(store.current(undefined), false);
  for (const notify of listeners) notify();
  assert.deepEqual(calls, ['retired', ['notify', false, undefined]]);

  value = { id: 2 };
  for (const notify of listeners) notify();
  assert.equal(pending, false);
  assert.equal(store.current(1), false);
  assert.equal(store.current(2), true);
  assert.deepEqual(calls.at(-1), ['notify', false, 2]);
  off();
  assert.equal(listeners.size, 0);
});
