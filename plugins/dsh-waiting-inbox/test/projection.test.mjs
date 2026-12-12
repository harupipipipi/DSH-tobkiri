import assert from 'node:assert/strict';
import test from 'node:test';

// Drive the shipped loader entry with the DSH Gateway's baseline/delta callbacks.
let api;
class RemoteSnapshotStream {
  constructor(stream, sink) { stream.sink = sink; }
  start() {}
  dispose() {}
}
globalThis.window = { __ModuleLoader__: { load(row) {
  assert.equal(row.id, 'dsh-tobkiri-waiting-inbox');
  api = row.factory(name => name === 'react' ? {} : { RemoteSnapshotStream }).inbox;
} } };
await import('../lib/client.js');
delete globalThis.window;

function source(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; for (const fn of [...listeners]) fn(); },
    size: () => listeners.size,
  };
}
const state = (overrides = {}) => ({ running: false, completionUnread: true, completionFailed: false, ...overrides });
const pending = (id, kind = 'question') => state({ completionUnread: false,
  pendingInteraction: { kind, sessionId: id, get key() { assert.fail('individual request'); },
    get reason() { assert.fail('request content'); }, answer() { assert.fail('decision'); } } });
const read = (sessionId, overrides = {}) => ({ sessionId, completedTurn: 3, readTurn: 1,
  failed: false, manualUnread: false, ...overrides });

function fixture(entries) {
  const ids = Object.keys(entries);
  const byId = Object.fromEntries(ids.map((id, i) => [id, {
    id, title: 'Same title', blank: false, running: false, updatedAt: i,
    get body() { assert.fail('history'); },
  }]));
  const list = source({ phase: 'ready', ids, byId, projectionsBySession: {} });
  const workspace = source({ phase: 'ready', state: 'idle', archivedSessionIds: [] });
  const table = Object.assign(source(new Map(Object.entries(entries))), { readingReady: source(true) });
  const permissions = new Map();
  const permission = (id, action) => {
    const key = id + ':' + action;
    if (!permissions.has(key)) permissions.set(key, source(true));
    return permissions.get(key);
  };
  const opened = [], marks = [], result = { ok: true };
  let stream, view;
  const controller = api.watch({
    sessions: { list }, workspaces: { list: workspace }, uiSession: { sessionStatus: table },
    uiWorkspace: { openSession(id) { opened.push(id); } },
    remoteAccess: { source: (_kind, id, action) => permission(id, action) },
    remote: {
      $stream(options) { stream = options; return options; },
      sessionStatus: { async mark(id, mark) { marks.push([id, mark]); return result; } },
    },
  }, next => { view = next; });
  return {
    opened, marks, result, controller, stream, list, byId, table, workspace, permission,
    baseline: (...items) => stream.sink.replace({ type: 'baseline', items }),
    change: item => stream.sink.update({ type: 'changed', state: item }),
    view: () => view, ids: (kind = 'all') => view.rows.filter(row => api.matches(row, kind)).map(r => r.id),
    row: id => view.rows.find(r => r.id === id),
  };
}

test('filter pending, error, ended (including cancelled), and manual-only without duplicates', () => {
  const f = fixture({ a: pending('a', 'approval'), b: pending('b', 'plan-review'), c: pending('c'),
    d: state({ completionFailed: true }), e: state(), f: state(), g: state() });
  f.baseline(read('d', { failed: true, manualUnread: true }), read('e'), read('f'),
    read('g', { manualUnread: true, completedTurn: 0, readTurn: 0 }));
  assert.deepEqual(f.ids('wait'), ['c', 'b', 'a']);
  assert.deepEqual(f.ids('failed'), ['d']);
  assert.deepEqual(f.ids('ended'), ['f', 'e']);
  assert.deepEqual(f.ids('later'), ['d', 'g']);
  assert.equal(f.ids().length, 7);
  assert.doesNotMatch(JSON.stringify(f.view()), /成功|request|reason|payload|body/i);
  f.change(read('d', { failed: true, manualUnread: true }));
  assert.equal(f.ids().length, 7);
});

test('unknown, stale, child activity, mismatched evidence, archives and off-list fallbacks are not outcomes', () => {
  const f = fixture({ a: pending('a', 'unknown'), b: pending('other'), c: state({ running: true }),
    d: state(), e: state(), f: state(), g: state(), h: state(), i: state(), j: state(), k: state() });
  const list = f.list.getSnapshot();
  list.ids = list.ids.filter(id => id !== 'f');
  list.projectionsBySession.d = { values: { subagentCatalog: [{ id: 'c' }] } };
  f.byId.c.running = true;
  f.byId.g.blank = true;
  f.byId.h.origin = 'subagent';
  f.byId.i.formatStatus = 'migration-required';
  f.workspace.set({ ...f.workspace.getSnapshot(), archivedSessionIds: ['e'] });
  f.baseline(...'cdefghi'.split('').map(id => read(id)), read('k', { failed: true }));
  assert.deepEqual(f.ids(), []);
});

