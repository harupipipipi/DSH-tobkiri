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
