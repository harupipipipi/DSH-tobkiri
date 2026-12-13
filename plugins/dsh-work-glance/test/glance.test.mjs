import assert from 'node:assert/strict';
import test from 'node:test';

let api;
globalThis.window = { __ModuleLoader__: { load(row) { api = row.factory(() => ({})).glance; } } };
await import('../lib/client.js');
delete globalThis.window;

const id = 'session-a';
const entry = (type, seq, turn, kind) => ({ type: 'event', event: { type, seq, data: { turn, reason: { kind } } } });
const start = entry('turn/start', 4, 1);
const end = entry('turn/end', 8, 1, 'completed');
const message = { type: 'event', event: { type: 'assistant/message', get data() { assert.fail('body'); } } };
const windowOf = (revision, entries) => ({ revision, entries, change: { kind: 'replace', entries } });

function source(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    update(next) { value = next; for (const fn of listeners) fn(); },
    count: () => listeners.size,
  };
}

function fixture() {
  const row = {
    id, formatStatus: 'current', blank: false, running: true, retainedBy: { mainView: 1 },
    get title() { assert.fail('title'); }, get cwd() { assert.fail('path'); },
  };
  const session = source({
    sessionId: id, running: true, blank: false, pendingSubmissions: [], removed: false, subagent: null, openState: 'open',
  });
  const items = [{ workspaceId: 'ws', sessionIds: [id] }];
  const workspaces = source({ phase: 'ready', state: 'idle', items, archivedSessionIds: [] });
  const list = source({ phase: 'ready', ids: [id], byId: { [id]: row } });
  const status = source(new Map([[id, { running: true }]]));
  const events = source(windowOf(1, [start, message]));
  const live = { sessionId: id, eventSource: events, session };
  const connection = source('connected');
  const generation = source({ id: 1, get host() { assert.fail('host metadata'); } });
  const panel = source({ activePanelId: null });
  const grants = new Map(['session/list', 'session/follow', 'session/events'].map(a => [a, source(true)]));
  const ctx = {
    get(key) { assert.equal(key, 'connection'); return { state: connection, generation }; },
    layout: { panelInfo: panel },
    remote: { $host: { isLoopback: true } },
    remoteAccess: { source(kind, key, name) {
      assert.equal(kind, 'session'); assert.equal(key, id); return grants.get(name);
    } },
    sessions: { list, binding: key => key === id ? live : undefined },
    workspaces: { list: workspaces },
    uiSession: { sessionStatus: status },
  };
  const observers = () => [status, session, events, connection, generation, panel, list, workspaces, ...grants.values()]
    .reduce((n, item) => n + item.count(), 0);
  return { ctx, status, session, row, workspaces, list, events, connection, generation, panel, grants, observers };
}

test('current session only; pending labels never access request details', () => {
  const f = fixture(), target = api.bind(f.ctx, id);
  assert.equal(f.observers(), 0);
  const set = pendingInteraction => f.status.update(new Map([[id, { running: true, pendingInteraction }]]));
  assert.equal(target.read(), '進行中');
  for (const [kind, label] of [['question', '回答待ち'], ['approval', '承認待ち'], ['plan-review', '計画の確認待ち']]) {
    set({ kind, key: 'k', sessionId: id, get reason() { assert.fail('reason'); }, get questions() { assert.fail('questions'); } });
    assert.equal(target.read(), label);
  }
  for (const patch of [{ key: '' }, { sessionId: 'other' }, { turn: 2 }, { kind: 'unknown' }]) {
    set({ kind: 'question', key: 'k', sessionId: id, ...patch });
    assert.equal(target.read(), undefined);
  }
});

test('idle, unread or split observations alone never mean complete', () => {
  const f = fixture(), target = api.bind(f.ctx, id);
  f.status.update(new Map([[id, { running: false, completionUnread: true }]]));
  assert.equal(target.read(), '同期中');
  f.row.running = false;
  f.session.update({ ...f.session.getSnapshot(), running: false });
  assert.equal(target.read(), '同期中');
  f.events.update(windowOf(2, [start, message, end]));
  assert.equal(target.read(), 'ターン終了');
  f.events.update(windowOf(3, [start, { ...entry('turn/end', 8, 1, 'error') }]));
  assert.equal(target.read(), undefined, 'cannot rewrite a pinned end reason');
});

test('explicit end reasons, never a generated success message or raw error', () => {
  for (const [kind, text] of [['aborted', '中止'], ['blocked', 'ブロック'], ['error', 'エラー終了'],
    ['interrupted', '中断'], ['max-tokens', '上限で終了'], ['forked', '分岐で終了'], ['other', undefined]]) {
    assert.equal(api.phase({ end: 5, reason: kind }, false, undefined, id), text);
  }
  assert.equal(api.phase({ end: 5, reason: 'completed' }, true, undefined, id), '同期中');
});

