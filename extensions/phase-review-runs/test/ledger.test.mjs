import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import contract from '../lib/client.cjs';
import { ledger, valid } from '../lib/store.js';

const { project } = contract;
const session = 'synthetic';
const goal = '合成の市場案';
const deadline = 1200;
const example = (phase = 'objective', fields = {}) => ({
  id: randomUUID(), phase, kind: 'manual', input: '確認対象', output: '明示した回答',
  tokens: null, microUsd: null, ...fields,
});

function fixture() {
  const runs = new Map();
  const f = { runs, writes: 0, time: 1000, allowed: true };
  const table = {
    get: id => structuredClone(runs.get(id)), entries: () => runs.entries(),
    async put(id, row) {
      assert.equal(valid(row), true);
      if (f.before) await f.before();
      runs.set(id, structuredClone(row));
      f.writes++;
      if (f.after) await f.after();
    },
  };
  const controller = new AbortController();
  const workspace = { id: 'market', sessionIds: [session, 'other'],
    getSessionHeaders: () => workspace.sessionIds.map(id => ({ id })) };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } }, signal: controller.signal },
    remoteAccess: { allows: () => f.allowed },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    get agents() { assert.fail('must not activate agents'); },
    get goals() { assert.fail('must not change Goal'); },
    get workflowEngine() { assert.fail('must not start Workflow'); },
    get sessionData() { assert.fail('no access to conversations'); },
  };
  const id = randomUUID();
  const start = () => ledger(table, () => f.time);
  let store = start();
  return Object.assign(f, {
    controller, workspace, ctx, id, restart() { store = start(); },
    list: (sid = session) => store.list(ctx, sid),
    begin: (text = goal) => store.begin(ctx, session, id, text, deadline),
    restore: (sid = session) => store.restore(ctx, sid, id),
    append: (revision, event, expires = deadline) => store.append(ctx, session, id, revision, event, expires),
  });
}

test('empty read, missing ID and repeated restoration never write or start work', async () => {
  const f = fixture();
  assert.deepEqual(await f.list(), []);
  await assert.rejects(f.restore());
  assert.equal(f.writes, 0);
  const initial = await f.begin();
  assert.deepEqual(await f.begin(), initial);
  await assert.rejects(f.begin('違う目標'));
  assert.deepEqual(await f.list(), [{ id: f.id, goal }]);
  f.restart();
  assert.deepEqual(await f.restore(), initial);
  assert.deepEqual(await f.restore(), initial);
  assert.equal(f.writes, 1);
});

test('restart after two phases: stable inputs, zero vs unknown, only the next phase enabled', async () => {
  const f = fixture();
  await f.begin();
  const first = example('objective', { tokens: 0, microUsd: 40 });
  const second = example('means', { kind: 'returned', output: '{"summary":"ローカル"}', tokens: 8 });
  await f.append(0, first);
  await f.append(1, second);
  f.restart();
  const run = await f.restore();
  assert.equal(run.id, f.id);
  assert.deepEqual(run.events, [first, second]);
  assert.deepEqual(project(run), { index: 2, revision: 2, state: 'ready', blocked: false,
    usage: { attempts: 2, tokens: 8, microUsd: 40, unknownTokens: 0, unknownCosts: 1 } });
  await assert.rejects(f.append(2, example()));
  await assert.rejects(f.append(2, example('review')));
  await f.append(2, example('plan'));
  await f.append(3, example('creation'));
  assert.equal(project(await f.append(4, example('review'))).state, 'complete');
  await assert.rejects(f.append(5, example()));
  assert.equal(f.writes, 6);
});

