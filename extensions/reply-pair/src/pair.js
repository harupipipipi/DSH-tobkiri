// UI-only inspection. Accept only the ordinary owner-prompt wire shape;
// never copy a message, reason, tool payload or request id into the result.
const uuid = value => typeof value === 'string'
  && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(value)
const unknown = Object.freeze({ status: 'unknown' })
const only = list => list.length === 1 ? list[0] : undefined
const text = block => block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0
const append = e => e.surfaceOp === 'append' && e.sourceEventSeqs === undefined
const next = e => e.type === 'agent/inbox/spliced' && e.data.target === 'next-turn'
const fields = (value, keys) => Object.keys(value).every(key => keys.includes(key))
const limited = 256

function owner(message) {
  return message?.role === 'user' && uuid(message.id)
    && fields(message, ['id', 'role', 'source', 'content'])
    && message.source?.kind === 'user' && uuid(message.source.rpcId)
    && fields(message.source, ['kind', 'rpcId', 'clientTimeZone'])
    && (message.source.clientTimeZone === undefined || typeof message.source.clientTimeZone === 'string')
    && message.content.length === 1 && text(message.content[0])
    && fields(message.content[0], ['type', 'text'])
}

// Slice is exactly one next-turn admission through its turn/end, not a log.
// A different queue layout, an earlier admission or a partial Turn is unknown.
export function match(events, messageId) {
  if (!uuid(messageId) || events.length < 4 || events.length > limited) return unknown
  const [admitted, begin, claim] = events
  if (!Number.isSafeInteger(admitted.seq) || admitted.seq < 0
    || events.some((e, i) => e.seq !== admitted.seq + i)) return unknown
  if (!next(admitted) || admitted.data.start !== 0 || admitted.data.removedCount !== undefined
    || admitted.data.outcome !== undefined || begin.type !== 'turn/start'
    || !next(claim) || claim.data.start !== 0 || claim.data.removedCount !== 1
    || claim.data.outcome !== undefined || claim.data.inserted.length !== 0) return unknown
  const queued = only(admitted.data.inserted)
  const turn = begin.data.turn
  if (!Number.isSafeInteger(turn) || turn < 1 || queued?.id !== messageId || !owner(queued)) return unknown

  let step = 0, open = false, seen = false, emitted = false, answer
  for (let i = 3; i < events.length; i++) {
    const event = events[i]
    const { type, data, seq } = event
    if (type === 'turn/start' || type === 'session/end-seed' || type === 'agent/inbox/spliced') return unknown
    if (type === 'turn/end') {
      if (i !== events.length - 1 || data.turn !== turn || !seen) return unknown
      if (data.reason.kind !== 'completed') return { status: 'not-completed' }
      if (open || !answer) return unknown
      const final = answer.data.message
      const last = answer.data.stream.at(-1)
      if (final?.role !== 'assistant' || final.source?.kind !== 'model' || !uuid(final.id)
        || final.id === messageId || !final.content.some(text)
        || final.content.some(b => b.type !== 'text' && b.type !== 'reasoning')
        || last?.type !== 'chunk' || last.chunk.type !== 'finish' || last.chunk.reason.kind !== 'stop'
        || events.some(e => e !== answer && e.type === 'assistant/message' && e.data.message.id === final.id)) return unknown
      return { status: 'matched', turn, startSeq: begin.seq, endSeq: seq, answerSeq: answer.seq, answerId: final.id }
    }
    if (type === 'step/start') {
      if (open || data.turn !== turn || data.step !== step + 1) return unknown
      step++
      open = true
      emitted = false
      answer = undefined
    } else if (type === 'step/end') {
      if (!open || data.turn !== turn || data.step !== step) return unknown
      open = false
    } else if (type === 'user/message') {
      if (!open || emitted || !append(event)) return unknown
      if (data.id === messageId) {
        if (seen || step !== 1 || !owner(data) || data.source.rpcId !== queued.source.rpcId
          || data.source.clientTimeZone !== queued.source.clientTimeZone
          || data.content[0].text !== queued.content[0].text) return unknown
        seen = true
      } else if (data.source?.kind !== 'runtime-context' || data.source.rpcId !== undefined) return unknown
    } else if (type === 'assistant/message') {
      if (!open || !seen || emitted || !append(event) || data.interrupted !== undefined
        || data.turn !== turn || data.step !== step) return unknown
      emitted = true
      answer = event
    } else if (type === 'assistant/attempt' || type === 'tool/call' || type === 'tool/result') {
      if (!open || data.turn !== turn || data.step !== step) return unknown
      answer = undefined
    }
  }
  return unknown
}

// Public Chat footer, not the most recent assistant text or a partial stream.
export function closing(turn, seq, pair) {
  if (pair?.status !== 'matched' || turn.status !== 'closed' || turn.turn !== pair.turn
    || turn.start?.seq !== pair.startSeq || turn.end?.seq !== pair.endSeq
    || turn.end?.data.reason.kind !== 'completed' || seq !== pair.answerSeq) return false
  const tail = turn.data.get('turn-tail')
  const final = tail?.closing?.finalNode
  return tail?.branchUnavailable === false && tail.closing?.status === 'settled'
    && final?.messageId === pair.answerId && final.seq === seq && !final.interrupted
}

// Use visible row identities to locate a single small, contiguous interval.
// Do not look backwards for another match, extend the window or read a page.
export function inspect(window, nodes, messageId) {
  try {
    if (!uuid(messageId)) return unknown
    const inputs = nodes.values().filter(n => n.kind === 'user' && n.data.messageId === messageId)
    const row = only(inputs)
    if (row?.visibility !== 'visible' || row.location?.kind !== 'step' || row.location.step.step !== 1) return unknown
    const turn = row.location.turn
    const start = turn.start?.seq, end = turn.end?.seq
    if (turn.status !== 'closed' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 1 || end <= start || end - start + 2 > limited
      || !Number.isSafeInteger(row.data.seq) || row.data.seq <= start || row.data.seq >= end) return unknown
    const entries = window.entries
    const offset = entries[0]?.event.seq
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= start || end - offset >= entries.length) return unknown
    const events = []
    for (let seq = start - 1; seq <= end; seq++) {
      const entry = entries[seq - offset]
      if (entry?.type !== 'event' || entry.event.seq !== seq) return unknown
      events.push(entry.event)
    }
    const input = events[row.data.seq - start + 1]
    if (input.type !== 'user/message' || input.data.id !== messageId
      || row.data.source.kind !== 'user' || row.data.source.principal !== undefined
      || input.data.source.rpcId !== row.data.source.rpcId || row.data.content.length !== 1
      || row.data.content[0].type !== 'text' || input.data.content[0].text !== row.data.content[0].text) return unknown
    const pair = match(events, messageId)
    return pair.status !== 'matched' || closing(turn, pair.answerSeq, pair) ? pair : unknown
  } catch {
    return unknown
  }
}
