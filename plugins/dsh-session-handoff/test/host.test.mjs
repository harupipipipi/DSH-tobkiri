import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, metadata } from '../lib/index.js';

function fixture() {
  const sessions = new Map(), agents = new Map();
  for (const id of ['origin', 'first', 'second']) {
    const session = { id, seq: 19, header: { cwd: '/project' }, title: '同じ名前',
      get events() { assert.fail('no transcript'); } };
    sessions.set(id, session);
    agents.set(id, { session, status: 'idle', inbox: { nextTurn: [], nextStep: [] } });
  }
  const groups = [{ id: 'project', path: '/project', sessionIds: [...sessions.keys()] }];
  const ctx = {
    agents, sessions, get: () => undefined, sessionQuery: { getListMetadata: () => ({ blank: false }) },
    sessionTitle: { get: s => ({ title: s.title }) },
    workspaceRegistry: { archivedSessionIds: [], list: () => groups },
    sandboxPolicy: { resolve: ({ session: s }) => ({
      sessionId: s.id, mode: s.mode ?? 'workspace-write', workspaceRoot: s.header.cwd,
      additionalWritableRoots: s.extra,
    }) },
    workingDirectory: { host: s => s.host, get: s => s.header.cwd },
  };
  const inspect = metadata(ctx);
  const list = () => inspect({ source: 'origin', targets: ['first', 'second'] })?.rows;
  return { ctx, list, inspect, groups, target: sessions.get('first'), agent: agents.get('first') };
}

test('binds a single workspace, stable ids and both live revisions without history', () => {
  const { ctx, inspect, list, agent, target } = fixture();
  const [one, two] = list();
  assert.equal(one.title, two.title);
  assert.deepEqual(list().map(row => row.id), ['first', 'second']);
  assert.notEqual(one.version, two.version);
  assert.equal(list()[0].version, one.version);
  const stamps = [one.version];
  for (const edit of [
    () => target.seq++, () => ctx.sessions.get('origin').seq++,
    () => { target.mode = 'read-only'; }, () => { target.extra = ['/other']; },
    () => { target.title = '改題'; }, () => ctx.agents.set('first', { ...agent }),
  ]) { edit(); stamps.push(list()[0].version); }
  assert.equal(new Set(stamps).size, stamps.length);
  for (const targets of [['origin'], ['first', 'first'], ['bad/id'], [null], Array(25).fill('first')]) {
    assert.equal(inspect({ source: 'origin', targets }), undefined);
  }
});

test('no cold start, external host, subagent, active inbox, archive, ambiguous or upgraded scope', () => {
  for (const change of [
    f => f.ctx.agents.delete('first'), f => { f.target.host = {}; },
    f => { f.target.header.parentSession = 'other'; }, f => { f.target.header.origin = 'subagent'; },
    f => { f.target.header.cwd = '/other'; }, f => f.groups.push(f.groups[0]),
    f => { f.target.mode = 'danger-full-access'; }, f => { f.agent.status = 'running'; },
    f => f.agent.inbox.nextTurn.push({}), f => f.ctx.workspaceRegistry.archivedSessionIds.push('first'),
    f => { f.ctx.get = () => ({}); }, f => f.ctx.sessions.delete('origin'),
  ]) {
    const f = fixture();
    change(f);
    assert.ok(!f.list()?.some(row => row.id === 'first'));
  }
});

test('exact owner route takes only ids, refuses foreign origins and returns no-store metadata', async () => {
  const { ctx } = fixture();
  let endpoint;
  ctx.connection = { fetch: { register: r => { endpoint = r; } } };
  ctx.effect = fn => fn();
  apply(ctx);
  assert.equal(endpoint.path, '/api/tobkiri-session-handoff');
  const request = (headers, extra = {}) => endpoint.fetch(new Request('http://localhost' + endpoint.path, {
    method: 'POST', headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin',
      'x-tobkiri-handoff': '1', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ source: 'origin', targets: ['first'], ...extra }),
  }));
  const accepted = await request({});
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await accepted.json()).rows.map(r => r.id), ['first']);
  assert.equal((await request({ origin: 'https://other.invalid' })).status, 403);
  assert.equal((await request({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await request({}, { text: 'never sent' })).status, 403);
});
