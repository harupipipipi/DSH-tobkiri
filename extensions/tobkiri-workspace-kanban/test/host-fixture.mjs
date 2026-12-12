// Test-only, outside package.json#files. IPC is inherited only by the isolated
// child in web.mjs. No HTTP bridge, client command, model turn or real profile.
export const inject = ['tools', 'agents', 'workspaceRegistry']
export function apply(ctx) {
  if (!process.send || process.env.KANBAN_FIXTURE !== 'synthetic') throw Error('Test profile required')
  async function handle({ test, input, serial }) {
    if (test !== 'kanban') return
    const respond = value => process.send?.({ serial, ...value })
    try {
      const peer = 'kanban-peer'
      if (input === 'inspect') {
        return respond({ live: ctx.agents.list().map(a => a.id),
          spaces: ctx.workspaceRegistry.list().map(w => ({ id: w.id, sessions: w.sessionIds })) })
      }
      if (input === 'resume synthetic peer') {
        if (!ctx.agents.get(peer)) await ctx.agents.resume({ resumeSessionId: peer })
        return respond({ live: !!ctx.agents.get(peer) })
      }
      const agent = ctx.agents.get(peer)
      if (!agent) return respond({ failed: 'missing agent' })
      if (input === 'downgrade synthetic peer') {
        agent.session.append('sandbox/mode', { mode: 'read-only' })
        return respond({ changed: true })
      }
      const batch = await ctx.tools.execute({
        agent, signal: AbortSignal.timeout(5000),
        calls: [{ type: 'tool-call', id: 'kanban-test-' + serial,
          name: 'tobkiri_workspace_kanban', arguments: JSON.stringify(input) }],
      })
      const result = batch.results[0].result
      if (result.isError) {
        const code = JSON.stringify(result).match(/KANBAN_[A-Z_]+/)?.[0]
        respond({ denied: code ?? result.error?.code ?? 'tool error' })
      } else respond({ board: result.value })
    } catch (error) {
      respond({ failed: error.name })
    }
  }
  process.on('message', handle)
  ctx.effect(() => () => { process.off('message', handle) })
}
