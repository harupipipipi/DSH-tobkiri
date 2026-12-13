import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { controls, criterion, digest, exact, fingerprint, judge, label, observe, pilot,
  requireThat, toolName, version } from './evidence.js'

const positive = n => Number.isSafeInteger(n) && n > 0
const sameGoal = (a, b) => a.goalId === b.goalId && a.revision === b.revision && a.sessionId === b.sessionId
const actions = { read: [], prepare: ['plan'], test: ['criterionId', 'text', 'review'] }

function locate(ctx, ref) {
  requireThat(exact(ref, ['sessionId', 'goalId', 'revision', 'turn']) && label(ref.sessionId, 256) &&
    label(ref.goalId, 256) && positive(ref.revision) && Number.isSafeInteger(ref.turn) && ref.turn >= 0)
  const agent = ctx.agents.get(ref.sessionId)
  requireThat(agent && agent.id === ref.sessionId && agent.session.id === ref.sessionId &&
    agent.session.header.origin !== 'subagent' && !ctx.workspaceRegistry.archivedSessionIds.includes(agent.id) &&
    !ctx.workingDirectory.host(agent.session), 'SESSION')
  const goal = ctx.goals.get(agent)
  const boundary = ctx.agents.turnBoundaryOf(agent.session)
  requireThat(goal && goal.id === ref.goalId && goal.revision === ref.revision &&
    goal.phase !== 'complete' && boundary.lastTurn === ref.turn, 'STALE')
  return { agent, round: goal.roundsStarted, cursor: agent.session.seq, open: boundary.openTurnStartSeq !== null }
}

// Only an explicit local UI request can hold a pending invocation. The tool
// receives no artifact/condition in arguments and returns only a digest.
// Session log entries aren't fabricated for a call outside a model step.
function fixtureDispatcher(ctx) {
  const pending = new WeakMap()
  const tool = {
    name: toolName,
    description: 'Reserved for the local Goal evidence panel. Not available to the model.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object', properties: { proof: { type: 'string' } },
      required: ['proof'], additionalProperties: false }, render: () => [{ type: 'text', text: 'Local fixture result' }] },
    async execute(args, exec) {
      const job = pending.get(exec.agent)
      requireThat(job && !job.used && !exec.parent && !exec.host && exec.definition === tool &&
        exec.callId === job.callId && exec.rootCallId === job.callId && exact(args, []), 'NOT_SELECTED')
      exec.signal.throwIfAborted()
      job.used = true
      return { proof: job.run() }
    },
  }
  const visible = agent => agent === undefined || pending.has(agent)
  ctx.tools.include({
    get: (name, agent) => name === toolName && visible(agent) ? tool : undefined,
    getAll: agent => visible(agent) ? [tool] : [],
  })

  return async (agent, attempt, run, signal) => {
    if (pending.has(agent)) return
    const callId = 'call-' + randomUUID()
    const job = { callId, run, used: false }
    pending.set(agent, job)
    try {
      if (ctx.tools.get(toolName, agent) !== tool) return
      attempt.callId = callId
      const batch = await ctx.tools.execute({
        agent, signal, calls: [{ type: 'tool-call', id: callId, name: toolName, arguments: '{}' }],
      })
      signal.throwIfAborted()
      const row = batch.results[0]
      if (batch.results.length !== 1 || row?.callId !== callId || row.result?.isError !== false || !job.used ||
        !exact(row.result.value, ['proof']) || row.result.value.proof !== attempt.proof) return
      attempt.invocation = 'ok'
    } catch { /* Unsupported root, denial, cancellation or malformed output: never pass. */ }
    finally { if (pending.get(agent) === job) pending.delete(agent) }
  }
}

