// bb6cdc38 creates one new root per rule result. A UUID only qualifies it for
// selection. Never infer an outcome from a title, time, idle Agent or HTTP 202.
const hookId = /^webhook-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const textId = s => typeof s === 'string' && s.length <= 512 && !!s.trim()
const outcomes = new Set(['completed', 'error', 'aborted', 'interrupted', 'blocked', 'max-tokens'])
export const selectionLimit = 4

export function candidates(list, spaces) {
  if (list?.phase !== 'ready' || !Array.isArray(list.ids) || !list.byId ||
      spaces?.phase !== 'ready' || spaces.state !== 'idle' || !Array.isArray(spaces.archivedSessionIds)) return []
  const hidden = new Set(spaces.archivedSessionIds)
  return list.ids.filter(id => {
    const row = list.byId[id]
    return typeof id === 'string' && hookId.test(id) && !hidden.has(id) && row?.id === id &&
      row.parentId === undefined && row.origin === undefined && row.formatStatus !== 'migration-required'
  })
}

function witness(message) {
  const s = message?.source
  if (message?.role !== 'user' || !textId(message.id) || s?.kind !== 'webhook' || s.form !== 'notice' ||
      ![s.provider, s.source, s.deliveryId, s.ruleId].every(textId) || !Array.isArray(message.content) ||
      message.content.length !== 1 || message.content[0]?.type !== 'text' ||
      typeof message.content[0].text !== 'string' || !message.content[0].text.trim()) return
  return {
    delivery: JSON.stringify([s.provider, s.source, s.deliveryId]),
    rule: s.ruleId, id: message.id, prompt: message.content[0].text,
  }
}

// Deliberately narrow trace: a single next-turn insertion into an empty queue,
// claimed by turn 1 and appended unchanged during step 1. A replacement,
// interrupted-claim retry or second provenance is not a second success.
function project(sessionId, snapshot) {
  const { header, cursor, records, hasMore } = snapshot ?? {}
  const bare = status => ({ row: { sessionId, status } })
  if (!hookId.test(sessionId) || snapshot?.type !== 'snapshot' || header?.id !== sessionId ||
      header.version !== 4 || !Number.isSafeInteger(cursor) || cursor < -1 || !Array.isArray(records)) {
    return bare('unknown')
  }
  if (header.isSeeded !== false || header.origin !== undefined || header.parentSession !== undefined ||
      (header.delegationDepth ?? 0) !== 0) return bare('excluded')
  if (hasMore === true || cursor >= 4096) return bare('partial')
  if (hasMore !== false || records.length !== cursor + 1) return bare('unknown')

  const row = { sessionId, cursor, status: 'unconfirmed' }
  let initial, open = false, step = 0, nextStep = 1, other = false
  for (const [seq, record] of records.entries()) {
    const e = record?.event
    if (record?.type !== 'event' || e?.seq !== seq || typeof e.type !== 'string' ||
        e.data == null) return bare('unknown')
    const d = e.data
    if (e.type === 'session/end-seed') return bare('excluded')
    if (e.type === 'agent/inbox/spliced') {
      if (!Array.isArray(d.inserted) || !['next-turn', 'next-step'].includes(d.target) ||
          !Number.isSafeInteger(d.start) || d.start < 0) return bare('unknown')
      const hooks = d.inserted.filter(item => item?.source?.kind === 'webhook')
      if (hooks.length) {
        if (initial || other || hooks.length !== 1 || d.inserted.length !== 1 || d.start !== 0 ||
            d.target !== 'next-turn' || d.removedCount !== undefined || d.outcome !== undefined) return bare('ambiguous')
        initial = witness(hooks[0])
        if (!initial) return bare('ambiguous')
        row.inbox = seq
        row.status = 'inbox'
      } else if (!initial) {
        other = true
      } else {
        if (d.inserted.some(item => item?.id === initial.id)) return bare('ambiguous')
        if (d.target !== 'next-turn') continue
        // There can only be one next-turn claim during the initial turn.
        if (open && d.removedCount !== undefined && d.outcome === undefined && row.claim !== undefined) {
          return bare('ambiguous')
        }
        if (d.start !== 0 || row.status !== 'inbox') continue
        if (d.removedCount !== 1 || d.inserted.length !== 0) return bare('ambiguous')
        if (d.outcome === 'canceled') {
          row.status = 'removed'
          row.removed = seq
        } else if (d.outcome === undefined && open && !step && nextStep === 1) {
          row.claim = seq
          row.status = 'claimed'
        } else return bare('ambiguous')
      }
    } else if (e.type === 'user/message') {
      if (!initial) other = true
      if (d.source?.kind !== 'webhook' && (!initial || d.id !== initial.id)) continue
      const message = witness(d)
      if (!initial || !message || message.id !== initial.id || message.delivery !== initial.delivery ||
          message.rule !== initial.rule || message.prompt !== initial.prompt || e.surfaceOp !== 'append' ||
          !open || step !== 1 || row.status !== 'claimed') return bare('ambiguous')
      row.input = seq
      row.status = 'entered'
    } else if (e.type === 'assistant/message' && open && row.input !== undefined) {
      if (!step || d.turn !== 1 || d.step !== step) return bare('ambiguous')
      delete row.reply
      const blocks = d.message?.content
      if (e.surfaceOp === 'append' && d.interrupted === undefined && d.message?.role === 'assistant' &&
          d.message.source?.kind === 'model' && Array.isArray(blocks) && !blocks.some(b => b?.type === 'tool-call') &&
          blocks.some(b => b?.type === 'text' && typeof b.text === 'string' && b.text.trim())) row.reply = seq
    } else if (e.type === 'assistant/attempt' && open) {
      delete row.reply
    } else if (!initial) {
      if (e.type === 'turn/start') other = true
    } else if (e.type === 'turn/start') {
      if (row.end !== undefined && d.turn > 1) continue
      if (row.start !== undefined || d.turn !== 1) return bare('ambiguous')
      row.start = seq
      open = true
    } else if (['step/start', 'step/end', 'turn/end'].includes(e.type)) {
      if (row.end !== undefined && d.turn > 1) continue
      if (!open || d.turn !== 1) return bare('ambiguous')
      if (e.type === 'step/start') {
        if (step || d.step !== nextStep++) return bare('ambiguous')
        step = d.step
        delete row.reply
      } else if (e.type === 'step/end') {
        if (!step || d.step !== step) return bare('ambiguous')
        step = 0
      } else {
        if (step) return bare('ambiguous')
        open = false
        row.end = seq
        const kind = d.reason?.kind
        if (row.status === 'entered') row.status = outcomes.has(kind) ? kind : 'unknown'
        else if (row.status === 'claimed') {
          row.status = ['aborted', 'blocked', 'error', 'interrupted'].includes(kind) ? kind : 'notEntered'
        }
      }
    }
  }
  if (!initial) return bare(other ? 'excluded' : 'unconfirmed')
  if (row.status !== 'completed') delete row.reply
  return { row, delivery: initial.delivery, rule: initial.rule }
}

