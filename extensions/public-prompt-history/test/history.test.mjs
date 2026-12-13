import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeOf } from '../lib/scope.js';
import contract from '../lib/client.cjs';
const { scope, body, saveable, compose, diff, digest, validList, precondition, wire } = contract;

function host() {
  const header = { id: 'a', createdAt: 20, isSeeded: false };
  const live = { header, inheritedEventCount: 0 };
  const workspace = { id: 'w', sessionIds: ['a'], getSessionHeaders: () => [header] };
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } } },
    remoteAccess: { allows: () => true },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    sessions: { get: () => live },
    profileContext: { name: 'web' },
  };
  return { ctx, live, header, workspace };
}
test('one scope-only read, with no session content or configuration path access', () => {
  const { ctx, live } = host();
  const touched = [];
  function allow(obj, keys) {
    return new Proxy(obj, { get(target, key) {
      if (!keys.includes(key)) { touched.push(key); throw Error('Outside the identity contract'); }
      return target[key];
    } });
  }
  ctx.sessions.get = () => allow(live, ['header', 'inheritedEventCount']);
  ctx.profileContext = allow(ctx.profileContext, ['name']);
  const result = scopeOf(allow(ctx, Object.keys(ctx)), 'a');
  assert.equal(result.profile, 'web');
  assert(scope(result));
  assert(!scope({ ...result, text: 'x' }));
  assert.deepEqual(touched, []);
  assert.deepEqual(wire.descriptors.map(d => [d.method, d.parameters.map(p => p.name)]), [['scope', ['sessionId']]]);
});
test('different host profile, workspace or creation time produces another local storage key', () => {
  const { ctx, header, workspace } = host();
  const key = () => scopeOf(ctx, 'a').key;
  const initial = key();
  assert.equal(initial, key());
  ctx.profileContext.name = 'personal';
  assert.notEqual(initial, key());
  ctx.profileContext.name = 'web';
  workspace.id = 'other';
  assert.notEqual(initial, key());
  workspace.id = 'w';
  header.createdAt++;
  assert.notEqual(initial, key());
});
test('no owner, narrowed ACL, cold/derived, archived, ambiguous or expired session fails closed', () => {
  for (const mutate of [
    ({ ctx }) => { ctx.invocation.peer.principal.kind = 'guest'; },
    ({ ctx }) => { ctx.invocation.peer.signal = AbortSignal.abort(); },
    ({ ctx }) => { ctx.invocation.signal = AbortSignal.abort(); },
    ({ ctx }) => { ctx.remoteAccess.allows = a => a.kind !== 'session'; },
    ({ ctx }) => { ctx.remoteAccess.allows = a => a.kind !== 'workspace'; },
    ({ ctx }) => { ctx.workspaceRegistry.archivedSessionIds = ['a']; },
    ({ ctx, workspace }) => { ctx.workspaceRegistry.list = () => [workspace, workspace]; },
    ({ ctx }) => { ctx.sessions.get = () => undefined; },
    ({ ctx }) => { ctx.profileContext.name = 'bad\nprofile'; },
    ({ header }) => { header.origin = 'side'; }, ({ header }) => { header.parentSession = 'p'; },
    ({ header }) => { header.delegationDepth = 1; }, ({ header }) => { header.isSeeded = true; },
    ({ live }) => { live.inheritedEventCount = 1; },
  ]) {
    const f = host();
    mutate(f);
    assert.equal(scopeOf(f.ctx, 'a'), null);
  }
});
const original = { task: '前提\n{{題名}}', format: '行をそのまま' };
const draft = { task: '前提\n{{題名}}\n', format: '' };
test('preview is literal and retains whitespace, punctuation and variable-like markers', () => {
  assert.equal(compose(original), '前提\n{{題名}}\n\n行をそのまま');
  assert.equal(compose(draft), '前提\n{{題名}}\n');
  assert(saveable(original));
  assert(!saveable({ task: '   ', format: '出力' }));
  assert(!body({ ...draft, command: true }));
  for (const task of ['a'.repeat(8001), '\n'.repeat(180), '\ud800', '\u202e', '\u0000']) {
    assert(!body({ task, format: '' }));
  }
});
test('line diff round-trips repeated lines, empty sides, tabs and Unicode', () => {
  const texts = ['', '甲', 'a\nb\na\n', '\n', '甲\n甲\n\t', 'a\nb\nc', '🌕\n \n🌕'];
  for (const left of texts) for (const right of texts) {
    const result = diff(left, right);
    assert.equal(result.filter(([s]) => s !== '+').map(([, line]) => line).join('\n'), left);
    assert.equal(result.filter(([s]) => s !== '-').map(([, line]) => line).join('\n'), right);
  }
  assert.deepEqual(diff('a\nb\na', 'a\nc\na'), [[' ', 'a'], ['-', 'b'], ['+', 'c'], [' ', 'a']]);
});
const one = { id: '1'.repeat(32), time: 2, digest: 'c'.repeat(64), from: null };
const two = { ...one, id: '2'.repeat(32), time: 3, from: 1 };
const rows = [one, two];
test('digests bind exact field boundaries as well as scope, version id and content', async () => {
  const key = 'a'.repeat(64);
  const merged = { task: compose(original), format: '' };
  assert.equal(compose(original), compose(merged));
  const expected = await digest(key, one.id, original);
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.notEqual(expected, await digest(key, one.id, merged));
  assert.notEqual(expected, await digest(key, two.id, original));
  assert.notEqual(expected, await digest('b'.repeat(64), one.id, original));
});
test('first append requires observed absence, later append needs previewed latest and real changes', () => {
  const first = { kind: 'save', expected: [], pick: null, view: null, draft };
  precondition([], first);
  assert.throws(() => precondition(rows, first));
  const save = { ...first, expected: rows, pick: 2, view: original };
  precondition(rows, save);
  for (const change of [{ pick: 1 }, { view: null }, { draft: original }, { expected: null }, { expected: [one] }]) {
    assert.throws(() => precondition(rows, { ...save, ...change }));
  }
});
test('restore includes both selected and head preconditions, not just version numbers', () => {
  const restore = { kind: 'restore', expected: rows, pick: 1, view: original };
  precondition(rows, restore);
  for (const current of [[one], [{ ...one, digest: 'b'.repeat(64) }, two],
    [one, { ...two, id: 'f'.repeat(32) }], [one, { ...two, digest: 'f'.repeat(64) }]]) {
    assert.throws(() => precondition(current, restore));
  }
  for (const change of [{ expected: null }, { view: null }, { pick: 0 }, { pick: '1' }, { pick: 3 }]) {
    assert.throws(() => precondition(rows, { ...restore, ...change }));
  }
});
test('invalid metadata, duplicate IDs and forward provenance are never repaired as empty history', () => {
  assert(validList(rows));
  for (const bad of [null, new Array(1), [one, one], [{ ...one, from: 1 }], [one, { ...two, from: 2 }],
    [{ ...one, body: 'x' }], [{ ...one, digest: 'bad' }], new Array(97).fill(one)]) assert(!validList(bad));
});

