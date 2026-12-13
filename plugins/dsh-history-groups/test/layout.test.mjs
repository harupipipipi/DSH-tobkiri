import assert from 'node:assert/strict';
import test from 'node:test';
let api;
globalThis.window = { __ModuleLoader__: { load(row) { api = row.factory(() => ({})).layout; } } };
await import('../lib/client.js');
delete globalThis.window;
const { change, decode, encode, read, same, Draft, flatten, sessionKey, eligible } = api;
const a = 'g:' + 'a'.repeat(32), b = 'g:' + 'b'.repeat(32), c = 'g:' + 'c'.repeat(32);
const x = await sessionKey('thread-x'), y = await sessionKey('thread-y'), z = await sessionKey('thread-z');
const group = (id, name, parent = null) => ({ id, name, parent });
const rows = [group(a, 'School'), group(b, 'Math', a), { id: x, parent: b }, { id: y, parent: b }, { id: z, parent: b }];
const snap = (layout, revision = 0) => ({ status: 'ready', writable: true, revision, value: { layout } });
const getIds = values => values.map(n => n.id);
function mockForm(initial) {
  let value = initial;
  return {
    getSnapshot: () => value,
    async mutate(ops, version) {
      assert.equal(ops.length, 1);
      assert.equal(ops[0].op, 'set');
      assert.deepEqual(ops[0].path, ['layout']);
      if (value.revision !== version) return false;
      value = snap(ops[0].value, version + 1);
      return true;
    },
  };
}

test('create, rename, nest, promote, relocate and detach across serialized reloads', () => {
  let data = change([], { kind: 'create', id: a, parent: null, name: ' A ' });
  data = change(data, { kind: 'create', id: b, parent: null, name: 'B' });
  data = change(data, { kind: 'rename', id: a, name: '学校' });
  data = change(data, { kind: 'place', id: b, parent: a });
  data = change(data, { kind: 'place', id: x, parent: b });
  assert.deepEqual(decode(encode(data, 4)).items, [group(a, '学校'), group(b, 'B', a), { id: x, parent: b }]);
  data = change(data, { kind: 'place', id: b, parent: null });
  data = change(data, { kind: 'place', id: x, parent: a });
  data = change(data, { kind: 'release', id: x });
  assert.deepEqual(data, [group(a, '学校'), group(b, 'B')]);
});

test('hidden entries retain their slots during reorder, title refresh, search and arrival', () => {
  const names = new Map([[x, { title: 'ABC one' }], [y, { title: 'hidden' }], [z, { title: 'ABC two' }]]);
  const filtered = flatten(rows, names, 'ＡＢＣ');
  assert.deepEqual(getIds(filtered), [a, b, x, z]);
  const moved = change(rows, { kind: 'swap', id: x, other: z });
  assert.deepEqual(getIds(moved), [a, b, z, y, x]);
  names.delete(y);
  names.set('s:' + 'd'.repeat(64), { title: 'not placed' });
  names.set(x, { title: 'Renamed' });
  assert.deepEqual(getIds(flatten(moved, names, '')), [a, b, z, x]);
  names.set(y, { title: 'returned' });
  assert.deepEqual(getIds(flatten(moved, names, '')), [a, b, z, y, x]);
  assert.deepEqual(getIds(rows), [a, b, x, y, z]);
});

test('folder removal promotes direct children, never addresses a real Project', () => {
  const promoted = change(rows, { kind: 'remove', id: b });
  assert.deepEqual(promoted.slice(1), [x, y, z].map(id => ({ id, parent: a })));
  assert.deepEqual(change(promoted, { kind: 'remove', id: a }), []);
  assert.deepEqual(change(rows, { kind: 'remove', id: a }), [group(b, 'Math'), ...rows.slice(2)]);
  assert.deepEqual(getIds(change([group(a, 'A'), group(c, 'C')], { kind: 'swap', id: a, other: c })), [c, a]);
});

