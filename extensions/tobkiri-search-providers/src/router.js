import { randomUUID } from 'node:crypto'
import { fields, names, plan, providers, Refusal, requireThat, transmit } from './adapters.js'
import { budget } from './budget.js'

export const labels = {
  ok: '応答あり', rate: '429 応答', rejected: 'エラー応答', unknown: '到達不明',
  invalid: '応答形式を確認できません', aborted: '中止・時間切れ', disabled: '設定で無効',
  input: '指定された条件には対応していません',
  denied: '権限がありません', credential: '保存した専用キーを確認できません',
  invalidated: '確認が失効しました', query: '検索語の形式を確認してください',
  limit: '回数上限で停止', quota: '残量を確認できません', date: '日付の範囲を確認してください',
  domain: 'ドメインを確認してください', unsupported: '全送信先で条件を維持できません',
  pin: '標準の Web 検索設定で対象を明示的に選択してください', failed: '検索を開始できません',
}
export const reason = error => error instanceof Refusal && Object.hasOwn(labels, error.message)
  ? error.message : 'failed'

function policyOf(raw) {
  fields(raw, ['allow', 'dailyLimit', 'pair', 'standard'])
  const { allow = [], dailyLimit = 1, pair = false, standard = null } = raw
  requireThat(Array.isArray(allow) && allow.every(n => names.includes(n)) && new Set(allow).size === allow.length)
  requireThat(typeof pair === 'boolean' && (!pair || allow.length === 2))
  requireThat(standard === null || allow.includes(standard))
  return Object.freeze({ allow: Object.freeze([...allow]), dailyLimit, pair, standard })
}

export function receipt(result) {
  const items = result.trace.map(row => providers[row.name].title + ': ' + labels[row.status] +
    (row.status === 'aborted' ? (row.received ? '（応答あり）' : '（到達不明）') : ''))
  return ['送信開始 ' + result.trace.length + ' 件', ...items, result.stop && labels[result.stop],
    '本日残り ' + (result.remaining ?? '不明') + ' 回', '処理・請求の有無は未確認'].filter(Boolean).join(' / ')
}

