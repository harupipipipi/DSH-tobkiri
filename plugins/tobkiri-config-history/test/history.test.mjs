import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { host, profile } from './fixture.mjs';

const list = { action: 'list' };
const change = { action: 'reading', revision: 7 };
const ns = 'ui-theme';

test('only explicit allowed presets; one atomic controller call; no settings values or error details in history', async t => {
  const dir = profile(t);
  const markers = ['SYNTHETIC_API_KEY', 'SYNTHETIC_BEARER', 'https://private.invalid/path', '/private/not-a-real-file'];
  const privateText = markers.join(' ');
  let calls = 0;
  let inspected = false;
  function hidden() { inspected = true; return privateText; }
  const view = { ns, revision: 8 };
  for (const key of ['value', 'user', 'base', 'secrets', 'schema']) Object.defineProperty(view, key, { get: hidden });
  const api = host(dir, async (...args) => {
    calls++;
    assert.deepEqual(args, [ns, [
      { op: 'set', path: ['fontSize'], value: 18 },
      { op: 'set', path: ['codeFontSize'], value: 15 },
      { op: 'set', path: ['terminalFontSize'], value: 16 },
    ], 7]);
    if (calls === 1) return view;
    throw { isDSHRemoteError: true, code: 'settings/rejected', details: { ns, path: privateText },
      get message() { return hidden(); }, get cause() { return hidden(); } };
  });
  assert.deepEqual((await api(list)).data.entries, []);
  for (const bad of [{ ...change, action: privateText }, { ...change, secret: privateText },
    { ...change, revision: '7' }, { ...list, profile: privateText }]) {
    assert.equal((await api(bad)).status, 400);
  }
  assert.equal((await api(change, 'guest')).status, 403);
  assert.equal((await api(list, 'guest')).status, 403);
  assert.equal(calls, 0);
  const success = (await api(change)).data;
  assert.equal(success.event.outcome, 'committed');
  assert.equal(success.event.revision, 8);
  assert.equal(success.recorded, true);
  const rejected = (await api(change)).data;
  assert.equal(rejected.event.outcome, 'rejected');
  assert.equal(rejected.event.revision, null);
  assert.equal(calls, 2);
  assert.equal(inspected, false);
  const history = (await api(list)).data;
  assert.deepEqual(history.entries, [rejected.event, success.event]);
  for (const row of history.entries) {
    assert.deepEqual(Object.keys(row).sort(), ['area', 'outcome', 'revision', 'time']);
    assert.equal(row.area, 'typography');
  }
  const disk = readFileSync(join(dir, '.tobkiri-config-history', 'receipts.sqlite'));
  for (const marker of [...markers, dir, 'reading', 'fontSize']) {
    assert.ok(!disk.includes(marker));
    assert.ok(!JSON.stringify(history).includes(marker));
  }
});

test('conflict, no change and ambiguous replies are not a confirmed change', async t => {
  const replies = [
    () => { throw { isDSHRemoteError: true, code: 'settings/conflict', details: { ns, actual: 10 } }; },
    () => ({ ns, revision: 7 }),
    () => { throw Error('connection lost'); },
    () => ({ ns: 'not-the-requested-namespace', revision: 9 }),
  ];
  const api = host(profile(t), async () => replies.shift()());
  for (const [outcome, revision] of [['conflict', 10], ['unchanged', 7], ['unknown', null], ['unknown', null]]) {
    const { data } = await api(change);
    assert.equal(data.event.outcome, outcome);
    assert.equal(data.event.revision, revision);
  }
});

test('the latest 50 receipts survive a fresh registration, isolated by Host profile', async t => {
  const first = profile(t);
  let revision = 0;
  const api = host(first, async () => ({ ns, revision: ++revision }));
  for (let i = 0; i < 53; i++) await api({ action: 'dark', revision: i });
  const replay = (await host(first)(list)).data;
  assert.equal(replay.limit, 50);
  assert.deepEqual(replay.entries.map(e => e.revision), Array.from({ length: 50 }, (_, i) => 53 - i));
  const db = new DatabaseSync(join(first, '.tobkiri-config-history', 'receipts.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM history').get().n, 50);
  } finally {
    db.close();
  }
  assert.deepEqual((await host(profile(t))(list)).data.entries, []);
});

test('a receipt write failure never rolls back, retries or misreports a confirmed setting', async t => {
  const dir = profile(t);
  writeFileSync(join(dir, '.tobkiri-config-history'), 'not a directory');
  let calls = 0;
  const api = host(dir, async () => { calls++; return { ns, revision: 8 }; });
  const { data } = await api(change);
  assert.equal(data.event.outcome, 'committed');
  assert.equal(data.recorded, false);
  assert.equal((await api(list)).status, 503);
  assert.equal(calls, 1);
});