test('malformed returned text and its usage survive correction, no automatic regeneration', async () => {
  for (const payload of ['', ' \n', '{"summary":', 'null', '{}', '{"summary":20}', '{"summary":"ok","extra":true}']) {
    const f = fixture();
    await f.begin();
    const bad = example('objective', { kind: 'returned', output: payload, tokens: 17, microUsd: 0 });
    const run = await f.append(0, bad);
    assert.equal(project(run).state, 'repair');
    f.restart();
    assert.equal((await f.restore()).events[0].output, payload);
    await assert.rejects(f.append(1, example()));
    const correction = { id: randomUUID(), phase: bad.phase, kind: 'repair', target: bad.id, output: '補正' };
    await assert.rejects(f.append(1, { ...correction, target: randomUUID() }));
    const fixed = await f.append(1, correction);
    assert.deepEqual(fixed.events, [bad, correction]);
    assert.equal(project(fixed).index, 1);
    assert.deepEqual(project(fixed).usage, project(run).usage);
  }
});

test('failure keeps the phase; unknown outcome blocks all retries and success claims even after restart', async () => {
  const f = fixture();
  await f.begin();
  const failed = example('objective', { kind: 'failed', tokens: 21 });
  const missing = example('objective', { kind: 'unknown', output: '受領不明' });
  assert.equal(project(await f.append(0, failed)).state, 'failed');
  await assert.rejects(f.append(1, example('means')));
  await f.append(1, missing);
  f.restart();
  const snapshot = project(await f.restore());
  assert.equal(snapshot.state, 'unknown');
  assert.equal(snapshot.index, 0);
  assert.equal(snapshot.usage.tokens, 21);
  assert.equal(snapshot.usage.unknownTokens, 1);
  await assert.rejects(f.append(2, example()));
  await assert.rejects(f.append(2, { id: randomUUID(), phase: 'objective', kind: 'repair', target: missing.id, output: 'ok' }));
  assert.equal(f.writes, 3);
});

test('racing duplicate and different requests with one revision cannot advance twice', async () => {
  const f = fixture();
  await f.begin();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  f.before = async () => { started.resolve(); await gate.promise; };
  const operation = example();
  const first = f.append(0, operation);
  await started.promise;
  const duplicate = f.append(0, operation);
  const other = assert.rejects(f.append(0, example()));
  const read = f.restore();
  assert.equal(f.writes, 1);
  gate.resolve();
  assert.deepEqual(await duplicate, await first);
  await other;
  assert.deepEqual((await read).events, [operation]);
  await assert.rejects(f.append(1, { ...operation, phase: 'means' }));
  assert.equal(f.writes, 2);
});

test('durable receipt survives a lost reply; restoring and resending the exact receipt are idempotent', async () => {
  const f = fixture();
  await f.begin();
  const first = example();
  f.after = () => { throw Error('simulated lost receipt'); };
  await assert.rejects(f.append(0, first));
  f.after = null;
  f.restart();
  const restored = await f.restore();
  assert.deepEqual(restored.events, [first]);
  assert.deepEqual(await f.append(0, first), restored);
  await assert.rejects(f.append(0, { ...first, output: 'changed' }));
  assert.equal(f.writes, 2);
});

test('failed writes, expired or cancelled requests leave the last durable revision untouched', async () => {
  const f = fixture();
  const initial = await f.begin();
  f.before = () => { throw Error('storage refused'); };
  await assert.rejects(f.append(0, example()));
  f.before = null;
  for (const time of [null, 80000, 0, 1000, NaN]) {
    await assert.rejects(f.append(0, example(), time));
  }
  f.controller.abort();
  await assert.rejects(f.append(0, example()));
  assert.equal(f.writes, 1);
  assert.deepEqual(f.runs.get(f.id).run, initial);
});

test('authority is checked again for queued writes and after commit, not copied from a saved Run', async () => {
  const f = fixture();
  await f.begin();
  const gate = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  f.before = async () => { waiting.resolve(); await gate.promise; };
  const earlier = assert.rejects(f.append(0, example()));
  await waiting.promise;
  const later = assert.rejects(f.append(1, example('means')));
  f.allowed = false;
  gate.resolve();
  await Promise.all([earlier, later]);
  await assert.rejects(f.restore());
  f.allowed = true;
  assert.equal((await f.restore()).events.length, 1);
  assert.equal(f.writes, 2);
});