export function evidenceService(ctx) {
  const dispatch = fixtureDispatcher(ctx)
  const sessions = new WeakMap()
  ctx.on('goal/changed', ({ agent }) => sessions.delete(agent), { global: true })
  ctx.on('agent/disposed', ({ agent }) => sessions.delete(agent), { global: true })
  ctx.on('workspace/session-archived', ({ sessionId }) => {
    const agent = ctx.agents.get(sessionId)
    if (agent) sessions.delete(agent)
  })

  return async (request, signal) => {
    const { ref, op } = request ?? {}
    requireThat(typeof op === 'string' && Object.hasOwn(actions, op) &&
      exact(request, op === 'read' ? ['ref', 'op'] : ['ref', 'op', 'epoch', 'revision', ...actions[op]]))
    signal.throwIfAborted()
    const { agent, round, cursor, open } = locate(ctx, ref)
    let book = sessions.get(agent)
    if (!book || !sameGoal(book.ref, ref)) {
      book = { ref: { ...ref }, epoch: randomUUID(), revision: 0, entries: [], busy: false }
      sessions.set(agent, book)
    }
    requireThat(!book.busy, 'BUSY')
    function snapshot() {
      return structuredClone({ epoch: book.epoch, revision: book.revision, entries: book.entries })
    }
    if (op === 'read') return snapshot()
    requireThat(request.epoch === book.epoch && request.revision === book.revision, 'CONFLICT')
    const prepare = op === 'prepare'
    let entry, plan
    if (prepare) {
      plan = criterion(request.plan)
      requireThat(book.entries.length < 8, 'LIMIT')
      requireThat(!book.entries.some(entry => entry.plan.id === plan.id), 'DUPLICATE')
      entry = { plan, pilot: null, trials: [] }
    } else {
      entry = book.entries.find(e => e.plan.id === request.criterionId)
      requireThat(entry)
      plan = entry.plan
      requireThat(entry.trials.length < plan.limit, 'LIMIT')
      requireThat(plan.fixture === 'human' ? label(request.review, 300) : request.review === '')
      requireThat(plan.fixture === 'human' || entry.pilot?.status === 'pass', 'PILOT')
    }
    const human = plan.fixture === 'human'
    const artifactHash = prepare ? human ? null : digest(JSON.stringify(controls(plan))) : version(request.text)
    const attempt = {
      ...ref, round, cursor, open, criterionId: plan.id, planHash: plan.planHash, artifactHash,
      kind: prepare ? 'pilot' : 'trial', attemptId: 'trial-' + randomUUID(), callId: null,
      tool: human ? null : toolName, invocation: 'skipped', status: 'unknown',
      observedAt: Date.now(), elapsedMs: 0, proof: null,
      observation: { verdict: 'unknown', reason: human ? 'review' : 'no-version' },
    }
    function current() {
      signal.throwIfAborted()
      requireThat(locate(ctx, ref).agent === agent && sessions.get(agent) === book, 'STALE')
    }
    book.busy = true
    book.revision++
    if (prepare) book.entries.push(entry)
    if (prepare && !human) entry.pilot = attempt
    if (!prepare) entry.trials.push(attempt)
    try {
      if (human) {
        if (!prepare) attempt.observation.note = request.review
      } else if (artifactHash) {
        const started = performance.now()
        attempt.invocation = 'unverified'
        // Local observations are provisional until the tool receipt and the
        // current Goal/turn have both been checked. Keep the consumed slot,
        // not a positive result from a withdrawn or superseded request.
        const candidate = { ...attempt }
        try {
          await dispatch(agent, candidate, () => {
            current()
            candidate.observation = prepare ? pilot(plan) : observe(plan, request.text)
            candidate.proof = fingerprint(candidate)
            return candidate.proof
          }, signal)
          current()
        } catch (error) {
          attempt.observation = { verdict: 'unknown', reason: signal.aborted ? 'cancelled' : 'stale' }
          throw error
        } finally {
          attempt.callId = candidate.callId
          attempt.elapsedMs = Math.round((performance.now() - started) * 100) / 100
        }
        if (candidate.invocation !== 'ok' || candidate.proof !== fingerprint(candidate)) {
          attempt.observation = { verdict: 'unknown', reason: 'tool' }
        } else {
          attempt.invocation = 'ok'
          attempt.proof = candidate.proof
          attempt.observation = candidate.observation
          if (prepare) {
            attempt.status = isDeepStrictEqual(attempt.observation, {
              verdict: 'pass', reason: 'controls', positive: 'pass', negative: 'fail',
            }) ? 'pass' : 'unknown'
          } else attempt.status = judge(ref, plan, artifactHash, entry.trials.at(-1))
        }
      }
      current()
      return snapshot()
    } finally {
      book.busy = false
    }
  }
}
