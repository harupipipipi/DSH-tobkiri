import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const client = readFileSync(new URL('../lib/client.cjs', import.meta.url), 'utf8');
const model = { kind: 'model', provider: 'offline', id: 'model-a' };
const target = { kind: 'preset', id: 'preset-a' };
const roster = { kind: 'roster', last: 5, model, choices: [target] };
const report = {
  kind: 'comparison', last: 5, model, active: { kind: 'preset', id: 'active-a' }, target,
  from: '0123456789abcdef', to: 'abcdef0123456789', permission: 'mode-a',
  here: null, there: null, added: { count: 0, names: [] }, removed: { count: 0, names: [] },
};

// Run the shipped menu and its actual read callbacks, not a second copy of the guard.
// This is a single-pane hook stub: explicit renders, no React scheduler, DOM or transport.
async function menu() {
  let factory, pane, open, generation, reset, notify, mounted, index, services;
  const requests = [], states = [], listeners = new Set();
  const store = {
    getSnapshot: () => generation,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const binding = {
    session: { getSnapshot: () => ({ openState: 'open' }) },
    eventSource: {
      subscribe: () => () => {},
      getSnapshot: () => ({ entries: [{ type: 'event', event: { seq: 5 } }] }),
    },
  };
  const ctx = {
    remote: {
      $host: { isLoopback: true }, $mount: async () => {},
      tobkiriAgentTargetComparison: {
        read(...args) {
          const pending = Promise.withResolvers();
          requests.push({ ...pending, args });
          return pending.promise;
        },
      },
    },
    connection: { generation: store }, sessions: { binding: () => binding },
    inject(names, install) { services = names; install(ctx); },
    on(name, fn) { if (name === 'connection/reset') reset = fn; },
    remoteAccess: { whenAccess(name, build) { Array.from(build()); } },
    slots: {
      inject(name, register) { register(); },
      register({ name }, component) { if (name.endsWith('.pane')) pane = component; else open = component; },
    },
  };
  const React = {
    createElement(type, config, ...children) {
      const { key, ...props } = config ?? {};
      return { type, key, props, children };
    },
    useSyncExternalStore(subscribe, snapshot) {
      if (!notify) notify = subscribe(() => { api.dirty = true; });
      return snapshot();
    },
    useState(initial) {
      const owner = mounted;
      return [owner.value ?? initial, value => { states.push(value); owner.value = value; }];
    },
    useRef(value) { return mounted.refs[index++] ??= { current: value }; },
    useCallback: fn => fn,
    useEffect(fn) { if (mounted.fresh) mounted.cleanups.push(fn()); },
    useLayoutEffect() {},
  };
  runInNewContext(client, { window: { __ModuleLoader__: { load(spec) { factory = spec.factory; } } } });
  await factory(name => { assert.equal(name, 'react'); return React; }).apply(ctx);
  const props = { sessionId: 'local', useSession: () => false, useSessions: () => false };
  function render() {
    api.dirty = false;
    const element = pane(props);
    if (mounted && mounted.key !== element?.key) {
      for (const cleanup of mounted.cleanups) cleanup?.();
      mounted = null;
    }
    const nodes = [], text = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node === 'string') return text.push(node);
      if (!node?.type) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      visit(node.children);
    }
    if (typeof element?.type === 'function') {
      index = 0;
      mounted ??= { key: element.key, refs: [], cleanups: [], fresh: true };
      visit(element.type(element.props));
      mounted.fresh = false;
    } else visit(element);
    return {
      text: text.join(''),
      read: nodes.findLast(n => n.type === 'button')?.props.onClick,
      select: nodes.find(n => n.type === 'select')?.props.onChange,
    };
  }
  const api = {
    render, states, requests, services, open: () => open(props), reset: () => reset(),
    publish(id) {
      generation = id === undefined ? undefined : { id, get host() { throw Error('not needed'); } };
      for (const fn of [...listeners]) fn();
    },
    async fill() {
      const pending = render().read();
      requests.at(-1).resolve({ ok: true, value: roster });
      await pending;
      return render().select;
    },
  };
  return api;
}

test('a delayed comparison cannot publish a candidate or permission on loss, even before rerender', async () => {
  const m = await menu();
  m.publish(1);
  const select = await m.fill();
  const pending = select({ target: { value: target.id } });
  m.publish(undefined); // No connection/reset until a generation is established.
  m.requests.at(-1).resolve({ ok: true, value: report });
  await pending;
  assert(!m.states.some(s => s.report));
  assert(m.dirty);
  assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
  const stale = select({ target: { value: target.id } });
  assert.equal(m.requests.length, 2);
  await stale;
});

test('loss clears an already visible report; reconnect requires an explicit fresh read', async () => {
  const m = await menu();
  m.publish(1);
  const select = await m.fill();
  const pending = select({ target: { value: target.id } });
  m.requests.at(-1).resolve({ ok: true, value: report });
  await pending;
  assert.match(m.render().text, /mode-a/);
  m.publish(undefined);
  assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
  assert(m.open().props.disabled);
  m.publish(2);
  assert(!m.open().props.disabled);
  assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
  assert.equal(m.requests.length, 2);
  assert.equal(typeof await m.fill(), 'function');
  m.reset();
  assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
});

test('a generation replacement without an offline render discards the loaded page, even at the same cursor', async () => {
  const m = await menu();
  m.publish(1);
  const select = await m.fill();
  const pending = select({ target: { value: target.id } });
  m.requests.at(-1).resolve({ ok: true, value: report });
  await pending;
  assert.match(m.render().text, /mode-a/);
  m.publish(2);
  assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
  assert.equal(m.requests.length, 2);
  assert(m.services.includes('connection'));
});

test('late success or error cannot displace a newer comparison for the same selection', async () => {
  for (const fail of [false, true]) {
    const m = await menu();
    m.publish(1);
    const select = await m.fill();
    const old = m.requests.length;
    const pending = select({ target: { value: target.id } });
    m.publish(undefined);
    m.publish(2);
    const again = await m.fill();
    const fresh = again({ target: { value: target.id } });
    m.requests.at(-1).resolve({ ok: true, value: { ...report, permission: 'mode-b' } });
    await fresh;
    assert.match(m.render().text, /mode-b/);
    const before = m.states.length;
    if (fail) m.requests[old].reject(Error('delayed'));
    else m.requests[old].resolve({ ok: true, value: report });
    await pending;
    assert.equal(m.states.length, before);
    assert.match(m.render().text, /mode-b/);
    assert.equal(m.requests.length, 4);
  }
});

test('initial offline and replacement before a late roster success or failure', async () => {
  for (const fail of [false, true]) {
    const m = await menu();
    assert(m.open().props.disabled);
    assert(!m.render().read);
    m.publish(1);
    const read = m.render().read;
    const pending = read();
    m.publish(2); // An intermediate disconnected render need not have committed.
    const before = m.states.length;
    if (fail) m.requests[0].reject(Error('delayed'));
    else m.requests[0].resolve({ ok: true, value: roster });
    await pending;
    assert.equal(m.states.length, before);
    assert.doesNotMatch(m.render().text, /preset-a|mode-a|model-a/);
    const stale = read();
    assert.equal(m.requests.length, 1);
    await stale;
    assert.equal(typeof await m.fill(), 'function');
  }
});
