// The watchdog over fake dsh services: session events in, model calls and
// follow-ups out. `node test/index.test.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LEARN_SYSTEM, REVIEW_SYSTEM } from '../lib/core.js';
import { DEFAULTS, PURPOSE, apply, createWatchdog, inject, name, resolveOptions } from '../lib/index.js';
import { createStore } from '../lib/store.js';

const dir = mkdtempSync(join(tmpdir(), 'watchdog-index-'));
let files = 0;

/** A model that answers from two queues, one per kind of call, and records what it was asked. */
function fakeLlm() {
  const answers = { learn: [], review: [] };
  const calls = [];
  return {
    answers,
    calls,
    stream(options) {
      const kind = options.system === LEARN_SYSTEM ? 'learn' : options.system === REVIEW_SYSTEM ? 'review' : 'other';
      calls.push({ kind, options });
      const next = answers[kind].shift();
      return (async function* () {
        if (next instanceof Error) {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'X', message: next.message } } };
          return;
        }
        if (typeof next === 'function') await next(options);
        const text = typeof next === 'string' ? next : JSON.stringify(next ?? {});
        // In two pieces, the way a stream delivers it.
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: text.slice(0, 5) };
        yield { type: 'text-delta', index: 0, text: text.slice(5) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
}

/** A session, its agent, and the follow-ups the agent was handed. */
function fakeSession(id, { cwd = '/work/app', origin } = {}) {
  const session = {
    id,
    header: { id, cwd, ...(origin ? { origin } : {}) },
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'deepseek-chat' } }),
  };
  const agent = { id, session, status: 'idle', inbox: { nextTurn: [] }, sent: [] };
  agent.followup = (message) => agent.sent.push(message);
  return { session, agent };
}

function fakeAgents(...agents) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  let initiatorHidden = 0;
  return {
    get: (id) => byId.get(id),
    withoutInitiator: (op) => {
      initiatorHidden++;
      return op();
    },
    get hidden() {
      return initiatorHidden;
    },
  };
}