test('cancellation and timeouts are distinct: an expired post-commit response requires read-back', async () => {
  const f = fixture();
  await f.begin();
  const event = { id: randomUUID(), phase: 'objective', kind: 'cancel' };
  f.after = () => { f.time = deadline + 1; };
  await assert.rejects(f.append(0, event));
  f.restart();
  const state = project(await f.restore());
  assert.equal(state.state, 'cancelled');
  assert.equal(state.index, 0);
  await assert.rejects(f.append(1, example(), 1300));
  assert.equal(f.writes, 2);
});

test('scoped to one authorized main Session; archived, moved, guest and side Sessions rejected', async () => {
  const f = fixture();
  await f.begin();
  assert.deepEqual(await f.list('other'), []);
  await assert.rejects(f.restore('other'));
  f.workspace.id = 'another';
  await assert.rejects(f.restore());
  f.workspace.id = 'market';
  f.ctx.invocation.peer.principal.kind = 'guest';
  await assert.rejects(f.list());
  await assert.rejects(f.append(0, example()));
  f.ctx.invocation.peer.principal.kind = 'owner';
  f.ctx.workspaceRegistry.archivedSessionIds = [session];
  await assert.rejects(f.restore());
  f.ctx.workspaceRegistry.archivedSessionIds = [];
  f.workspace.getSessionHeaders = () => [{ id: session, origin: 'subagent' }];
  await assert.rejects(f.restore());
  assert.equal(f.writes, 1);
});

test('bad schema, forged usage, reordered stages and digest mismatch fail closed', async () => {
  const f = fixture();
  await f.begin();
  for (const edit of [{ tokens: -1 }, { microUsd: 1.2 }, { tokens: '12' }, { microUsd: 1e18 },
    { input: '' }, { output: 'x'.repeat(4097) }, { phase: 'review' }, { action: 'tool' }]) {
    await assert.rejects(f.append(0, example('objective', edit)));
  }
  await f.append(0, example());
  const row = f.runs.get(f.id);
  row.run.events[0].output = 'unexpected edit';
  await assert.rejects(f.restore());
  await assert.rejects(f.append(1, example('means')));
  assert.equal(f.writes, 2);
});

test('bounded history never performs an extra attempt after the limit', async () => {
  const f = fixture();
  await f.begin();
  for (let n = 0; n < 16; n++) await f.append(n, example('objective', { kind: 'failed' }));
  assert.equal(project(await f.restore()).blocked, true);
  await assert.rejects(f.append(16, example()));
  assert.equal(f.writes, 17);
});

// Exercise the packaged sidebar with fixed public notes, in-memory replies and no Host.
const fixedId = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const note = (phase, i) => ({ id: fixedId(i + 1), phase, kind: 'manual',
  input: '資料' + i, output: '記録' + i, tokens: i === 0 ? 0 : null, microUsd: i === 1 ? 0 : null });
const checkpoint = count => ({ id: fixedId(0), goal, sessionId: session, workspaceId: 'market',
  events: ['objective', 'means', 'plan', 'creation', 'review'].slice(0, count).map(note) });