// Fixed public sample. Read from this in-memory snapshot only; add/put simulate
// a failed write. No browser storage, conversation, profile or network.
async function screen() {
  const { runInNewContext } = await import('node:vm');
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../lib/client.cjs', import.meta.url), 'utf8');
  const key = 'a'.repeat(64), metadata = [], saved = new Map();
  const f = { now: Date.UTC(2026, 0, 1), channel: { id: 1 }, scope: { key, profile: 'sample' },
    reads: [], writes: 0, lookups: [], tab: { visible: true, id: 'panel', signal: new AbortController().signal } };
  async function version(task, format = '') {
    const id = String(metadata.length + 1).repeat(32), body = { task, format };
    metadata.push({ id, time: f.now, digest: await digest(key, id, body), from: null });
    saved.set(id, body);
  }
  function transaction() {
    let aborted = false, pending = 0;
    const reject = () => { f.writes++; throw Error('unavailable'); };
    const table = { add: reject, put: reject, get(k) {
      const request = {};
      pending++;
      queueMicrotask(() => {
        f.reads.push(Array.isArray(k) ? k[1] : 'list');
        request.result = structuredClone(Array.isArray(k) ? saved.get(k[1]) : metadata);
        request.onsuccess();
        if (!--pending && !aborted) tx.oncomplete();
      });
      return request;
    } };
    const tx = { objectStore: () => table, abort() { aborted = true; tx.onabort(); } };
    return tx;
  }
  const indexedDB = { open() {
    const request = { result: { transaction, close() {} } };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  let plugin, tab, cursor, pageKey, timer = 0;
  const cells = [], cleanups = [], timers = new Map();
  const slot = init => cells[cursor++] ??= { current: init };
  const effect = (fn, deps) => {
    const cell = slot(null);
    if (cell.current && cell.current.every((x, i) => x === deps[i])) return;
    cleanups[cursor - 1]?.(); cell.current = deps; cleanups[cursor - 1] = fn();
  };
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function' && (props?.state || props?.label)) return type(props);
      return { type, props, children };
    },
    useRef: slot, useCallback: fn => fn, useSyncExternalStore: (_, read) => read(),
    useEffect: effect, useLayoutEffect: effect,
    useState(init) {
      const c = slot(init);
      return [c.current, v => { c.current = typeof v === 'function' ? v(c.current) : v; }];
    },
  };
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
    crypto: { subtle: crypto.subtle, randomUUID: () => '9'.repeat(32) }, TextEncoder, indexedDB,
    Date: class extends Date { static now() { return f.now; } },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); },
  });
  const ctx = {
    connection: { generation: { getSnapshot: () => f.channel, subscribe: () => () => {} } },
    remote: { $host: { isLoopback: true }, $mount() {}, tobkiriPublicPromptHistory: {
      scope: async (...args) => { f.lookups.push(args); await f.wait; return { ok: true, value: f.scope }; },
    } },
    on() {}, inject: (_, fn) => fn(ctx), remoteAccess: { whenAccess: (_, fn) => [...fn()] },
    slots: { inject: (_, fn) => fn(), register: (_, component) => { tab = component; } },
    sidebarRightTabs: { register() {} },
  };
  await plugin.apply(ctx);
  function cleanup() { cleanups.splice(0).forEach(fn => fn?.()); cells.length = 0; }
  function render() {
    const page = tab({ sessionId: 'sample', useTabInfo: () => ({ tab: f.tab }) });
    if (pageKey !== page?.props?.key) { cleanup(); pageKey = page?.props?.key; }
    if (typeof page?.type !== 'function') return page;
    cursor = 0;
    return page.type(page.props);
  }
  const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children ? [n, ...flat(n.children)] : [n];
  const all = () => flat(render()), find = type => all().filter(n => n?.type === type);
  const button = label => find('button').find(n => n.children[0] === label)?.props;
  const click = label => { const b = button(label); assert(b && !b.disabled, label); return b.onClick(); };
  const text = () => all().filter(n => typeof n === 'string').join('|');
  const field = (i = 0) => find('textarea')[i]?.props;
  const open = async () => {
    await version('公開メモ\n春', '見出し');
    await click('この会話の版一覧を開く');
    field().onChange({ target: { value: '公開メモ\n夏' } });
  };
  const pick = (n = 1) => find('select')[0].props.onChange({ target: { value: String(n) } });
  const confirmSave = () => {
    click('保存内容を確認');
    find('input')[0].props.onChange({ target: { checked: true } });
  };
  return Object.assign(f, { button, click, text, field, version, open, pick, confirmSave, cleanup,
    pendingTimer: () => Array.from(timers.values()).at(-1) });
}

