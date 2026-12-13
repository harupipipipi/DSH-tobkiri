import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const open = { sessionId: 'active', openState: 'open', running: false,
  removed: false, awaitingFirstTurn: false, promptError: null };
const ready = { status: 'ready', current: {}, routable: true, groups: [{}], failures: [], pending: null };

function store(value) {
  const observers = new Set();
  return {
    observers,
    getSnapshot: () => value,
    subscribe(fn) { observers.add(fn); return () => observers.delete(fn); },
    set(next) { value = next; for (const fn of [...observers]) fn(); },
  };
}

function grant() {
  const allowed = store(true);
  return {
    revoke: () => allowed.set(false),
    watch(start) {
      let stop;
      function sync() { stop?.(); stop = allowed.getSnapshot() ? start() : undefined; }
      sync();
      const off = allowed.subscribe(sync);
      return () => { off(); stop?.(); };
    },
  };
}

function fixture() {
  let module, evidence, Status, now = 1000, elapsed = 0;
  // Render the actual summary and details with a synchronous hooks fixture.
  // No effects, timers, DOM or transport are started.
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useLayoutEffect() {}, useState: () => [true], useRef: () => ({}),
    useSyncExternalStore: (_, read) => read(), useReducer: () => [0], useEffect() {},
  };
  runInNewContext(source, {
    window: { __ModuleLoader__: { load(entry) { module = entry.factory(name => {
      assert.equal(name, 'react');
      return react;
    }); } } },
    Date: class extends Date { static now() { return now; } },
    performance: { now: () => elapsed },
  });
  const session = store(open);
  const catalog = store(ready);
  const state = store('connected'), generation = store({ id: 1 });
  const view = { key: 'active', ctx: {} };
  const current = store(view);
  const sessionGrant = grant(), catalogGrant = grant();
  const cleanups = [];
  const never = () => { throw Error('unexpected read or call'); };
  const ctx = {
    inject: (_, fn) => fn(ctx),
    effect: fn => cleanups.push(fn()),
    get remote() { return never(); },
    connection: { state, generation, reconnect: never },
    slots: {
      inject: (slot, fn) => fn(),
      register(entry, component) {
        assert.equal(entry.name, 'sidebar.footer.action');
        evidence = entry.inject().evidence;
        Status = component;
      },
    },
    uiSession: { adapter: { current }, whenAccess(id, action, fn) {
      assert.equal(id, view.key);
      assert.equal(action, 'session/state');
      return sessionGrant.watch(fn);
    } },
    sessions: { binding: () => ({ ctx: view.ctx, session }), retain: never, refresh: never },
    remoteAccess: { whenAccess(action, fn) {
      assert.equal(action, 'models/catalog');
      return catalogGrant.watch(fn);
    } },
    modelDirectories: { directoryFor: () => ({ store: catalog, load: never, select: never }) },
  };
  module.apply(ctx);
  evidence.mounted();
  const text = el => typeof el === 'string' ? el : el?.children?.map(text).join(' ') ?? '';
  function screen() {
    const dialog = Status({ evidence }).children.find(el => el.type === 'dialog');
    const list = dialog.children.find(el => typeof el.type === 'function');
    return Object.fromEntries(list.type(list.props).map(row => {
      const summary = row.children[0].children[0];
      return [row.props.key, { label: text(summary.children[1]), detail: text(row), tone: row.props['data-tone'] }];
    }));
  }
  return { session, catalog, generation, state, current, sessionGrant, catalogGrant,
    snapshot: evidence.getSnapshot, screen, subscribe: evidence.subscribe,
    advance: (wall = 301000, ticks = wall) => { now += wall; elapsed += ticks; },
    dispose: () => cleanups.reverse().forEach(fn => fn()), never };
}

test('catalog setup never proves connectivity, failed groups and missing values stay distinct', () => {
  const { catalog, snapshot, never } = fixture();
  const valid = { status: 'ready', pending: null, current: { get provider() { return never(); } },
    groups: [{ get name() { return never(); } }], failures: [], routable: true };
  catalog.set(valid);
  assert.equal(snapshot().models.code, 'configured');
  catalog.set({ ...valid, failures: [{ get message() { return never(); } }] });
  assert.equal(snapshot().models.code, 'provider_failed');
  assert.match(snapshot().models.note, /取得失敗 1/);
  catalog.set({ ...valid, status: 'error', get error() { return never(); } });
  assert.equal(snapshot().models.code, 'catalog_failed');
  assert.equal(snapshot().models.note, undefined);
  catalog.set({ ...valid, failures: undefined });
  assert.equal(snapshot().models.code, 'missing');
  catalog.set({ ...valid, routable: false });
  assert.equal(snapshot().models.code, 'unroutable');
  catalog.set({ get status() { return never(); } });
  assert.equal(snapshot().models.code, 'read_failed');
});

