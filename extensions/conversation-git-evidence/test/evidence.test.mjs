import { test } from 'node:test';
import assert from 'node:assert/strict';
import { service } from '../lib/evidence.js';
import rules from '../lib/client.cjs';

const at = { turn: 1, start: 3, end: 12, began: 20, ended: 42 };
const repo = 'sample-org/a-b_c.v2';
const sha = '9876543210abcdef0123456789abcdef01234567';
const url = 'https://github.com/' + repo + '/commit/' + sha;
const item = rules.parse(url, 'commit', 'reference', at);
const push = rules.parse(url, 'push', 'unknown', at);
const scope = { sessionId: 'test-chat', workspaceId: 'test-workspace' };

test('accept only full GitHub commit labels and a closed vocabulary without success', () => {
  assert.deepEqual(item, { at, repo, sha, op: 'commit', state: 'reference', patch: false });
  assert.deepEqual(push, { at, repo, sha, op: 'push', state: 'unknown', patch: false });
  assert.deepEqual(rules.parse(repo.toUpperCase(), 'commit', 'failed', at),
    { at, repo, sha: null, op: 'commit', state: 'failed', patch: false });
  for (const op of ['commit', 'push']) {
    for (const state of ['saved', 'confirmed', 'complete', 'success', 'sent', 'accepted', 'ok']) {
      assert.equal(rules.parse(url, op, state, at), null);
    }
  }
  assert.equal(rules.parse(url, 'push', 'reference', at), null);
  assert.equal(rules.parse(repo, 'commit', 'reference', at), null);
  assert.equal(rules.parse(url, 'commit', 'failed', at), null);
  assert.equal(rules.parse(repo, 'push', 'unknown', at, sha), null);
  assert.equal(rules.parse(url, 'commit', 'reference', at, 'a'.repeat(40)), null);
  assert.equal(rules.parse(url, 'commit', 'reference', at, sha).patch, true);
});

test('short, floating, malformed, decorated, credential-like or external references cannot be recorded', () => {
  for (const bad of [
    url.slice(0, -1), url.slice(0, -32), url.replace(sha, 'main'), url.replace(sha, '0'.repeat(40)),
    url + '.patch', url + '?x=1', url + '#ref', url + '\n', url.replace('github.com', 'github.com:443'),
    url.replace('github.com', 'other.invalid'), url.replace('github.com', 'user@github.com'),
    url.replace(repo, 'a/repo.git'), url.replace(repo, 'a/b/..'), url.replace(repo, 'a/github_pat_synthetic'),
    url.replace(repo, 'a/ghp_synthetic'), url.replace(repo, 'a/token_demo'), url.replace(repo, 'a/..'),
    url.replace(repo, 'a/./b'), url.replace(repo, 'a/b%2fc'), url.replace(repo, 'a/b\\c'),
    url.replace(repo, 'a/秘密'), url.replace(repo, 'a/b:c'), 'https://github.com/' + repo + '/tree/' + sha,
    '../.git', 'a/third/extra', 'a/-x;not-a-command', 'a/\nsecond', 'a/.', 'x'.repeat(1000),
  ]) assert.equal(rules.parse(bad, 'push', 'unknown', at), null);
});

test('patch envelope comparison reads 71 or 72 header bytes, never the body', async () => {
  const head = 'From ' + sha + ' Mon Sep 17 00:00:00 2001';
  for (const newline of ['\n', '\r\n']) {
    const reads = [], text = head + newline + 'IGNORED-PATCH-TEXT';
    const file = { size: text.length, slice(lo, hi) {
      assert.ok(hi <= head.length + newline.length);
      reads.push(hi - lo);
      return new Blob([text.slice(lo, hi)]);
    } };
    assert.equal(await rules.patchHead(file), sha);
    assert.equal(reads.reduce((a, b) => a + b, 0), head.length + newline.length);
  }
  for (const body of [head, head + 'extra', head + '\r!', 'anything\n' + head + '\n',
    head.replace(sha, 'a'.repeat(7)) + '\n', head.replace(sha, '0'.repeat(40)) + '\n']) {
    assert.equal(await rules.patchHead(new Blob([body])), null);
  }
  assert.equal(await rules.patchHead({ size: 16 * 1024 ** 2 + 1 }), null);
});