test('editor: selected-to-draft and restore differences reverse; only the local draft changes', async () => {
  const f = await screen();
  await f.open();
  assert.deepEqual(f.reads, ['list']);
  await f.pick();
  assert.match(f.text(), /- 春.*\+ 夏/);
  f.click('この版の復元を確認');
  assert.match(f.text(), /- 夏.*\+ 春/);
  await f.click('草稿だけを置き換える');
  assert.equal(f.field().value, '公開メモ\n春');
  assert.equal(f.field(1).value, '見出し');
  assert.equal(f.writes, 0);
  assert.deepEqual(f.lookups, [['sample'], ['sample'], ['sample']]);
  assert.match(f.text(), /応答に使われた版：不明/);
  f.cleanup();
});

test('editor: expiry while confirming scope is not a reason to erase a same-scope draft', async () => {
  for (const kind of ['save', 'restore']) {
    const f = await screen(), gate = Promise.withResolvers();
    await f.open(); await f.pick();
    if (kind === 'save') f.confirmSave(); else f.click('この版の復元を確認');
    f.wait = gate.promise;
    const pending = f.click(kind === 'save' ? 'この版を保存' : '草稿だけを置き換える');
    f.now += 60000;
    gate.resolve();
    await pending;
    assert.equal(f.field()?.value, '公開メモ\n夏');
    assert.match(f.text(), /期限が切れました/);
    assert.equal(f.writes, 0);
    f.cleanup();
  }
});

