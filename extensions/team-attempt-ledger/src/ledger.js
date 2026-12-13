import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

const uuid = z.uuid()
const positive = z.number().int().positive()
const token = z.string().regex(/^[\w:-]{1,128}$/)
const label = z.string().trim().normalize().min(1).max(36)
  .refine(v => v.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const spec = z.strictObject({
  name: label,
  roles: z.array(label).min(1).max(8).refine(a => new Set(a).size === a.length),
  limit: positive.max(8),
})
const fingerprint = t => digest([1, t.name, t.roles, t.limit])
const team = spec.extend({ id: uuid, revision: z.literal(1), hash }).refine(t => fingerprint(t) === t.hash)
const target = z.strictObject({ id: token, revision: positive, ownerId: token })
const observationMs = 30 * 60 * 1000
const attempt = z.strictObject({
  id: uuid, host: uuid, created: positive, until: positive, accepted: positive.optional(),
  phase: z.enum(['waiting', 'active', 'lost', 'failed', 'cancelled', 'reported']),
  changed: positive, lostAt: positive.optional(),
}).refine(a => {
  const { created, accepted, changed, lostAt, until, phase } = a
  if (until !== created + observationMs || changed < created) return false
  if (accepted !== undefined && (accepted < created || accepted >= until || accepted > changed)) return false
  if (lostAt !== undefined && (lostAt < (accepted ?? created) || lostAt >= until || lostAt > changed)) return false
  // Only an explicit cancellation can follow loss or expiry. Failure may
  // precede acceptance, but a result always requires an acceptance record.
  if (phase === 'cancelled') return true
  if (changed >= until) return false
  if (phase === 'lost') return lostAt === changed
  if (lostAt !== undefined) return false
  if (phase === 'waiting') return accepted === undefined && changed === created
  if (phase === 'active') return accepted === changed
  return phase === 'failed' || accepted !== undefined
})
const assignment = z.strictObject({
  id: uuid, task: target, role: label, attempts: z.array(attempt).min(1).max(16),
})
const run = z.strictObject({
  id: uuid, root: hash, team: uuid, generation: positive, created: positive,
  assignments: z.array(assignment).max(32),
})
const open = a => ['waiting', 'active', 'lost'].includes(a.phase)
const pending = run => run.assignments.filter(v => open(v.attempts.at(-1))).length

// Schema v1 is append-only. Check references and transition invariants
// before displaying a book or replacing it. Never repair by deletion.
function consistent(b) {
  const ids = new Set(), names = new Set(), definitions = new Map()
  const latest = new Map(), tasks = new Map()
  let version = b.teams.length + b.runs.length, count = 0
  for (const t of b.teams) {
    if (names.has(t.name) || ids.has(t.id)) return false
    ids.add(t.id)
    names.add(t.name)
    definitions.set(t.id, { team: t, generation: 0, occupied: 0 })
  }
  for (const r of b.runs) {
    const def = definitions.get(r.team), prior = latest.get(r.root)
    if (!def || ids.has(r.id) || r.generation !== def.generation + 1) return false
    def.generation = r.generation
    if (prior && (pending(prior) || (!prior.assignments.length && prior.team === r.team))) return false
    ids.add(r.id)
    latest.set(r.root, r)
    for (const a of r.assignments) {
      if (ids.has(a.id) || !def.team.roles.includes(a.role) || !a.attempts.length) return false
      ids.add(a.id)
      const key = JSON.stringify([r.root, a.task.id])
      const previous = tasks.get(key)
      if (previous && (previous.task.revision >= a.task.revision || open(previous.attempts.at(-1)))) return false
      tasks.set(key, a)
      for (const [i, trial] of a.attempts.entries()) {
        count++
        if (ids.has(trial.id) || count > 512) return false
        if (i > 0 && !['failed', 'cancelled'].includes(a.attempts[i - 1].phase)) return false
        ids.add(trial.id)
        // Each trial creation (including retry), acceptance, loss and
        // terminal step advanced the durable book version exactly once.
        version += 1 + Number(!!trial.accepted) + Number(!!trial.lostAt) + Number(!open(trial))
      }
    }
    def.occupied += pending(r)
    if (def.occupied > def.team.limit) return false
  }
  return b.version === version
}

const book = z.strictObject({
  version: z.number().int().nonnegative(), teams: z.array(team).max(16), runs: z.array(run).max(96),
}).refine(consistent)
export const domain = {
  name: 'tobkiri_team_attempt_ledger', version: 1, layout: 'per-record',
  tables: { books: { valueSchema: book } },
}

const mutation = { sessionId: token, stamp: uuid, version: z.number().int().nonnegative() }
const command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), sessionId: token }),
  z.strictObject({ op: z.literal('define'), ...mutation, definition: spec }),
  z.strictObject({ op: z.literal('use'), ...mutation, team: uuid }),
  z.strictObject({ op: z.literal('record'), ...mutation, run: uuid, task: target, role: label }),
  z.strictObject({ op: z.literal('step'), ...mutation, run: uuid, assignment: uuid, attempt: uuid,
    event: z.enum(['accept', 'lost', 'failed', 'cancelled', 'reported', 'retry']) }),
])

