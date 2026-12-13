import { assistantStreamFirstTokenTime, assistantStreamHasVisibleText, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { comparable, review, validPlan, windowMs } from './score.js'

const lifetimeMs = 3_600_000
const help = [
  '/fast on：この会話の今後の成功計測を最長1時間、メモリだけに保持。',
  '/fast compare 2000：速さを優先して比較。数字は1回の概算上限（µUSD、100万で1米ドル）。',
  '/fast off：計測停止と破棄。通常のコマンド結果は会話に残ります。',
  '比較のための送信・モデル変更はありません。',
].join('\n')

function plainStream(records, usage, start, end) {
  let settled = false, cursor = start
  for (const r of records) {
    // Compact streams preserve signed wall-clock gaps, including reversals.
    const at = r.type === 'text-chunks' ? r.time0 : r.time
    if (!Number.isSafeInteger(at) || at < cursor || at > end) return false
    cursor = at
    if (r.type === 'text-chunks') {
      for (const gap of r.dt) {
        if (!Number.isSafeInteger(gap) || gap < 0 || gap > end - cursor) return false
        cursor += gap
      }
      continue
    }
    if (r.type !== 'chunk') return false
    switch (r.chunk.type) {
      case 'block-start': if (r.chunk.blockType !== 'text') return false; break
      case 'block-end': if (r.chunk.block.type !== 'text') return false; break
      case 'usage':
        if (settled || ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens',
          'reasoningTokens', 'totalTokens'].some(k => r.chunk.usage[k] !== usage[k])) return false
        settled = true
        break
      case 'finish': return settled && r === records.at(-1) && r.chunk.reason.kind === 'stop' &&
        assistantStreamHasVisibleText(records)
      default: return false
    }
  }
  return false
}

const disabled = '現在の選択を維持：計測が無効か、適用できる直結条件がありません。'
const result = text => ({ kind: 'success', text })

/**
 * Called by the owner of a direct adapter in a DSH profile. planFor is a
 * synchronous, local, metadata-only lookup. The returned function accepts
 * proof from that adapter, not from a client, command or session transcript.
 * No adapter is registered, replaced, queried or invoked by this extension.
 */
