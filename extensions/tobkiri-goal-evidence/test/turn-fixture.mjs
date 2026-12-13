// Test profile only. No IPC in the product, no network listener, user
// message, model step, automatic continuation or real Agent loop.
export const inject = ['agents', 'goals']
export function apply(ctx) {
  if (!process.send || process.env.EVIDENCE_TEST !== 'isolated') throw Error('Test profile required')
  function handle({ action }) {
    const agent = ctx.agents.get('evidence-alpha')
    const goal = agent && ctx.goals.get(agent)
    if (!agent || goal?.id !== 'goal-evidence-alpha' || goal.activation !== 'disarmed') {
      return process.send?.({ ok: false })
    }
    if (action === 'begin') agent.session.append('turn/start', { turn: 2 })
    else if (action === 'end') agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    else if (action === 'revise') ctx.goals.edit(agent, { id: goal.id, revision: 1 }, { objective: '図版を再確認する' })
    else return process.send?.({ ok: false })
    const current = ctx.goals.get(agent)
    process.send?.({ ok: true, revision: current.revision, phase: current.phase,
      turn: ctx.agents.turnBoundaryOf(agent.session).lastTurn })
  }
  process.on('message', handle)
  ctx.effect(() => () => process.off('message', handle))
}