test('consume appended turn metadata without reading the transcript again', () => {
  const events = source(windowOf(1, [start, { type: 'transient', get event() { assert.fail('chunk'); } }]));
  const read = api.timeline(events);
  assert.deepEqual(read(), { turn: 1, seq: 4 });
  events.update({ revision: 2, change: { kind: 'append', entries: [message, end] },
    get entries() { assert.fail('materialized full window'); } });
  assert.deepEqual(read(), { turn: 1, seq: 4, end: 8, reason: 'completed' });
  events.update(windowOf(4, [entry('turn/start', 12, 2)]));
  assert.deepEqual(read(), { turn: 2, seq: 12 });
});

test('sequence zero may start a turn, but repeated, overlapping or backwards markers cannot select one', () => {
  const first = entry('turn/start', 0, 1), second = entry('turn/start', 11, 2);
  assert.deepEqual(api.timeline(source(windowOf(1, [first])))(), { turn: 1, seq: 0 });
  assert.deepEqual(api.timeline(source(windowOf(1, [end, second])))(), { turn: 2, seq: 11 });
  for (const markers of [
    [start, second], [start, start], [start, end, start], [end, entry('turn/start', 9, 1)],
    [start, end, entry('turn/start', 8, 2)], [end, entry('turn/start', 7, 2)],
    [start, end, entry('turn/start', 12, 3)], [start, end, end, second],
  ]) assert.equal(api.timeline(source(windowOf(1, markers)))(), undefined);
  const events = source(windowOf(5, [start, end, second]));
  const read = api.timeline(events);
  assert.deepEqual(read(), { turn: 2, seq: 11 });
  events.update(windowOf(4, [start, end]));
  assert.equal(read(), undefined);
  assert.equal(read(), undefined);
});

test('a Session-only pending label cannot be carried over to a later turn', () => {
  const f = fixture();
  f.events.update(windowOf(2, [start, end, entry('turn/start', 11, 2)]));
  const set = fields => f.status.update(new Map([[id, { running: true, pendingInteraction: {
    key: 'k', kind: 'question', sessionId: id, ...fields,
  } }]]));
  set({});
  const current = api.bind(f.ctx, id);
  assert.equal(current.read(), '同期中');
  set({ turn: 2 });
  assert.equal(current.read(), '回答待ち');
  set({ turn: 1 });
  assert.equal(current.read(), undefined);
  set({ turn: 2, key: '  ' });
  assert.equal(api.bind(f.ctx, id), undefined);
});

test('do not bind on another panel, an empty selection, or an unknown connection generation', () => {
  for (const change of [
    f => f.panel.update({ activePanelId: 'other' }),
    f => f.panel.update({}),
    f => f.generation.update(undefined),
    f => f.generation.update({ id: 0 }),
    f => f.generation.update({ id: 1.5 }),
    f => { f.session.getSnapshot().blank = true; },
    f => { delete f.session.getSnapshot().blank; },
    f => { f.row.retainedBy.mainView = 2; },
    f => { f.workspaces.getSnapshot().items[0].workspaceId = '  '; },
  ]) {
    const f = fixture();
    change(f);
    assert.equal(api.bind(f.ctx, id), undefined);
    assert.equal(f.observers(), 0);
  }
});

test('partial, malformed or mismatched turn markers never reuse stale state', () => {
  for (const entries of [[end], [start, entry('turn/end', 3, 1)], [start, entry('turn/end', 8, 2)],
    [start, entry('turn/end', NaN, 1)], [start, entry('turn/start', 9, -1)]]) {
    const read = api.timeline(source(windowOf(1, entries)));
    assert.equal(read(), undefined);
    assert.equal(read(), undefined);
  }
});

test('changed owner, retained view, session binding or turn invalidates the target', () => {
  for (const mutate of [
    f => { f.ctx.sessions.binding = () => undefined; },
    f => { f.row.retainedBy.mainView = 0; },
    f => { f.row.parentId = 'other'; },
    f => { f.workspaces.getSnapshot().items[0].workspaceId = 'other'; },
    f => { f.workspaces.getSnapshot().items.push({ workspaceId: 'b', sessionIds: [id] }); },
    f => { f.workspaces.getSnapshot().archivedSessionIds.push(id); },
    f => { f.session.getSnapshot().removed = true; },
    f => f.connection.update('disconnected'),
    f => f.events.update(windowOf(2, [end, entry('turn/start', 10, 2)])),
    f => f.events.update(windowOf(2, [entry('turn/start', 5, 1)])),
    ...['session/list', 'session/follow', 'session/events'].map(k => f => f.grants.get(k).update(false)),
  ]) {
    const f = fixture(), target = api.bind(f.ctx, id);
    mutate(f);
    assert.equal(target.read(), undefined);
  }
});

test('release is complete and idempotent, including a partially failed subscription', () => {
  const f = fixture(), target = api.bind(f.ctx, id);
  let calls = 0;
  const stop = target.watch(() => calls++);
  assert.equal(f.observers(), 11);
  f.connection.update('disconnected');
  stop(); stop();
  f.connection.update('connected');
  assert.equal(calls, 1);
  assert.equal(f.observers(), 0);
  f.grants.get('session/events').subscribe = () => { throw new Error('unavailable'); };
  assert.throws(() => target.watch(() => {}), /unavailable/);
  assert.equal(f.observers(), 0);
});

