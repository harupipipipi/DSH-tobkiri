import '../lib/offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lib/host.mjs';
import { action, lifetime } from '../lib/receipt.mjs';

const spec = (device = 'A', digit = 7) => ({ device, action, input: { digit } });
const yes = async () => 'allowed-once';

async function fixture(t, options = { answer: yes }) {
  const host = await lab(options);
  t.after(() => host.close());
  return host;
}

function check(run, state, reason) {
  const status = run.report();
  assert.equal(status.state, state);
  assert.equal(status.reason, reason);
  assert.equal(status.events.at(-1).state, state);
  assert.ok(status.events.filter(e => e.state === 'handed_off').length <= 1);
  if (state === 'blocked') assert.equal(status.events.some(e => e.state === 'handed_off'), false);
}

test('real DeviceHub retains the row after disconnect; allowed-once cannot restore the Peer', async t => {
  const host = await fixture(t, { answer: async () => {
    host.phones.A.disconnect();
    return 'allowed-once';
  } });
  const { A } = host.phones;
  A.register();
  const run = host.request(spec());
  assert.equal(host.binding(A.peer), 'A');
  await run.approve();
  const [, asked, decision] = await host.audit();
  assert.equal(asked.type, 'approval/asked');
  assert.equal(decision.type, 'approval/decided');
  assert.equal(asked.data.id, decision.data.id);
  assert.equal(decision.data.outcome, 'allowed-once');
  assert.equal(host.directory('A').platform, 'ios');
  assert.deepEqual(host.directory('A').states, [{ source: 'dsh/admission', status: 'unknown' }]);
  assert.equal(host.binding(A.peer), undefined);
  check(run, 'blocked', 'disconnected');
  assert.equal(run.handoff(), null);
  assert.equal(A.handoffs, 0);
});

test('registration is empty by default and local to each phone; no arbitrary input reaches approval', async t => {
  const host = await fixture(t);
  host.phones.B.register();
  const run = host.request(spec());
  await run.approve();
  check(run, 'blocked', 'not_registered');
  host.phones.A.register();
  assert.equal(run.handoff(), null);
  for (const input of [
    null, {}, [], { ...spec(), name: 'other' }, { ...spec(), action: 'other' }, spec('C'),
    ...[-1, 10, 3.5, '7', true, Infinity, null].map(d => spec('A', d)),
    { ...spec(), input: { digit: 3, callback: 'other' } },
    { ...spec(), get input() { throw Error('must not run'); } },
  ]) assert.throws(() => host.request(input), TypeError);
  assert.equal((await host.audit()).length, 1);
});

test('one audit pair per request; consent binds a snapshot, not later edits', async t => {
  const host = await fixture(t);
  const { A, B } = host.phones;
  A.register();
  B.register();
  const input = spec();
  const run = host.request(input);
  input.device = 'B';
  input.input.digit = 8;
  await Promise.all([run.approve(), run.approve()]);
  check(run, 'accepted');
  const audit = await host.audit();
  assert.equal(audit.length, 3);
  assert.match(audit[1].data.reason, /端末 A .*fixture\.parity.*数字 7/);
  assert.equal(audit[2].data.outcome, 'allowed-once');
  host.advance(220);
  const reply = run.handoff();
  assert.equal(run.handoff(), null);
  check(run, 'handed_off');
  const message = reply('completed');
  assert.equal(message.requestId, audit[1].data.callId);
  assert.equal(message.value, 'odd');
  assert.equal(A.handoffs, 1);
  assert.equal(B.handoffs, 0);
  assert.equal(JSON.stringify(audit).includes(message.nonce), false);
  host.advance(18);
  assert.equal(run.notify(B.peer, message), 'ignored');
  assert.equal(run.notify({ ...A.peer }, message), 'ignored');
  assert.equal(run.notify(A.peer, message), 'recorded');
  assert.equal(run.notify(A.peer, { ...message }), 'duplicate');
  assert.equal(run.notify(A.peer, reply('failed')), 'ignored');
  check(run, 'completed');
  assert.deepEqual(run.report().events.map(e => [e.state, e.at]), [
    ['prepared', 0], ['confirming', 0], ['accepted', 0], ['handed_off', 220], ['completed', 238],
  ]);
});

