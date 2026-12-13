import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import receipt from 'dsh-tobkiri-line-receipts/receipt';

const { createLineReceiver } = receipt;
const bot = 'U' + '0'.repeat(32), sender = 'U' + '1'.repeat(32);
const group = 'C' + '2'.repeat(32), room = 'R' + '3'.repeat(32);
const groupPolicy = { destination: bot, kind: 'group', id: group };
const roomPolicy = { destination: bot, kind: 'room', id: room };

async function setup(t, policy = groupPolicy) {
  let clock = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const material = randomBytes(32);
  const key = await crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sign = bytes => createHmac('sha256', material).update(bytes).digest('base64');
  const gate = createLineReceiver(policy, key);
  t.after(() => { gate.close(); material.fill(0); });
  clock += 50;
  function event(n = 1) {
    return {
      type: 'message', mode: 'active', timestamp: Date.now(), webhookEventId: String(n).padStart(26, '0'),
      deliveryContext: { isRedelivery: false },
      source: { type: policy.kind, userId: sender, [policy.kind + 'Id']: policy.id },
      message: { type: 'text', id: String(n), text: '@sample 合成入力',
        mention: { mentionees: [{ type: 'user', isSelf: true, userId: bot, index: 0, length: 7 }] } },
    };
  }
  const body = (events, destination = bot) => Buffer.from(JSON.stringify({ destination, events }));
  const receive = (...events) => { const b = body(events); return gate.receive(b, sign(b)); };
  return { gate, key, event, body, receive, sign, tick: ms => { clock += ms; } };
}

test('one explicit bot and group/room, with a non-exportable verification-only key', async t => {
  const { key } = await setup(t);
  for (const patch of [{ kind: 'user' }, { id: '*' }, { id: '' }, { id: room }, { id: [group] }, { destination: '' }])
    assert.throws(() => createLineReceiver({ ...groupPolicy, ...patch }, key), /Invalid receipt binding/);
  for (const usages of [['sign'], ['sign', 'verify']]) {
    const signer = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, usages);
    assert.throws(() => createLineReceiver(roomPolicy, signer));
  }
  assert.throws(() => createLineReceiver(roomPolicy, 'unset'));
});

test('exact input bytes, including whitespace and multibyte UTF-8, must verify before parsing', async t => {
  const { gate, sign, body, event } = await setup(t);
  const raw = body([event()]), changed = Buffer.concat([raw, Buffer.from(' ')]);
  const invalid = Buffer.from([0xff, 0xff]);
  for (const header of [undefined, '', 'not a signature', sign(raw) + ' ', sign(changed)])
    assert.deepEqual(await gate.receive(raw, header), [{ code: 'signature' }]);
  assert.deepEqual(await gate.receive(invalid, sign(raw)), [{ code: 'signature' }]);
  assert.deepEqual(await gate.receive(invalid, sign(invalid)), [{ code: 'invalid' }]);
  const pending = gate.receive(raw, sign(raw));
  raw.fill(0);
  assert.deepEqual(await pending, [{ code: 'received', revision: 1 }], 'copied the caller-owned Buffer');
});

test('verification probe and other bot are never receipts', async t => {
  const { receive, gate, sign, body, event } = await setup(t);
  assert.deepEqual(await receive(), [{ code: 'probe' }]);
  const other = body([event()], sender);
  assert.deepEqual(await gate.receive(other, sign(other)), [{ code: 'wrong-bot' }]);
  assert.deepEqual(await receive(event()), [{ code: 'received', revision: 1 }]);
});

for (const policy of [groupPolicy, roomPolicy]) {
  test(policy.kind + ': no other source, direct chat, echo, standby or ambiguous sender', async t => {
    const local = { ...policy };
    const { receive, event } = await setup(t, local);
    const item = event();
    const other = policy.kind === 'group' ? { type: 'room', roomId: room } : { type: 'group', groupId: group };
    const source = { ...item.source };
    local.id = '*'; // Caller changes cannot broaden the bound target.
    const cases = [
      { ...item, source: { ...other, userId: sender } },
      { ...item, source: { type: 'user', userId: sender } },
      { ...item, source: { ...source, roomId: room, groupId: group } },
      { ...item, source: { ...source, [policy.kind + 'Id']: policy.id.replace(/.$/, '4') } },
      { ...item, source: { ...source, userId: undefined } },
      { ...item, source: { ...source, userId: bot } },
      { ...item, mode: 'standby' },
      item,
    ];
    const statuses = await receive(...cases);
    assert.deepEqual(statuses.map(s => s.code), ['foreign', 'foreign', 'foreign', 'foreign', 'sender', 'sender', 'inactive', 'received']);
    assert.deepEqual(statuses.at(-1), { code: 'received', revision: 1 });
    assert(Object.isFrozen(statuses.at(-1)));
    assert.doesNotMatch(JSON.stringify(statuses), /@sample|合成入力|[UCR][0-9a-f]{32}/);
  });
}

