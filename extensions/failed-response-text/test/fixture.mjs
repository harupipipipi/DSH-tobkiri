export const visible = 'Public partial\n<em>plain only</em>';
export const run = (index, ...texts) => ({
  type: 'text-chunks', index, time0: 10, dt: texts.slice(1).map(() => 1), texts,
});
export const raw = chunk => ({ type: 'chunk', time: 10, chunk });
export const failed = () => raw({ type: 'finish', reason: {
  kind: 'error', failure: { code: 'TRANSPORT', message: 'PRIVATE-PROVIDER-DIAGNOSTIC' },
} });
export const mixed = () => [
  { type: 'reasoning-chunks', index: 0, time0: 10, dt: [], texts: ['PRIVATE-REASONING'] },
  raw({ type: 'block-start', index: 1, blockType: 'text' }),
  run(1, 'Public ', 'partial\n', '<em>plain only</em>'),
  raw({ type: 'block-end', index: 1, block: { type: 'text', text: visible } }),
  { type: 'tool-call-chunks', index: 2, time0: 12, dt: [], id: 'synthetic', name: 'inert',
    args: ['PRIVATE-TOOL-ARGUMENT'] },
  failed(),
];

// Three independent closed turns. This is a synthetic log, not a provider
// request, an agent instruction or an invocation of the embedded tool.
export function fixture(time = 1000) {
  const events = [];
  const add = (type, data, append = false) => events.push({
    type, data, time: time + events.length, seq: events.length, ...(append ? { surfaceOp: 'append' } : {}),
  });
  const error = { code: 'TRANSPORT', message: 'Synthetic disconnect' };
  for (const turn of [1, 2, 3]) {
    const step = { turn, step: 1 };
    add('turn/start', { turn });
    add('step/start', step);
    if (turn === 1) add('system/message', { ...step, message: {
      id: 'synthetic-system', role: 'system', content: [], source: { kind: 'system-prompt' },
    } }, true);
    add('user/message', { id: 'user-' + turn, role: 'user',
      content: [{ type: 'text', text: 'Example ' + turn }], source: { kind: 'user' } }, true);
    if (turn === 1) add('request/header', { reason: 'initial', header: { config: { provider: 'synthetic', model: 'synthetic' } } });
    if (turn < 3) {
      add('assistant/attempt', { ...step, stream: [run(0, 'DO-NOT-JOIN-' + turn), failed()] });
      const retry = { ...step, retry: 1, retryId: 'synthetic-retry-' + turn };
      add('llm/retry', { ...retry, delayMs: 0, mode: 'normal', provider: 'synthetic',
        maxRetries: 1, policyKey: 'synthetic', failure: error });
      add('llm/retry-started', retry);
    }
    if (turn === 1) add('assistant/attempt', { ...step, stream: mixed() });
    if (turn === 2) add('assistant/message', { ...step, stream: [], message: {
      id: 'synthetic-success', role: 'assistant', content: [{ type: 'text', text: 'Final success' }],
      source: { kind: 'model', provider: 'synthetic', model: 'synthetic' },
    } }, true);
    if (turn === 3) add('assistant/attempt', { ...step, stream: [run(0, 'Authorization: Bea', 'rer PRIVATE-TEST'), failed()] });
    add('step/end', step);
    add('turn/end', { turn, reason: turn === 2 ? { kind: 'completed' } : { kind: 'error', error } });
    if (turn === 1) add('session/title', { title: 'Attempt fixture', source: { kind: 'user' }, messageSeqs: [] });
  }
  return events;
}