test('policy never, unavailable answerer, no, withdraw, malformed and thrown decisions do not grant', async t => {
  let intercepted = 0;
  for (const [options, state, reason] of [
    [{ policy: 'never', answer: async () => { intercepted++; return 'allowed-once'; } }, 'blocked', 'denied'],
    [{}, 'blocked', 'no_approval'],
    [{ answer: async () => 'rejected' }, 'blocked', 'denied'],
    [{ answer: async () => 'cancelled' }, 'cancelled', 'approval'],
    [{ answer: async () => true }, 'blocked', 'no_approval'],
    [{ answer: async () => { throw Error(); } }, 'blocked', 'no_approval'],
  ]) {
    const host = await fixture(t, options);
    host.phones.A.register();
    const run = host.request(spec());
    await run.approve();
    check(run, state, reason);
    assert.equal(run.handoff(), null);
  }
  assert.equal(intercepted, 0);
});

test('abort during the pending real approval wins over a late positive answer', async t => {
  const invoked = Promise.withResolvers();
  const late = Promise.withResolvers();
  const host = await fixture(t, { answer: () => { invoked.resolve(); return late.promise; } });
  host.phones.A.register();
  const run = host.request(spec());
  const pending = run.approve();
  await invoked.promise;
  assert.equal(run.handoff(), null);
  run.cancel();
  late.resolve('allowed-once');
  await pending;
  check(run, 'cancelled', 'withdrawn');
  assert.equal((await host.audit()).at(-1).data.outcome, 'cancelled');
  assert.equal(run.handoff(), null);
});

const changes = [
  ['locked', a => a.setStatus('locked')], ['background', a => a.setStatus('background')],
  ['offline', a => a.setStatus('offline')], ['denied', a => a.setStatus('denied')],
  ['disconnected', a => a.disconnect()], ['disconnected', a => a.connect()],
  ['not_registered', a => a.revoke()], ['changed', a => { a.revoke(); a.register(); }],
  ['changed', a => { a.setStatus('locked'); a.setStatus('ready'); }],
  ['expired', (_, h) => h.advance(lifetime)],
];
for (const phase of ['confirming', 'accepted', 'handed_off']) {
  test('state changes invalidate the old run at ' + phase, async t => {
    for (const [reason, change] of changes) {
      const host = await fixture(t, { answer: async () => {
        if (phase === 'confirming') change(host.phones.A, host);
        return 'allowed-once';
      } });
      const { A } = host.phones;
      const peer = A.peer;
      A.register();
      const run = host.request(spec());
      await run.approve();
      if (phase === 'handed_off') {
        const reply = run.handoff();
        change(A, host);
        assert.equal(run.notify(peer, reply('completed')), 'ignored');
        check(run, 'unknown_after_handoff', reason);
      } else {
        if (phase === 'accepted') change(A, host);
        assert.equal(run.handoff(), null);
        check(run, 'blocked', reason);
      }
      assert.equal(run.handoff(), null);
      assert.equal(A.handoffs, phase === 'handed_off' ? 1 : 0);
      assert.equal(host.phones.B.handoffs, 0);
    }
  });
}

test('exact deadline is too late; earlier valid callbacks remain confirmed', async t => {
  const host = await fixture(t);
  const { A } = host.phones;
  A.register();
  const first = host.request(spec()), second = host.request(spec());
  await Promise.all([first.approve(), second.approve()]);
  const send = first.handoff(), late = second.handoff();
  host.advance(lifetime - 1);
  assert.equal(first.notify(A.peer, send('completed')), 'recorded');
  host.advance(1);
  assert.equal(second.notify(A.peer, late('completed')), 'ignored');
  check(first, 'completed');
  check(second, 'unknown_after_handoff', 'expired');
});