test('acceptance, running, recoverable refusal and stop failure are different typed signals', () => {
  const { session, snapshot, never } = fixture();
  const state = { ...open, get pendingSubmissions() { return never(); } };
  for (const [patch, expected] of [
    [{}, 'idle'], [{ awaitingFirstTurn: true }, 'accepted'], [{ running: true }, 'running'],
    [{ openState: 'error' }, 'open_failed'], [{ removed: true }, 'removed'],
    [{ promptError: { op: 'send', error: { code: 'session/writer-held' } } }, 'session_busy'],
    [{ promptError: { op: 'stop', error: { message: '成功 success' } } }, 'stop_failed'],
    [{ promptError: { op: 'send', error: { message: 'session/writer-held' } } }, 'send_failed'],
  ]) {
    session.set(Object.assign(Object.create(state), patch));
    assert.equal(snapshot().session.code, expected);
    assert.doesNotMatch(JSON.stringify(snapshot()), /成功|writer-held/);
  }
});

test('no-op or delayed callbacks cannot freshen data or overwrite a later state', () => {
  const { session, catalog, snapshot, advance } = fixture();
  const old = snapshot();
  const [late] = session.observers;
  advance();
  catalog.set(catalog.getSnapshot());
  assert.equal(old.models.at, snapshot().models.at);
  session.set({ ...open, running: true });
  late({ openState: 'open', running: false });
  assert.equal(snapshot().session.code, 'running');
  assert.equal(snapshot().session.at, 302000);
  session.set(open);
  late({ openState: 'open', running: true });
  assert.equal(snapshot().session.code, 'idle');
  assert.equal(old.gateway.at, snapshot().gateway.at);
});

test('no generation, changed generation and retired binding do not resurrect a prior success', () => {
  const { session, catalog, current, snapshot, generation, state, dispose } = fixture();
  const [late] = session.observers;
  generation.set(undefined);
  assert.notEqual(snapshot().gateway.code, 'connected');
  assert.equal(snapshot().session.code, 'previous');
  state.set('disconnected');
  assert.equal(snapshot().gateway.code, 'disconnected');
  state.set('connecting');
  assert.equal(snapshot().gateway.code, 'reconnecting');
  state.set('connected');
  generation.set({ id: 2 });
  late();
  assert.equal(snapshot().session.code, 'previous');
  assert.equal(snapshot().models.code, 'previous');
  session.set({ ...open, running: true });
  assert.equal(snapshot().session.code, 'running');
  current.set({});
  late();
  assert.equal(snapshot().session.code, 'missing');
  assert.equal(snapshot().models.code, 'missing');
  dispose();
  for (const item of [current, generation, state, session, catalog]) assert.equal(item.observers.size, 0);
});

test('access withdrawal erases protected numbers, even with queued change notifications', () => {
  const { session, catalog, snapshot, sessionGrant, catalogGrant } = fixture();
  const [late] = catalog.observers;
  catalogGrant.revoke();
  late();
  assert.equal(snapshot().models.code, 'unavailable');
  assert.equal(snapshot().models.note, undefined);
  assert.equal(snapshot().session.code, 'idle');
  sessionGrant.revoke();
  assert.equal(snapshot().session.code, 'unavailable');
  assert.equal(session.observers.size, 0);
  assert.equal(catalog.observers.size, 0);
});

test('the 5-minute boundary survives clock corrections, time going backwards and reopening', () => {
  const { screen, advance, session } = fixture();
  session.set({ ...open, running: true });
  advance(299999);
  assert.equal(screen().session.label, '実測で確認');
  assert.equal(screen().models.label, '設定済み');
  advance(1);
  for (const row of Object.values(screen())) {
    assert.equal(row.label, '古い');
    assert.match(row.detail, /前回の表示/);
  }
  advance(-290000, 50);
  assert.equal(screen().session.label, '古い');
  session.set(open);
  assert.equal(screen().session.label, '待機');
  advance(-1, 1);
  assert.equal(screen().session.label, '古い');
  advance(1, 1);
  assert.equal(screen().session.label, '古い');
});

