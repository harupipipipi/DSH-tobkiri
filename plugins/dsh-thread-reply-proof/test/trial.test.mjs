import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrial, routes } from 'dsh-tobkiri-thread-reply-proof/trial';

const names = ['slackThread', 'slackParent', 'discordThread', 'discordChannel'];
function setup(name) {
  const trial = createTrial();
  assert.equal(trial.register(name).phase, 'registered');
  return trial;
}

test('disabled by default; neither a caller destination nor a copied or foreign ticket is authority', async () => {
  assert.deepEqual(Object.keys(routes), names);
  const t = createTrial();
  assert.equal(t.receive().phase, 'disabled');
  for (const value of [undefined, '', '*', '__proto__', { channel: 'trial' }, 'other']) {
    assert.equal(t.register(value).phase, 'disabled');
  }
  t.register('slackThread');
  assert.equal(t.register('discordChannel').code, 'invalid');
  assert.equal(t.receive({ event: 'other' }).code, 'invalid');
  const { ticket } = t.receive();
  assert.throws(() => { ticket.request.channel = 'other'; });
  assert.throws(() => { ticket.options.session = 'other'; });
  assert.throws(() => { ticket.authority.binding.thread = 'other'; });
  assert.throws(() => { ticket.authority.scopes.push('extra'); });
  const another = setup('slackThread').receive().ticket;
  for (const v of [structuredClone(ticket), another, null]) assert.equal((await t.confirm(v)).code, 'invalid');
  assert.equal((await t.confirm(ticket, () => { throw Error('unreachable'); })).code, 'invalid');
  assert.equal(t.close().phase, 'cancelled');
  assert.equal((await t.confirm(ticket)).attempts, 0);
  assert.equal(t.register('slackThread').code, 'invalid');
});

test('Slack: scope keys by bot + workspace + channel; thread the parent, never the child; no broadcast', () => {
  for (const name of names.slice(0, 2)) {
    const t = setup(name);
    for (const bad of ['external', 'install', 'app']) assert.equal(t.receive(bad).code, 'outside');
    if (name === 'slackThread') assert.equal(t.receive('parent').code, 'missing');
    const { ticket: { chat, request, options } } = t.receive();
    const [root, trigger] = name === 'slackThread' ? ['0000000000.000011', '0000000000.000012']
      : ['0000000000.000022', '0000000000.000022'];
    assert.equal(chat, 'slack:trial-app|trial-workspace/trial-channel-A');
    assert.equal(options.thread, root);
    assert.equal(options.quote, chat + '/' + trigger);
    assert.deepEqual(request, { channel: 'trial-channel-A', thread_ts: root, text: 'テストの返信です。',
      reply_broadcast: false, mrkdwn: false, unfurl_links: false, unfurl_media: false });
    assert(!JSON.stringify(request).includes('trial-input'));
  }
});

test('Discord: child channel (not its parent), same message reference; no ordinary-post fallback', async () => {
  for (const name of names.slice(2)) {
    const t = setup(name);
    if (name === 'discordThread') assert.equal(t.receive('parent').code, 'outside');
    const { ticket: { chat, options, request } } = t.receive();
    const id = name === 'discordThread' ? 'trial-thread-1' : 'trial-channel-A';
    assert.equal(chat, 'discord:trial-app|trial-guild/trial-channel-A');
    assert.equal(options.thread, name === 'discordThread' ? id : undefined);
    assert.equal(options.quote, chat + '/trial-message-' + name);
    assert.deepEqual(request, { channel_id: id, content: 'テストの返信です。',
      message_reference: { type: 0, guild_id: 'trial-guild', channel_id: id, message_id: 'trial-message-' + name,
        fail_if_not_exists: true }, allowed_mentions: { parse: [], replied_user: false } });
  }
  const t = setup('discordThread');
  const { ticket } = t.receive();
  t.vary('parent');
  assert.equal((await t.confirm(ticket)).phase, 'outside');
  assert.equal(t.state().attempts, 0);
});

test('reject foreign organizations, senders, secondary events, channels, threads and missing anchors', () => {
  for (const name of names) {
    const t = setup(name);
    for (const input of ['workspace', 'sender', 'bot', 'edit', 'channel', 'sibling', 'anchor']) {
      assert.equal(t.receive(input).code, input === 'anchor' ? 'missing' : 'outside');
      assert.equal(t.state().phase, 'registered');
      assert.equal(t.state().ticket, undefined);
    }
    assert.equal(t.receive('retry').code, 'invalid');
    assert.equal(t.state().attempts, 0);
  }
});

test('receipt is not delivery; a review cannot outlive message changes or reuse of a Slack event ID', async () => {
  for (const name of names) {
    for (const input of name === 'slackThread' ? ['drift', 'reused-event'] : ['drift']) {
      const t = setup(name);
      const { ticket } = t.receive();
      assert.equal(t.receive('retry').code, 'duplicate');
      assert.equal(t.state().attempts, 0);
      assert.equal(t.receive(input).phase, 'changed');
      assert.equal((await t.confirm(ticket)).attempts, 0);
      assert.equal(t.receive().phase, 'changed');
    }
  }
});