async function sidebar(count) {
  const { readFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const source = await readFile(new URL('../lib/client.cjs', import.meta.url), 'utf8');
  const f = { run: checkpoint(count), calls: [], channel: { id: 1 }, tab: { id: 'one', visible: true, signal: new AbortController().signal } };
  const rpc = {};
  f.list = () => [{ id: f.run.id, goal: f.run.goal }];
  f.restore = () => f.run;
  for (const method of ['list', 'restore', 'begin', 'append']) {
    rpc[method] = async (...args) => {
      f.calls.push(method);
      return { ok: true, value: structuredClone(await f[method](...args)) };
    };
  }
  let plugin, body, key, cursor, cells = [], cleanups = [];
  const slot = init => cells[cursor++] ??= { current: init };
  const effect = fn => {
    const cell = slot(false);
    if (!cell.current) { cell.current = true; cleanups.push(fn()); }
  };
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function' && props?.run && !props.submit) return type(props); // Transcript
      return { type, props, children };
    },
    useRef: slot, useEffect: effect, useLayoutEffect: effect,
    useState(init) { const cell = slot(init); return [cell.current, value => { cell.current = value; }]; },
    useCallback: fn => fn, useSyncExternalStore: (_, read) => read(),
  };
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
    crypto: { randomUUID: () => fixedId(90) },
  });
  const ctx = {
    connection: { generation: { getSnapshot: () => f.channel, subscribe: () => () => {} } },
    remote: { $host: { isLoopback: true }, $mount() {}, tobkiriPhaseReviewRuns: rpc },
    on() {}, inject: (_, fn) => fn(ctx), remoteAccess: { whenAccess: (_, fn) => [...fn()] },
    slots: { inject: (_, fn) => fn(), register: (_, component) => { body = component; } },
    sidebarRightTabs: { register() {} },
  };
  await plugin.apply(ctx);
  function cleanup() { cleanups.splice(0).forEach(fn => fn?.()); cells = []; }
  function render() {
    const page = body({ useTabInfo: () => ({ tab: f.tab }), sessionId: session });
    if (page?.props?.key !== key) { cleanup(); key = page?.props?.key; }
    if (typeof page?.type !== 'function') return page;
    cursor = 0;
    return page.type(page.props);
  }
  const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children ? [n, ...flat(n.children)] : [n];
  const nodes = () => flat(render());
  const button = label => nodes().find(n => n?.type === 'button' && n.children[0] === label)?.props;
  const click = label => { const b = button(label); assert(b && !b.disabled, label); return b.onClick(); };
  const editor = () => nodes().find(n => n?.props?.submit)?.props;
  return Object.assign(f, { click, button, editor, cleanup,
    text: () => nodes().filter(n => typeof n === 'string').join('|'),
    open: async () => { await click('保存した検討を選ぶ'); await click('復元する'); },
    beginNote: async value => {
      nodes().find(n => n?.type === 'textarea').props.onChange({ target: { value } });
      click('検討を作成');
      await new Promise(resolve => setImmediate(resolve));
    },
    appendNote: async (kind = 'manual') => {
      editor().submit({ phase: 'plan', kind, input: '公開資料', output: '公開メモ', tokens: null, microUsd: 0 });
      await new Promise(resolve => setImmediate(resolve));
    },
  });
}

test('sidebar: restore all five stages read-only; empty, zero and unknown remain distinct', async () => {
  for (let i = 0; i <= 5; i++) {
    const f = await sidebar(i);
    assert.doesNotMatch(f.text(), /合成の市場案/);
    assert.deepEqual(f.calls, []);
    await f.open();
    assert.deepEqual(f.calls, ['list', 'restore']);
    assert.match(f.text(), new RegExp('確定済み ' + i + ' / 5'));
    if (!i) assert.match(f.text(), /トークン 未記録 \/ 費用 未記録/);
    if (i === 1) assert.match(f.text(), /トークン 0 \/ 費用 不明 1 件/);
    if (i === 5) assert.match(f.text(), /トークン 0 ＋ 不明 4 件 \/ 費用 \$0\.000000 ＋ 不明 4 件/);
    assert.equal(!!f.editor(), i < 5);
    f.cleanup();
  }
});

test('sidebar: a missing receipt stays pending; only an exact later read unblocks reconciliation', async () => {
  const f = await sidebar(2);
  let recorded;
  f.append = (_s, _r, _rev, event) => { recorded = event; throw Error('reply unavailable'); };
  await f.open();
  await f.appendNote('unknown');
  await f.click('保存状態を復元');
  assert.equal(!!f.editor(), false);
  assert.equal(f.button('保存した検討を選ぶ').disabled, true);
  assert.match(f.text(), new RegExp(recorded.id));
  f.run.events.push(recorded);
  await f.click('保存状態を復元');
  assert.match(f.text(), /前回の受付番号を確認/);
  assert.match(f.text(), /実行結果が不明なため、先に進めません/);
  assert.equal(!!f.editor(), false);
  assert.deepEqual(f.calls, ['list', 'restore', 'append', 'restore', 'restore']);
  f.cleanup();
});

