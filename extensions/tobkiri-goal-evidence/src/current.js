// Presentation only. Never infer a pass from a tool result or an older trial.
// The Host performs receipt verification and supplies the condition verdict.
export function currentEvidence(entry, ref, hash) {
  const { plan, pilot, trials } = entry
  const latest = trials.at(-1)
  const unknown = why => ({ status: 'unknown', why })
  if (plan.fixture !== 'human' && pilot?.status !== 'pass') return unknown('pilot')
  if (!latest) return { status: 'not-run', why: 'pending' }
  if (latest.kind !== 'trial' || latest.sessionId !== ref.sessionId || latest.goalId !== ref.goalId ||
    latest.revision !== ref.revision || latest.criterionId !== plan.id || latest.planHash !== plan.planHash) {
    return unknown('stale')
  }
  if (!hash || !latest.artifactHash) return unknown('no-version')
  if (latest.turn !== ref.turn) return { status: 'not-run', why: 'previous-turn' }
  if (latest.artifactHash !== hash) return { status: 'not-run', why: 'other-version' }
  if (plan.fixture === 'human') return unknown('review')
  const reason = latest.observation?.reason
  if (latest.invocation !== 'ok' || !latest.callId || !latest.attemptId || !latest.proof) {
    return unknown(reason === 'cancelled' || reason === 'stale' ? reason : 'tool')
  }
  if (latest.status !== latest.observation?.verdict) return unknown('tool')
  if (latest.status === 'pass' || latest.status === 'fail') return { status: latest.status, why: 'checked' }
  return unknown(reason === 'unreadable' ? 'unreadable' : 'undecided')
}