test('a halted or invalid wall clock does not prove freshness', () => {
  const { session, advance, screen } = fixture();
  advance(0, 300000);
  assert.equal(screen().gateway.label, '古い');
  advance(NaN, 1);
  session.set({ ...open, running: true });
  assert.equal(screen().session.label, '時刻不明');
  assert.notEqual(screen().session.tone, 'observed');
  assert.match(screen().session.detail, /観測時刻なし/);
});

test('read failures do not manufacture a fresh observation of unchanged data', () => {
  const { catalog, never, advance, generation, screen, snapshot } = fixture();
  const failed = { get status() { return never(); } };
  advance();
  catalog.set(failed);
  assert.equal(screen().models.label, '失敗');
  const at = snapshot().models.at;
  advance(10);
  catalog.set(failed);
  assert.equal(snapshot().models.at, at);
  catalog.set(ready);
  assert.equal(screen().models.label, '古い');
  generation.set({ id: 2 });
  catalog.set(failed);
  assert.equal(screen().models.label, '失敗');
  catalog.set(ready);
  assert.equal(screen().models.label, '古い');
  assert.doesNotMatch(screen().models.detail, /一覧 1 組/);
});

test('disconnect hides both dependent rows in the first frame, and identical values stay withdrawn', () => {
  const { screen, session, catalog, subscribe, generation, state } = fixture();
  session.set({ ...open, running: true });
  const frames = [];
  const off = subscribe(() => frames.push(screen()));
  generation.set(undefined);
  state.set('connecting');
  generation.set({ id: 2 });
  state.set('connected');
  session.set({ ...open, running: true });
  catalog.set({ ...ready });
  off();
  assert.ok(frames.length);
  for (const { session, models } of frames) {
    assert.notEqual(session.label, '実測で確認');
    assert.doesNotMatch(models.detail, /設定済み|一覧 1 組/);
  }
  assert.match(screen().models.detail, /出所：Connection\.state/);
  session.set({ ...open, openState: 'loading' });
  catalog.set({ ...ready, status: 'loading' });
  session.set({ ...open, running: true });
  catalog.set(ready);
  assert.equal(screen().session.label, '実測で確認');
  assert.equal(screen().models.label, '設定済み');
  assert.match(screen().models.detail, /出所：ModelDirectory\.store/);
});

test('an old or retired generation id is not a successful reconnect', () => {
  const { screen, state, generation } = fixture();
  state.set('disconnected');
  state.set('connected');
  assert.notEqual(screen().gateway.label, '実測で確認');
  generation.set({ id: 2 });
  assert.equal(screen().gateway.label, '実測で確認');
  generation.set({ id: 1 });
  assert.equal(screen().gateway.label, '古い');
  assert.doesNotMatch(screen().models.detail, /一覧 1 組/);
});

test('the current-view source can fail without dating or blaming the gateway', () => {
  const { current, snapshot, advance, screen, never } = fixture();
  const gateway = snapshot().gateway;
  advance(1000);
  current.getSnapshot = never;
  current.set(undefined);
  assert.equal(snapshot().gateway, gateway);
  assert.equal(screen().session.label, '失敗');
  assert.match(screen().models.detail, /出所：uiSession\.adapter\.current/);
  assert.doesNotMatch(screen().models.detail, /unexpected|一覧 1 組/);
});

test('only complete, consistent local facts can show a running session or configured model', () => {
  const { screen, session, catalog } = fixture();
  for (const change of [
    { sessionId: 'other' }, { sessionId: undefined }, { removed: undefined }, { running: undefined },
    { awaitingFirstTurn: undefined }, { awaitingFirstTurn: true }, { promptError: { op: 'unknown' } },
  ]) {
    session.set({ ...open, running: true, ...change });
    assert.equal(screen().session.label, '未確認');
  }
  for (const change of [{ current: [] }, { current: 'unknown' }, { pending: {} }, { routable: null }]) {
    catalog.set({ ...ready, ...change });
    assert.equal(screen().models.label, '未確認');
  }
});
