import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import contract from '../lib/client.cjs';
import { destination, migrate, policy } from '../lib/migration.js';
import { sample, png } from './sample.mjs';

const index = source => contract.index(JSON.stringify(source));
const preview = (source = sample(4)) => index(source)[0].preview();
const conversation = source => source.conversations['source-chat'];

test('only structural fields before selection; only the active branch after selection', async () => {
  const parse = JSON.parse, seen = [];
  JSON.parse = input => { seen.push(input); return parse(input); };
  try {
    const menu = index(sample());
    assert.equal(menu.length, 3);
    assert.equal(menu[0].count, 202);
    assert.equal(menu[1], null);
    assert.equal(menu[2].count, 202);
    assert.ok(seen.every(x => !/Branch line|IGNORED-|base64|invalid.invalid/.test(x)));
    const plan = await menu[0].preview();
    assert.ok(seen.every(x => !/IGNORED-(?!SECRET)|invalid.invalid/.test(x)));
    assert.equal(plan.offBranch, 1);
    assert.equal(plan.rows.length, 202);
    assert.equal(plan.rows[0].missing, 1);
    assert.deepEqual(plan.rows[0].images, [png]);
    assert.equal(plan.rows.at(-1).pos, 2);
    assert.equal(new Set(plan.rows.map(r => r.ref)).size, 202);
    for (const [n, row] of plan.rows.entries()) assert.equal(row.text.split('\n')[0], 'Branch line ' + n);
    assert.doesNotMatch(JSON.stringify(plan), /IGNORED-|old-fixture|source-chat|source-msg-|off-path/);
    await assert.rejects(menu[2].preview());
  } finally { JSON.parse = parse; }
});

test('parentless prefix, cycles, missing links, duplicate IDs and excessive branch length are handled by row', async () => {
  const data = sample(4);
  const row = conversation(data);
  const [a, d, b, c, other] = row.messages;
  row.messages = [a, b, c, d, other].map(entry => ({ ...entry, parent_id: null }));
  assert.deepEqual((await preview(data)).rows.map(r => r.pos), [1, 2, 3, 4]);
  for (const mutate of [
    x => { x.messages[0].parent_id = x.current_node_id; },
    x => { x.messages[1].parent_id = 'missing'; },
    x => { x.messages[2].id = x.current_node_id; },
    x => { x.current_node_id = x.messages[3].id; },
  ]) {
    const bad = sample(4);
    mutate(conversation(bad));
    assert.equal(index(bad)[0], null);
  }
  assert.equal(index(sample(602))[0], null);
});

test('duplicate JSON keys, wrong formats, size and structure limits fail closed', () => {
  const text = JSON.stringify(sample(4));
  assert.throws(() => contract.index(text.replace('"revision":7', '"revision":7,"\\u0072evision":9')));
  assert.throws(() => contract.index(text + '{}'));
  assert.throws(() => contract.index('['.repeat(45) + ']'.repeat(45)));
  assert.throws(() => contract.index(text + ' '.repeat(16 * 1024 ** 2)));
  assert.throws(() => index({ ...sample(4), version: 'shared.v2' }));
});

test('no URL/file/SVG, fake or oversized PNG, extra attachments, widgets, partial or untrusted roles', async () => {
  const prefix = 'data:image/png;base64,';
  for (const url of [
    'file:///outside.png', '../note.png', 'https://invalid.invalid/x', 'data:image/svg+xml;base64,AAAA',
    'data:text/html;base64,AAAA', prefix + 'AAAA', prefix + png + 'AAAA',
    prefix + png.slice(0, -4) + 'AAAA', prefix + 'A'.repeat(174768),
  ]) {
    const data = sample(4);
    conversation(data).messages[0].content[1].image_url.url = url;
    await assert.rejects(preview(data));
  }
  for (const patch of [{ parts: [{}] }, { attachments: ['file'] }, { widget: {} },
    { metadata: { attachments: ['file'] } }, { role: 'system' }, { status: 'running' },
    { content: '-----BEGIN PRIVATE KEY-----\nSYNTHETIC_ONLY' },
    { content: 'x'.repeat(16385) }, { content: 'abc\u202e' }]) {
    const data = sample(4);
    Object.assign(conversation(data).messages[0], patch);
    await assert.rejects(preview(data));
  }
});