test('sidebar: matching receipt ID alone cannot confirm changed usage, a different slot or workspace', async () => {
  for (const alter of [
    run => { run.events.at(-1).tokens = 0; },
    run => { run.events.splice(2, 0, { ...note('plan', 5), kind: 'failed' }); },
    run => { run.workspaceId = 'other'; },
  ]) {
    const f = await sidebar(2);
    f.append = (_s, _r, _rev, event) => {
      const response = structuredClone(f.run);
      response.events.push(structuredClone(event));
      alter(response);
      return response;
    };
    await f.open();
    await f.appendNote();
    assert.doesNotMatch(f.text(), /保存しました/);
    assert.ok(f.button('保存状態を復元'));
    assert.equal(!!f.editor(), false);
    assert.deepEqual(f.calls, ['list', 'restore', 'append']);
    f.cleanup();
  }
});

test('sidebar: earlier or inconsistent snapshots never replace a newer confirmed revision', async () => {
  for (const change of [r => r.events.pop(), r => { r.events[0].input = '別版'; }]) {
    const f = await sidebar(3);
    await f.open();
    change(f.run);
    await f.open();
    assert.doesNotMatch(f.text(), /復元しました|次の段階：|別版/);
    assert.equal(!!f.editor(), false);
    assert.deepEqual(f.calls, ['list', 'restore', 'list', 'restore']);
    f.cleanup();
  }
});

test('sidebar: a delayed restore from a lost connection cannot repopulate this or the next screen', async () => {
  const f = await sidebar(2), wait = Promise.withResolvers();
  await f.click('保存した検討を選ぶ');
  f.restore = () => wait.promise;
  const pending = f.click('復元する');
  f.channel = undefined;
  wait.resolve(f.run); await pending;
  assert.doesNotMatch(f.text(), /合成の市場案|復元しました|記録0/);
  f.channel = { id: 2 };
  assert.doesNotMatch(f.text(), /合成の市場案|復元しました|記録0/);
  assert.deepEqual(f.calls, ['list', 'restore']);
  f.cleanup();
});

test('sidebar: the same tab ID with a new lifetime cannot inherit a transcript or its controls', async () => {
  const f = await sidebar(2), previous = new AbortController();
  f.tab.signal = previous.signal;
  await f.open();
  const old = f.editor();
  previous.abort();
  f.tab.signal = new AbortController().signal;
  assert.doesNotMatch(f.text(), /合成の市場案|記録1/);
  old.submit({ phase: 'plan', kind: 'manual', input: '公開資料', output: '公開メモ', tokens: 0, microUsd: null });
  assert.deepEqual(f.calls, ['list', 'restore']);
  f.cleanup();
});

test('sidebar: a new Run ID does not confirm a different goal; exact read-back is enough', async () => {
  const f = await sidebar(0);
  f.begin = (_s, id) => ({ ...f.run, id, goal: '別の検討' });
  await f.beginNote(goal);
  assert.doesNotMatch(f.text(), /別の検討|保存しました/);
  assert.match(f.text(), /未確認/);
  f.restore = (_s, id) => ({ ...f.run, id });
  await f.click('保存状態を復元');
  assert.match(f.text(), /前回の受付番号を確認/);
  assert.deepEqual(f.calls, ['begin', 'restore']);
  f.cleanup();
});

test('sidebar: confirming an unknown-result note does not confirm the actual outcome or permit another save', async () => {
  const f = await sidebar(2);
  f.append = (_s, _r, _rev, entry) => ({ ...f.run, events: [...f.run.events, entry] });
  await f.open();
  const old = f.editor();
  await f.appendNote('unknown');
  assert.match(f.text(), /結果不明の記録を保存しました。実行結果は未確認/);
  assert.match(f.text(), /確認待ち/);
  assert.equal(!!f.editor(), false);
  old.submit({ phase: 'plan', kind: 'manual', input: '公開資料', output: '公開メモ', tokens: 0, microUsd: null });
  assert.deepEqual(f.calls, ['list', 'restore', 'append']);
  f.cleanup();
});