function fixture() {
  const records = new Map(), calls = [], reads = [];
  const table = {
    get: key => records.get(key),
    async put(key, rows) { records.set(key, structuredClone(rows)); calls.push('put'); },
    async delete(key) { records.delete(key); calls.push('delete'); },
  };
  const permission = new AbortController();
  const workspace = { path: '/fixture', createdAt: 'test-stamp', sessionIds: [scope.sessionId] };
  const events = [
    { type: 'turn/start', seq: 3, time: 20, data: { turn: 1 } },
    { type: 'turn/end', seq: 12, time: 42, data: { turn: 1 } },
  ];
  const session = {
    header: { id: scope.sessionId, createdAt: 1, cwd: '/fixture' },
    seq: 15,
    isOwnSeq(seq) { return seq >= 3 && seq < 15; },
    async readEvents(from, to) {
      reads.push([from, to]);
      return events.filter(e => e.seq >= from && e.seq < to);
    },
  };
  const ctx = {
    invocation: { signal: permission.signal, peer: { signal: permission.signal, principal: { kind: 'owner' } } },
    webServer: { host: '127.0.0.1' }, profileContext: { name: 'synthetic' },
    remoteAccess: { allows: ({ kind, id }) => id === scope[kind + 'Id'] },
    sessions: { get: id => id === session.header.id ? session : undefined },
    workspaceRegistry: { get: id => id === scope.workspaceId ? workspace : undefined, archivedSessionIds: [] },
  };
  const run = service(async () => { calls.push('open'); return table; });
  const inspect = (anchor = at) => run(ctx, scope, { at: anchor });
  const add = (revision, which = item, action = 'add', reviewedAt = at) =>
    run(ctx, scope, { action, revision, item: which, reviewedAt, confirmed: true }, true);
  return { ctx, run, add, inspect, session, workspace, permission, events, table, records, calls, reads };
}

test('only two exact boundary events are read, and the sidecar contains no raw session/path/URL', async () => {
  const f = fixture();
  const snapshot = await f.inspect();
  assert.equal(snapshot.status, 'current');
  assert.deepEqual(f.reads, [[3, 4], [12, 13]]);
  const saved = await f.add(snapshot.view.revision);
  assert.equal(saved.status, 'saved');
  assert.deepEqual(saved.view.rows, [item]);
  assert.deepEqual(f.reads, [[3, 4], [12, 13], [3, 4], [12, 13]]);
  assert.equal(f.records.size, 1);
  assert.match([...f.records.keys()][0], /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify([...f.records]), /test-chat|test-workspace|fixture|http|synthetic|shell/);
  assert.deepEqual((await f.inspect(null)).view.rows, [item]);
});

test('owner, loopback, session, workspace and archive boundaries stop before opening storage', async () => {
  for (const change of [
    f => f.permission.abort(),
    f => { f.ctx.webServer.host = '192.0.2.1'; },
    f => { f.ctx.invocation.peer.principal.kind = 'guest'; },
    f => { f.ctx.invocation.peer.signal = AbortSignal.abort(); },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'session'; },
    f => { f.ctx.remoteAccess.allows = r => r.kind !== 'workspace'; },
    f => { f.ctx.workspaceRegistry.archivedSessionIds.push(scope.sessionId); },
    f => { f.workspace.sessionIds = ['other']; },
    f => { f.session.header.origin = { kind: 'subagent' }; },
    f => { f.ctx.sessions.get = () => undefined; },
  ]) {
    const f = fixture();
    change(f);
    assert.equal((await f.inspect()).status, 'blocked');
    assert.equal((await f.add('1'.repeat(64))).status, 'blocked');
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.reads, []);
  }
});

