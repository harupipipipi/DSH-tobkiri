import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

const token = z.string().regex(/^[\w:-]{1,128}$/)
const text = max => z.string().trim().min(1).max(max).refine(value =>
  value.isWellFormed() && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value))
const draft = z.strictObject({
  title: text(90), reason: text(400),
  instruction: text(1200).refine(value => !/(?:^|\s)[/@!]\S|\x60\x60\x60|~~~/.test(value)),
  checkpoint: z.enum(['idle', 'manual']),
})
const revision = z.number().int().nonnegative()
const record = z.strictObject({
  id: z.uuid(), rev: revision, origin: z.strictObject({ cardId: token, turn: revision }).nullable(),
  phase: z.enum(['pending', 'later', 'separate', 'reserved', 'staged', 'dismissed']),
  draft: draft.optional(),
}).refine(item => (item.phase === 'dismissed') === (item.draft === undefined))
const board = z.strictObject({ version: revision, entries: z.array(record).max(80) })

// One private Storage Domain, no Session events, model context or settings.
export const domain = {
  name: 'tobkiri_deferred_instructions', version: 1, layout: 'per-record',
  tables: { queues: { valueSchema: board } },
}
const request = z.strictObject({
  sessionId: token,
  op: z.enum(['list', 'cards', 'add', 'edit', 'later', 'separate', 'restore', 'dismiss', 'review', 'reserve', 'receipt']),
  version: revision.optional(), id: z.uuid().optional(), cardId: token.optional(), draft: draft.optional(),
  stamp: token.optional(), placed: z.boolean().optional(),
})

export class Conflict extends Error {}
function requireThat(ok, code = 'conflict') {
  if (!ok) throw new Conflict(code)
}
const key = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const origin = item => item.origin ? 'カード ' + item.origin.cardId + '・ターン ' + item.origin.turn : '本人'
const prompt = item => '【保留案 ' + item.id + '・第' + item.rev + '版・' + origin(item) + '】\n' + item.draft.instruction

// Read only card metadata on request. Card details never become instructions.
// The author must write the exact proposed text in a separate field.
function cards(ctx, session) {
  const { proposals, decisions } = ctx.actionCards.view(session)
  return Object.values(proposals).flatMap(({ cardId, title, brief, turn }) =>
    !Object.hasOwn(decisions, cardId) && token.safeParse(cardId).success && revision.safeParse(turn).success
      && text(90).safeParse(title).success && text(400).safeParse(brief).success
      ? [{ cardId, title, brief, turn }] : []).slice(-20)
}

export function queue(ctx, table) {
  const generations = new WeakMap()
  // The acknowledgement is returned only to the reserving view, never by
  // list(). A host restart leaves unresolved reservations non-replayable.
  const secret = randomUUID()
  const receipt = (generation, id, version) => key([secret, 'receipt', generation, id, version])
  function live(id) {
    const session = ctx.sessions.get(id)
    const agent = ctx.agents.get(id)
    requireThat(session && session.id === id && session.header.origin === undefined
      && agent?.session === session && Number.isSafeInteger(session.header.createdAt)
      && Number.isSafeInteger(session.seq) && !ctx.workspaceRegistry.archivedSessionIds.includes(id), 'unavailable')
    const mode = ctx.sandboxPolicy.resolve({ session }).mode
    requireThat(mode === 'workspace-write' || mode === 'danger-full-access', 'unavailable')
    if (!generations.has(session)) generations.set(session, randomUUID())
    const idle = agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
    const bucket = key([id, session.header.createdAt])
    const generation = generations.get(session)
    const stamp = key([bucket, generation, session.seq, mode, idle])
    return { session, bucket, generation, idle, stamp }
  }

  async function run(raw) {
    const r = request.parse(raw)
    const { bucket, session, idle, stamp, generation } = live(r.sessionId)
    const state = table.get(bucket) ?? { version: 0, entries: [] }
    const view = data => ({ ...data, generation, idle })
    if (r.op === 'list') return view(state)
    if (r.op === 'cards') {
      const known = new Set(state.entries.map(item => item.origin?.cardId))
      return { cards: cards(ctx, session).filter(card => !known.has(card.cardId)), generation }
    }
    requireThat(state.version === r.version && r.id)
    if (r.op === 'receipt') requireThat(r.stamp === receipt(generation, r.id, r.version))
    else if (r.op !== 'reserve') requireThat(r.stamp === generation)
    const row = state.entries.find(item => item.id === r.id)
    const resolve = id => {
      const found = cards(ctx, session).find(card => card.cardId === id)
      requireThat(found)
      return { cardId: id, turn: found.turn }
    }

    let next
    if (r.op === 'add') {
      requireThat(!row && r.draft)
      if (r.cardId) requireThat(!state.entries.some(value => value.origin?.cardId === r.cardId))
      next = { id: r.id, rev: 1, phase: 'pending', origin: r.cardId ? resolve(r.cardId) : null, draft: r.draft }
    } else {
      requireThat(row && row.phase !== 'dismissed')
      next = { ...row }
      if (r.op === 'dismiss') {
        delete next.draft
        next.phase = 'dismissed'
      } else if (r.op === 'receipt') {
        requireThat(row.phase === 'reserved' && typeof r.placed === 'boolean')
        next.phase = r.placed ? 'staged' : 'pending'
      } else {
        requireThat(['pending', 'later', 'separate'].includes(row.phase))
        if (r.op === 'review' || r.op === 'reserve') {
          requireThat(idle && row.phase === 'pending', 'busy')
          if (row.origin) requireThat(resolve(row.origin.cardId).turn === row.origin.turn)
          const proof = key([secret, 'review', stamp, state.version, row.id, row.rev, prompt(row)])
          if (r.op === 'review') return { prompt: prompt(row), stamp: proof, version: state.version, generation }
          requireThat(r.stamp === proof)
          // The durable one-shot reservation precedes the local editor change.
          // Losing the reply leaves an uncertain record, never a replay permit.
          next.phase = 'reserved'
        } else {
          if (r.op === 'edit') {
            requireThat(r.draft)
            next.draft = r.draft
            next.rev++
          } else next.phase = r.op === 'restore' ? 'pending' : r.op
        }
      }
    }
    const rest = state.entries.filter(item => item.id !== r.id)
    const recent = rest.filter(item => item.phase === 'dismissed').slice(-15)
    const entries = [...rest.filter(item => item.phase !== 'dismissed'), ...recent, next]
    requireThat(entries.filter(item => item.phase !== 'dismissed').length <= 64, 'full')
    const updated = board.parse({ version: state.version + 1, entries })
    await table.put(bucket, updated)
    if (r.op === 'reserve') {
      requireThat(live(r.sessionId).stamp === stamp)
      return { ...view(updated), prompt: prompt(row), receiptStamp: receipt(generation, r.id, updated.version) }
    }
    return view(updated)
  }

  // Serialize both the initial insert and revisions against this Host's
  // durable write. Reads cannot slip between a check and its publication.
  let tail = Promise.resolve()
  return {
    handle(request) {
      const call = tail.then(() => run(request))
      tail = call.catch(() => {})
      return call
    },
    drain: () => tail,
  }
}
