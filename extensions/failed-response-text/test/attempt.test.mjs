import test from 'node:test';
import assert from 'node:assert/strict';
import projection from '../lib/client.cjs';
import { failed, fixture, mixed, raw, run, visible } from './fixture.mjs';

const { definition, publicText } = projection;
const stop = () => assert.fail('Read outside the terminal public text block');
const deny = (object, key) => Object.defineProperty(object, key, { get: stop });
const final = events => events.findLast(e => e.type === 'assistant/attempt' && e.data.turn === 1);
const firstTurn = () => fixture().filter(e => e.data.turn === 1);
const end = (index, text) => raw({ type: 'block-end', index, block: { type: 'text', text } });

// Feed the same registered event definition used by DSH, including partial
// histories and append-only updates. No synthetic event is ever executed.
function project(events, turn = 1, scope = 'turn', previous) {
  const context = { matches: [] };
  for (const event of events) {
    const match = definition.match(event);
    if (match?.id !== String(turn)) continue;
    const current = { event, role: match.role };
    context.matches.push(current);
    if (match.role === 'start') {
      context.start = current;
      context.state = definition.start(context, current);
    } else if (context.state) {
      context.state = definition.update(context, current);
    }
  }
  return definition.buildLocationData(context, scope, previous);
}

test('a closed failure picks only the last attempt; success and a sensitive failure do not contribute', () => {
  const events = fixture();
  const copy = structuredClone(events);
  assert.deepEqual(project(events)?.value, {
    text: visible, step: 1, endSeq: events.find(e => e.type === 'turn/end').seq,
  });
  assert.equal(project(events, 2), null);
  assert.equal(project(events, 3), null);
  assert.equal(project(events, 1, 'step'), null);
  assert.deepEqual(events, copy);
});

test('private fields, metadata, other turns and previous attempts are not even dereferenced', () => {
  const events = fixture();
  const stream = final(events).data.stream;
  deny(stream[0], 'texts');
  deny(stream[4], 'args');
  deny(stream[4], 'name');
  deny(stream[5].chunk.reason, 'failure');
  deny(events.find(e => e.type === 'assistant/attempt').data, 'stream');
  deny(events.find(e => e.type === 'turn/end').data.reason, 'error');
  deny(events.find(e => e.type === 'assistant/message').data, 'message');
  for (const type of ['tool/result', 'tool/call', 'request/header', 'user/message', 'system/message']) {
    events.unshift(deny({ type }, 'data'));
  }
  assert.equal(project(events).value.text, visible);
});

test('reasoning, tools and usage do not supply text, regardless of their chunk representation', () => {
  const stream = [
    raw(deny({ type: 'reasoning-delta', index: 0 }, 'text')),
    raw({ type: 'block-end', index: 0, block: deny({ type: 'reasoning' }, 'text') }),
    raw(deny({ type: 'tool-call-delta', index: 1 }, 'argumentsDelta')),
    raw({ type: 'block-end', index: 1, block: deny({ type: 'tool-call' }, 'arguments') }),
    raw(deny({ type: 'usage' }, 'usage')),
  ];
  assert.equal(publicText(stream), null);
  assert.equal(publicText([...stream, run(2, '公開'), failed()]), '公開');
});

test('transport exception without a finish chunk is valid only on a closed error turn', () => {
  const events = firstTurn();
  final(events).data.stream = [run(0, '途', '中まで')];
  assert.equal(project(events).value.text, '途中まで');
  for (let i = 0; i < events.length; i++) assert.equal(project(events.slice(0, i)), null);
  for (const kind of ['aborted', 'interrupted', 'completed', 'cancelled', undefined]) {
    events.at(-1).data.reason = { kind };
    assert.equal(project(events), null);
  }
});

test('successful or interrupted assistant/message and an unresolved retry never reuse another attempt', () => {
  const events = firstTurn();
  const candidate = final(events);
  for (const type of ['assistant/message', 'llm/retry-started', 'llm/retry']) {
    candidate.type = type;
    candidate.data.interrupted = true;
    assert.equal(project(events), null);
  }
  events.splice(events.indexOf(candidate), 1);
  assert.equal(project(events), null);
});

test('empty, whitespace, private-only or rejected last attempt cannot expose an earlier try', () => {
  const events = firstTurn();
  const item = final(events);
  for (const stream of [[], [run(0, ' \n ')], [mixed()[0], mixed()[4], failed()],
    [run(0, 'password=synthetic')], [failed()]]) {
    item.data.stream = stream;
    assert.equal(project(events), null);
  }
});