test('exact session selection despite identical titles; mark is bounded to displayed turn, never optimistic', async () => {
  const f = fixture({ left: state(), right: state() });
  f.baseline(read('left'), read('right'));
  const selected = f.row('left');
  assert.equal(await f.controller.act(selected, 'open'), true);
  assert.deepEqual(f.opened, ['left']);
  assert.equal(await f.controller.act(selected, 'read'), true);
  assert.deepEqual(f.marks, [['left', { type: 'read', throughTurn: 3 }]]);
  assert.deepEqual(f.ids(), ['right', 'left']);
  f.change(read('left', { completedTurn: 4, readTurn: 3 }));
  assert.equal(await f.controller.act(selected, 'read'), false);
  assert.equal(f.marks.length, 1);
  f.result.ok = false;
  assert.equal(await f.controller.act(f.row('left'), 'later'), false);
  assert.deepEqual(f.ids('later'), []);
});

test('marking read clears only the reminder, not a pending question', async () => {
  const f = fixture({ a: pending('a') });
  f.baseline();
  assert.equal(await f.controller.act(f.row('a'), 'later'), true);
  assert.deepEqual(f.marks, [['a', { type: 'unread' }]]);
  f.change(read('a', { manualUnread: true, readTurn: 3 }));
  f.table.set(new Map([['a', { ...pending('a'), completionUnread: true }]]));
  assert.deepEqual(f.ids('later'), ['a']);
  await f.controller.act(f.row('a'), 'read');
  f.table.set(new Map([['a', pending('a')]]));
  f.change(read('a', { readTurn: 3 }));
  assert.deepEqual(f.ids('wait'), ['a']);
  assert.deepEqual(f.ids('later'), []);
  assert.deepEqual(f.opened, []);
});

test('permission revocation and disappearing session disable actions on an old rendered row', async () => {
  const f = fixture({ a: state(), b: pending('b') });
  f.baseline(read('a'));
  const row = f.row('a'), pendingRow = f.row('b');
  f.permission('a', 'sessionStatus/mark').set(false);
  assert.equal(f.row('a').writable, false);
  assert.equal(await f.controller.act(row, 'read'), false);
  f.permission('a', 'session/follow').set(false);
  f.permission('b', 'session/events').set(false);
  assert.deepEqual(f.ids(), []);
  assert.equal(await f.controller.act(row, 'open'), false);
  assert.equal(await f.controller.act(pendingRow, 'later'), false);
  f.permission('b', 'session/events').set(true);
  assert.deepEqual(f.ids(), ['b']);
  f.list.set({ ...f.list.getSnapshot(), ids: [] });
  assert.equal(await f.controller.act(pendingRow, 'open'), false);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.marks, []);
});

test('unready sources hide rows, replacement baseline discards previous results, late frames stay inert', async () => {
  const f = fixture({ a: state() });
  assert.equal(f.view().phase, 'sync');
  f.baseline(read('a'));
  const row = f.row('a');
  f.table.readingReady.set(false);
  assert.equal(f.view().phase, 'sync');
  assert.deepEqual(f.ids(), []);
  f.table.readingReady.set(true);
  f.workspace.set({ ...f.workspace.getSnapshot(), state: 'error' });
  assert.equal(f.view().phase, 'error');
  f.workspace.set({ ...f.workspace.getSnapshot(), state: 'idle' });
  f.stream.carrierFailed();
  assert.equal(f.view().phase, 'sync');
  assert.equal(await f.controller.act(row, 'open'), false);
  f.baseline();
  assert.deepEqual(f.ids(), []);
  f.stream.sink.failed(new Error('unavailable'));
  assert.equal(f.view().phase, 'error');
  f.controller.dispose();
  assert.equal(f.table.size(), 0);
  assert.equal(f.list.size(), 0);
  f.baseline(read('a'));
  assert.deepEqual(f.ids(), []);
  assert.equal(await f.controller.act(row, 'open'), false);
});

test('reject malformed reading facts rather than interpreting them as success', () => {
  for (const invalid of [{ completedTurn: null }, { failed: 'no' }, { manualUnread: 1 },
    { completedTurn: 0, readTurn: 0, failed: true }, { readTurn: 5 }, { readTurn: -1 }]) {
    assert.throws(() => api.evidence(read('x', invalid)));
  }
});
