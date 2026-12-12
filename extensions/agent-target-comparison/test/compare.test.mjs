import test from 'node:test';
import assert from 'node:assert/strict';
import { createReader } from '../lib/compare.js';
import contract from '../lib/client.cjs';

const choice = { kind: 'preset', id: 'standard' };
const route = { kind: 'model', provider: 'offline', id: 'standard' };
const denied = { kind: 'unknown' };
const forbidden = () => { throw Error('PRIVATE'); };
function workflow() {
  const result = (kind, ...keys) => ({
    properties: { kind: { const: kind }, ...Object.fromEntries(keys.map(k => [k, {}])) }, required: ['kind', ...keys],
  });
  return {
    name: 'workflow', parameters: { required: ['script', 'meta'], properties: {
      script: { type: 'string' }, args: { type: 'object' }, run_in_background: { type: 'boolean' },
      meta: { type: 'object', required: ['name', 'description'], properties: { name: {}, description: {} } },
    } },
    output: { schema: { oneOf: [result('background', 'jobId', 'runId'),
      result('foreground', 'runId', 'agentsStarted', 'result')] }, render: forbidden },
    get execute() { return forbidden(); }, get description() { return forbidden(); },
  };
}
function fixture() {
  const s = {
    live: {}, snapshots: 0, retains: 0, releases: 0, root: [workflow(), { name: 'PRIVATE' }],
    other: [{ name: 'run_code' }], owner: 'owner', acl: true, access: true, mode: 'read-only',
    selection: { provider: 'offline', model: 'standard' }, after: () => {},
  };
  s.candidate = s.live;
  const session = { header: { id: 's', isSeeded: false }, inheritedEventCount: 0, seq: 6, get events() { return forbidden(); } };
  const agent = { id: 's', session, ctx: {}, model: { current: () => s.selection, select: forbidden } };
  const workspace = { id: 'w', sessionIds: ['s'], getSessionHeaders: () => [session.header] };
  const ctx = {
    invocation: { peer: { principal: { get kind() { return s.owner; } } } },
    remoteAccess: { allows: a => a.kind === 'workspace' ? s.acl : s.access },
    workspaceRegistry: { archivedSessionIds: [], list: () => [workspace] },
    sessions: { get: () => session }, agents: { get: () => agent },
    permissionPresets: { current: () => s.mode },
    tools: { getAll(scope) { s.snapshots++; return scope === agent ? s.root : s.other; } },
    agentPresets: {
      list: async () => [{ id: 'standard', get description() { return forbidden(); } },
        { id: 'x', broken: 'PRIVATE' }, { id: 'bad\nname' }],
      composedPreset: () => 'standard',
      async acquireScope(id) {
        if (id !== 'standard') throw Error('PRIVATE');
        const key = s.candidate;
        s.after(++s.retains);
        return { key, async [Symbol.asyncDispose]() { s.releases++; } };
      },
      readDocument: forbidden, select: forbidden, composeFrom: forbidden, mount: forbidden,
    },
    get llm() { return forbidden(); }, get workflowEngine() { return forbidden(); },
  };
  const inspect = createReader(() => s.live);
  const read = (ref = choice) => inspect(ctx, 's', 5, ref);
  return { ctx, s, session, read };
}