test('wrong request, nonce, destination, operation, input or outcome cannot claim the pending handoff', async t => {
  const host = await fixture(t);
  const { A } = host.phones;
  A.register();
  const first = host.request(spec()), second = host.request(spec());
  await Promise.all([first.approve(), second.approve()]);
  const one = first.handoff()('completed');
  const two = second.handoff()('completed');
  assert.notEqual(one.requestId, two.requestId);
  assert.notEqual(one.nonce, two.nonce);
  for (const data of [
    null, [], two, ...Object.keys(one).map(field => ({ ...one, [field]: null })),
    { ...one, value: 'even' }, { ...one, digit: 9 }, { ...one, extra: 'discard' },
    { ...one, get value() { throw Error('must not run'); } },
  ]) assert.equal(first.notify(A.peer, data), 'ignored');
  check(first, 'handed_off');
  assert.equal(first.notify(A.peer, one), 'recorded');
  assert.equal(second.notify(A.peer, one), 'ignored');
  assert.equal(second.notify(A.peer, two), 'recorded');
});

test('remote cancellation, failure and local withdrawal after handoff are distinct', async t => {
  const host = await fixture(t);
  const { B } = host.phones;
  B.register();
  for (const result of ['cancelled', 'failed', 'withdrawn']) {
    const run = host.request(spec('B', 0));
    await run.approve();
    const reply = run.handoff();
    if (result === 'withdrawn') {
      run.cancel();
      check(run, 'unknown_after_handoff', result);
    } else {
      assert.equal(run.notify(B.peer, reply(result)), 'recorded');
      check(run, result);
    }
    assert.equal(run.notify(B.peer, reply('completed')), 'ignored');
  }
});

test('virtual deadline withdraws a pending official ask even without an answer or UI poll', { timeout: 2000 }, async t => {
  const invoked = Promise.withResolvers();
  const host = await fixture(t, { answer: () => { invoked.resolve(); return new Promise(() => {}); } });
  host.phones.A.register();
  const run = host.request(spec());
  const pending = run.approve();
  await invoked.promise;
  host.advance(lifetime);
  await pending;
  assert.equal((await host.audit()).at(-1).data.outcome, 'cancelled');
  check(run, 'blocked', 'expired');
  assert.equal(host.phones.A.handoffs, 0);
});

test('recovery requires new registration and approval; no old receipt reaches the new run', async t => {
  const host = await fixture(t);
  const { A } = host.phones;
  A.register();
  const old = host.request(spec());
  await old.approve();
  const deferred = old.handoff();
  const original = A.peer;
  A.disconnect();
  A.connect();
  assert.equal(A.registered, false);
  const notReconfirmed = host.request(spec());
  await notReconfirmed.approve();
  check(notReconfirmed, 'blocked', 'not_registered');
  check(old, 'unknown_after_handoff', 'disconnected');
  A.register();
  const next = host.request(spec());
  assert.equal(next.handoff(), null);
  await next.approve();
  const current = next.handoff();
  const late = deferred('completed');
  assert.equal(next.notify(original, late), 'ignored');
  assert.equal(next.notify(A.peer, late), 'ignored');
  assert.equal(old.notify(original, late), 'ignored');
  assert.equal(next.notify(A.peer, current('completed')), 'recorded');
  assert.equal(A.handoffs, 2);
  assert.equal((await host.audit()).filter(e => e.type === 'approval/asked').length, 2);
});

test('closing a synthetic Host withdraws pending approval before the audit turn ends', { timeout: 2000 }, async () => {
  const invoked = Promise.withResolvers();
  const host = await lab({ answer: () => { invoked.resolve(); return new Promise(() => {}); } });
  host.phones.A.register();
  const run = host.request(spec());
  const pending = run.approve();
  await invoked.promise;
  await host.close();
  await pending;
  check(run, 'blocked', 'disconnected');
  assert.equal(host.phones.A.handoffs, 0);
});
