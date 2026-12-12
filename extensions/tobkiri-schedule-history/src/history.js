// Scope is a selected Host receipt, not "the nearest turn" or the task's current target.
export const PAGE = 16
const perRead = 64
const pages = 4
const maxEvents = 8192

function check(ok) {
  if (!ok) throw new Error('History unavailable')
}
const idOK = id => typeof id === 'string' && id.length > 0 && id.trim() === id
const instant = at => typeof at === 'string' && Number.isFinite(Date.parse(at)) &&
  /^\d{4}-/.test(at) && new Date(at).toISOString() === at
const positive = n => Number.isSafeInteger(n) && n > 0

// Project immediately. Never pass a task prompt, message body or error text to UI state.
export function tasks(result, offset) {
  const value = result?.value
  check(result?.ok && value?.offset === offset && Array.isArray(value.items) &&
    value.items.length <= PAGE && Number.isSafeInteger(value.total) && value.total >= 0)
  const items = value.items.map(({ id, title }) => {
    check(idOK(id) && typeof title === 'string')
    return { id, title }
  })
  check(new Set(items.map(item => item.id)).size === items.length)
  return { items, offset, more: value.total > offset + items.length && items.length > 0 }
}

export function history(result, id) {
  const value = result?.value
  check(result?.ok && idOK(id) && value?.id === id && !value.code && Array.isArray(value.records) &&
    value.records.length <= PAGE && typeof value.earlierRecordsUnavailable === 'boolean' &&
    typeof value.earlierRecordsPruned === 'boolean')
  const seen = new Map()
  const rows = []
  for (const record of value.records) {
    const { messageId, targetSessionId, scheduledAt, deliveredAt } = record ?? {}
    if (!idOK(messageId) || !idOK(targetSessionId) || !instant(scheduledAt) || !instant(deliveredAt)) {
      rows.push(null)
      if (idOK(messageId)) seen.set(messageId, null)
      continue
    }
    const row = { id, messageId, targetSessionId, scheduledAt, deliveredAt }
    // Storage makes messageId unique WITHIN a task. Diverging destinations/times are ambiguous.
    if (!seen.has(messageId)) rows.push(row)
    else if (JSON.stringify(seen.get(messageId)) !== JSON.stringify(row)) {
      seen.set(messageId, null)
      continue
    }
    seen.set(messageId, row)
  }
  const before = value.nextBefore
  check(before === undefined || (idOK(before) && before === value.records.at(-1)?.messageId))
  return { rows: rows.map(r => r && seen.get(r.messageId)), before,
    pruned: value.earlierRecordsPruned, missing: value.earlierRecordsUnavailable }
}

const known = new Set(['completed', 'error', 'aborted', 'blocked', 'max-tokens', 'interrupted', 'forked'])
function facts(entry, seq, messageId) {
  const event = entry?.event
  check(entry?.type === 'event' && event?.seq === seq && typeof event.type === 'string')
  const { type, data } = event
  switch (type) {
    case 'turn/start':
    case 'step/start':
    case 'step/end':
      return { type, seq, turn: data.turn, step: data.step }
    case 'turn/end':
      return { type, seq, turn: data.turn, status: known.has(data.reason?.kind) ? data.reason.kind : 'unknown' }
    case 'user/message':
      if (data.id !== messageId) return null
      check(event.surfaceOp === 'append' && data.source?.kind === 'schedule' && data.role === 'user')
      return { type, seq }
    default: return null
  }
}

function match(events) {
  let open, step, hit, lastTurn = 0
  for (const e of events) {
    if (e.type === 'turn/start') {
      check(!open && positive(e.turn) && e.turn > lastTurn)
      lastTurn = e.turn
      open = { turn: e.turn, start: e.seq, status: 'accepted' }
    } else if (e.type === 'user/message') {
      check(!hit && open && step)
      hit = open
      hit.input = e.seq
      hit.step = step
    } else {
      check(open && e.turn === open.turn)
      if (e.type === 'step/start') {
        check(!step && positive(e.step))
        step = e.step
      } else if (e.type === 'step/end') {
        check(step && e.step === step)
        step = undefined
      } else {
        check(!step)
        open.end = e.seq
        open.status = e.status
        open = undefined
      }
    }
  }
  return hit ?? { status: 'unconfirmed' }
}

// Only after the user selects one receipt. Pin backward pages to the first inclusive cursor.
// If the complete history won't fit we cannot rule out another use of the message id.
export async function readTurn(remote, receipt, signal) {
  const { targetSessionId: sessionId, messageId, id } = receipt
  check(idOK(sessionId) && idOK(messageId) && idOK(id))
  const address = { kind: 'session', sessionId }
  let cursor, beforeSeq
  const parts = []
  for (let i = 0; i < pages; i++) {
    signal.throwIfAborted()
    const cut = i === 0 ? {} : { throughSeq: cursor, beforeSeq }
    const result = await remote.events({ address, maxMessages: perRead, ...cut }, signal)
    signal.throwIfAborted()
    const page = result?.value
    check(result?.ok && Number.isSafeInteger(page?.cursor) && page.cursor >= -1 &&
      Array.isArray(page.records) && typeof page.hasMore === 'boolean')
    cursor ??= page.cursor
    if (cursor >= maxEvents) return { status: 'partial' }
    const next = (beforeSeq ?? cursor + 1) - page.records.length
    check(page.cursor === cursor && next >= 0 && page.hasMore === (next > 0) &&
      (page.records.length > 0 || cursor === -1))
    parts.unshift(page.records.map((entry, n) => facts(entry, next + n, messageId)).filter(Boolean))
    beforeSeq = next
    if (!page.hasMore) break
  }
  if (beforeSeq !== 0) return { status: 'partial' }
  const hit = match(parts.flat())
  if (hit.status === 'accepted') {
    // The only open Turn at this exact cut, not an unrelated running Agent sampled later.
    try {
      const state = await remote.state({ sessionId }, signal)
      if (state?.ok && state.value?.active === true && state.value.running === true &&
          state.value.cursor === cursor) hit.status = 'running'
    } catch { /* Accepted; no live confirmation. */ }
    signal.throwIfAborted()
  }
  return { ...hit, cursor }
}

// Compare only while grants AND Host-list membership still hold. Dropping access aborts
// even an in-flight paged read. Restoring access never repeats the user's request.
export function observe(api, receipt, publish) {
  const id = receipt.targetSessionId
  const ctrl = new AbortController()
  const { signal } = ctrl
  const stops = []
  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    ctrl.abort()
    for (const off of stops.reverse()) off()
  }
  function revoke() {
    if (stopped) return
    stop()
    publish({ status: 'unavailable' })
  }
  function allowed() {
    const sessions = api.sessions.getSnapshot(), spaces = api.workspaces.getSnapshot()
    return sessions.phase === 'ready' && sessions.ids.includes(id) && spaces.phase === 'ready' &&
      spaces.state === 'idle' && !spaces.archivedSessionIds.includes(id)
  }
  function update() {
    if (!allowed()) revoke()
  }
  if (!allowed()) {
    revoke()
    return stop
  }
  stops.push(api.sessions.subscribe(update), api.workspaces.subscribe(update))
  for (const action of ['session/events', 'session/state']) {
    let granted = false
    stops.push(api.when(id, action, () => { granted = true; return revoke }))
    if (!granted) {
      revoke()
      return stop
    }
  }
  readTurn(api.session, receipt, signal).then(value => {
    if (!stopped && allowed()) publish(value)
    else revoke()
  }).catch(revoke)
  return stop
}