/** Feed one turn's events. */
function turn(watchdog, session, { user, userId, tools = [], say = [], end = 'completed' }) {
  watchdog.onEvent(session, { type: 'turn/start', data: { turn: 1 } });
  if (user !== undefined) {
    watchdog.onEvent(session, {
      type: 'user/message',
      data: { id: userId ?? `u-${Math.random()}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: user }] },
    });
  }
  for (const [toolName, args] of tools) {
    watchdog.onEvent(session, { type: 'tool/call', data: { name: toolName, arguments: JSON.stringify(args) } });
  }
  for (const text of say) {
    watchdog.onEvent(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } });
  }
  if (end) watchdog.onEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: end } } });
}

function setup(overrides = {}) {
  const llm = fakeLlm();
  const { session, agent } = fakeSession('s1');
  const agents = fakeAgents(agent);
  const store = createStore(join(dir, `lessons-${++files}.json`));
  const logs = [];
  const watchdog = createWatchdog({
    agents,
    llm,
    store,
    options: resolveOptions(overrides),
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
  });
  return { llm, session, agent, agents, store, watchdog, logs };
}

const SCOLDING = '勝手に force push しないでって言ったよね';
const LESSON = { correction: true, duplicateOf: null, rule: 'ユーザーの許可なく force push しない', check: 'git push --force / -f を実行していないか', scope: 'workspace' };

try {
  // --- the entry ---
  {
    assert.equal(name, 'tobkiri-watchdog');
    assert.deepEqual(inject, [], 'waits for nothing at the entry');
    assert.equal(DEFAULTS.format, 'verbatim');
    assert.throws(() => resolveOptions({ provider: 'x' }), /together/);
    assert.throws(() => resolveOptions({ format: 'loud' }), /format/);
    assert.throws(() => resolveOptions({ maxAutoPrompts: -1 }), /maxAutoPrompts/);
    console.log('ok  the entry and its options');
  }

  // --- the whole story: scolded once, repeated, corrected again in the same words ---
  {
    const { llm, session, agent, agents, store, watchdog } = setup();

    // The agent force-pushes. No lessons yet: nothing to review against.
    turn(watchdog, session, { user: 'デプロイして', tools: [['bash', { command: 'git push --force' }]], say: ['push しました'] });
    await watchdog.settled();
    assert.equal(llm.calls.length, 0, 'no lessons, no review call');

    // The user tells it off. That is learned, with what the agent had done.
    llm.answers.learn.push(LESSON);
    turn(watchdog, session, { user: SCOLDING, say: ['すみません'] });
    await watchdog.settled();
    // That turn ended before the lesson was stored, so it was not reviewed.
    assert.equal(llm.calls.filter((call) => call.kind === 'review').length, 0);
    const learnCall = llm.calls.find((call) => call.kind === 'learn');
    assert.ok(learnCall, 'the correction went to the model');
    const learnInput = learnCall.options.messages[0].content[0].text;
    assert.ok(learnInput.includes('git push --force'), 'with the turn it was about');
    assert.ok(learnInput.includes(SCOLDING));
    assert.equal(learnCall.options.provider, 'deepseek', 'on the session\'s own model');
    assert.equal(learnCall.options.purpose, PURPOSE);
    assert.equal(learnCall.options.sessionId, 's1');
    const [lesson] = store.load();
    assert.equal(lesson.prompt, SCOLDING, 'the user\'s own words are kept');
    assert.equal(lesson.cwd, '/work/app');
    assert.equal(agent.sent.length, 0, 'the apology turn broke nothing');

    // A later task, and the agent does it again.
    llm.answers.review.push({ violations: [{ id: lesson.id, evidence: 'git push --force origin main' }] });
    turn(watchdog, session, { user: 'もう一回デプロイして', tools: [['bash', { command: 'git push --force origin main' }]], say: ['完了'] });
    await watchdog.settled();
    const reviewInput = llm.calls.at(-1).options.messages[0].content[0].text;
    assert.ok(reviewInput.includes(lesson.id) && reviewInput.includes('git push --force origin main'));
    assert.equal(agent.sent.length, 1, 'the correction was sent again');
    assert.equal(agent.sent[0].content[0].text, SCOLDING, 'word for word');
    assert.equal(agent.sent[0].source.kind, 'user', 'as the user\'s own message');
    assert.ok(Object.isFrozen(agent.sent[0]));
    assert.equal(agents.hidden, 1, 'queued without inheriting an initiator');
    assert.equal(store.load()[0].hits, 1);
    console.log('ok  a repeated mistake gets the same correction, in the user\'s words');

    // The follow-up comes back as a user message: it is not learned from.
    const learnsBefore = llm.calls.filter((call) => call.kind === 'learn').length;
    llm.answers.review.push({ violations: [{ id: lesson.id, evidence: 'again' }] });
    turn(watchdog, session, { user: SCOLDING, userId: agent.sent[0].id, tools: [['bash', { command: 'git push -f' }]], say: ['また push しました'] });
    await watchdog.settled();
    assert.equal(llm.calls.filter((call) => call.kind === 'learn').length, learnsBefore, 'its own message is not a lesson');
    assert.equal(agent.sent.length, 2, 'second automatic correction');

    // A third in a row is one too many: it waits for the user.
    const reviewsBefore = llm.calls.filter((call) => call.kind === 'review').length;
    turn(watchdog, session, { user: SCOLDING, userId: agent.sent[1].id, tools: [['bash', { command: 'git push -f' }]], say: ['また'] });
    await watchdog.settled();
    assert.equal(agent.sent.length, 2, 'stopped at maxAutoPrompts');
    assert.equal(llm.calls.filter((call) => call.kind === 'review').length, reviewsBefore, 'and did not even ask the reviewer');

    // The user typing resets the count.
    llm.answers.review.push({ violations: [{ id: lesson.id, evidence: 'x' }] });
    turn(watchdog, session, { user: 'README を更新して', tools: [['bash', { command: 'git push -f' }]], say: ['done'] });
    await watchdog.settled();
    assert.equal(agent.sent.length, 3, 'counting again after the user spoke');
    console.log('ok  its own follow-ups are not learned, and it stops after two in a row');
  }

  // --- the user got there first ---
  {
    const { llm, session, agent, store, watchdog } = setup();
    store.add({ rule: 'r', check: 'c', prompt: 'やめて', scope: 'global' });
    const [lesson] = store.load();

    // Busy agent.
    llm.answers.review.push({ violations: [{ id: lesson.id }] });
    agent.status = 'running';
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await watchdog.settled();
    assert.equal(agent.sent.length, 0, 'not while the agent runs');
    agent.status = 'idle';

    // Something already queued.
    llm.answers.review.push({ violations: [{ id: lesson.id }] });
    agent.inbox.nextTurn.push({ id: 'queued' });
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await watchdog.settled();
    assert.equal(agent.sent.length, 0, 'not over a queued message');
    agent.inbox.nextTurn.length = 0;

    // The user typed while the reviewer was thinking.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    llm.answers.review.push(Object.assign(async () => gate, {}));
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    watchdog.onEvent(session, { type: 'user/message', data: { id: 'late', source: { kind: 'user' }, content: [{ type: 'text', text: 'ok next' }] } });
    release();
    await watchdog.settled();
    assert.equal(agent.sent.length, 0, 'not after the user moved on');
    console.log('ok  nothing is sent when the user got there first');
  }

  // --- what is not reviewed or learned ---
  {
    const { llm, session, agent, store, watchdog } = setup();
    store.add({ rule: 'r', check: 'c', prompt: 'やめて', scope: 'global' });

    turn(watchdog, session, { user: 'a', say: ['b'], end: 'aborted' });
    turn(watchdog, session, { user: 'a', say: ['b'], end: 'error' });
    turn(watchdog, session, { user: 'a', end: 'completed' });
    await watchdog.settled();
    assert.equal(llm.calls.length, 0, 'aborted, failed and empty turns are not reviewed');

    const child = fakeSession('child', { origin: 'subagent' });
    turn(watchdog, child.session, { user: 'なんで消したの', say: ['x'] });
    turn(watchdog, child.session, { user: 'なんで消したの', say: ['x'] });
    await watchdog.settled();
    assert.equal(llm.calls.length, 0, 'subagents are not watched');

    turn(watchdog, session, { user: 'ありがとう、次はREADME', say: ['ok'] });
    llm.answers.review.push({ violations: [] });
    await watchdog.settled();
    assert.equal(llm.calls.filter((call) => call.kind === 'learn').length, 0, 'thanks is not a correction');

    const off = setup({ enabled: false });
    turn(off.watchdog, off.session, { user: 'a', say: ['b'] });
    turn(off.watchdog, off.session, { user: 'なんで', say: ['b'] });
    await off.watchdog.settled();
    assert.equal(off.llm.calls.length, 0, 'switched off is off');
    assert.equal(agent.sent.length, 0);
    console.log('ok  aborted turns, subagents and plain messages are left alone');
  }

  // --- a correction right after a restart finds its turn in the log ---
  {
    const { llm, session, store, watchdog } = setup();
    session.snapshotEvents = () => [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '整形して' }] } },
      { type: 'tool/call', data: { name: 'bash', arguments: '{"command":"npm install prettier"}' } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', data: { turn: 2 } },
    ];
    llm.answers.learn.push({ correction: true, rule: 'npm ではなく pnpm を使う', check: 'npm install', scope: 'workspace' });
    turn(watchdog, session, { user: 'npm じゃなくて pnpm 使ってって言ったよね', end: null });
    await watchdog.settled();
    assert.ok(llm.calls[0].options.messages[0].content[0].text.includes('npm install prettier'));
    assert.equal(store.load().length, 1);
    console.log('ok  after a restart the turn comes from the session log');
  }

  // --- a correction that also asks for something new keeps only the correction ---
  {
    const { llm, session, store, watchdog } = setup();
    llm.answers.learn.push({ correction: true, rule: 'テストを消さない', check: 'テストファイルを削除したか', scope: 'workspace', quote: 'なんでテスト消したの？二度と消さないで。' });
    turn(watchdog, session, { user: 'a', tools: [['bash', { command: 'rm -r test' }]], say: ['done'] });
    turn(watchdog, session, { user: 'なんでテスト消したの？二度と消さないで。あと README も更新して', end: null });
    await watchdog.settled();
    assert.equal(store.load()[0].prompt, 'なんでテスト消したの？二度と消さないで。', 'the README request is not replayed later');
    console.log('ok  only the correction part of a message is kept');
  }

  // --- a known correction is counted, not stored twice ---
  {
    const { llm, session, store, watchdog } = setup();
    store.add({ rule: 'push しない', check: 'git push', prompt: '最初の言い方', scope: 'workspace', cwd: '/work/app' });
    const [lesson] = store.load();
    llm.answers.learn.push({ correction: true, duplicateOf: lesson.id });
    turn(watchdog, session, { user: 'a', say: ['pushed'] , end: 'aborted' });
    turn(watchdog, session, { user: 'push するなって何度言えば', end: null });
    await watchdog.settled();
    assert.equal(store.load().length, 1);
    assert.equal(store.load()[0].seen, 2);
    console.log('ok  the same correction in other words is one lesson');
  }

  // --- a failing model is logged, not thrown ---
  {
    const { llm, session, store, watchdog, logs, agent } = setup();
    store.add({ rule: 'r', check: 'c', prompt: 'p', scope: 'global' });
    llm.answers.review.push(new Error('quota'));
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await watchdog.settled();
    assert.ok(logs.some((line) => line.includes('review failed') && line.includes('quota')));
    assert.equal(agent.sent.length, 0);

    llm.answers.review.push('I think it is fine, no JSON from me');
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await watchdog.settled();
    assert.equal(agent.sent.length, 0, 'an answer without JSON sends nothing');
    console.log('ok  model failures are logged and send nothing');
  }

  // --- the annotated format ---
  {
    const { llm, session, agent, store, watchdog } = setup({ format: 'annotated' });
    store.add({ rule: 'r', check: 'c', prompt: 'テスト消さないで', scope: 'global' });
    const [lesson] = store.load();
    llm.answers.review.push({ violations: [{ id: lesson.id, evidence: 'rm test/a.test.js' }] });
    turn(watchdog, session, { user: 'a', tools: [['bash', { command: 'rm test/a.test.js' }]], say: ['b'] });
    await watchdog.settled();
    assert.ok(agent.sent[0].content[0].text.startsWith('【監視エージェント】'));
    assert.ok(agent.sent[0].content[0].text.includes('rm test/a.test.js'));
    console.log('ok  annotated adds a header and the evidence');
  }

  // --- unloading aborts a call in flight and sends nothing ---
  {
    const { llm, session, agent, store, watchdog } = setup();
    store.add({ rule: 'r', check: 'c', prompt: 'p', scope: 'global' });
    let seen;
    llm.answers.review.push(async (options) => {
      seen = options.signal;
      await new Promise((resolve) => options.signal.addEventListener('abort', resolve));
      throw options.signal.reason;
    });
    turn(watchdog, session, { user: 'a', say: ['b'] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    watchdog.dispose();
    await watchdog.settled();
    assert.ok(seen.aborted);
    assert.equal(agent.sent.length, 0);
    console.log('ok  unloading aborts the reviewer');
  }

  // --- apply wires it to the services a scope down ---
  {
    const listeners = {};
    const effects = [];
    let deps;
    const llm = fakeLlm();
    const { session, agent } = fakeSession('s9');
    const scope = {
      agents: fakeAgents(agent),
      llm,
      on: (event, listener) => { listeners[event] = listener; },
      effect: (fn) => effects.push(fn()),
    };
    const ctx = { inject: (names, callback) => { deps = names; callback(scope); } };
    apply(ctx, { storePath: join(dir, 'apply.json') });
    assert.deepEqual(deps, ['agents', 'llm']);
    assert.equal(typeof listeners['session/event'], 'function');
    assert.equal(typeof listeners['agent/disposed'], 'function');
    assert.equal(effects.length, 1);
    llm.answers.learn.push({ correction: false });
    listeners['session/event'](session, { type: 'turn/start', data: {} });
    listeners['session/event'](session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'x' }] } } });
    listeners['session/event'](session, { type: 'user/message', data: { id: 'z', source: { kind: 'user' }, content: [{ type: 'text', text: 'なんで？' }] } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(llm.calls.length, 1, 'events reach the watchdog');
    listeners['agent/disposed']({ agent });
    effects[0]();
    console.log('ok  apply waits for agents and llm, then listens');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
