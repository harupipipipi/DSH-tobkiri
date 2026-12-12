import test from 'node:test';
import assert from 'node:assert/strict';
import { answer, command, enter, fold, init, limit, parse, receipt, source } from '../lib/state.js';

const start = () => init({ id: 'A' });
const run = (args, commandId = 'one', name = command) => ({
  seq: 0, type: 'command/run', data: { name, commandId, args, source: { kind: 'user' } },
});
const done = (answer, commandId = 'one') => ({
  seq: 1, type: 'command/done', data: { commandId, ...answer },
});
function edit(state, rawInput) {
  const next = fold(state, run(rawInput));
  const result = answer(next, { commandId: 'one', rawInput });
  assert.equal(result.kind, 'success');
  return fold(next, done(result));
}

const begin = { seq: 2, type: 'turn/start', data: { turn: 5 } };
const prompt = {
  id: 'p', role: 'user', source: { kind: 'user', rpcId: 'rpc' },
  content: [{ type: 'text', text: 'original' }],
};
const proceed = { kind: 'enter', messages: [prompt] };
const make = msg => ({ role: 'user', ...msg });
const active = () => fold(edit(start(), 'set 0 alpha'), begin);

test('explicit edition and bounded literal plain text only', () => {
  assert.deepEqual(parse(' set 24 一行目\n/second '), { expected: 24, text: '一行目\n/second' });
  assert.deepEqual(parse('clear 0'), { expected: 0, text: null });
  assert.equal(parse('set 1 ' + 'a'.repeat(limit)).text.length, limit);
  for (const raw of [null, 'set', 'clear', 'clear 1 x', 'set 0   ', 'set 01 x', 'set -1 x',
    'set 9007199254740992 x', 'set 0 \0', 'set 0 ' + 'a'.repeat(limit + 1)]) {
    assert.equal(parse(raw), undefined);
  }
});

test('only a matching two-event success commits; a competing tab has no write', () => {
  const state = start();
  assert.equal(fold(state, run('set 0 x', 'other', 'lookalike')), state);
  const pending = fold(state, run('set 0 x'));
  assert.equal(pending.view, state.view);
  assert.equal(fold(pending, run('set 0 y', 'two')), pending);
  assert.equal(answer(pending, { rawInput: 'set 0 y', commandId: 'two' }).kind, 'error');
  assert.equal(fold(pending, done({ kind: 'success' }, 'two')), pending);
  for (const finish of [done({ kind: 'error' }), done({ kind: 'success', text: 'other command' }),
    { seq: 1, type: 'session/end-seed', data: {} }]) {
    const ignored = fold(pending, finish);
    assert.equal(ignored.view, state.view);
    assert.equal(ignored.pending, null);
    assert.equal(fold(ignored, done({ kind: 'success', text: receipt(pending.pending) })), ignored);
  }
  const saved = edit(state, 'set 0 x');
  assert.deepEqual(saved.view, { id: 'A', revision: 1, text: 'x', last: null });
  assert.equal(fold(saved, run('set 1 x')), saved);
  assert.equal(fold(saved, run('clear 0')), saved);
  const cleared = edit(saved, 'clear 1');
  assert.equal(cleared.view.revision, 2);
  assert.equal(cleared.view.text, null);
  assert.equal(fold(cleared, run('clear 2')), cleared);
});

test('turn-start snapshot survives edits in flight; new turns use the new state', () => {
  const saved = active();
  const changed = edit(saved, 'set 1 beta');
  const out = enter(changed, 5, [prompt], proceed, make);
  assert.equal(out.messages[1], prompt);
  assert.equal(proceed.messages.length, 1);
  const [note] = out.messages;
  assert.deepEqual(note, {
    role: 'user', source: { kind: source, sessionId: 'A', turn: 5, revision: 1 },
    content: [{ type: 'text', text: 'alpha' }],
  });
  const appended = { type: 'user/message', seq: 8, surfaceOp: 'append', data: note };
  const applied = fold(changed, appended);
  assert.deepEqual(applied.view.last, { turn: 5, revision: 1 });
  assert.equal(applied.entry, 8);
  const ended = fold(applied, { type: 'turn/end', data: {}, seq: 9 });
  assert.equal(ended.snapshot, null);
  const next = { ...begin, seq: 10, data: { turn: 6 } };
  assert.equal(fold(ended, next).snapshot.text, 'beta');
  assert.equal(fold(edit(ended, 'clear 2'), next).snapshot, null);
});

test('unrelated, participant, removed, replaced and blocked messages never trigger injection', () => {
  const state = active();
  const never = () => assert.fail('unexpected user message');
  for (const other of [
    { ...prompt, role: 'assistant' }, { ...prompt, content: [] },
    ...[{ kind: 'retry' }, { kind: 'user' }, { kind: 'tool' },
      { ...prompt.source, principal: { kind: 'guest' } }].map(source => ({ ...prompt, source })),
  ]) {
    assert.equal(enter(state, 5, [other], proceed, never), proceed);
    const decision = { kind: 'enter', messages: [other] };
    assert.equal(enter(state, 5, [prompt], decision, never), decision);
  }
  for (const decision of [{ kind: 'reject' }, { kind: 'enter', messages: [] }]) {
    assert.equal(enter(state, 5, [prompt], decision, never), decision);
  }
  assert.equal(enter(state, 6, [prompt], proceed, never), proceed);
  assert.equal(enter(start(), 5, [prompt], proceed, never), proceed);
});

test('fork prefix does not carry a setting; only the plugin contribution can retire', () => {
  const child = init({ id: 'child' }, 4);
  const note = enter(active(), 5, [prompt], proceed, make).messages[0];
  const parentRun = run('set 0 alpha');
  const parentDone = done({ kind: 'success', text: receipt(parse(parentRun.data.args)) });
  const inherited = [parentRun, parentDone, begin,
    { type: 'user/message', seq: 3, surfaceOp: 'append', data: note }].reduce(fold, child);
  assert.equal(inherited.view, child.view);
  assert.equal(inherited.snapshot, null);
  assert.equal(inherited.entry, 3);
  const retired = fold(inherited, { type: 'user/message', seq: 4,
    surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 },
    data: make({ source: { kind: source + '-retired' }, content: [] }) });
  assert.equal(retired.entry, null);
  const current = active();
  for (const data of [prompt, { ...note, source: { ...note.source, sessionId: 'other' } },
    { ...note, content: prompt.content }, { ...note, content: [...note.content, ...prompt.content] }]) {
    assert.equal(fold(current, { type: 'user/message', seq: 7, data, surfaceOp: 'append' }), current);
  }
});
