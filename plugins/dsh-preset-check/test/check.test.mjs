import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';
import { describe, candidate, digest, Refusal } from '../lib/check.js';

const local = {
  id: 'local-review', name: 'Reviewer', description: 'Before', order: 10,
  plugins: [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Respond briefly' } },
    { id: 'skill', name: '@deepseek-ai/dsh-tool-skill', config: { excludedSkills: ['already-off'] } },
    { id: 'files', name: '@deepseek-ai/dsh-tool-fs', config: { readImage: false, write: false } },
  ],
};
const edit = {
  name: 'Reviewer', description: 'After', prefix: 'Show the difference', suffix: '',
  exclude: ['extra-skill'], disable: ['edit'],
};
const probe = { skill: 'extra-skill', fileTool: 'applyPatch' };

test('literal proposal: isolated candidate, additions only to exclusions, dependent switch resolved', () => {
  const hash = digest(local);
  const { next, changes, test } = candidate(local, edit, probe);
  assert.equal(digest(local), hash);
  assert.deepEqual(changes.map(c => c.field), ['description', 'prefix', 'excluded', 'fileTools']);
  assert.deepEqual(changes[2].after, ['already-off', 'extra-skill']);
  assert.deepEqual(changes[3].before, ['read', 'edit', 'applyPatch']);
  assert.deepEqual(changes[3].after, ['read']);
  assert.deepEqual(test, { skillExcluded: true, toolDeclared: false });
  assert.equal(next.order, 10);
  assert.notEqual(next.plugins[2].config, local.plugins[2].config);
});

test('no change carries no false difference or model result', () => {
  const base = { id: 'local-blank', plugins: [] };
  const out = candidate(base, { name: '', description: '', prefix: null, suffix: null, exclude: [], disable: [] },
    { skill: '', fileTool: '' });
  assert.deepEqual(out.next, base);
  assert.deepEqual(out.changes, []);
  assert.deepEqual(out.test, { skillExcluded: null, toolDeclared: null });
  assert.throws(() => candidate(base, edit, probe), Refusal);
});

test('control data, expressions and unsupported declarations never enter the editor', () => {
  for (const modify of [
    x => { x.id = 'standard'; }, x => { x.extra = true; },
    x => { x.plugins[0].config.complete = true; }, x => { x.plugins[0].config.includeRuntimeContext = false; },
    x => { x.plugins[0].config.prefix = { __jsExpr: 'opaque' }; },
    x => { x.plugins[0].config.prefix = '!!js opaque'; }, x => { x.plugins[1].disabled = false; },
    x => { x.plugins[2].config.write = 'false'; }, x => { x.plugins[2].name = 'custom'; },
    x => { x.plugins[1].id = 'persona'; }, x => { x.plugins[1].config.excludedSkills = ['Bad Name']; },
    x => { x.plugins[2].config.path = 'unexpected'; }, x => { x.description = 'secret: synthetic'; },
  ]) {
    const source = structuredClone(local);
    modify(source);
    assert.throws(() => describe(source), Refusal);
  }
});

test('no raw configuration import, self-approval, model change or execution policy knobs', () => {
  for (const change of [
    { approved: true }, { approved_by: 'client' }, { policy: 'other' }, { plugins: [] }, { model: 'custom' },
    { disable: ['write'] }, { disable: ['unknown'] }, { enable: ['readImage'] }, { id: 'other' },
    { exclude: ['already-off'] }, { exclude: ['extra', 'extra'] }, { exclude: Array(70).fill('extra') },
    { prefix: '' }, { prefix: '{{template}}' }, { suffix: '\u202Etest' }, { name: 'a'.repeat(97) },
  ]) assert.throws(() => candidate(local, { ...edit, ...change }, probe), Refusal);
  for (const change of [{ text: 'input' }, { fileTool: 'unknown' }, { skill: 'not a skill' }]) {
    assert.throws(() => candidate(local, edit, { ...probe, ...change }), Refusal);
  }
});

test('every switch subset stays within its original effective file-tool set', () => {
  const keys = ['read', 'readImage', 'write', 'edit', 'applyPatch'];
  for (let n = 0; n < 32; n++) {
    const source = structuredClone(local);
    source.plugins[2].config = Object.fromEntries(keys.map((k, i) => [k, Boolean(n & (1 << i))]));
    const allowed = describe(source).fileTools;
    for (let subset = 0; subset < (1 << allowed.length); subset++) {
      const disable = allowed.filter((k, i) => subset & (1 << i));
      const { next } = candidate(source, { ...edit, disable }, probe);
      assert.deepEqual(describe(next).fileTools, allowed.filter(k => !disable.includes(k)));
    }
  }
});

