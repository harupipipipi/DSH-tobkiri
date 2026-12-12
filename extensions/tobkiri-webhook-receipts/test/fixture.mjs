export const sessions = Array.from({ length: 5 }, (_, i) => 'webhook-00000000-0000-4000-8000-00000000000' + i)
export const catalog = {
  phase: 'ready', ids: sessions, byId: Object.fromEntries(sessions.map(id => [id, { id }])),
}
export const spaces = { phase: 'ready', state: 'idle', archivedSessionIds: [] }

export function fixture(index = 0, end = 'completed', changes = {}) {
  const message = {
    role: 'user', id: 'opaque-message', content: [{ type: 'text', text: 'private-prompt' }],
    source: { kind: 'webhook', form: 'notice', provider: 'example', source: 'opaque-source',
      deliveryId: 'opaque-delivery', ruleId: 'opaque-rule', summary: 'private-title', ...changes },
  }
  const records = []
  const add = (type, data, surfaceOp) => records.push({ type: 'event', event: {
    type, data, seq: records.length, time: 1, ...(surfaceOp ? { surfaceOp } : {}),
  } })
  add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
  add('turn/start', { turn: 1 })
  add('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  add('step/start', { turn: 1, step: 1 })
  add('user/message', structuredClone(message), 'append')
  add('step/end', { turn: 1, step: 1 })
  add('turn/end', { turn: 1, reason: { kind: end, error: { message: 'private-error' } } })
  return { type: 'snapshot', header: { id: sessions[index], isSeeded: false, version: 4 },
    cursor: records.length - 1, records, hasMore: false }
}