test('a subsequent failing step is independent; no older visible text on an empty last step', () => {
  const events = firstTurn();
  const terminal = events.pop();
  const step = { turn: 1, step: 2 };
  const stream = [];
  events.push({ type: 'step/start', data: step }, { type: 'assistant/attempt', data: { ...step, stream } },
    { type: 'step/end', data: step }, terminal);
  events.forEach((event, seq) => { event.seq = seq; });
  assert.equal(project(events), null);
  stream.push(run(0, 'current'));
  assert.equal(project(events).value.text, 'current');
  assert.equal(project(events).value.step, 2);
});

test('missing turn or step start, conflicting coordinates and wrong order fail closed', () => {
  const events = firstTurn();
  for (const type of ['turn/start', 'step/start', 'step/end']) {
    assert.equal(project(events.filter(e => e.type !== type)), null);
  }
  for (const replacement of [{ turn: 2 }, { step: 0 }, { step: 2 }]) {
    const log = firstTurn();
    Object.assign(final(log).data, replacement);
    assert.equal(project(log), null);
  }
  for (const seq of [undefined, -1, 0, NaN, '3', events.at(-2).seq, Infinity]) {
    final(events).seq = seq;
    assert.equal(project(events), null);
  }
});

test('re-evaluation cannot substitute an older view with coincident sequence numbers', () => {
  const events = firstTurn();
  const previous = project(events);
  assert.equal(project(events, 1, 'turn', previous), previous);
  final(events).data.stream = [run(0, '別の本文')];
  assert.equal(project(events, 1, 'turn', previous).value.text, '別の本文');
  final(events).data.stream = [];
  assert.equal(project(events, 1, 'turn', previous), null);
});

test('text blocks preserve whitespace and index order, without duplicating closing text', () => {
  assert.equal(publicText([run(2, '後'), raw({ type: 'text-delta', index: 1, text: ' 前' }),
    end(1, ' 前'), end(3, '最後\n'), failed()]), ' 前\n\n後\n\n最後\n');
  assert.equal(publicText([run(0, '🍎の続き'), failed()]), '🍎の続き');
  assert.equal(publicText([run(0, 'task-queue')]), 'task-queue');
});

test('malformed, inconsistent, non-error and oversized streams never produce partial previews', () => {
  const valid = run(0, 'partial');
  const bad = [
    null, {}, [null], [{ type: 'block-start', index: 1 }], [{ type: 'chunk', time: 1, chunk: null }],
    [valid, { ...valid, dt: [0] }], [valid, { ...valid, time0: null }], [valid, run(1, {})],
    [valid, run(-1, 'bad')], [valid, run(256, 'too far')], [valid, end(0, 'changed')],
    [valid, raw({ type: 'block-end', index: 0, block: { type: 'reasoning' } })],
    [valid, raw({ type: 'block-start', index: 0, blockType: 'text' })],
    [valid, failed(), valid], [valid, raw({ type: 'finish', reason: { kind: 'aborted' } })],
    [valid, raw({ type: 'finish', reason: { kind: 'stop' } })], [valid, raw({ type: 'unknown' })],
    [valid, run(0, 'a'.repeat(65536))], Array(4097).fill(valid),
    [valid, { ...valid, texts: Array(65536).fill(''), dt: Array(65535).fill(0) }],
  ];
  for (const stream of bad) assert.equal(publicText(stream), null);
});

test('sensitive markers spanning chunks and separate text blocks suppress the whole candidate', () => {
  for (const marker of [
    'Authorization: synthetic', 'Bearer AlphabeticCredential', 'Basic AlphabeticCredential',
    'X-Api-Key: AlphabeticCredential', 'API key AlphabeticCredential', 'Cookie: session=sample',
    '{"token": "redacted"}', 'パスワード＝架空', 'sk-syntheticvalue', 'ghp_syntheticvalue',
    'eyJdemo.opaque.opaque', '-----BEGIN PRIVATE KEY-----', 'https://name:pass@example.invalid',
    '<think>internal', '<analysis>', '</reasoning>', '<tool_call>', '<tool-result>', '<|channel|>',
    '<!-- hidden -->', 'unreadable\u202E', 'hidden\u200Bvalue',
  ]) {
    const i = Math.ceil(marker.length / 2);
    const a = 'visible\n' + marker.slice(0, i), b = marker.slice(i);
    assert.equal(publicText([run(0, a, b), failed()]), null, marker);
    assert.equal(publicText([run(0, a), run(1, b), failed()]), null, marker);
  }
});
