// In-memory *synthetic* Session only. The real DSH pruner and region
// transaction run against a fixed summarizer. No tool or model is invoked.
import assert from 'node:assert/strict';

export async function compactFixture(load, header, settle = true) {
  const { Context } = await load('cordis');
  const { default: Data } = await load('dsh-session-data-persisted');
  const { default: Sessions, validateSessionLog } = await load('dsh-session-store');
  const { default: Projections } = await load('dsh-session-projection');
  const { default: Meter } = await load('dsh-token-meter');
  const { default: Pruner } = await load('dsh-compaction-tool-result-pruner');
  const { default: Engine } = await load('dsh-compaction-basic');
  const { default: Llm, createUserMessage, createMessage, createToolResultMessage } = await load('dsh-llm');
  class FixtureEngine extends Engine {
    async summarize() {
      return {
        summary: [{ type: 'text', text: 'SYNTHETIC_SUMMARY' }],
        rawOutput: [{ type: 'reasoning', text: 'SYNTHETIC_PRIVATE' }],
        provider: 'fixture', model: 'fixture',
      };
    }
  }
  const ctx = new Context();
  new Llm(ctx);
  new Data(ctx);
  new Sessions(ctx);
  new Projections(ctx);
  new Meter(ctx);
  const pruner = new Pruner(ctx, { thresholdChars: 300, headChars: 40, tailChars: 40 });
  const engine = new FixtureEngine(ctx);
  const data = await ctx.sessionData.create(header);
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  const detach = ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  const append = (type, info, intent) => session.append(type, info, intent).seq;
  const claim = turn => {
    const call = { turn, step: 1, callId: 'SYNTHETIC_ID_' + turn, name: 'fixture',
      arguments: '{"test":"SYNTHETIC_ARGUMENT"}' };
    append('turn/start', { turn });
    const first = append('user/message', createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: 'SYNTHETIC_PROMPT '.repeat(150) }] }), { surfaceOp: 'append' });
    append('step/start', { turn, step: 1 });
    if (turn === 1) append('request/header', { header: { config: { provider: 'fixture', model: 'fixture' } }, reason: 'initial' });
    append('assistant/message', { turn, step: 1, stream: [], message: createMessage({
      role: 'assistant', source: { kind: 'model', model: 'fixture', provider: 'fixture' },
      content: [{ type: 'tool-call', id: call.callId, name: call.name, arguments: call.arguments }],
    }) }, { surfaceOp: 'append' });
    const tool = append('tool/call', call);
    const id = 'SYNTHETIC_APPROVAL_' + turn;
    const ask = append('approval/asked', { id, callId: call.callId, toolName: call.name, reason: 'SYNTHETIC_REASON' });
    return { first, ask, tool, id, call };
  };
  const close = ({ id, call, tool }) => {
    const turn = call.turn;
    const decision = append('approval/decided', { id, outcome: turn === 1 ? 'allowed-once' : 'rejected' });
    const result = append('tool/result', {
      turn, step: 1, message: createToolResultMessage({ callId: call.callId, isError: turn !== 1,
        content: [{ type: 'text', text: 'SYNTHETIC_OUTPUT '.repeat(turn === 1 ? 150 : 1) }] }),
      meta: { placeholder: 'SYNTHETIC_PATH' },
    }, { surfaceOp: 'append', sourceEventSeqs: [tool] });
    append('step/end', { turn, step: 1 });
    append('turn/end', { turn, reason: { kind: 'completed' } });
    return { result, decision };
  };
  try {
    const old = claim(1);
    const { result: original } = close(old);
    const current = claim(2);
    const { pruned } = pruner.pruneSession(session);
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].originalSeq, original);
    const replacement = pruned[0].replacementSeq;
    const span = await engine.compactRegion(old.first, replacement, { session, options: {} }, new AbortController().signal);
    assert.ok(span.shadowedSeqs.includes(replacement));
    // Only the previous balanced turn was summarized, never the pending call.
    assert(!span.shadowedSeqs.includes(current.tool));
    const later = settle ? close(current) : {};
    append('session/title', { title: header.id, messageSeqs: [], source: { kind: 'user' } });
    const events = [...await session.readonlyView().readEvents()];
    validateSessionLog(header, events);
    return { events, refs: { original, replacement, tool: current.tool, ask: current.ask, start: span.startSeq,
      summary: span.summarySeq, end: span.endSeq, ...later } };
  } finally {
    detach();
    await data.close();
    await ctx.fiber.dispose();
  }
}