export class Conflict extends Error {}
function check(condition, reason = 'changed') {
  if (!condition) throw new Conflict(reason)
}

// One live ordinary root, in one registered workspace. Only its own task ids,
// revisions and owners are read. Never load a cold root or change Team mode.
function source(ctx, sessionId) {
  const session = ctx.sessions.get(sessionId)
  const agent = ctx.agents.get(sessionId)
  const spaces = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sessionId))
  check(session && session.id === sessionId && agent?.id === sessionId && agent.session === session
    && session.header.origin === undefined
    && Number.isSafeInteger(session.header.createdAt) && ctx.subagents.rootOf(agent) === agent
    && spaces.length === 1 && !ctx.workspaceRegistry.archivedSessionIds.includes(sessionId), 'unavailable')
  check(['workspace-write', 'danger-full-access'].includes(ctx.sandboxPolicy.resolve({ session }).mode), 'unavailable')
  const bucket = digest([spaces[0].id, spaces[0].createdAt])
  const root = digest([bucket, sessionId, session.header.createdAt])
  const enabled = ctx.agentTeams.isEnabled(agent)
  const board = enabled ? ctx.agentTeams.listTasks(agent) : []
  const counts = new Map()
  for (const { id } of board) counts.set(id, (counts.get(id) ?? 0) + 1)
  const tasks = board.flatMap(({ id, revision, ownerId, status }) => {
    const parsed = target.safeParse({ id, revision, ownerId })
    return counts.get(id) === 1 && status === 'in_progress' && parsed.success ? [parsed.data] : []
  })
  return { session, agent, root, bucket, tasks, enabled }
}

const same = (a, b) => a.id === b.id && a.revision === b.revision && a.ownerId === b.ownerId
// The official board advances the revision even if both owners share a
// display name. A stale view must not resurrect a superseded assignment.
function reconcile(b, live) {
  const latest = new Map()
  for (const r of b.runs) {
    if (r.root !== live.root) continue
    for (const a of r.assignments) latest.set(a.task.id, a.task)
  }
  live.tasks = live.tasks.filter(t => {
    const previous = latest.get(t.id)
    return !previous || t.revision > previous.revision || same(t, previous)
  })
  return live
}
const matches = (live, task) => live.tasks.some(t => same(t, task))
function reason(live, task, trial) {
  if (!open(trial)) return null
  if (!matches(live, task)) return 'task'
  if (trial.host !== live.stamp) return 'restart'
  if (live.now >= trial.until || live.now < trial.changed) return 'expired'
  return trial.phase === 'lost' ? 'lost' : null
}
function slots(b, id) {
  return b.runs.reduce((count, r) => count + (r.team === id ? pending(r) : 0), 0)
}
function view(b, live) {
  const runs = b.runs.filter(r => r.root === live.root).map(({ root, assignments, ...r }) => ({
    ...r, assignments: assignments.map(a => ({
      ...a, current: matches(live, a.task), reason: reason(live, a.task, a.attempts.at(-1)),
      attempts: a.attempts.map(({ host, ...publicFields }) => publicFields),
    })),
  }))
  return {
    version: b.version, stamp: live.stamp, at: live.now, enabled: live.enabled, tasks: live.tasks,
    teams: b.teams.map(t => ({ ...t, occupied: slots(b, t.id) })), runs,
  }
}