test('cross-profile, replaced session, moved/recreated workspace and stale revisions cannot relabel links', async () => {
  for (const change of [
    f => { f.ctx.profileContext.name = 'another'; },
    f => { f.session.header.createdAt++; },
    f => { f.workspace.createdAt = 'new-stamp'; },
    f => { f.workspace.path = '/other'; },
  ]) {
    const f = fixture();
    const saved = await f.add((await f.inspect()).view.revision);
    change(f);
    assert.deepEqual((await f.inspect(null)).view.rows, []);
    assert.equal((await f.add(saved.view.revision, push)).status, 'conflict');
    assert.equal(f.records.size, 1);
  }
});

test('wrong boundaries and inherited turns, changed timestamps, authority loss do not create links', async () => {
  for (const change of [
    f => { f.session.isOwnSeq = () => false; },
    f => { f.session.seq = 12; },
    f => { f.events[0].type = 'other'; },
    f => { f.events[0].time++; },
    f => { f.events[1].data.turn++; },
    f => { f.events[1].time++; },
    f => { const read = f.session.readEvents; f.session.readEvents = (...args) => { f.permission.abort(); return read(...args); }; },
  ]) {
    const f = fixture();
    const snapshot = await f.inspect();
    change(f);
    assert.equal((await f.add(snapshot.view.revision)).status, 'blocked');
    assert.equal(f.records.size, 0);
  }
});

test('no terminal text, extra fields, fake approvals, invalid action or success forged on wire', async () => {
  const f = fixture();
  const req = { action: 'add', revision: '1'.repeat(64), item, reviewedAt: at, confirmed: true };
  for (const overrides of [
    { item: { ...item, text: 'IGNORED' } }, { item: { ...item, at: { ...at, text: 'IGNORED' } } },
    { item: { ...push, state: 'success' } }, { item: { ...item, repo: url } },
    { action: 'push' }, { confirmed: false }, { confirmed: 'true' }, { credential: 'IGNORED' },
  ]) {
    const invalid = { ...req, ...overrides };
    assert.equal((await f.run(f.ctx, scope, invalid, true)).status, 'blocked');
    assert.throws(() => rules.wire.descriptors[1].parameters[1].codec.create().parse(invalid));
  }
  assert.deepEqual(f.calls, []);
});

test('concurrent writes, repeated links, single-link removal and ambiguous acknowledgement', async () => {
  const f = fixture();
  const { revision } = (await f.inspect()).view;
  const [one, two] = await Promise.all([f.add(revision), f.add(revision, push)]);
  assert.equal(one.status, 'saved');
  assert.equal(two.status, 'conflict');
  assert.equal((await f.add(one.view.revision)).status, 'conflict');
  assert.equal(two.view, null);
  const committed = await f.add((await f.inspect()).view.revision, push);
  assert.deepEqual(committed.view.rows, [item, push]);
  const changed = await f.add(committed.view.revision, { ...push, state: 'failed' }, 'remove');
  assert.equal(changed.status, 'conflict');
  const removed = await f.add(committed.view.revision, push, 'remove');
  assert.deepEqual(removed.view.rows, [item]);
  await f.add(removed.view.revision, item, 'remove');
  assert.equal(f.records.size, 0);
  f.table.put = () => { throw Error('synthetic interruption'); };
  assert.deepEqual(await f.add((await f.inspect()).view.revision), { status: 'unconfirmed', view: null });
});

test('bounded set never evicts a prior reference', async () => {
  const f = fixture();
  const view = (await f.inspect()).view;
  await f.add(view.revision);
  const links = [...f.records.values()][0];
  for (let i = 1; i < rules.LIMIT; i++) links.push({ ...item, repo: 'sample-org/test-' + i });
  assert.equal((await f.add((await f.inspect()).view.revision, push)).status, 'limit');
  assert.equal(links.length, rules.LIMIT);
});

test('same SHA in a different repository remains separate; no accidental reassignment across names', async () => {
  const f = fixture();
  const one = await f.add((await f.inspect()).view.revision);
  const two = await f.add(one.view.revision, { ...item, repo: 'other/org' });
  assert.deepEqual(two.view.rows.map(r => [r.repo, r.sha]), [[repo, sha], ['other/org', sha]]);
  const kept = await f.add(two.view.revision, item, 'remove');
  assert.deepEqual(kept.view.rows.map(r => r.repo), ['other/org']);
});