// Compare only the explicit selection. Return no raw keys, prompts, messages or error text.
export async function compare(ids, follow, signal) {
  if (!ids.length || ids.length > selectionLimit || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && hookId.test(id))) throw Error('invalid selection')
  const facts = []
  for (const sessionId of [...ids]) {
    signal.throwIfAborted()
    const request = { address: { kind: 'session', sessionId }, maxMessages: 128, activate: false }
    const once = new AbortController()
    try {
      for await (const frame of follow(request, AbortSignal.any([signal, once.signal]))) {
        signal.throwIfAborted()
        facts.push(project(sessionId, frame))
        break
      }
    } finally { once.abort() }
    if (facts.at(-1)?.row.sessionId !== sessionId) throw Error('no snapshot')
  }
  signal.throwIfAborted()
  return facts.map(({ row, delivery, rule }, i) => {
    const duplicates = [], siblings = []
    if (delivery) facts.forEach((other, j) => {
      if (i !== j && other.delivery === delivery) {
        const matches = other.rule === rule ? duplicates : siblings
        matches.push(j + 1)
      }
    })
    return { ...row, duplicates, siblings }
  })
}

// Keep grants until the user clears the receipts. A reconnect, removal,
// archive or revocation drops the view and never automatically reissues the read.
export function inspect(api, selection, publish) {
  const ids = [...selection]
  const controller = new AbortController()
  const stops = []
  const { signal } = controller
  function clear() {
    if (signal.aborted) return
    controller.abort()
    for (const stop of stops.splice(0).reverse()) stop()
  }
  function invalidate() {
    if (!signal.aborted) {
      clear()
      publish(null)
    }
  }
  function valid() {
    const visible = candidates(api.list.getSnapshot(), api.spaces.getSnapshot())
    return api.permitted() && ids.every(id => visible.includes(id))
  }
  const check = () => { if (!valid()) invalidate() }
  try {
    if (!valid()) throw Error('not visible')
    stops.push(api.list.subscribe(check), api.spaces.subscribe(check), api.reset(invalidate))
    for (const id of ids) {
      let granted = false
      stops.push(api.watch(id, () => { granted = true; return invalidate }))
      if (!granted) throw Error('not granted')
    }
    const read = (request, cut) => {
      if (!valid()) throw Error('revoked')
      return api.follow(request, cut)
    }
    compare(ids, read, AbortSignal.any([signal, AbortSignal.timeout(15000)])).then(rows => {
      if (!signal.aborted && valid()) publish(rows)
      else invalidate()
    }).catch(invalidate)
  } catch { invalidate() }
  return clear
}