test('recheck provider permission, exact DSH source, writable thread, session generation and expiry at both gates', async () => {
  for (const name of names) {
    const groups = {
      expired: ['expired'], missing: ['missing'], unavailable: ['unavailable', 'archived', 'locked'],
      stale: ['source', 'session', 'generation', 'revision'],
      forbidden: ['member', 'history', 'send', 'readonly', 'any-sender', 'all-chats', 'other-thread', 'unbound',
        'other-chat', 'bot', ...name.startsWith('discord') ? ['view'] : [],
        ...name === 'discordChannel' ? [] : ['whole-chat']],
    };
    for (const [code, faults] of Object.entries(groups)) for (const fault of faults) {
      const before = setup(name);
      assert.equal(before.vary(fault).code, 'varied');
      assert.equal(before.receive().code, code, name + ' intake: ' + fault);
      assert.equal(before.state().ticket, undefined);
      const after = setup(name);
      const { ticket } = after.receive();
      assert.equal(after.vary(fault).code, 'varied');
      assert.equal((await after.confirm(ticket)).phase, code, name + ' commit: ' + fault);
      assert.equal(after.receive().code, 'duplicate');
      assert.equal((await after.confirm(ticket)).attempts, 0);
    }
  }
});

test('reserve each operation before yielding; reentrant clicks and retries make one exact in-memory attempt', async () => {
  const ids = new Set();
  for (const name of names) {
    const t = setup(name);
    const { ticket, phase, attempts } = t.receive();
    assert.equal(phase, 'accepted');
    assert.equal(attempts, 0);
    ids.add(ticket.options.operationId);
    assert.equal(ticket.options.session, 'trial-session');
    assert.equal(ticket.authority.binding.chat, ticket.chat);
    assert.equal(ticket.authority.binding.thread, ticket.options.thread);
    assert.equal(ticket.authority.binding.writable, true);
    assert.equal(ticket.authority.sender, 'trial-member');
    assert.equal(ticket.options.operationId, 'trial-reply/' + ticket.options.quote);
    assert(!('referrer' in ticket.options));
    const sending = t.confirm(ticket);
    assert.equal(t.state().phase, 'pending');
    assert.equal(t.receive().code, 'duplicate');
    const others = await Promise.all(Array.from({ length: 32 }, () => t.confirm(ticket)));
    assert(others.every(o => o.code === 'invalid'));
    assert.equal((await sending).phase, 'confirmed');
    assert.strictEqual(t.state().attempt, ticket);
    assert.equal(t.receive('retry').phase, 'confirmed');
    assert.equal((await t.confirm(ticket)).attempts, 1);
  }
  assert.equal(ids.size, names.length);
});

test('lost response, contradictory receipt, refusal or stopping after reservation can never trigger a resend', async () => {
  for (const name of names) for (const outcome of ['timeout', 'drift', 'refused', 'stop']) {
    const t = setup(name);
    const { ticket } = t.receive();
    const result = t.confirm(ticket, outcome === 'stop' ? 'matched' : outcome);
    if (outcome === 'stop') t.close();
    const expected = outcome === 'refused' ? 'refused' : 'uncertain';
    assert.equal((await result).phase, expected);
    assert.equal(t.receive().phase, expected);
    assert.equal((await t.confirm(ticket)).phase, expected);
    assert.strictEqual(t.state().attempt, ticket);
    assert.equal(t.state().attempts, 1);
  }
});

test('the exact review deadline and a clock running behind registration both prevent the first attempt', async context => {
  const opened = 1_000_000;
  let now;
  context.mock.method(Date, 'now', () => now);
  for (const remaining of [-1, 0, 1, 120001]) {
    now = opened;
    const trial = setup('slackThread');
    const { ticket } = trial.receive();
    now = ticket.deadline - remaining;
    const response = await trial.confirm(ticket);
    assert.equal(response.phase, remaining === 1 ? 'confirmed' : 'expired');
    assert.equal(response.attempts, remaining === 1 ? 1 : 0);
  }
});

test('deadline updates the displayed phase before intake and on duplicates without replacing a settled result', async context => {
  let now = 1_000_000;
  context.mock.method(Date, 'now', () => now);
  for (const name of names) {
    const waiting = setup(name), held = setup(name), done = setup(name);
    const { ticket } = held.receive();
    await done.confirm(done.receive().ticket);
    now = ticket.deadline - 1;
    assert.equal(waiting.state().phase, 'registered');
    assert.equal(held.state().phase, 'accepted');
    now++;
    assert.equal(waiting.state().phase, 'expired');
    assert.equal(waiting.receive().phase, 'expired');
    assert.equal(waiting.state().ticket, undefined);
    const duplicate = held.receive('retry');
    assert.equal(duplicate.code, 'duplicate');
    assert.equal(duplicate.phase, 'expired');
    assert.equal(duplicate.attempts, 0);
    assert.equal((await held.confirm(ticket)).attempts, 0);
    assert.equal(done.receive('retry').phase, 'confirmed');
    assert.equal(done.state().attempts, 1);
  }
});