// Render just the checked-in settings module with in-memory hook slots. Every
// request, confirmation and download is a local double, not a browser or DSH.
async function panel() {
  const ui = { calls: [], downloads: [], confirm: false,
    rows: ['a', 'b'].map(id => ({ rowId: id, presetId: 'preset-' + id, version: id.repeat(64) })) };
  const hooks = [], effects = [];
  let i, module, slot;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const key = i++;
      if (!(key in hooks)) hooks[key] = initial;
      return [hooks[key], value => { hooks[key] = value; }];
    },
    useRef: value => (hooks[i++] ??= { current: value }),
    useEffect(fn) { if (!hooks[i++]) { hooks[i - 1] = true; effects.push(fn); } },
  };
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: spec => { module = spec; } }, confirm: () => ui.confirm },
    AbortController, Blob, URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    document: { createElement: () => ({ click() { ui.downloads.push(this.download); } }) },
    setTimeout: fn => fn(),
    async fetch(_, request) {
      const p = JSON.parse(request.body);
      ui.calls.push(p);
      const origin = p.origin ?? ui.rows.find(r => r.rowId === p.rowId);
      const base = { name: 'Same', description: 'Before', prefix: null, suffix: null, excluded: null, fileTools: null };
      const value = p.op === 'list' ? { rows: ui.rows } : p.op === 'load' ? { origin, base } :
        p.op === 'test' ? { receipt: 'c'.repeat(64), test: { skillExcluded: null, toolDeclared: null },
          changes: [{ field: 'description', before: base.description, after: p.draft.description }] } :
          { report: { origin, receipt: p.receipt, applied: false } };
      if (ui.hold === p.op) await new Promise(resolve => { ui.release = resolve; }); // ignore abort
      return { ok: p.op !== ui.fail, json: async () => value };
    },
  });
  module.factory(() => react).apply({
    remote: { $host: { isLoopback: true } }, remoteAccess: { whenAccess: (_, cb) => cb() },
    slots: { inject: (_, cb) => cb(), register: (_, cb) => { slot = cb; } },
  });
  const page = slot();
  const walk = n => n?.type ? [n, ...n.children.flatMap(walk)] : [];
  function render() {
    i = 0;
    const nodes = walk(page.type(page.props));
    for (const effect of effects.splice(0)) effect();
    return nodes;
  }
  ui.button = label => render().find(n => n.type === 'button' && n.children[0] === label)?.props;
  ui.field = label => render().find(n => n.props['aria-label'] === label)?.props;
  ui.choose = value => ui.field('プロファイルの定義').onChange({ target: { value } });
  render(); await tick();
  ui.choose('a');
  await ui.button('読み込む').onClick();
  ui.field('説明').onChange({ target: { value: 'Draft A' } });
  await ui.button('変更案を検証').onClick();
  assert.ok(ui.button('差分 JSON を書き出す'));
  return ui;
}

test('selection changes discard the receipt, not the draft, even after switching back', async () => {
  const ui = await panel();
  const original = ui.button('差分 JSON を書き出す');
  ui.choose('b');
  assert.equal(ui.button('差分 JSON を書き出す'), undefined);
  assert.equal(ui.button('変更案を検証').disabled, true);
  await ui.button('読み込む').onClick(); // decline to discard
  assert.equal(ui.calls.at(-1).op, 'test');
  ui.confirm = true; ui.fail = 'load';
  await ui.button('読み込む').onClick();
  assert.equal(ui.field('説明').value, 'Draft A');
  ui.choose('a');
  await original.onClick();
  assert.equal(ui.downloads.length, 0);
  await ui.button('変更案を検証').onClick();
  await ui.button('差分 JSON を書き出す').onClick();
  assert.equal(ui.downloads.length, 1);
  assert.match(ui.downloads[0], /preset-a/);
});

test('a refreshed list with identical labels but a new generation cannot inherit the draft result', async () => {
  const ui = await panel();
  ui.rows = [{ ...ui.rows[0], version: 'd'.repeat(64) }, ui.rows[1]];
  await ui.button('一覧更新').onClick();
  assert.equal(ui.field('説明').value, 'Draft A');
  assert.equal(ui.field('プロファイルの定義').value, '');
  ui.choose('a');
  assert.equal(ui.button('変更案を検証').disabled, true);
  assert.equal(ui.button('差分 JSON を書き出す'), undefined);
  ui.confirm = true;
  await ui.button('読み込む').onClick();
  assert.equal(ui.calls.at(-1).origin.version, 'd'.repeat(64));
  assert.equal(ui.field('説明').value, 'Before');
  assert.equal(ui.button('変更案を検証').disabled, false);
});

test('even late responses ignoring abort cannot replace a draft, show a result or download after A/B/A', async () => {
  for (const [op, title] of [['load', '読み込む'], ['test', '変更案を検証'], ['export', '差分 JSON を書き出す']]) {
    const ui = await panel();
    ui.confirm = true; ui.hold = op;
    const pending = ui.button(title).onClick();
    ui.choose('b'); ui.choose('a');
    ui.release(); await pending;
    assert.equal(ui.field('説明').value, 'Draft A', op);
    assert.equal(ui.button('差分 JSON を書き出す'), undefined, op);
    assert.equal(ui.downloads.length, 0, op);
  }
});