test('reject cycles, duplicate IDs, missing parents, spoofed identifiers and extra data', () => {
  assert.throws(() => change(rows, { kind: 'place', id: a, parent: b }));
  assert.throws(() => change(rows, { kind: 'place', id: x, parent: null }));
  assert.throws(() => change(rows, { kind: 'swap', id: x, other: a }));
  assert.throws(() => change(rows, { kind: 'create', id: c, parent: null, name: 'ＳＣＨＯＯＬ' }));
  const deep = Array.from({ length: 9 }, (_, i) => 'g:' + i.toString(16).repeat(32));
  assert.throws(() => encode(deep.map((id, i) => group(id, 'Group', deep[i - 1] ?? null)), 1));
  for (const invalid of [[...rows, rows[0]], [group(a, 'X', b)], [group(a, ' ')], [{ id: x, parent: null }],
    [group(a, 'X'), { id: x, parent: a, content: 'private' }], [group('__proto__', 'X')], Array(513).fill(null)]) {
    assert.throws(() => encode(invalid, 1));
  }
});

test('failure is not a save, export has no message, title, raw ID or project, then retry + undo', async () => {
  const form = mockForm(snap(undefined));
  const draft = new Draft(read(form.getSnapshot()));
  draft.edit(rows);
  for (const mutate of [() => false, () => true, () => { throw Error('write failure'); }]) {
    assert.equal(await draft.save({ ...form, mutate }), false);
    assert.ok(draft.dirty);
    assert.match(draft.error, /未保存/);
    assert.equal(draft.items, rows);
  }
  assert.doesNotMatch(draft.export(), /thread-|message|title|content|project|cwd/i);
  assert.equal(await draft.save(form), true);
  assert.equal(draft.dirty, false);
  draft.undo();
  assert.ok(draft.dirty);
  assert.equal(await draft.save(form), true);
  assert.deepEqual(read(form.getSnapshot()).doc, { schema: 1, version: 2, items: [] });
});

test('stale windows keep local edits, explicit adopt or rebase is required', async () => {
  const form = mockForm(snap(encode(rows, 4), 10));
  const one = new Draft(read(form.getSnapshot())), two = new Draft(read(form.getSnapshot()));
  one.edit(change(rows, { kind: 'release', id: x }));
  two.edit(change(rows, { kind: 'release', id: y }));
  assert.equal(await one.save(form), true);
  assert.equal(same(two.base, read(form.getSnapshot())), false);
  assert.equal(await two.save(form), false);
  assert.equal(two.dirty, true);
  assert.deepEqual(getIds(two.items), [a, b, x, z]);
  two.rebase(read(form.getSnapshot()));
  assert.equal(await two.save(form), true);
  one.load(read(form.getSnapshot()));
  assert.equal(one.history.length, 0);
  assert.deepEqual(getIds(one.items), [a, b, x, z]);
  assert.equal(one.base.doc.version, 6);
});

test('a write racing a newer version fails its server fence, not just a client-side check', async () => {
  const form = mockForm(snap(undefined));
  const one = new Draft(read(form.getSnapshot())), two = new Draft(read(form.getSnapshot()));
  one.edit(rows); two.edit([group(c, 'Other')]);
  const stale = { ...form, getSnapshot: () => snap(undefined) };
  await one.save(form);
  assert.equal(await two.save(stale), false);
  assert.equal(two.dirty, true);
  assert.deepEqual(read(form.getSnapshot()).doc.items, rows);
});

test('malformed storage cannot be implicitly reset; recovery, discard and explicit reset stay separate', async () => {
  for (const raw of ['{', '', 'null', null, 0, {}, '{"schema":2,"version":1,"items":[]}']) {
    const form = mockForm(snap(raw));
    const draft = new Draft(read(form.getSnapshot()));
    assert.equal(draft.items, null);
    assert.equal(await draft.save(form), false);
    assert.equal(form.getSnapshot().value.layout, raw);
    draft.edit(decode(encode(rows, 8)).items);
    draft.undo();
    assert.equal(draft.items, null);
    draft.edit([]);
    assert.equal(await draft.save(form), true);
  }
  assert.equal(read({ status: 'unavailable' }), null);
});

test('only currently listed non-archived, nonblank, authorized summaries can be opened', () => {
  const list = { phase: 'ready', ids: ['a'], byId: { a: { id: 'a' }, b: { id: 'b' } } };
  const ws = { phase: 'ready', state: 'idle', archivedSessionIds: [] };
  assert.ok(eligible(list, ws, 'a'));
  assert.equal(eligible(list, ws, 'b'), false);
  assert.equal(eligible(list, { ...ws, archivedSessionIds: ['a'] }, 'a'), false);
  assert.equal(eligible(list, { ...ws, state: 'error' }, 'a'), false);
  list.byId.a.blank = true;
  assert.equal(eligible(list, ws, 'a'), false);
});