export function installSpeedReview(ctx, planFor) {
  const active = new Map()
  const pending = new WeakMap()
  const clear = id => {
    const s = active.get(id)
    if (!s) return
    clearTimeout(s.timer)
    active.delete(id)
  }
  const reset = () => { for (const id of active.keys()) clear(id) }
  ctx.effect(() => reset, 'direct speed review')
  for (const event of ['llm/adapters-updated', 'llm/models-updated', 'loader/volatile-update'])
    ctx.on(event, reset)
  ctx.on('session/disposed', session => clear(session.id))

  function plan(id, s) {
    // A queued timeout may not have run yet after the host wakes up.
    const now = Date.now()
    if (s && (now < s.since || now - s.since >= lifetimeMs)) {
      clear(id)
      return undefined
    }
    const p = planFor(id)
    if (!validPlan(p, Date.now()) || (s && s.revision !== p.revision)) {
      clear(id)
      return undefined
    }
    return p
  }

  ctx.commands.register({
    name: 'fast', recordInput: false, description: '直結先の速さを実測から比較',
    input: { hint: 'on / compare 数値 / off' },
    handler({ agent, rawInput, attachments, signal }) {
      if (signal.aborted || attachments.length) return result('操作しませんでした。')
      const id = agent.session.id
      const arg = rawInput.trim()
      if (arg === 'off') { clear(id); return result('計測を停止し、メモリ上の実測を破棄しました。') }
      try {
        if (arg === 'on') {
          const p = plan(id)
          if (!p || (!active.has(id) && active.size >= 16)) return result(disabled)
          clear(id)
          const timer = setTimeout(() => clear(id), lifetimeMs)
          timer.unref()
          active.set(id, { revision: p.revision, timer, since: Date.now(), samples: [] })
          return result('計測開始：この会話だけ。実測を新たに取り始めます。比較用の送信はしません。\n' + help)
        }
        const match = /^compare ([1-9]\d{0,8}|1000000000)$/.exec(arg)
        if (!match) return result(help)
        const state = active.get(id)
        if (!state) return result(disabled)
        const p = plan(id, state)
        if (!p) return result(disabled)
        return result(review({
          plan: p, samples: state.samples, ceiling: Number(match[1]), now: Date.now(),
          current: agent.model.current(),
          // listModels / isModelInCatalog can fetch discovery data. Never call them.
          providers: new Set(ctx.llm.listProviders().map(r => r.id)),
        }))
      } catch { clear(id); return result(disabled) }
    },
  })

  // Observe the loop's exact marked request. The callback does not consume
  // messages, hold the request, wrap stream iteration or change dispatch.
  ctx.on('llm/stream', (request, next) => {
    const id = request.sessionId
    const s = active.get(id)
    const t = s?.turn
    if (t && isAgentLoopRequest(request)) {
      try {
        const p = plan(id, s)
        const r = p?.routes.find(x => x.provider === request.provider && x.model === request.model)
        if (!r || r.direct !== true || r.allowed !== true || !t.start || t.key || t.users !== 1 ||
            !request.signal || request.signal.aborted || request.purpose !== undefined ||
            request.reasoningEffort !== undefined || request.temperature !== undefined ||
            request.stop !== undefined || request.maxTokens !== p.output || !!request.tools?.length !== p.tools) {
          delete s.turn
        } else {
          t.admitted = t.time
          t.key = r.provider + '/' + r.model
          t.provider = r.provider
          t.model = r.model
          t.token = Symbol()
          pending.set(request.signal, t.token)
        }
      } catch { clear(id) }
    }
    return next()
  }, { global: true })

  // Use post-commit session boundaries, not sessionStats totals. The latter
  // include unsuccessful and retried steps. A record is never taken from disk.
  ctx.on('session/event', (session, event) => {
    const id = session.id
    const s = active.get(id)
    if (!s) return
    try {
      const { data: d, type, time } = event
      const reject = () => { delete s.turn }
      if (!Number.isSafeInteger(time) || time < s.since || time > Date.now()) return reject()
      if (type === 'turn/start') {
        s.turn = { number: d.turn, users: 0, time }
        return
      }
      const t = s.turn
      if (!t) return
      if (time < t.time) return reject()
      t.time = time
      switch (type) {
        case 'step/start':
          if (d.step !== 1 || d.turn !== t.number || t.start) return reject()
          t.start = time
          break
        case 'user/message':
          if (!t.start || t.key) return reject()
          // The loop may add its own context snapshot to an ordinary user step.
          // Other user-role injections or goal rounds are a different workload.
          if (d.source.kind === 'user') t.users++
          else if (d.source.kind === 'runtime-context' && d.source.form === 'snapshot' && !t.context) t.context = true
          else return reject()
          break
        case 'assistant/attempt':
        case 'tool/call':
        case 'tool/result':
          return reject()
        case 'assistant/message': {
          const src = d.message.source
          const p = plan(id, s)
          if (!p || !t.verified || t.row || d.interrupted || d.step !== 1 || d.turn !== t.number ||
              src.kind !== 'model' || src.provider !== t.provider || src.model !== t.model ||
              !comparable(p, d.usage) || !plainStream(d.stream, d.usage, t.admitted, time)) return reject()
          const first = assistantStreamFirstTokenTime(d.stream)
          if (!Number.isSafeInteger(first) || first <= t.start || time <= first || time - t.start > windowMs) {
            return reject()
          }
          t.row = { revision: s.revision, key: t.key, at: time, first: first - t.start,
            decode: time - first, tokens: d.usage.outputTokens }
          break
        }
        case 'step/end':
          if (d.step !== 1 || d.turn !== t.number || !t.row || t.closed) return reject()
          t.closed = true
          break
        case 'turn/end':
          reject()
          if (t.closed && t.users === 1 && d.turn === t.number && d.reason.kind === 'completed' && plan(id, s)) {
            s.samples = [...s.samples.filter(r => time - r.at <= windowMs), t.row].slice(-128)
          }
          break
      }
    } catch { clear(id) }
  })

  // Adapter-only hook, called once on a verified successful direct wire
  // response, before yielding finish. A replay never invokes that transport.
  return function attest({ sessionId, signal }, receipt) {
    const s = active.get(sessionId)
    const t = s?.turn
    if (!t?.token || !signal || pending.get(signal) !== t.token) return
    if (t.verified || signal.aborted || receipt?.revision !== s.revision ||
        receipt.kind !== 'live-direct-text' || receipt.attempts !== 1 ||
        receipt.cached !== false || receipt.replayed !== false ||
        receipt.provider !== t.provider || receipt.model !== t.model) {
      delete s.turn
      return
    }
    t.verified = true
  }
}