test('literal text boundary, explicit key-like line removal and no markup or URL activation', async () => {
  const data = sample(4);
  conversation(data).messages[1].content = '<a> link https://invalid.invalid/x\nBearer not-a-real-key\n' +
    String.fromCharCode(96).repeat(3) + '\nAPI_KEY = synthetic';
  const text = (await preview(data)).rows.at(-1).text;
  assert.doesNotMatch(text, /[<>\x60]|invalid|synthetic|Bearer|http/);
  assert.match(text, /リンク省略/);
  assert.match(text, /機密情報/);
});

test('one UUIDv8 per recipient profile and old conversation, independent of branch, title and text', async () => {
  const one = await preview();
  const two = sample(6);
  conversation(two).title = 'A new title';
  const same = await preview(two);
  const id = destination('recipient-a', one.source);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(id, destination('recipient-a', same.source));
  assert.notEqual(id, destination('recipient-b', same.source));
  two.profile_id = 'other';
  assert.notEqual(id, destination('recipient-a', (await preview(two)).source));
  assert.throws(() => destination('', one.source));
});

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'owner-history-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = [];
  const sessions = new Map();
  const abort = new AbortController();
  const workspace = { path: cwd, sessionIds: [], async attachSession(id) {
    calls.push('attach'); this.sessionIds.push(id);
  } };
  const ctx = {
    webServer: { host: '127.0.0.1' },
    invocation: { peer: { principal: { kind: 'owner' } }, signal: abort.signal },
    remoteAccess: { allows: grant => grant.kind === 'workspace' && grant.id === 'work' },
    workspaceRegistry: { get: id => id === 'work' ? workspace : undefined },
    profileContext: { name: 'receiver' },
    permissionPresets: { defaultPreset: 'workspace-write', resolve: sandbox => ({ sandbox, approval: 'ask' }) },
    shell: { sandboxMode: 'workspace-write' }, approval: { config: { policy: 'ask' } },
    sessionPersistence: { async stat(id) { calls.push('stat'); return sessions.has(id) ? {} : undefined; } },
    attachments: {
      async validateImage() { calls.push('image.check'); },
      async saveImages(items) { calls.push('image.commit'); return items.map(() => ({ syntheticRef: true })); },
    },
    sessionData: {
      async create(header, { seed }) {
        calls.push('create');
        if (sessions.has(header.id)) throw Error('Already exists');
        sessions.set(header.id, { header, seed });
        return { close() { calls.push('close'); } };
      },
    },
    agents: { async createFromData() { calls.push('publish'); return { dispose() { calls.push('release'); } }; } },
  };
  const api = { version: 4, validate() { calls.push('log.check'); } };
  const plan = await preview();
  const mode = policy(ctx, 'work');
  const run = (consent = 'import-selected-branch') => migrate(ctx, api, 'work', plan, mode, consent);
  return { run, plan, ctx, api, abort, mode, workspace, calls, sessions };
}

test('missing consent, added authority fields and malicious wire changes stop before Host reads/writes', async t => {
  const f = await fixture(t);
  assert.equal((await f.run('')).status, 'refused');
  const original = structuredClone(f.plan);
  for (const patch of [
    { role: 'system' }, { permissions: [] }, { text: 'https://invalid.invalid' }, { images: ['bad'] },
    { pos: f.plan.rows[1].pos }, { ref: f.plan.rows[1].ref }, { missing: -1 },
  ]) {
    f.plan.rows[0] = { ...original.rows[0], ...patch };
    assert.equal((await f.run()).status, 'refused');
  }
  assert.deepEqual(f.calls, []);
});

test('owner, grants, workspace, profile, seed-policy parity and cancellation bind the preview', async t => {
  for (const mutate of [
    f => { f.ctx.webServer.host = '192.0.2.1'; },
    f => { f.ctx.invocation.peer.signal = AbortSignal.abort(); },
    f => { f.ctx.invocation.peer.principal.kind = 'guest'; },
    f => { f.ctx.remoteAccess.allows = () => false; },
    f => { f.ctx.profileContext.name = 'another'; },
    f => { f.workspace.path += '-changed'; },
    f => { f.ctx.permissionPresets.defaultPreset = 'read-only'; },
    f => { f.ctx.approval.config.policy = 'allow'; },
    f => { f.ctx.permissionPresets.resolve = () => ({ sandbox: 'workspace-write', approval: 'always' }); },
    f => { f.ctx.shell.sandboxMode = 'full-access'; },
    f => f.abort.abort(),
  ]) {
    const f = await fixture(t);
    mutate(f);
    assert.equal((await f.run()).status, 'refused');
    assert.deepEqual(f.calls, []);
  }
});