test('a missing or different saved SHA cannot confirm the manual reference', async () => {
  for (const change of [() => [], rows => [{ ...rows[0], sha: 'a'.repeat(40) }]]) {
    const f = fixture();
    const put = f.table.put;
    f.table.put = (key, rows) => put(key, change(rows));
    assert.deepEqual(await f.add((await f.inspect()).view.revision), { status: 'unconfirmed', view: null });
    assert.equal(f.calls.filter(x => x === 'put').length, 1);
  }
});

test('reordered records or a delete that leaves the old link cannot be called saved', async () => {
  const f = fixture();
  const saved = await f.add((await f.inspect()).view.revision);
  const put = f.table.put;
  f.table.put = (key, rows) => put(key, rows.reverse());
  assert.deepEqual(await f.add(saved.view.revision, push), { status: 'unconfirmed', view: null });
  const other = fixture();
  const first = await other.add((await other.inspect()).view.revision);
  other.table.delete = async () => {};
  assert.deepEqual(await other.add(first.view.revision, item, 'remove'), { status: 'unconfirmed', view: null });
});

test('an old add cannot recreate a link after another view removes it', async () => {
  const f = fixture();
  const { revision } = (await f.inspect()).view;
  const added = await f.add(revision);
  const cleared = await f.add(added.view.revision, item, 'remove');
  assert.equal(cleared.status, 'saved');
  assert.equal((await f.add(revision)).status, 'conflict');
  assert.equal(f.records.size, 0);
});

test('a replaced runtime session with identical persisted metadata cannot accept an old revision', async () => {
  const f = fixture();
  const { revision } = (await f.inspect()).view;
  const replacement = { ...f.session };
  f.ctx.sessions.get = () => replacement;
  assert.equal((await f.add(revision)).status, 'conflict');
  assert.equal(f.records.size, 0);
});

test('switching live sessions between the two boundary reads blocks the write', async () => {
  const f = fixture();
  const { revision } = (await f.inspect()).view;
  const read = f.session.readEvents;
  f.session.readEvents = (...args) => {
    const replacement = { ...f.session, readEvents: read };
    f.ctx.sessions.get = () => replacement;
    return read(...args);
  };
  assert.equal((await f.add(revision)).status, 'blocked');
  assert.equal(f.records.size, 0);
});

test('inspecting the session panel cannot authorize adding to a specific turn', async () => {
  const f = fixture();
  assert.equal((await f.add((await f.inspect(null)).view.revision)).status, 'conflict');
  assert.equal(f.records.size, 0);
});

test('exactly one owned event at each boundary and ordered timestamps are required', async () => {
  const f = fixture();
  const read = f.session.readEvents;
  f.session.readEvents = async (...args) => {
    const events = await read(...args);
    return [...events, ...events];
  };
  assert.equal((await f.inspect()).status, 'blocked');
  assert.equal(rules.anchor({ ...at, ended: at.began - 1 }), false);
});

test('two valid closed turns need their own review; the panel can remove an exact existing link', async () => {
  const f = fixture();
  const second = { turn: 2, start: 13, end: 20, began: 44, ended: 80 };
  f.events.push(
    { type: 'turn/start', seq: 13, time: 44, data: { turn: 2 } },
    { type: 'turn/end', seq: 20, time: 80, data: { turn: 2 } },
  );
  f.session.seq = 21;
  f.session.isOwnSeq = seq => seq >= 3 && seq < f.session.seq;
  const next = { ...push, at: second, sha: 'a'.repeat(40), repo: 'another/repo' };
  const first = (await f.inspect()).view;
  assert.equal((await f.add(first.revision, next)).status, 'blocked');
  assert.equal((await f.add(first.revision, next, 'add', second)).status, 'conflict');
  const saved = await f.add(first.revision);
  assert.equal(saved.status, 'saved');
  const target = (await f.inspect(second)).view;
  const added = await f.add(target.revision, next, 'add', second);
  assert.deepEqual(added.view.rows, [item, next]);
  const panel = (await f.inspect(null)).view;
  const removed = await f.add(panel.revision, item, 'remove', null);
  assert.deepEqual(removed.view.rows, [next]);
  assert.equal(removed.view.rows[0].state, 'unknown');
  assert.ok(f.reads.every(([lo, hi]) => [3, 12, 13, 20].includes(lo) && hi === lo + 1));
});