// Explicit owner approvals and the optional standard *single* path share
// adapters, provider instances, configuration checks and the per-profile ledger.
export function router(host, raw = {}, now = Date.now) {
  const policy = policyOf(raw)
  const quota = budget(host.directory, policy.dailyLimit)
  const checks = new Map(), pending = new Map()
  let epoch = 0
  function forget(peer) {
    clearTimeout(pending.get(peer)?.timer)
    pending.delete(peer)
  }
  function changed(ref) {
    if (ref && !names.some(name => providers[name].ref === ref)) return
    epoch++
    for (const peer of pending.keys()) forget(peer)
    checks.clear()
  }
  host.signal.addEventListener('abort', () => changed(), { once: true })

  function selection() {
    if (host.signal.aborted) return
    try {
      const selected = host.pin()
      const name = policy.allow.find(n => providers[n].id === selected?.id)
      if (name && Number.isSafeInteger(selected.revision)) return { name, revision: selected.revision, epoch }
    } catch { /* settings not served */ }
  }
  function verify(stamp, signal) {
    const active = selection()
    requireThat(!signal.aborted && active?.name === stamp.name &&
      active.revision === stamp.revision && active.epoch === stamp.epoch, 'invalidated')
  }
  async function configured(name) {
    try {
      const state = await host.describe(providers[name].ref)
      return state?.configured === true && state.source === 'file'
    } catch { return false }
  }
  async function status() {
    const rows = []
    for (const name of names) {
      const { id, title, controls, endpoint } = providers[name]
      const enabled = policy.allow.includes(name)
      const ready = enabled && await configured(name)
      const last = checks.get(name)
      rows.push({ name, id, title, controls, endpoint, enabled, ready,
        seen: last?.at ?? null, status: last?.status ?? null,
        stale: !!last && (last.at > now() || now() - last.at >= 300000) })
    }
    return { rows, primary: selection()?.name ?? null, pair: policy.pair, standard: policy.standard, quota: quota() }
  }

  async function prepare(input, signal) {
    const stamp = selection()
    requireThat(stamp && stamp.name === input?.primary, 'pin')
    const p = plan(input, policy)
    for (const name of p.order) requireThat(await configured(name), 'credential')
    verify(stamp, signal)
    const current = quota()
    requireThat(current.remaining > 0, 'limit')
    return { p, stamp, current, expires: now() + 60_000 }
  }

  async function dispatch(item, signal) {
    const { p, stamp, current, expires } = item
    const trace = [], sources = [], seen = new Set()
    let stop, remaining = current.remaining, truncated = false
    for (const name of p.order) {
      if (trace.length === p.attempts) { stop = 'limit'; break }
      try {
        verify(stamp, signal)
        requireThat(now() < expires, 'invalidated')
        const balance = quota()
        requireThat(balance.day === current.day && balance.remaining > 0, 'limit')
        requireThat(await configured(name), 'credential')
        const hit = await host.resolve(providers[name].ref)
        requireThat(hit?.source === 'file' && typeof hit.value === 'string' &&
          /^[A-Za-z0-9_=.~-]{12,256}$/.test(hit.value) && !p.query.includes(hit.value), 'credential')
        verify(stamp, signal)
        requireThat(now() < expires, 'invalidated')
        // No await between the final pin/epoch check, durable reservation and
        // starting the one immutable POST. Cancellation never refunds the slot.
        const attempt = AbortSignal.any([signal, AbortSignal.timeout(6500)])
        remaining = quota(current.day).remaining
        const result = await transmit(name, p, hit.value, attempt)
        trace.push({ name, status: result.status, received: result.received })
        if (stamp.epoch === epoch) checks.set(name, { at: now(), status: result.status })
        for (const source of result.sources ?? []) {
          if (seen.has(source.url)) continue
          seen.add(source.url)
          if (sources.length < p.count) sources.push({ ...source, provider: name })
          else truncated = true
        }
        truncated ||= !!result.dropped
        // No "too few results" heuristic. A timeout, redirect, invalid body or
        // ambiguous HTTP failure can never authorize dispatch to another host.
        if (!(p.mode === 'on429' && result.status === 'rate') &&
            !(p.mode === 'both' && result.status === 'ok')) break
      } catch (error) {
        stop = reason(error)
        if (stop === 'limit') remaining = 0
        else if (stop === 'failed' || stop === 'quota') remaining = null
        break
      }
    }
    try {
      const balance = quota()
      remaining = balance.day === current.day ? balance.remaining : null
    } catch { remaining = null }
    return { trace, sources, remaining, truncated, stop,
      partial: trace.some(r => r.status === 'ok') && (!!stop || trace.some(r => r.status !== 'ok')) }
  }

  // The standard WebProvider path is always single-service, even when the
  // profile allows separate manual requests to a second service.
  const entries = Object.fromEntries(names.map(name => {
    const { id, title, controls } = providers[name]
    const standard = policy.standard === name
    return [name, {
      id, title: title + ' · Tobkiri',
      description: controls + (standard ? '。標準検索はこの1社のみ。' : '。専用画面で確認して検索。'),
      available: () => selection()?.name === name,
      async ready() { return standard && selection()?.name === name && await configured(name) },
      async search(request, parent) {
        const signal = AbortSignal.any([host.signal, AbortSignal.timeout(15_000), ...(parent ? [parent] : [])])
        requireThat(standard, 'denied')
        fields(request, ['query', 'maxResults', 'llmProvider'])
        const item = await prepare({ primary: name, mode: 'one', attempts: 1, query: request.query,
          count: request.maxResults ?? 5 }, signal)
        const result = await dispatch(item, signal)
        if (result.trace[0]?.status !== 'ok') {
          const failure = new Refusal(result.stop ?? result.trace[0]?.status ?? 'failed')
          failure.receipt = receipt(result)
          throw failure
        }
        return { content: receipt(result), truncated: result.truncated,
          sources: result.sources.map(({ url, title }) => ({ url, title })) }
      },
    }]
  }))

  async function owner(body, peer, signal) {
    requireThat(peer && !signal.aborted, 'denied')
    if (body?.op === 'status') { fields(body, ['op']); return status() }
    if (body?.op === 'preview') {
      fields(body, ['op', 'input'])
      forget(peer)
      const item = await prepare(body.input, signal)
      requireThat(pending.size < 16, 'limit')
      const ticket = randomUUID()
      forget(peer)
      const timer = setTimeout(() => forget(peer), 60_000)
      timer.unref()
      pending.set(peer, { item, timer, ticket })
      const { p, current, expires } = item
      return { ticket, expires, current, ...p, destinations: p.order.map(name => providers[name].endpoint) }
    }
    fields(body, ['op', 'ticket'])
    const saved = pending.get(peer)
    requireThat(saved && body.ticket === saved.ticket, 'invalidated')
    forget(peer) // burn before the first await, including rejected and cancelled sends
    if (body.op === 'cancel') return {}
    const item = saved.item
    requireThat(body.op === 'confirm' && now() < item.expires, 'invalidated')
    verify(item.stamp, signal)
    // Never call web.search after a preview: a changed default could send
    // this specific owner's query elsewhere. Use the same fixed adapters.
    const deadline = AbortSignal.any([host.signal, signal, AbortSignal.timeout(15_000)])
    const result = await dispatch(item, deadline)
    return { ...result, summary: receipt(result), seen: now() }
  }
  return { entries, changed, owner }
}
