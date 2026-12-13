import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isolatedHome, serve } from './host-fixture.mjs';

function post(host, data) {
  return fetch(host.url, { method: 'POST', headers: { origin: host.origin, 'content-type': 'application/json' },
    body: JSON.stringify(data) });
}

test('saved empty vs absent, exact session, CAS, reopen with a new web origin', async t => {
  isolatedHome(t);
  const host = await serve(t);
  const read = (sessionId, app = host) => post(app, { sessionId, op: 'read' }).then(r => r.json());
  const save = (revision, text) => post(host, { sessionId: 'one', op: 'save', revision, text });
  assert.deepEqual(await read('one'), { revision: 0, text: '' });
  assert.equal((await save(0, '')).status, 200);
  assert.deepEqual(await read('one'), { revision: 1, text: '' });
  const replies = await Promise.all([save(1, '甲'), save(1, '乙')]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const current = await replies.find(r => r.status === 200).json();
  assert.deepEqual(await replies.find(r => r.status === 409).json(), current);
  assert.equal(current.revision, 2);
  assert.deepEqual(await read('two'), { revision: 0, text: '' });
  const restarted = await serve(t);
  assert.notEqual(host.origin, restarted.origin);
  assert.deepEqual(await read('one', restarted), current);
  assert.deepEqual(await read('cold', restarted), { revision: 0, text: '' });
});

test('refuse an unknown session, bad payload, non-owner or ended admission', async t => {
  isolatedHome(t);
  const host = await serve(t);
  const input = { op: 'save', sessionId: 'one', revision: 0, text: 'local only' };
  assert.equal((await fetch(host.url, { method: 'POST', body: JSON.stringify(input) })).status, 403);
  assert.equal((await post(host, { ...input, sessionId: 'unknown' })).status, 404);
  for (const invalid of [{ revision: -1 }, { text: 'x'.repeat(65537) }, { op: 'other' }]) {
    assert.equal((await post(host, { ...input, ...invalid })).status, 400);
  }
  host.peer.principal.kind = 'guest';
  assert.equal((await post(host, input)).status, 403);
  host.peer.principal.kind = 'owner';
  host.peer.signal = AbortSignal.abort();
  assert.equal((await post(host, input)).status, 403);
  const fresh = await serve(t);
  assert.deepEqual(await (await post(fresh, { op: 'read', sessionId: 'one' })).json(), { revision: 0, text: '' });
});

test('storage failures are explicit and do not reveal the local path or text', async t => {
  isolatedHome(t);
  const host = await serve(t);
  writeFileSync(join(process.env.DSH_HOME, '.dsh-desktop'), 'not a directory');
  const response = await post(host, { op: 'save', sessionId: 'one', revision: 0, text: 'unsaved' });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {});
});
