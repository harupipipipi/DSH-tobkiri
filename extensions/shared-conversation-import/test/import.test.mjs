import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import contract from '../lib/client.cjs';
import { importer, newRecord, policy } from '../lib/import.js';
import { reply } from './fixture.mjs';

function prepare(file = reply()) {
  const raw = JSON.stringify(file);
  return contract.prepare(raw, createHash('sha256').update(raw).digest('hex'));
}

test('the staged projection matches the visible records, never raw authorities', () => {
  const plan = prepare();
  assert.deepEqual(plan.texts, ['First line\n〔機密情報の可能性がある行を省略〕', 'First answer', 'Next question', 'Final answer']);
  assert.equal(plan.skipped, 2);
  assert.equal(plan.tools, 1);
  assert.deepEqual(plan.omitted, ['notes.txt']);
  assert.doesNotMatch(JSON.stringify(plan), /IGNORED-|synthetic-a1|old-1|approval|token|model/);
  const file = reply();
  file.source.title = '旅の相談 '.repeat(50);
  assert.ok(Buffer.byteLength(prepare(file).title) <= 80);
});

test('unknown versions, link-only rights, missing flags and expiry never grant an offline copy', () => {
  for (const change of [
    f => { f.schema_version = 3; }, f => { f.conversation.schema_version = 9; },
    f => { f.provenance.source_conversation_id = 'other'; },
    f => { f.preview.message_count++; }, f => { f.security.redacted = false; },
    f => { f.security.expires_at = 1; }, f => { f.security.expires_at = Date.now() + 1e6; },
    f => { f.security.visibility = 'public'; }, f => { f.source.share_token = 'not-a-token'; },
    f => { delete f.security.permissions.read; }, f => { f.security.permissions.import = false; },
    f => { f.security.permissions.continue = false; }, f => { f.security.import_modes = ['read_only']; },
    f => { f.security.tool_policy = 'other'; }, f => { f.security.attachment_policy = 'other'; },
  ]) {
    const file = reply();
    change(file);
    assert.throws(() => prepare(file));
  }
});

test('broken and embedded assets do not become local references', () => {
  for (const change of [
    f => { f.assets.included = [{ name: 'file' }]; },
    f => { f.assets.omitted[0].message_index = 6; }, f => { f.assets.omitted[0].name = '../private'; },
    f => { f.assets.omitted[0].bytes = 'ignored'; }, f => { f.assets.omitted = null; },
    f => { f.conversation.conversation.messages[1].metadata.attachments = [{}]; },
    f => { f.conversation.conversation.messages[1].content = [{ type: 'file' }]; },
  ]) {
    const file = reply();
    change(file);
    assert.throws(() => prepare(file));
  }
});

test('raw, normalized, per-message, count, status and turn ordering limits fail closed', () => {
  assert.throws(() => contract.prepare('{', ''));
  assert.throws(() => contract.prepare('x'.repeat(262145), ''));
  for (const change of [
    rows => { rows[1].status = 'running'; },
    rows => { rows[1].content = '文'.repeat(6000); },
    rows => { rows[1].content = '\u202E hidden'; },
    rows => { rows[1].role = 'assistant'; },
    rows => { rows.pop(); },
    rows => { rows.push(...Array(15).fill(rows).flat()); },
    rows => { for (const row of rows) row.content = 'x'.repeat(16384); },
  ]) {
    const f = reply();
    change(f.conversation.conversation.messages);
    f.preview.message_count = f.conversation.conversation.messages.length;
    assert.throws(() => prepare(f));
  }
});

test('one fresh identity per record, only inert completed text turns, empty DSH system head', () => {
  const f = reply();
  f.conversation.conversation.messages[3].content = 'Answer\n' + String.fromCharCode(96).repeat(4) + '\n![image](https://example.invalid/image)';
  const first = newRecord(prepare(f), '/chosen', 4);
  const second = newRecord(prepare(f), '/chosen', 4);
  const ids = new Set();
  for (const { header, seed } of [first, second]) {
    assert.equal(header.cwd, '/chosen');
    assert.notEqual(header.id, f.source.conversation_id);
    ids.add(header.id);
    assert.deepEqual(seed.map(e => e.seq), Array.from(seed.keys()));
    assert.deepEqual(seed.map(e => e.type), [
      'turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title',
      'turn/start', 'step/start', 'user/message', 'assistant/message', 'step/end', 'turn/end',
    ]);
    assert.deepEqual(seed[2].data.message.content, []);
    for (const e of seed.filter(e => e.type.endsWith('/message'))) {
      const msg = e.type === 'user/message' ? e.data : e.data.message;
      ids.add(msg.id);
      if (msg.role !== 'system') {
        assert.equal(msg.content.length, 1);
        assert.equal(msg.content[0].type, 'text');
        assert.match(msg.content[0].text, /取り込み元の記録.*未信頼/);
      }
    }
    assert.ok(seed.filter(e => e.type === 'turn/end').every(e => e.data.reason.kind === 'completed'));
    assert.doesNotMatch(JSON.stringify(seed), /old-\d|IGNORED-|example\.invalid/);
  }
  assert.equal(ids.size, 12);
});