test('valid request publishes a fresh seed, and a repeat checks existence only', async t => {
  const f = await fixture(t);
  const first = await f.run();
  assert.equal(first.status, 'saved');
  assert.deepEqual(f.calls, ['stat', 'image.check', 'image.commit', 'log.check', 'create', 'publish', 'release', 'attach']);
  assert.deepEqual(f.workspace.sessionIds, [first.sessionId]);
  const saved = f.sessions.get(first.sessionId);
  assert.equal(saved.header.cwd, f.workspace.path);
  assert.doesNotMatch(JSON.stringify(saved), /IGNORED-|source-chat|source-msg-|old-fixture|tool\/|approval\/|permission\/|sandbox\//);
  f.calls.length = 0;
  assert.deepEqual(await f.run(), { status: 'existing', sessionId: null });
  assert.deepEqual(f.calls, ['stat']);
  assert.equal(f.sessions.size, 1);
});

test('unrelated pre-existing ID is neither opened, claimed, attached, nor overwritten', async t => {
  const f = await fixture(t);
  f.ctx.sessionPersistence.stat = () => { f.calls.push('stat'); return { kind: 'unknown' }; };
  assert.deepEqual(await f.run(), { status: 'existing', sessionId: null });
  assert.deepEqual(f.calls, ['stat']);
});

test('authority changed before first image, after image, and after create: stop at that boundary', async t => {
  const before = await fixture(t);
  before.ctx.attachments.validateImage = () => { before.abort.abort(); };
  assert.equal((await before.run()).status, 'refused');
  assert.deepEqual(before.calls, ['stat']);
  const after = await fixture(t);
  after.ctx.attachments.saveImages = () => {
    after.ctx.permissionPresets.defaultPreset = 'read-only';
    return [{ syntheticRef: true }];
  };
  assert.equal((await after.run()).status, 'unconfirmed');
  assert.ok(!after.calls.includes('create'));
  const during = await fixture(t);
  const create = during.ctx.sessionData.create;
  during.ctx.sessionData.create = async (...args) => { const data = await create(...args); during.abort.abort(); return data; };
  assert.equal((await during.run()).status, 'unconfirmed');
  assert.equal(during.calls.at(-1), 'close');
  assert.ok(!during.calls.includes('publish'));
  assert.equal(during.sessions.size, 1);
});

test('failure and residual images are not reported as success; no implicit retry after create', async t => {
  const images = await fixture(t);
  images.ctx.attachments.saveImages = async () => { throw Error('partial batch'); };
  assert.equal((await images.run()).status, 'unconfirmed');
  assert.equal(images.sessions.size, 0);
  const saved = await fixture(t);
  saved.ctx.agents.createFromData = async () => { throw Error('publication failed'); };
  assert.equal((await saved.run()).status, 'unconfirmed');
  assert.deepEqual(await saved.run(), { status: 'existing', sessionId: null });
  assert.equal(saved.calls.filter(c => c === 'create').length, 1);
  const detached = await fixture(t);
  detached.workspace.attachSession = () => { throw Error('registration failed'); };
  const result = await detached.run();
  assert.equal(result.status, 'detached');
  assert.ok(detached.sessions.has(result.sessionId));
  assert.equal((await detached.run()).status, 'existing');
});

test('racing creates cannot both register, even when both stat calls see an empty destination', async t => {
  const f = await fixture(t);
  const outcomes = await Promise.all([f.run(), f.run()]);
  assert.equal(outcomes.filter(r => r.status === 'saved').length, 1);
  assert.equal(f.sessions.size, 1);
  assert.equal(f.workspace.sessionIds.length, 1);
});

// Fixed owner-store JSON only. No history file, image loading, Host, session creation or transport.
function previewData(count = 4) {
  function make(id) {
    const messages = Array.from({ length: count }, (_, i) => ({
      id: 'm' + i, parent_id: i ? 'm' + (i - 1) : null,
      role: i % 2 ? 'assistant' : 'user', status: 'complete', content: id + '-body-' + i,
    }));
    messages[0].content = [
      { type: 'text', text: id + '-body-0' },
      { type: 'image_url', image_url: { url: '' } },
      { type: 'image_url', image_url: { url: null } },
    ];
    const last = messages.pop();
    messages.splice(1, 0, last);
    messages.push({ ...last, id: 'other', content: 'sibling-body' });
    return { id, title: id, current_node_id: last.id, messages };
  }
  return { version: 'rumi.conversation-store.v1', profile_id: 'synthetic', conversations: { A: make('A'), B: make('B') } };
}

test('preview-only: preserve selected order and missing slots; reject over-limit rows independently', async () => {
  const input = previewData(600), before = JSON.stringify(input);
  const plan = await index(input)[0].preview();
  assert.equal(JSON.stringify(input), before);
  assert.equal(plan.rows.length, 600);
  assert.equal(plan.rows.at(-1).pos, 2);
  assert.equal(plan.rows[0].missing, 2);
  assert.equal(plan.offBranch, 1);
  assert.deepEqual(plan.rows.map(r => r.text), Array.from({ length: 600 }, (_, i) => 'A-body-' + i));
  assert.equal(index(previewData(602))[0], null);
  const small = previewData();
  small.conversations.A.messages[1].content = 'a'.repeat(16384);
  assert.equal((await index(small)[0].preview()).rows.at(-1).text.length, 16384);
  small.conversations.A.messages[1].content += 'b';
  const choices = index(small);
  await assert.rejects(choices[0].preview());
  assert.equal((await choices[1].preview()).rows.length, 4);
  for (const row of small.conversations.B.messages) row.parent_id = null;
  assert.deepEqual((await index(small)[1].preview()).rows.map(row => row.pos), [1, 2]);
  const total = previewData(64);
  for (const row of total.conversations.A.messages) row.content = 'a'.repeat(8192);
  await assert.rejects(index(total)[0].preview()); // 512 KiB before title and row metadata
});

// Drive the packaged client with only its synchronous hooks, an inert policy label and observable snapshots.
async function previewScreen({ policy, digest = (...args) => crypto.subtle.digest(...args) } = {}) {
  const { runInNewContext } = await import('node:vm');
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../lib/client.cjs', import.meta.url), 'utf8');
  const item = { workspaceId: 'local', path: 'sample', title: 'Fixture' };
  function store(snapshot) {
    const listeners = new Set();
    return { getSnapshot: () => snapshot, subscribe: f => { listeners.add(f); return () => listeners.delete(f); },
      publish(next) { snapshot = next; for (const f of [...listeners]) f(); }, listeners };
  }
  const generation = store({ id: 1 }), list = store({ items: [item] });
  let plugin, overlay, menu, cursor, cells;
  const frame = [], panel = [], effects = [], cleanups = [], decoded = [], reads = [];
  const slot = init => cells[cursor++] ??= { current: init };
  const React = {
    createElement(type, props, ...children) {
      if (type === 'dialog') props.ref.current = { showModal() {}, close() {} };
      if (props?.plan) return type(props);
      return { type, props, children };
    },
    useRef: slot, useState(init) { const s = slot(init); return [s.current, value => { s.current = value; }]; },
    useCallback: fn => fn, useSyncExternalStore: (_, read) => read(),
    useLayoutEffect(fn) { if (!slot(false).current) { cells[cursor - 1].current = true; effects.push(fn); } },
  };
  const render = (state, fn, props) => {
    cells = state; cursor = 0;
    const tree = fn(props);
    for (const effect of effects.splice(0)) cleanups.push(effect());
    return tree;
  };
  runInNewContext(source, {
    TextEncoder, TextDecoder: class extends TextDecoder {
      decode(bytes) { reads.push(bytes.byteLength); return super.decode(bytes); }
    }, crypto: { subtle: { digest } },
    JSON: { stringify: JSON.stringify, parse(s) { if (s.includes('-body-')) decoded.push(s); return JSON.parse(s); } },
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = {
    connection: { generation }, workspaces: { list },
    remote: { $host: { isLoopback: true }, $mount() {}, tobkiriLocalHistory: {
      policy: async () => { if (policy) await policy; return { ok: true, value: 'read-only:' + 'a'.repeat(64) }; },
    } },
    on() {}, inject: (_, fn) => fn(ctx), remoteAccess: { whenAccess: (_, fn) => [...fn()] },
    contextMenus: { register: entry => { menu = entry; } },
    slots: { inject: (_, fn) => fn(), register: (_, component) => { overlay = component; } },
  };
  await plugin.apply(ctx);
  render(frame, overlay);
  const action = menu.resolve(item)[0];
  action.run();
  const view = () => {
    const node = render(frame, overlay);
    return node && render(panel, node.type, node.props);
  };
  view();
  await new Promise(resolve => setImmediate(resolve));
  const flatten = n => Array.isArray(n) ? n.flatMap(flatten) : n?.children ? [n, ...flatten(n.children)] : [n];
  const control = type => flatten(view()).find(n => n?.type === type || n?.props?.type === type)?.props;
  const data = new TextEncoder().encode(JSON.stringify(previewData()));
  return { generation, list, item, view, action, control, decoded, reads, data,
    text: () => flatten(view()).filter(x => typeof x === 'string').join(''),
    pick: (size = data.length, arrayBuffer = async () => data.buffer) =>
      control('file').onChange({ target: { files: [{ size, arrayBuffer }] } }),
    inspect: value => control('select').onChange({ target: { value } }),
    cleanup: () => cleanups.reverse().forEach(fn => fn?.()),
  };
}

test('preview-only: user selection supersedes a pending branch before any stale body is decoded', async () => {
  const wait = Promise.withResolvers();
  let first = true;
  const f = await previewScreen({ digest: async (...args) => {
    if (first) { first = false; await wait.promise; }
    return crypto.subtle.digest(...args);
  } });
  await f.pick();
  const previous = f.inspect('0');
  await f.inspect('1');
  wait.resolve(); await previous;
  assert.match(f.text(), /B-body-3/);
  assert.match(f.text(), /欠損 2 件/);
  assert.doesNotMatch(f.text(), /A-body-|sibling-body/);
  assert.equal(f.decoded.some(s => s.includes('A-body-')), false);
  f.cleanup();
});

test('preview-only: losing a generation hides a checked preview before any reset or reconnection', async () => {
  const f = await previewScreen();
  await f.pick(); await f.inspect('0');
  f.control('checkbox').onChange({ target: { checked: true } });
  assert.equal(f.control('checkbox').checked, true);
  await f.inspect('1');
  assert.equal(f.control('checkbox').checked, false);
  f.control('checkbox').onChange({ target: { checked: true } });
  f.generation.publish(undefined);
  assert.equal(!!f.view(), false);
  f.generation.publish({ id: 2 });
  f.action.run();
  assert.equal(!!f.view(), false);
  f.cleanup();
  assert.equal(f.generation.listeners.size + f.list.listeners.size, 0);
});

test('preview-only: workspace removal and immediate return cannot restore the prior selection', async () => {
  const f = await previewScreen();
  await f.pick(); await f.inspect('1');
  f.list.publish({ items: [{ ...f.item }] });
  assert.match(f.text(), /B-body-3/);
  f.list.publish({ items: [] });
  f.list.publish({ items: [f.item] });
  assert.equal(!!f.view(), false);
  f.cleanup();
});

test('preview-only: a delayed label from an older screen cannot enable the local picker', async () => {
  const wait = Promise.withResolvers();
  const f = await previewScreen({ policy: wait.promise });
  assert.equal(f.control('file'), undefined);
  f.generation.publish({ id: 2 });
  wait.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(!!f.control('file'), false);
  f.cleanup();
});

test('preview-only: cancelled selection stops even before effect disposal; late bytes are not decoded', async () => {
  const f = await previewScreen();
  let oversized = 0;
  await f.pick(16 * 1024 * 1024 + 1, () => { oversized++; });
  assert.equal(oversized, 0);
  assert.match(f.text(), /16 MiB/);
  const wait = Promise.withResolvers();
  const pending = f.pick(f.data.length, () => wait.promise);
  f.control('button').onClick();
  wait.resolve(f.data.buffer);
  await pending;
  assert.equal(!!f.view(), false);
  assert.equal(f.reads.length, 0);
  f.cleanup();
});