test('same ID never coerces a model to a preset; roster has no diagnostics, tool query or lease', async () => {
  const { s, read } = fixture();
  assert.deepEqual(await read(null), { kind: 'roster', last: 5, model: route, choices: [choice] });
  for (const ref of [route, 'standard', { ...choice, script: 'PRIVATE' }, { ...choice, id: '' }]) {
    assert.deepEqual(await read(ref), denied);
  }
  assert.equal(s.snapshots + s.retains, 0);
});
test('retained generation, counts not private names, no content, permission or execution transfer', async () => {
  const { s, read } = fixture();
  const a = await read();
  assert.deepEqual(a.model, route);
  assert.deepEqual(a.target, choice);
  assert.equal(a.from, a.to);
  assert.deepEqual(a.removed, { count: 2, names: ['workflow'] });
  assert.deepEqual(a.added, { count: 1, names: ['run_code'] });
  assert.equal(a.here, 'both');
  assert.equal(a.there, null);
  assert.equal(a.permission, 'read-only');
  assert(!JSON.stringify(a).includes('PRIVATE'));
  assert.deepEqual(a, await read());
  s.candidate = {};
  const b = await read();
  assert.notEqual(a.to, b.to);
  assert.equal(a.from, b.from);
  assert.equal(s.retains, 6);
  assert.equal(s.releases, 6);
});
test('no authority from a tool name or partial input and output shapes', async () => {
  const { s, read } = fixture();
  const t = workflow();
  s.other = [t];
  delete t.parameters.properties.run_in_background;
  assert.equal((await read()).there, 'foreground');
  t.output.schema.oneOf[1].required.pop();
  assert.equal((await read()).there, 'other');
  s.other = [{ name: 'workflow' }];
  assert.equal((await read()).there, 'other');
  s.other.push(workflow());
  assert.deepEqual(await read(), denied);
  assert.equal(s.releases, s.retains);
});
test('deny non-owner, narrow ACL, inherited, inactive, stale and ambiguous sessions before retaining', async () => {
  for (const mutate of [
    ({ s }) => { s.owner = 'guest'; }, ({ s }) => { s.acl = false; }, ({ s }) => { s.access = false; },
    ({ session }) => { session.seq++; }, ({ session }) => { session.header.isSeeded = true; },
    ({ session }) => { session.header.origin = 'subagent'; }, ({ session }) => { session.inheritedEventCount++; },
    ({ session }) => { session.header.parentSession = 'private'; },
    ({ ctx }) => { ctx.agents.get = () => undefined; },
    ({ ctx }) => { ctx.workspaceRegistry.archivedSessionIds.push('s'); },
    ({ ctx }) => { const w = ctx.workspaceRegistry.list()[0]; ctx.workspaceRegistry.list = () => [w, w]; },
    ({ ctx }) => { ctx.invocation.signal = AbortSignal.abort(); },
  ]) {
    const f = fixture();
    mutate(f);
    assert.deepEqual(await f.read(), denied);
    assert.equal(f.s.retains, 0);
  }
});
test('invalidate on concurrent preset revision, live generation, ACL, event, route or permission change', async () => {
  for (const mutate of [
    ({ s }) => { s.candidate = {}; }, ({ s }) => { s.live = {}; }, ({ s }) => { s.access = false; },
    ({ session }) => { session.seq++; }, ({ s }) => { s.selection.model = 'chat'; },
    ({ s }) => { s.mode = 'workspace-write'; }, ({ ctx }) => { ctx.invocation.signal = AbortSignal.abort(); },
  ]) {
    const f = fixture();
    f.s.after = n => { if (n === 1) mutate(f); };
    assert.deepEqual(await f.read(), denied);
    assert.equal(f.s.retains, f.s.releases);
    assert.equal(f.s.snapshots, 0);
  }
});
test('unknown/unloaded candidate and throw release retained scope and expose no message', async () => {
  const { ctx, read, s } = fixture();
  assert.deepEqual(await read({ kind: 'preset', id: 'missing' }), denied);
  ctx.tools.getAll = forbidden;
  assert.deepEqual(await read(), denied);
  assert.equal(s.releases, 2);
});
test('closed wire schema rejects snippets, hidden identifiers, untyped ids and unsafe references', async () => {
  const r = await fixture().read();
  assert(contract.valid(r));
  for (const patch of [{ body: 'PRIVATE' }, { target: 'standard' }, { target: route },
    { from: 'fake' }, { model: { ...route, prompt: 'PRIVATE' } }, { here: 'approved' },
    { removed: { count: 1, names: ['PRIVATE'] } }, { permission: 'x\u202ey' }]) {
    assert(!contract.valid({ ...r, ...patch }));
  }
  assert.deepEqual(contract.wire.descriptors.map(d => d.method), ['read']);
});