test('editor: a newer tab invalidates both operations and stale latest labels, not the draft', async () => {
  for (const kind of ['save', 'restore']) {
    const f = await screen();
    await f.open(); await f.pick();
    if (kind === 'save') f.confirmSave(); else f.click('この版の復元を確認');
    await f.version('公開メモ\n秋');
    await f.click(kind === 'save' ? 'この版を保存' : '草稿だけを置き換える');
    assert.match(f.text(), /版の競合/);
    assert.equal(f.field().value, '公開メモ\n夏');
    assert.doesNotMatch(f.text(), /v1 最新|最新の v1/);
    assert.equal(f.writes, 0);
    await f.click('履歴を再照合');
    assert.match(f.text(), /v2 最新/);
    assert.equal(f.field().value, '公開メモ\n夏');
    f.cleanup();
  }
});

test('editor: a failed write retains the draft, but a changed scope clears it', async () => {
  const f = await screen();
  await f.open(); await f.pick(); f.confirmSave();
  await f.click('この版を保存');
  assert.equal(f.writes, 1);
  assert.equal(f.field().value, '公開メモ\n夏');
  assert.match(f.text(), /保持しました/);
  assert.equal(f.button('保存内容を確認').disabled, true);
  f.scope = { ...f.scope, key: 'b'.repeat(64) };
  await f.click('履歴を再照合');
  assert.equal(f.field(), undefined);
  assert.match(f.text(), /表示を破棄/);
  f.cleanup();
});

test('editor: an old screen cannot finish a delayed restore after generation loss', async () => {
  const f = await screen(), gate = Promise.withResolvers();
  await f.open(); await f.pick();
  f.click('この版の復元を確認');
  const reads = f.reads.length;
  f.wait = gate.promise;
  const pending = f.click('草稿だけを置き換える');
  f.channel = undefined;
  gate.resolve(); await pending;
  assert.equal(f.reads.length, reads);
  assert.equal(f.field(), undefined);
  f.channel = { id: 2 };
  assert.equal(f.field(), undefined);
  assert.equal(f.lookups.length, 3);
  f.cleanup();
});

test('editor: a queued expiry must not cancel the next confirmation', async () => {
  const f = await screen();
  await f.open(); await f.pick();
  f.click('この版の復元を確認');
  f.text();
  const old = f.pendingTimer();
  f.now += 50000;
  f.click('取り消す');
  f.confirmSave();
  f.text();
  f.now += 10000;
  old();
  assert.equal(f.button('この版を保存')?.disabled, false);
  assert.equal(f.field()?.value, '公開メモ\n夏');
  assert.equal(f.writes, 0);
  f.cleanup();
});

test('editor: a reopened tab with the same ID does not inherit prior drafts', async () => {
  const f = await screen(), life = new AbortController();
  f.tab.signal = life.signal;
  await f.open(); await f.pick();
  life.abort();
  f.tab.signal = new AbortController().signal;
  assert.equal(f.field(), undefined);
  assert.equal(f.lookups.length, 2);
  assert.equal(f.writes, 0);
  f.cleanup();
});
