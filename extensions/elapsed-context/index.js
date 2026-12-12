import { createUserMessage } from '@deepseek-ai/dsh-llm/message'
import { name, projection, reading } from './clock.js'

export { name }
export const inject = ['agents', 'agentPresets', 'loader', 'sessions', 'sessionPersistence', 'sessionProjections']

// Guard the live revision, not just a preset name from a persisted header.
// Unknown or combined clock compositions pass through without an addition.
function selected(ctx, agent) {
  for (const entry of ctx.loader.entries()) {
    if (!entry.disabled && entry.options.name === '@deepseek-ai/dsh-time-context') return false
  }
  const rows = ctx.agentPresets.inspectCompositions(agent.ctx)
  return rows.length === 1 && rows[0].id === name && rows[0].modules.length === 1
    && rows[0].modules[0].moduleName === name
}

export async function apply(ctx) {
  const ready = ctx.sessionProjections.register(projection)
  ctx.on('agent/pre-step', async ({ agent, turn, step, messages, signal }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || step !== 1 || signal.aborted || !selected(ctx, agent)) return decision
    const handle = await ready
    const session = agent.session
    const before = handle.stateOf(session)
    if (!before?.receipt || !await ctx.sessions.flush(session)) return decision
    ctx.fiber.assertActive()
    if (signal.aborted || ctx.sessions.get(session.id) !== session
      || !selected(ctx, agent) || handle.stateOf(session) !== before) return decision
    const text = reading(before, turn, messages, decision.messages)
    if (!text) return decision
    const context = createUserMessage({
      content: [{ type: 'text', text: '<system-reminder>\n' + text + '\n</system-reminder>' }],
      source: { kind: name, form: 'snapshot', sections: [{ name, text }] },
    })
    return { ...decision, messages: [...decision.messages, context] }
  }, { prepend: true })
  await ready
}