test('only a leading, single, structured self-mention and text; never plain-name or mass mentions', async t => {
  const { event, receive } = await setup(t);
  for (const patch of [{ type: 'all' }, { isSelf: false }, { userId: sender }, { index: 2 }, { length: 0 }, { length: 500 }]) {
    const item = event();
    Object.assign(item.message.mention.mentionees[0], patch);
    assert.deepEqual(await receive(item), [{ code: 'unaddressed' }]);
  }
  const a = event(), b = event(), c = event(), d = event();
  delete a.message.mention;
  b.message.mention.mentionees.push({ type: 'all' });
  c.message.text = '@sample   ';
  d.message.type = 'image';
  assert.deepEqual((await receive(a, b, c, d)).map(x => x.code), ['unaddressed', 'unaddressed', 'unaddressed', 'unsupported']);
});

test('serialize concurrent originals, redeliveries and repeated IDs without admitting content twice', async t => {
  const { event, receive } = await setup(t);
  const original = event(), repeat = { ...original, deliveryContext: { isRedelivery: true } };
  const calls = await Promise.all([receive(original), receive(repeat), receive(original), receive(repeat, original)]);
  assert.deepEqual(calls.flat(), [
    { code: 'received', revision: 1 }, ...Array(4).fill({ code: 'duplicate', revision: 1 }),
  ]);
  const changed = event(); changed.message.text += '別版';
  const alias = { ...original, webhookEventId: event(2).webhookEventId };
  const drift = { ...original, timestamp: original.timestamp - 1 };
  assert.deepEqual((await receive(changed, alias, drift, event(2))).map(x => x.code), ['changed', 'changed', 'changed', 'received']);
  assert.deepEqual(await receive(repeat), [{ code: 'duplicate', revision: 1 }]);
});

test('refuse unknown redelivery, events outside the local time window, and earlier generations', async t => {
  const { gate, key, body, sign, receive, event, tick } = await setup(t);
  const original = event(), repeat = { ...original, deliveryContext: { isRedelivery: true } };
  assert.deepEqual(await receive(repeat), [{ code: 'unseen-redelivery' }]);
  assert.deepEqual(await receive({ ...original, timestamp: Date.now() + 1 }), [{ code: 'expired' }]);
  tick(119999);
  assert.deepEqual(await receive(original), [{ code: 'received', revision: 1 }]);
  tick(1);
  assert.deepEqual(await receive(repeat), [{ code: 'expired' }]);
  const last = event(2);
  assert.deepEqual(await receive(last), [{ code: 'received', revision: 2 }]);
  gate.close();
  tick(1);
  const fresh = createLineReceiver(groupPolicy, key), raw = body([last]);
  assert.deepEqual(await fresh.receive(raw, sign(raw)), [{ code: 'expired' }]);
  fresh.close();
});

test('close invalidates work already queued; a clock reversal disables admission', async t => {
  const { gate, key, receive, event, tick, body, sign } = await setup(t);
  const item = event(), pending = receive(item);
  gate.close(); gate.close();
  assert.deepEqual(await pending, [{ code: 'closed' }]);
  assert.deepEqual(await receive(item), [{ code: 'closed' }]);
  const fresh = createLineReceiver(groupPolicy, key), raw = body([item]);
  tick(-1000);
  assert.deepEqual(await fresh.receive(raw, sign(raw)), [{ code: 'closed' }]);
  tick(1001);
  assert.deepEqual(await fresh.receive(raw, sign(raw)), [{ code: 'closed' }]);
});

test('invalid delivery metadata and excessive batches cannot consume revisions or evict previous records', async t => {
  const { gate, receive, event } = await setup(t);
  assert.deepEqual(await gate.receive(new Uint8Array(65537), ''), [{ code: 'invalid' }]);
  assert.deepEqual(await receive(...Array(11).fill(event())), [{ code: 'invalid' }]);
  for (const patch of [{ webhookEventId: '' }, { webhookEventId: 'Z'.repeat(26) }, { deliveryContext: {} }, { timestamp: null }])
    assert.deepEqual(await receive({ ...event(), ...patch }), [{ code: 'invalid' }]);
  const busy = await Promise.all(Array.from({ length: 9 }, () => receive(event(1))));
  assert.deepEqual(busy.at(-1), [{ code: 'busy' }]);
  for (let i = 2; i <= 128; i++) assert.deepEqual(await receive(event(i)), [{ code: 'received', revision: i }]);
  assert.deepEqual(await receive(event(129)), [{ code: 'full' }]);
  assert.deepEqual(await receive(event(1)), [{ code: 'duplicate', revision: 1 }]);
});

test('a transient verifier failure does not consume the next receipt or report raw errors', async t => {
  const { event, receive } = await setup(t);
  const broken = t.mock.method(crypto.subtle, 'verify', async () => { throw new Error('fixture-only diagnostic'); });
  const row = event();
  assert.deepEqual(await receive(row), [{ code: 'temporary' }]);
  broken.mock.restore();
  assert.deepEqual(await receive(row), [{ code: 'received', revision: 1 }]);
});
