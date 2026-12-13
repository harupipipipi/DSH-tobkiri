import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '../lib/check.js';

// Use the Host's installed validators, not a permissive mock schema. A bare
// source checkout still runs check.test.mjs without installing DSH.
const enabled = process.env.DSH_PRESET_CHECK_HOST === '1';
const host = enabled ? test : test.skip;
const { inspect, apply } = enabled ? await import('../lib/index.js') : {};
const { stringifyEntryYaml } = enabled ? await import('@deepseek-ai/cordis-plugin-include') : {};

function fixture() {
  const source = {
    id: 'local-example', name: 'Example', description: 'Original',
    plugins: [
      { id: 'words', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Before' } },
      { id: 'skills', name: '@deepseek-ai/dsh-tool-skill', config: { excludedSkills: ['old'] } },
      { id: 'files', name: '@deepseek-ai/dsh-tool-fs', config: { write: false } },
    ],
  };
  const row = {
    inserted: true, override: {}, inherited: structuredClone(source),
    entry: { options: { id: 'owner-row', name: '@deepseek-ai/dsh-agent-preset', config: source },
      fiber: { state: 2 }, disabled: false },
  };
  const doc = { agentPreset: source.id, name: source.name, description: source.description,
    content: stringifyEntryYaml(source.plugins, { lineWidth: -1 }) };
  const current = { id: source.id };
  const writes = [];
  const trap = () => { writes.push('called'); assert.fail('unexpected mutation'); };
  const ctx = {
    configEditor: { documentPath: '/synthetic/profile-a/cordis.patch.yml',
      configuration: () => [{ ...row, inherited: structuredClone(row.inherited) }], edit: trap },
    agentPresets: { list: async () => [current], resolve: async () => current,
      readDocument: async () => doc, register: trap, select: trap },
  };
  return { ctx, row, source, current, doc, writes };
}
async function selection(ctx) {
  const { rows } = await inspect(ctx, { op: 'list' });
  return { op: 'load', origin: rows[0] };
}
async function proposal(ctx) {
  const { base, origin } = await inspect(ctx, await selection(ctx));
  const draft = { name: base.name, description: 'After', prefix: 'New instruction',
    suffix: base.suffix, exclude: ['one-extra'], disable: ['edit'] };
  return { op: 'test', origin, draft, probe: { skill: 'one-extra', fileTool: 'applyPatch' } };
}

host('actual preset + child schemas; export is a static review, not a registered definition', async () => {
  const { ctx, row, writes } = fixture();
  const original = structuredClone(row);
  const { origin } = await selection(ctx);
  assert.match(origin.version, /^[a-f0-9]{64}$/);
  assert.deepEqual(origin, { rowId: 'owner-row', presetId: 'local-example', version: origin.version });
  const body = await proposal(ctx);
  const result = await inspect(ctx, body);
  assert.deepEqual(result.test, { skillExcluded: true, toolDeclared: false });
  assert.deepEqual(result.changes.map(c => c.field), ['description', 'prefix', 'excluded', 'fileTools']);
  const { report } = await inspect(ctx, { ...body, op: 'export', receipt: result.receipt });
  assert.equal(report.applied, false);
  assert.equal(report.modelCalls, 0);
  assert.equal(report.toolCalls, 0);
  assert.equal('plugins' in report, false);
  assert.deepEqual(report.origin, body.origin);
  assert.deepEqual(row, original);
  assert.deepEqual(writes, []);
});

host('bundled, overridden, inactive, broken and mismatched rows cannot supply a draft', async () => {
  for (const invalidate of [
    f => { f.row.inserted = false; },
    f => { f.row.override = { description: 'Elsewhere' }; },
    f => { f.row.entry.disabled = true; },
    f => { f.row.entry.fiber.state = 0; },
    f => { f.source.id = f.row.inherited.id = f.current.id = f.doc.agentPreset = 'standard'; },
    f => { f.row.inherited.name = 'Changed on disk'; },
    f => { f.current.broken = 'Unavailable'; },
  ]) {
    const f = fixture();
    const load = await selection(f.ctx);
    invalidate(f);
    assert.deepEqual(await inspect(f.ctx, { op: 'list' }), { rows: [] });
    await assert.rejects(inspect(f.ctx, load), Refusal);
  }
  for (const key of ['name', 'description', 'agentPreset', 'content']) {
    const f = fixture();
    f.doc[key] = 'Different registry version';
    await assert.rejects(inspect(f.ctx, await selection(f.ctx)), Refusal);
  }
  const f = fixture();
  f.ctx.agentPresets.resolve = async () => { f.row.inserted = false; return f.current; };
  await assert.rejects(inspect(f.ctx, await selection(f.ctx)), Refusal);
});

host('revalidate on export: stale definition, changed probe, edit and zero-diff remain unexportable', async () => {
  const { ctx, row, source, doc, writes } = fixture();
  const body = await proposal(ctx);
  const { receipt } = await inspect(ctx, body);
  const out = { ...body, receipt, op: 'export' };
  for (const change of [
    { receipt: '' }, { probe: { ...body.probe, skill: 'other' } },
    { draft: { ...body.draft, name: 'Other' } },
    { origin: { ...body.origin, version: 'outdated' } },
  ]) await assert.rejects(inspect(ctx, { ...out, ...change }), Refusal);
  const same = { ...body, draft: { ...body.draft, description: 'Original', prefix: 'Before', exclude: [], disable: [] } };
  const preview = await inspect(ctx, same);
  assert.equal(preview.changes.length, 0);
  await assert.rejects(inspect(ctx, { ...same, receipt: preview.receipt, op: 'export' }), Refusal);
  row.inherited.description = source.description = doc.description = 'Concurrent change';
  await assert.rejects(inspect(ctx, out), /元版/);
  assert.equal(source.description, 'Concurrent change');
  assert.deepEqual(writes, []);
});

host('identical input cannot carry a receipt across observed row, fiber or profile generations', async () => {
  for (const change of [
    f => { f.row.entry = structuredClone(f.row.entry); },
    f => { f.row.entry.fiber = { state: 2 }; },
    f => { f.ctx.configEditor.documentPath = '/synthetic/profile-b/cordis.patch.yml'; },
    async f => {
      f.row.entry.disabled = true;
      assert.deepEqual(await inspect(f.ctx, { op: 'list' }), { rows: [] });
      f.row.entry.disabled = false;
    },
    async f => {
      f.current.broken = 'Unavailable';
      assert.deepEqual(await inspect(f.ctx, { op: 'list' }), { rows: [] });
      delete f.current.broken;
    },
    async f => {
      const selected = await selection(f.ctx);
      f.current.broken = 'Unavailable';
      await assert.rejects(inspect(f.ctx, selected), /元版/);
      delete f.current.broken;
    },
  ]) {
    const f = fixture();
    const load = await selection(f.ctx);
    const body = await proposal(f.ctx);
    const { receipt } = await inspect(f.ctx, body);
    await change(f);
    await assert.rejects(inspect(f.ctx, load), /元版/);
    await assert.rejects(inspect(f.ctx, { ...body, op: 'export', receipt }), /元版/);
    const fresh = await proposal(f.ctx);
    assert.deepEqual(fresh.draft, body.draft);
    assert.notEqual(fresh.origin.version, body.origin.version);
    await assert.rejects(inspect(f.ctx, { ...fresh, op: 'export', receipt }), /再検証/);
    const next = await inspect(f.ctx, fresh);
    const out = await inspect(f.ctx, { ...fresh, op: 'export', receipt: next.receipt });
    assert.equal(out.report.applied, false);
    assert.doesNotMatch(JSON.stringify(out), /synthetic|cordis\.patch/);
    assert.deepEqual(f.writes, []);
  }
});

host('reject replacement during a read, ambiguous ownership and cross-context replay', async () => {
  const f = fixture(), other = fixture();
  const load = await selection(f.ctx);
  const body = await proposal(f.ctx);
  const { receipt } = await inspect(f.ctx, body);
  const out = { ...body, op: 'export', receipt };
  await assert.rejects(inspect(other.ctx, out), /元版/);
  f.ctx.agentPresets.resolve = async () => { f.row.entry.fiber = { state: 2 }; return f.current; };
  await assert.rejects(inspect(f.ctx, out), /元版/);
  await assert.rejects(inspect(f.ctx, load), /元版/);
  const duplicate = structuredClone(f.row);
  duplicate.entry.options.id = 'other-row';
  f.ctx.configEditor.configuration = () => [f.row, duplicate];
  assert.deepEqual((await inspect(f.ctx, { op: 'list' })).rows, []);
  assert.deepEqual([...f.writes, ...other.writes], []);
});

host('exact same-origin POST only; unknown authority and oversized data refused, responses not cached', async () => {
  const { ctx, writes } = fixture();
  const load = await selection(ctx);
  let route;
  ctx.connection = { fetch: { register(value) { route = value; } } };
  ctx.effect = fn => fn();
  apply(ctx);
  assert.equal(route.path, '/api/tobkiri-preset-check');
  assert.deepEqual(route.methods, ['POST']);
  const run = (body, headers = {}, query = '') => route.fetch(new Request('http://localhost:12123' + route.path + query, {
    method: 'POST', headers: { host: 'localhost:12123', origin: 'http://localhost:12123',
      'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-tobkiri-preset-check': '1', ...headers },
    body: JSON.stringify(body),
  }));
  const ok = await run(load);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  for (const headers of [
    { origin: 'http://localhost:12124' }, { 'sec-fetch-site': 'cross-site' },
    { host: 'example.invalid', origin: 'http://example.invalid' }, { 'x-tobkiri-preset-check': '' },
  ]) assert.equal((await run(load, headers)).status, 403);
  assert.equal((await run(load, {}, '?other=1')).status, 403);
  for (const body of [
    { ...load, approved_by: 'client' }, { ...load, policy: 'new' }, { ...load, plugins: [] },
    { op: 'load', rowId: load.origin.rowId }, { ...load, rowId: 'a'.repeat(49153) }, { op: 'apply' }, null,
  ]) {
    const response = await run(body);
    assert.equal(response.status, 409);
    assert.deepEqual(Object.keys(await response.json()), ['error']);
  }
  assert.deepEqual(writes, []);
});
