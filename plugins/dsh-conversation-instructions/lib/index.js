import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { principalOf } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import { key, command, source, limit, init, fold, answer, enter } from './state.js';

export const inject = ['commands', 'agents', 'sessionProjections'];

const number = z.number().int().nonnegative();
const body = z.string().min(1).max(limit);
const stamp = z.object({ turn: number, revision: number });
const view = z.object({ id: z.string(), revision: number, text: body.nullable(), last: stamp.nullable() });
const stateSchema = z.object({
  cut: number, view, entry: number.nullable(),
  pending: z.object({ id: z.string(), expected: number, text: body.nullable() }).nullable(),
  snapshot: stamp.extend({ text: body }).nullable(),
});

export async function apply(ctx) {
  const projection = await ctx.sessionProjections.register({
    key, stateVersion: 1, stateSchema, init, apply: fold,
    wire: { summary: false, viewSchema: view, view: state => state.view },
  });

  ctx.commands.register({
    name: command, definitionId: 'dsh-tobkiri-conversation-instructions',
    description: 'この会話だけのユーザー指示を表示・設定・解除',
    input: { hint: 'show | set 版番号 指示 | clear 版番号' },
    handler(invocation) {
      if (principalOf(ctx.invocation)) return { kind: 'error', text: '本人の操作が必要です。' };
      return answer(projection.stateOf(invocation.agent.session), invocation);
    },
  });

  // Keep the original events in the log, but don't leave the transient text
  // in future requests. Replace exactly one still-visible plugin node only.
  function retire(session) {
    const { entry, view } = projection.stateOf(session);
    if (view.id !== session.id || entry === null || !session.surface.nodes.includes(entry)) return;
    session.append('user/message', createUserMessage({
      source: { kind: source + '-retired' }, content: [],
    }), { surfaceOp: { op: 'replace', startSeq: entry, endSeq: entry }, sourceEventSeqs: [entry] });
  }
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') retire(agent.session);
  });
  ctx.on('agent/pre-step', async ({ agent, turn, step, messages, signal }, next) => {
    if (step !== 1) return next();
    // A queued next turn needn't go idle. Also covers interrupted resume and
    // a fork inheriting an earlier in-flight instruction, never its setting.
    retire(agent.session);
    const decision = await next();
    signal.throwIfAborted();
    const state = projection.stateOf(agent.session);
    return state.view.id === agent.session.id
      ? enter(state, turn, messages, decision, createUserMessage)
      : decision;
  });
}