test('restart retains the references but not permission to reuse the old review', async () => {
  const f = fixture();
  const { view } = await f.add((await f.inspect()).view.revision);
  const restarted = service(async () => f.table);
  const restored = await restarted(f.ctx, scope, { at });
  assert.deepEqual(restored.view.rows, [item]);
  assert.notEqual(restored.view.revision, view.revision);
  const req = { action: 'add', revision: view.revision, item: push, reviewedAt: at, confirmed: true };
  assert.deepEqual(await restarted(f.ctx, scope, req, true), { status: 'conflict', view: null });
  assert.equal((await restarted(f.ctx, scope, { ...req, revision: restored.view.revision }, true)).status, 'saved');
});

test('lost acknowledgement, failed read-back, negative receipt and lost authority stay unconfirmed', async () => {
  for (const change of [
    () => { throw Error('lost acknowledgement'); },
    f => { f.table.get = () => { throw Error('cannot confirm'); }; },
    () => false,
    f => { f.permission.abort(); },
    f => { f.workspace.createdAt = 'recreated'; },
    f => { f.session.isOwnSeq = () => false; },
    f => { const replacement = { ...f.session }; f.ctx.sessions.get = () => replacement; },
  ]) {
    const f = fixture();
    const put = f.table.put;
    f.table.put = async (...args) => { await put(...args); return change(f); };
    const before = (await f.inspect()).view;
    assert.deepEqual(await f.add(before.revision), { status: 'unconfirmed', view: null });
    assert.equal(f.calls.filter(x => x === 'put').length, 1);
    assert.deepEqual([...f.records.values()], [[item]]);
  }
});

test('the queued request and the stored rows do not alias the caller or the returned view', async () => {
  const f = fixture();
  const before = (await f.inspect()).view;
  const mutable = structuredClone(item);
  const pending = f.add(before.revision, mutable);
  mutable.sha = 'a'.repeat(40);
  mutable.at.turn = 99;
  const saved = await pending;
  assert.deepEqual(saved.view.rows, [item]);
  saved.view.rows[0].repo = 'other/repo';
  assert.deepEqual((await f.inspect()).view.rows, [item]);
});

test('the browser checks the full expected list before showing a saved notice, not a Git receipt', () => {
  const before = { revision: '1'.repeat(64), rows: [item] };
  const saved = rows => ({ status: 'saved', previousRevision: before.revision, view: { revision: '2'.repeat(64), rows } });
  const acknowledge = response => rules.acknowledge(before, 'add', push, response);
  const differentKeys = Object.fromEntries(Object.entries(push).reverse());
  differentKeys.at = Object.fromEntries(Object.entries(at).reverse());
  const success = acknowledge(saved([item, differentKeys]));
  assert.equal(success.status, 'saved');
  assert.equal(success.view.rows[1].state, 'unknown');
  for (const response of [
    saved([item]), saved([push, item]), saved([item, { ...push, sha: 'b'.repeat(40) }]),
    saved([item, { ...push, repo: 'another/repo' }]), saved([item, { ...push, patch: true }]),
    saved([item, { ...push, state: 'failed' }]), saved([item, { ...push, state: 'success' }]),
    saved([item, { ...push, at: { ...at, ended: 43 } }]), saved([item, push, push]),
    { ...saved([item, push]), previousRevision: '3'.repeat(64) },
    { status: 'saved', view: saved([item, push]).view },
    { status: 'saved', previousRevision: before.revision, view: { revision: before.revision, rows: [item, push] } },
    { status: 'saved', view: null }, { status: 'current', view: before }, undefined,
  ]) assert.deepEqual(acknowledge(response), { status: 'unconfirmed', view: null });
  assert.deepEqual(rules.acknowledge(before, 'remove', item, saved([item])), { status: 'unconfirmed', view: null });
  assert.equal(rules.acknowledge(before, 'remove', item, saved([])).status, 'saved');
});