function transition(b, c, live) {
  const { root, now } = live
  const current = b.runs.findLast(r => r.root === root)
  if (c.op === 'define') {
    check(live.enabled)
    check(b.teams.length < 16, 'full')
    check(!b.teams.some(t => t.name === c.definition.name), 'duplicate')
    b.teams.push({ ...c.definition, id: randomUUID(), revision: 1, hash: fingerprint(c.definition) })
    return
  }
  if (c.op === 'use') {
    check(live.enabled && b.teams.some(t => t.id === c.team))
    check(!current || (pending(current) === 0 && (current.assignments.length > 0 || c.team !== current.team)), 'pending')
    check(b.runs.length < 96, 'full')
    const generation = b.runs.filter(r => r.team === c.team).length + 1
    b.runs.push({ id: randomUUID(), root, team: c.team, generation, created: now, assignments: [] })
    return
  }
  check(current?.id === c.run)
  const def = b.teams.find(t => t.id === current.team)
  function newTrial() {
    // An unresolved attempt consumes a slot even after its observation
    // deadline. Only the owner can close it. No dispatch or lease renewal.
    check(slots(b, def.id) < def.limit, 'limit')
    check(b.runs.flatMap(r => r.assignments).reduce((n, a) => n + a.attempts.length, 0) < 512, 'full')
    return { id: randomUUID(), host: live.stamp, created: now, changed: now, until: now + observationMs, phase: 'waiting' }
  }
  if (c.op === 'record') {
    check(matches(live, c.task) && def.roles.includes(c.role))
    check(current.assignments.length < 32, 'full')
    for (const r of b.runs.filter(r => r.root === root)) {
      check(!r.assignments.some(a => a.task.id === c.task.id
        && (same(a.task, c.task) || open(a.attempts.at(-1)))), 'duplicate')
    }
    current.assignments.push({ id: randomUUID(), task: c.task, role: c.role, attempts: [newTrial()] })
    return c.task
  }

  const item = current.assignments.find(a => a.id === c.assignment)
  const last = item?.attempts.at(-1)
  check(last?.id === c.attempt)
  if (c.event === 'retry') {
    check(['failed', 'cancelled'].includes(last.phase) && matches(live, item.task))
    check(item.attempts.length < 16, 'full')
    item.attempts.push(newTrial())
    return item.task
  }
  check(open(last))
  check(now >= last.changed, 'uncertain')
  if (c.event !== 'cancelled') check(!reason(live, item.task, last), 'uncertain')
  if (c.event === 'accept') {
    check(last.phase === 'waiting')
    last.phase = 'active'
    last.accepted = now
  } else {
    if (c.event === 'reported') check(last.phase === 'active')
    if (c.event === 'lost') last.lostAt = now
    last.phase = c.event
  }
  last.changed = now
  if (c.event !== 'cancelled') return item.task
}

// Per Host, serialize even the first insert with durable publication. A
// rejected or lost reply is never retried. Re-reading reconciles the view.
export function ledger(ctx, table) {
  const stamps = new WeakMap()
  // A Session may outlive its root Agent. Retire only the exact published
  // identity; a delayed disposal of an older Agent must not retire its successor.
  ctx.on?.('agent/disposed', ({ agent }) => {
    if (stamps.get(agent.session)?.agent === agent) stamps.delete(agent.session)
  })
  let lastSeen = 0
  function inspect(id) {
    const live = source(ctx, id)
    const previous = stamps.get(live.session)
    if (previous?.agent !== live.agent || previous.root !== live.root) {
      stamps.set(live.session, { agent: live.agent, root: live.root, id: randomUUID() })
    }
    lastSeen = Math.max(lastSeen, Date.now())
    return { ...live, stamp: stamps.get(live.session).id, now: lastSeen }
  }
  async function handle(raw) {
    const parsed = command.safeParse(raw)
    check(parsed.success, 'invalid')
    const c = parsed.data
    const live = inspect(c.sessionId)
    const stored = table.get(live.bucket)
    const b = book.parse(stored === undefined ? { teams: [], runs: [], version: 0 } : stored)
    reconcile(b, live)
    if (c.op === 'list') return view(b, live)
    check(c.version === b.version && c.stamp === live.stamp)
    const bound = transition(b, c, live)
    b.version++
    await table.put(live.bucket, book.parse(b))
    // A committed write may race a Team change. Do not confirm it against a
    // different owner, roll it back or resend it; require an explicit read.
    const fresh = reconcile(b, inspect(c.sessionId))
    check(live.stamp === fresh.stamp && (!bound || matches(fresh, bound)))
    return view(b, fresh)
  }
  let tail = Promise.resolve()
  return {
    handle(raw) {
      const result = tail.then(() => handle(raw))
      tail = result.catch(() => {})
      return result
    },
    drain: () => tail,
  }
}
