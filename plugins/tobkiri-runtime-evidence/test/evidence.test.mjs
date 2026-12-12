import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');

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
  let module, evidence, now = 1000;
  runInNewContext(source, {
    window: { __ModuleLoader__: { load(entry) { module = entry.factory(name => {
      assert.equal(name, 'react');
      return {};
    }); } } },
    Date: { now: () => now },
  });
  const session = store({ openState: 'open', running: false });
  const catalog = store({ status: 'ready', current: {}, routable: true, groups: [{}], failures: [] });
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
      register(entry) {
        assert.equal(entry.name, 'sidebar.footer.action');
        evidence = entry.inject().evidence;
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
  return { session, catalog, generation, state, current, sessionGrant, catalogGrant,
    snapshot: evidence.getSnapshot, advance: () => { now += 301000; },
    dispose: () => cleanups.reverse().forEach(fn => fn()), never };
}

test('catalog setup never proves connectivity, failed groups and missing values stay distinct', () => {
  const { catalog, snapshot, never } = fixture();
  const valid = { status: 'ready', current: { get provider() { return never(); } },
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
  const state = { openState: 'open', running: false, get pendingSubmissions() { return never(); } };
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
  session.set({ openState: 'open', running: true });
  late({ openState: 'open', running: false });
  assert.equal(snapshot().session.code, 'running');
  assert.equal(snapshot().session.at, 302000);
  session.set({ openState: 'open', running: false });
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
  session.set({ openState: 'open', running: true });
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
