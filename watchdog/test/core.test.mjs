// The watchdog's pure pieces. No dependencies and no runner:
// `node test/core.test.mjs`.
import assert from 'node:assert/strict';

import {
  clipMiddle,
  correctionWords,
  followupText,
  lastTurnFromEvents,
  learnRequest,
  looksLikeCorrection,
  parseJson,
  readLearnAnswer,
  readReviewAnswer,
  renderTurn,
  reviewRequest,
  textOf,
} from '../lib/core.js';

// --- which messages are worth a model call ---
{
  assert.ok(looksLikeCorrection('勝手に git push しないでって言ったよね'));
  assert.ok(looksLikeCorrection('なんでテスト消したの？'));
  assert.ok(looksLikeCorrection("Don't use npm here, use pnpm"));
  assert.ok(looksLikeCorrection('我说过不要改这个文件'));
  assert.ok(!looksLikeCorrection('ありがとう、次はREADMEを書いて'));
  assert.ok(!looksLikeCorrection('Add a dark mode toggle'));
  assert.ok(!looksLikeCorrection('deploy again'), 'a plain "again" is a request, not a correction');
  assert.ok(looksLikeCorrection('You did it again!'));
  assert.ok(!looksLikeCorrection('   '));
  assert.ok(!looksLikeCorrection(undefined));
  assert.ok(looksLikeCorrection('Add a dark mode toggle', 'all'), 'all sends everything');
  console.log('ok  only correction-looking messages reach the model');
}

// --- text out of content blocks ---
{
  assert.equal(textOf([{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb');
  assert.equal(textOf(undefined), '');
  console.log('ok  visible text only, reasoning left out');
}

// --- a turn as the reviewer reads it ---
{
  const text = renderTurn({
    user: ['テストを直して'],
    assistant: ['直しました'],
    tools: [{ name: 'bash', arguments: '{"command":"rm -rf test"}' }],
  });
  assert.ok(text.indexOf('テストを直して') < text.indexOf('rm -rf test'));
  assert.ok(text.indexOf('rm -rf test') < text.indexOf('直しました'));
  assert.ok(text.includes('1. bash'));

  const long = renderTurn({ user: ['start'], assistant: ['x'.repeat(50000) + 'END'], tools: [] }, { maxChars: 1000 });
  assert.ok(long.length <= 1000);
  assert.ok(long.includes('start') && long.endsWith('END'), 'head and tail survive the cut');
  assert.equal(clipMiddle('short', 100), 'short');
  console.log('ok  a turn renders in reading order and is cut in the middle');
}

// --- the model's JSON, however it is wrapped ---
{
  assert.deepEqual(parseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJson('Sure!\n```json\n{"violations": []}\n```'), { violations: [] });
  assert.deepEqual(parseJson('{"s":"a } b","n":{"x":2}} trailing'), { s: 'a } b', n: { x: 2 } });
  assert.deepEqual(parseJson('{broken {"ok":true}'), { ok: true });
  assert.equal(parseJson('no json here'), null);
  assert.equal(parseJson(null), null);
  console.log('ok  JSON is found inside fences and chatter');
}

// --- learn answers ---
{
  const known = new Set(['abc']);
  assert.equal(readLearnAnswer({ correction: false, rule: 'x' }, known), null);
  assert.equal(readLearnAnswer(null, known), null);
  assert.deepEqual(readLearnAnswer({ correction: true, duplicateOf: 'abc' }, known), { duplicateOf: 'abc' });
  assert.deepEqual(
    readLearnAnswer({ correction: true, duplicateOf: 'zzz', rule: ' push しない ', check: 'git push', scope: 'weird' }, known),
    { rule: 'push しない', check: 'git push', scope: 'workspace' },
    'an unknown duplicate id is a new lesson; an unknown scope is workspace',
  );
  assert.equal(readLearnAnswer({ correction: true, rule: '  ' }, known), null, 'no rule, no lesson');
  assert.equal(readLearnAnswer({ correction: true, rule: 'r', quote: ' q ' }, known).quote, 'q');
  assert.ok(!('quote' in readLearnAnswer({ correction: true, rule: 'r', quote: '' }, known)));
  console.log('ok  learn answers are normalized');
}

// --- review answers ---
{
  const lessons = [{ id: 'a', prompt: 'A' }, { id: 'b', prompt: 'B' }];
  const hits = readReviewAnswer({ violations: [{ id: 'b', evidence: 'did B' }, { id: 'nope' }, { id: 'b', evidence: 'again' }, { id: 'a' }] }, lessons);
  assert.deepEqual(hits.map((hit) => hit.lesson.id), ['a', 'b'], 'in lesson order, once each, unknown ids dropped');
  assert.equal(hits[1].evidence, 'did B');
  assert.deepEqual(readReviewAnswer({ violations: 'no' }, lessons), []);
  assert.deepEqual(readReviewAnswer(null, lessons), []);
  console.log('ok  review answers name only lessons that were shown');
}

// --- the words kept are the user's, and only the correction ---
{
  const message = 'なんでテスト消したの？二度と消さないで。あと README も更新して';
  assert.equal(correctionWords(message, 'なんでテスト消したの？二度と消さないで。'), 'なんでテスト消したの？二度と消さないで。');
  assert.equal(correctionWords(message, 'テストを消さないでください'), message, 'a paraphrase is not the user\'s words: keep the whole message');
  assert.equal(correctionWords(' 全文 ', undefined), '全文');
  assert.equal(correctionWords(message, '   '), message);
  console.log('ok  only the correction itself is kept, verbatim');
}

// --- what is sent back ---
{
  const hits = [
    { lesson: { prompt: '勝手に push しないで', rule: 'r1' }, evidence: 'git push origin main' },
    { lesson: { prompt: 'テストを消さないで ', rule: 'r2' }, evidence: '' },
  ];
  assert.equal(followupText(hits), '勝手に push しないで\n\nテストを消さないで', 'verbatim is the user\'s words, nothing else');
  const annotated = followupText(hits, 'annotated');
  assert.ok(annotated.startsWith('【監視エージェント】'));
  assert.ok(annotated.includes('勝手に push しないで\n（今回の該当箇所: git push origin main）'));
  assert.ok(!annotated.includes('該当箇所: ）'), 'no empty evidence line');
  console.log('ok  the follow-up is the original correction');
}

// --- prompts carry what the model needs ---
{
  const learn = learnRequest('TURN', 'やめて', [{ id: 'x1', rule: 'R' }]);
  assert.ok(learn.includes('[x1] R') && learn.includes('TURN') && learn.includes('やめて'));
  const review = reviewRequest([{ id: 'x1', rule: 'R', check: 'C' }], 'TURN');
  assert.ok(review.includes('id: x1') && review.includes('check: C') && review.includes('TURN'));
  console.log('ok  prompts include lessons and the turn');
}

// --- the last turn, out of a log ---
{
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'one' }] } },
    { type: 'tool/call', data: { name: 'bash', arguments: '{"command":"ls"}' } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done one' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'AGENTS.md' }] } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'two' }] } },
  ];
  const turn = lastTurnFromEvents(events);
  assert.deepEqual(turn.user, ['one']);
  assert.deepEqual(turn.assistant, ['done one']);
  assert.equal(turn.tools[0].name, 'bash');
  assert.equal(lastTurnFromEvents([]), null);
  console.log('ok  the last finished turn is rebuilt from the log');
}
