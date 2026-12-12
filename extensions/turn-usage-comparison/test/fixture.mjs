// Recorded shape only: synthetic V4 Session log. No provider or tool call.
export async function fixture(load, id, time) {
  const { createMessage, createToolResultMessage } = await load('dsh-llm');
  const events = [], refs = {};
  let turn, start;
  function add(type, data, intent = {}) {
    const seq = events.length;
    events.push({ type, seq, time: time + seq * 50, data, ...intent });
    return seq;
  }
  const position = () => ({ turn, step: 1 });
  function begin(value) {
    turn = value;
    start = add('turn/start', { turn });
    add('step/start', position());
    if (turn === 1) add('request/header', {
      header: { config: { provider: 'SYNTHETIC_PROVIDER', model: 'SYNTHETIC_MODEL' } }, reason: 'initial',
    });
  }
  function close(reason, ms) {
    add('step/end', position());
    const last = add('turn/end', { turn, reason });
    events[last].time = events[start].time + ms;
    time = events[last].time + 1500;
    return last;
  }
  function calls(n, usage) {
    const blocks = Array.from({ length: n }, (_, i) => ({
      type: 'tool-call', id: 'SYNTHETIC_CALL_' + turn + '_' + i, name: 'SYNTHETIC_TOOL',
      arguments: '{"key":"SYNTHETIC_ARGUMENT"}',
    }));
    const message = createMessage({ role: 'assistant',
      source: { kind: 'model', model: 'SYNTHETIC_MODEL', provider: 'SYNTHETIC_PROVIDER' },
      content: [{ type: 'text', text: 'SYNTHETIC_TEXT' }, ...blocks] });
    const at = add('assistant/message', { ...position(), stream: [], message, ...(usage ? { usage } : {}) }, { surfaceOp: 'append' });
    const record = block => add('tool/call', {
      ...position(), callId: block.id, name: block.name, arguments: block.arguments,
    });
    function result(i, source, skip = false) {
      add('tool/result', { ...position(),
        message: createToolResultMessage({ callId: blocks[i].id, isError: skip,
          content: [{ type: 'text', text: 'SYNTHETIC_OUTPUT' }] }),
        meta: { path: 'SYNTHETIC_PATH' },
        ...(skip ? { error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH', reason: 'SYNTHETIC_REASON' } } : {}),
      }, { surfaceOp: 'append', sourceEventSeqs: [source] });
    }
    return { at, record: i => record(blocks[i]), result };
  }
  if (id === 'synthetic-history') {
    begin(1);
    add('assistant/attempt', { ...position(), stream: [] });
    const retry = { ...position(), retryId: 'SYNTHETIC_RETRY', retry: 1 };
    add('llm/retry', { ...retry, mode: 'normal', policyKey: 'SYNTHETIC_POLICY',
      provider: 'SYNTHETIC_PROVIDER', delayMs: 1, maxRetries: 2, failure: { message: 'SYNTHETIC_FAILURE', code: 'UNKNOWN' } });
    add('llm/retry-started', retry);
    const first = calls(2, { inputTokens: 30, outputTokens: 12, totalTokens: 42 });
    refs.model = first.at;
    const a = first.record(0), b = first.record(1);
    first.result(0, a);
    first.result(1, b);
    refs.firstEnd = close({ kind: 'completed' }, 2000);
    begin(2);
    const aborted = calls(1);
    refs.call = aborted.record(0);
    aborted.result(0, refs.call, true);
    refs.secondEnd = close({ kind: 'aborted', reason: { kind: 'user' } }, 3500);
    begin(3);
    calls(0, { inputTokens: 800, outputTokens: 99, totalTokens: 899 });
    close({ kind: 'max-tokens' }, 10000);
  } else if (id === 'synthetic-interrupted') {
    begin(1);
    const partial = calls(2);
    refs.call = partial.record(0);
    // The other requested call was never recorded as started. DSH, not
    // this fixture, supplies the two distinct recovery codes on resume.
  } else {
    add('turn/start', { turn: 1 });
    add('turn/end', { turn: 1, reason: { kind: 'blocked' } });
  }
  add('session/title', { title: id, messageSeqs: [], source: { kind: 'user' } });
  return { events, refs };
}
