import test from 'node:test';
import assert from 'node:assert/strict';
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
