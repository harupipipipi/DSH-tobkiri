import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
let plugin;
runInNewContext(client, { AbortController, window: { __ModuleLoader__: {
  load({ id, factory }) {
    assert.equal(id, manifest.name);
    plugin = factory(name => { assert.equal(name, 'react'); return {}; });
  },
} } });

const item = (id, disabledReason) => ({ id, label: 'Item ' + id, disabledReason });
const page = (...ids) => ({ items: ids.map(id => item(id)) });
const json = value => JSON.parse(JSON.stringify(value));
function setup(mode = 'single', type = 'profile') {
  const log = [], done = [];
  const definition = { id: 'picker', label: 'Choose', action: 'use', source: 'list', mode,
    command: 'tb-select', surfaces: ['composer', 'settings'] };
  const source = { type, search: async () => page('a', 'b'), resolve: async ({ ids }) => page(...ids).items };
  const action = { source: 'list', type, mode, allowed: target => target === 'scope',
    commit: async request => { log.push(request); return true; } };
  const ports = { sources: new Map([['list', source]]), actions: new Map([['use', action]]) };
  let state;
  return {
    definition, source, action, ports, log, done,
    bind: () => plugin.bind(definition, ports),
    start(previous = []) {
      return this.bind().start('scope', previous, view => { state = view; }, value => done.push(value));
    },
    view: () => json(state),
  };
}

test('declarations bind only to an exact contributor-owned source, mode and operation', () => {
  for (const bad of [{ script: 'unused' }, { url: 'unused' }, { action: 'other' }, { source: 'other' },
    { mode: 'multiple' }, { command: 'model' }, { surfaces: ['other'] }]) {
    const f = setup();
    Object.assign(f.definition, bad);
    assert.throws(f.bind);
  }
  const f = setup();
  f.action.source = 'other';
  assert.throws(f.bind);
  f.action.source = 'list';
  f.action.type = 'branch';
  assert.throws(f.bind);
});

test('one controller returns only typed IDs for unrelated single and multiple catalogs', async () => {
  for (const [mode, type] of [['single', 'profile'], ['multiple', 'branch']]) {
    const f = setup(mode, type);
    const picker = f.start();
    await picker.search('');
    picker.toggle('a');
    picker.toggle('b');
    picker.toggle('unknown');
    await Promise.all([picker.submit(), picker.submit()]);
    const expected = mode === 'single' ? { mode, value: { type, id: 'b' } }
      : { mode, values: [{ type, id: 'a' }, { type, id: 'b' }] };
    assert.deepEqual(json(f.done), [expected]);
    assert.equal(f.log.length, 1);
    assert.equal(f.log[0].target, 'scope');
    assert.deepEqual(json(f.log[0].value), expected);
    assert.ok(Object.isFrozen(f.log[0].value));
  }
});

test('late pages, including sources ignoring abort, cannot resurrect old results', async () => {
  const f = setup('multiple');
  let slow, oldSignal;
  f.source.search = async ({ query, cursor, signal }) => {
    if (query === 'new') return page('z');
    if (!cursor) return { ...page('a'), next: 'page-2' };
    assert.equal(cursor, 'page-2');
    oldSignal = signal;
    return new Promise(resolve => { slow = resolve; });
  };
  const p = f.start();
  await p.search('old');
  p.toggle('a');
  const request = p.next();
  await p.search('new');
  assert.ok(oldSignal.aborted);
  slow(page('b'));
  await request;
  assert.deepEqual(f.view().items.map(i => i.id), ['z']);
  p.toggle('z');
  await p.submit();
  assert.deepEqual(json(f.done[0].values).map(i => i.id), ['a', 'z']);
});

test('rechecks permission and exact entities after waiting; new disabled reasons and mismatches fail closed', async () => {
  for (const change of ['revoked', 'missing', 'disabled', 'renamed', 'wrong-id', 'duplicate']) {
    const f = setup();
    let permitted = true;
    f.action.allowed = () => permitted;
    f.source.resolve = async () => {
      if (change === 'revoked') permitted = false;
      return {
        revoked: [item('a')], missing: [], disabled: [item('a', 'archived')],
        renamed: [{ id: 'a', label: 'renamed' }], 'wrong-id': [item('b')], duplicate: [item('a'), item('a')],
      }[change];
    };
    const p = f.start([item('b')]);
    await p.search('');
    p.toggle('a');
    await p.submit();
    assert.equal(f.log.length, 0);
    assert.equal(f.view().phase, 'error');
    assert.equal(f.view().selected[0].id, 'b');
  }
});

test('failed load can retry; disabled rows cannot be picked and failed actions restore the previous selection', async () => {
  const f = setup();
  let attempt = 0;
  f.source.search = async () => {
    if (!attempt++) throw new Error('not shown');
    return { items: [item('a'), item('b'), item('c', 'locked')] };
  };
  f.action.commit = async () => { throw new Error('not shown'); };
  const p = f.start([item('b')]);
  await p.search('');
  assert.equal(f.view().phase, 'error');
  await p.retry();
  p.toggle('c');
  assert.equal(f.view().selected[0].id, 'b');
  p.toggle('a');
  await p.submit();
  assert.equal(f.view().selected[0].id, 'b');
  assert.doesNotMatch(f.view().message, /not shown/);
  assert.deepEqual(f.done, []);
});

test('aborting an in-flight validation prevents the callback', async () => {
  const f = setup();
  let finish;
  f.source.resolve = () => new Promise(resolve => { finish = resolve; });
  const p = f.start();
  await p.search('');
  p.toggle('a');
  const saving = p.submit();
  p.cancel();
  finish([item('a')]);
  await saving;
  assert.deepEqual(f.done, [null]);
  assert.equal(f.log.length, 0);
});

test('limits and duplicate cursors fail before unsafe or unbounded data are rendered', async () => {
  for (const items of [[item('a'), item('a')], [item('')], [item('x'.repeat(257))],
    [item('a', {})], Array.from({ length: 26 }, (_, i) => item(String(i)))]) {
    const f = setup();
    f.source.search = async () => ({ items });
    const p = f.start();
    await p.search('');
    assert.equal(f.view().phase, 'error');
    assert.deepEqual(f.view().items, []);
  }
  const f = setup();
  f.source.search = async ({ cursor }) => ({ ...page(cursor ? 'b' : 'a'), next: 'same' });
  const p = f.start();
  await p.search('');
  await p.next();
  assert.equal(f.view().phase, 'error');
});