test('never attempt a popup on a desktop shell, remote host, or missing target; denial stays off', () => {
  const f = fixture();
  let attempts = 0;
  for (const patch of [{ dshDesktop: {} }, { __TAURI_INTERNALS__: {} }, { __DSH_NATIVE_PICKER__: {} },
    { location: { hostname: 'not-local' } }, { top: {} }, {}]) {
    const state = [];
    globalThis.window = { location: { hostname: 'localhost' }, open() { attempts++; return null; },
      removeEventListener() {}, ...patch };
    window.top ??= window;
    try {
      api.show(f.ctx, id, (...args) => state.push(args));
      assert.equal(state.length, 1);
      assert.equal(state[0][0], 'off');
      assert.ok(state[0][1]);
      assert.equal(f.observers(), 0);
    } finally { delete globalThis.window; }
  }
  assert.equal(attempts, 1);
  f.ctx.remote.$host.isLoopback = false;
  assert.equal(api.bind(f.ctx, id), undefined);
  assert.equal(api.bind(f.ctx, 'other'), undefined);
});

function withWindow(run) {
  const frames = [];
  function element() {
    return {
      appendChild() {}, replaceChildren() {}, setAttribute() {}, classList: { add() {}, remove() {} },
      isConnected: true, textContent: '', dataset: {},
      getBoundingClientRect: () => ({ width: 308, height: 158 }),
    };
  }
  const doc = Object.assign(new EventTarget(), {
    createElement: element, documentElement: { scrollWidth: 308, scrollHeight: 158 },
    visibilityState: 'visible', head: element(), body: element(),
  });
  const popup = Object.assign(new EventTarget(), {
    location: { href: 'about:blank' }, innerWidth: 308, innerHeight: 158, document: doc,
    close() { this.closed = true; },
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    cancelAnimationFrame() { frames.length = 0; },
  });
  globalThis.window = Object.assign(new EventTarget(), {
    location: { hostname: '127.0.0.1' }, open: () => popup,
  });
  window.top = window;
  const f = fixture(), states = [];
  const close = api.show(f.ctx, id, (phase, error) => states.push({ phase, error }));
  try { run({ f, popup, close, states, tick: () => frames.shift()?.() }); }
  finally { close?.(); delete globalThis.window; }
}

test('an invisible, clipped, or detached child never becomes active', () => {
  for (const hide of [p => { p.document.visibilityState = 'hidden'; }, p => { p.innerHeight = 55; },
    p => { p.closed = true; }, p => { p.innerWidth = 900; }]) {
    withWindow(({ f, popup, states, tick }) => {
      tick();
      assert.deepEqual(states.map(s => s.phase), ['opening']);
      hide(popup);
      tick();
      assert.deepEqual(states.map(s => s.phase), ['opening', 'off']);
      assert.ok(states.at(-1).error);
      assert.equal(f.observers(), 0);
    });
  }
});

test('the selected screen and generation stay pinned before first paint and until dismissal', () => {
  for (const change of [
    f => f.panel.update({ activePanelId: 'other' }),
    f => f.generation.update({ id: 2 }),
    f => f.generation.update(undefined),
    f => f.session.update({ ...f.session.getSnapshot(), blank: true }),
    f => f.list.update({ ...f.list.getSnapshot(), ids: [id, 'b'], byId: {
      [id]: f.row, b: { retainedBy: { mainView: 1 }, get title() { assert.fail('other title'); } },
    } }),
  ]) for (const active of [false, true]) {
    withWindow(({ f, popup, tick, states }) => {
      tick();
      if (active) tick();
      change(f);
      assert.equal(popup.closed, true);
      assert.equal(f.observers(), 0);
      f.panel.update({ activePanelId: null });
      f.generation.update({ id: 3 });
      tick();
      assert.deepEqual(states.map(s => s.phase), active ? ['opening', 'on', 'off'] : ['opening', 'off']);
    });
  }
});

test('hide, browser close, disconnection and the next turn release all observers and never cancel work', () => {
  for (const exit of [
    ({ close }) => close(),
    ({ popup }) => popup.dispatchEvent(new Event('pagehide')),
    ({ f }) => f.connection.update('disconnected'),
    ({ f }) => f.events.update(windowOf(2, [start, end, entry('turn/start', 12, 2)])),
  ]) {
    withWindow(view => {
      view.tick(); view.tick();
      assert.equal(view.f.observers(), 11);
      exit(view);
      assert.deepEqual(view.states.map(s => s.phase), ['opening', 'on', 'off']);
      assert.equal(view.popup.closed, true);
      assert.equal(view.f.observers(), 0);
      assert.equal(view.f.session.getSnapshot().running, true);
    });
  }
});
