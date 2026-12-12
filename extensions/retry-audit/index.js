import { summarize } from './audit.js'

export const inject = ['commands', 'agents']
const response = text => ({ kind: 'success', text })
const missing = '照合不可：この会話の直近の完了ステップを確認できません。切替・再送はしません。'

// No listeners on the request, retry, tool or model-selection paths. The
// explicit command reads a narrow, stable slice of its own Session only.
export function apply(ctx) {
  ctx.commands.register({
    name: 'retryaudit', recordInput: false, description: '直近の再試行と切替できない理由を確認',
    input: { hint: '引数を入れずに Enter で確認' },
    async handler({ agent, signal, rawInput, attachments }) {
      if (rawInput.trim() || attachments.length) return response('引数・添付なしで /retryaudit を実行してください。')
      try {
        const { session } = agent
        const limit = session.seq
        const stable = () => !signal.aborted && agent.status === 'idle' && agent.session === session &&
          session.seq === limit && ctx.agents.get(agent.id) === agent
        if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(session.inheritedEventCount) ||
            session.inheritedEventCount < 0 || !stable()) return response(missing)
        const boundary = ctx.agents.turnBoundaryOf(session)
        const start = boundary.lastStepStartSeq
        const end = boundary.lastStepBoundary?.seq
        if (boundary.openTurnStartSeq !== null || boundary.lastStepBoundary?.kind !== 'end' ||
            !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < session.inheritedEventCount || end <= start || end >= limit || end - start >= 256)
          return response(missing)

        // Headers are deltas. A later model selection is not the request that
        // ran. Compare the last folded header against the request/context.
        const config = session.requestHeader()?.config
        const route = session.requestContext()
        if (!config?.provider || !config.model || config.provider !== route?.provider || config.model !== route.model)
          return response(missing)

        const events = await session.readEvents(start, Math.min(limit, end + 33))
        if (!stable() || events[0]?.seq !== start || events[0]?.data?.turn !== boundary.lastTurn ||
            events[end - start]?.type !== 'step/end') return response(missing)
        return response(summarize(events, route) ?? missing)
      } catch { return response(missing) }
    },
  })
}