function fixture() {
  const saved = new Map();
  const workspace = {
    path: process.cwd(), sessionIds: ['existing'],
    async attachSession(id) { this.sessionIds.push(id); },
  };
  const traces = [];
  const ctx = {
    invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal },
    workspaceRegistry: { get: id => id === 'A' ? workspace : undefined },
    permissionPresets: { defaultPreset: 'read-only', resolve: name => ({ sandbox: name, approval: 'ask' }) },
    shell: { sandboxMode: 'read-only' }, approval: { config: { policy: 'ask' } },
    remoteAccess: { allows: () => true },
    sessionData: { async create(header, { seed }) {
      traces.push('create');
      assert.notEqual(header.id, 'existing');
      return { header, seed };
    } },
    agents: { async createFromData(data, { mode }) {
      assert.equal(mode, 'create');
      saved.set(data.header.id, data);
      return { dispose: async () => traces.push('released') };
    } },
  };
  const copy = importer({ version: 4, validate: () => { traces.push('validate'); } });
  return { copy, ctx, workspace, traces, saved, args: [ctx, 'A', prepare(), 'create-new-copy', 'synthetic-request', 'read-only'] };
}

test('refuse broader, unknown, unrestricted or non-interactive permissions BEFORE creating storage', async () => {
  for (const change of [
    ctx => { ctx.shell.sandboxMode = 'workspace-write'; },
    ctx => { ctx.approval.config.policy = 'never'; },
    ctx => { delete ctx.permissionPresets; },
    ctx => { ctx.permissionPresets.defaultPreset = 'custom'; },
    ctx => { ctx.permissionPresets.defaultPreset = ctx.shell.sandboxMode = 'danger-full-access'; },
    ctx => { ctx.permissionPresets.resolve = () => ({ sandbox: 'read-only', approval: 'never' }); },
  ]) {
    const { ctx, copy, args, traces } = fixture();
    assert.equal(policy(ctx, 'A'), 'read-only');
    change(ctx);
    assert.equal(policy(ctx, 'A'), 'blocked');
    await assert.rejects(copy(...args));
    assert.deepEqual(traces, []);
  }
  const { ctx, copy, args, traces } = fixture();
  ctx.permissionPresets.defaultPreset = ctx.shell.sandboxMode = 'workspace-write';
  assert.equal(policy(ctx, 'A'), 'workspace-write');
  // The recipient changed the default after preview; don't silently adopt it.
  await assert.rejects(copy(...args));
  assert.deepEqual(traces, []);
});

test('owner and exact destination required; no historical metadata or unconfirmed command reaches storage', async () => {
  const { copy, args, ctx, traces } = fixture();
  for (const [index, value] of [
    [1, 'missing'], [1, ''], [3, false], [4, ''], [2, { ...prepare(), approval: true }],
    [2, { ...prepare(), texts: ['API_key=NEVER-PERSIST', 'a'] }],
  ]) {
    const invalid = [...args];
    invalid[index] = value;
    await assert.rejects(copy(...invalid));
  }
  ctx.invocation.peer.principal.kind = 'viewer';
  await assert.rejects(copy(...args));
  ctx.invocation.peer.principal.kind = 'owner';
  ctx.remoteAccess.allows = () => false;
  await assert.rejects(copy(...args));
  ctx.remoteAccess.allows = () => true;
  ctx.invocation.signal = AbortSignal.abort();
  await assert.rejects(copy(...args));
  assert.deepEqual(traces, []);
});

test('retry shares the result, changed request is rejected, a new confirmation yields fresh IDs', async () => {
  const { args, copy, traces, saved, workspace } = fixture();
  const [a, b] = await Promise.all([copy(...args), copy(...args)]);
  assert.deepEqual(a, b);
  assert.equal(a.status, 'saved');
  assert.deepEqual(traces, ['validate', 'create', 'released']);
  assert.deepEqual(workspace.sessionIds, ['existing', a.sessionId]);
  args[2] = { ...prepare(), tools: 2 };
  await assert.rejects(copy(...args));
  args[4] = 'new-request';
  const c = await copy(...args);
  assert.notEqual(a.sessionId, c.sessionId);
  assert.equal(saved.size, 2);
});

test('failed persistence or attach is not success and does not silently retry', async () => {
  const a = fixture();
  a.ctx.agents.createFromData = async () => { throw Error('disk'); };
  assert.equal((await a.copy(...a.args)).status, 'unconfirmed');
  assert.deepEqual(a.workspace.sessionIds, ['existing']);
  const b = fixture();
  b.workspace.attachSession = async () => { throw Error('target closed'); };
  assert.equal((await b.copy(...b.args)).status, 'detached');
  assert.equal((await b.copy(...b.args)).status, 'detached');
  assert.equal(b.saved.size, 1);
  assert.deepEqual(b.workspace.sessionIds, ['existing']);
});
