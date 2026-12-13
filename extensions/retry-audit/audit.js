// Project only timestamps, typed outcomes and usage. Never expand a packed
// stream, read a delta string, interpolate a provider error, or echo route IDs.
const count = n => Number.isSafeInteger(n) && n >= 0
const natural = n => count(n) && n > 0
const sameRoute = (a, b) => a?.provider === b.provider && a.model === b.model

function usageLabel(u) {
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, totalTokens } = u ?? {}
  const invalid = '利用量不明'
  if (![inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].every(count)) return invalid
  const input = inputTokens + cacheReadTokens + cacheWriteTokens
  const total = input + outputTokens
  if (!count(total) || (totalTokens !== undefined && total !== totalTokens)) return invalid
  return '報告 ' + input + ' 入力 / ' + outputTokens + ' 出力 token'
}

function outcome(reason) {
  if (reason?.kind === 'stop') return '完了'
  if (reason?.kind === 'tool-calls') return 'ツール要求'
  if (reason?.kind === 'aborted') return '中止'
  if (reason?.kind === 'max-tokens') return '出力上限'
  if (reason?.kind !== 'error') return '終端不明'
  const failure = reason.failure
  if (failure?.code === 'RATE_LIMIT' && failure.status === 429) return '429 / RATE_LIMIT'
  if (failure?.code === 'RATE_LIMIT' || failure?.status === 429) return '制限の根拠不足'
  return 'その他の失敗'
}

function readStream(records, start, earliest, end) {
  if (!Array.isArray(records) || records.length > 4096) return
  const first = new Map()
  let usage, finish, previous = earliest
  for (const record of records) {
    const packed = record.type !== 'chunk'
    const ts = packed ? record.time0 : record.time
    if (finish || !count(ts) || ts < previous || ts > end) return
    previous = ts
    const mark = label => { if (!first.has(label)) first.set(label, ts - start) }
    switch (packed ? record.type : record.chunk.type) {
      case 'text-chunks': mark('本文差分'); break
      case 'reasoning-chunks': mark('推論差分'); break
      case 'tool-call-chunks':
      case 'tool-call-delta': mark('ツール要求生成'); break
      case 'block-start':
        mark(record.chunk.blockType === 'tool-call' ? 'ツール要求生成' : 'ブロック開始')
        break
      case 'block-end':
        if (record.chunk.block?.type === 'tool-call') mark('ツール要求生成')
        else if (!first.size) mark('ブロック終了')
        break
      case 'usage':
        // As in DSH's BlockAssembler, the latest report replaces earlier snapshots.
        usage = usageLabel(record.chunk.usage)
        break
      case 'finish': {
        const reason = record.chunk.reason
        if (!reason?.kind) return
        if (reason.kind === 'tool-calls') mark('ツール要求生成')
        // Only compare structured fields. Never retain failure text or IDs.
        const { code, status } = reason.failure ?? {}
        finish = { kind: reason.kind, code, status, label: outcome(reason) }
        break
      }
      default: return
    }
  }
  const evidence = Array.from(first, ([kind, ms]) => kind + ' +' + ms + 'ms').join('、')
  return { evidence: evidence || '出力開始記録なし', tool: first.has('ツール要求生成'),
    started: first.size > 0, usage: usage ?? '利用量不明', finish, outcome: finish?.label ?? '終端不明' }
}

/** One complete latest step, ending with the associated turn boundary.
 * A second, unrelated recovery chain is not represented as an ordinary retry.
 * The full return value is safe for command/done; never a routing decision. */
export function summarize(events, route) {
  const entry = events[0]
  if (entry?.type !== 'step/start' || !count(entry.seq) || !count(entry.time) ||
      typeof route?.provider !== 'string' || !route.provider || typeof route.model !== 'string' || !route.model) return
  const { turn, step } = entry.data
  if (!natural(turn) || !natural(step)) return
  const attempts = []
  let header = false, closed = false, turnEnd, chain, limit, call
  let scheduled = 0, started = 0, previous = entry.time, earliest = entry.time
  for (let i = 1; i < events.length; i++) {
    const e = events[i]
    if (e.seq !== entry.seq + i || !count(e.time) || e.time < previous) return
    previous = e.time
    if (e.type === 'turn/end') {
      if (!closed || e.data.turn !== turn) return
      turnEnd = e.data.reason.kind
      break
    }
    if (e.type === 'turn/start' || e.type === 'step/start') return
    if (e.type === 'request/header' || e.type === 'request/context') {
      const observed = e.type === 'request/header' ? e.data.header.config : e.data
      // If the only route snapshot first appears *after* a settlement, the
      // earlier request cannot be safely identified from this slice.
      if (closed || (!header && attempts.length) || !sameRoute(observed, route)) return
      header = true
      continue
    }
    if (!['assistant/attempt', 'assistant/message', 'llm/retry', 'llm/retry-started',
      'tool/call', 'step/end'].includes(e.type)) continue
    const d = e.data
    if (closed || d.turn !== turn || d.step !== step) return
    switch (e.type) {
      case 'assistant/attempt':
      case 'assistant/message': {
        if (attempts.length !== started || scheduled !== started || attempts.length >= 12) return
        const response = e.type === 'assistant/message'
        if (response && !sameRoute(d.message.source, route)) return
        const row = readStream(d.stream, entry.time, earliest, e.time)
        if (!row) return
        const normal = ['stop', 'tool-calls', 'max-tokens'].includes(row.finish?.kind)
        if ((response && !d.interrupted && row.finish && !normal) || (!response && normal)) return
        if (response && d.interrupted) row.outcome = '中断'
        else if (response && !row.finish) row.outcome = '応答記録あり・終端不明'
        attempts.push({ ...row, response, seq: e.seq })
        break
      }
      case 'llm/retry': {
        if (d.provider !== route.provider || typeof d.retryId !== 'string' || !d.retryId ||
            (chain && d.retryId !== chain) || scheduled !== started || d.retry !== scheduled + 1 ||
            attempts.length !== d.retry || attempts.at(-1)?.response) return
        const finish = attempts.at(-1).finish
        if (!['error', 'aborted'].includes(finish?.kind) || typeof finish.code !== 'string' ||
            finish.code !== d.failure?.code || finish.status !== d.failure?.status) return
        const cap = d.mode === 'always' ? '無制限' :
          d.mode === 'normal' && natural(d.maxRetries) && d.retry <= d.maxRetries ? d.maxRetries : undefined
        if (!cap || (limit && limit !== cap)) return
        chain = d.retryId
        limit = cap
        scheduled++
        break
      }
      case 'llm/retry-started':
        if (!chain || d.retryId !== chain || scheduled !== started + 1 || d.retry !== scheduled) return
        earliest = e.time
        started++
        break
      case 'tool/call':
        call ??= e.time - entry.time
        break
      case 'step/end': closed = true; break
    }
  }
  if (!turnEnd || !attempts.length) return
  const lastLimit = attempts.findLastIndex(row => row.outcome === '429 / RATE_LIMIT')
  let why = '対象のレート制限を確認できません。'
  if (call !== undefined || attempts.some(row => row.tool)) why = 'ツール要求の記録があります。'
  else if (attempts.slice(0, lastLimit + 1).some(row => row.started))
    why = '429より前に出力関連の記録があります。'
  else if (lastLimit >= 0) why = '429だけでは処理の受理状況が不明です。'
  const turnLabel = turnEnd === 'completed' ? '完了' : turnEnd === 'error' ? '失敗' : '中断・その他'
  return [
    '代替不可：' + why,
    'ターン ' + turn + '（' + turnLabel + '）・ステップ ' + step + '｜DSH 上の要求先 A',
    '同じ provider/model ID。再試行予約 ' + scheduled + '、開始 ' + started +
      '、再試行上限 ' + (limit ?? '記録なし') + '。試行結果 ' + attempts.length + ' 件。',
    ...attempts.map((r, i) => 'A' + (i + 1) + '（seq ' + r.seq + '）' + r.outcome + '｜' +
      r.evidence + '｜' + r.usage),
    ...(scheduled > started ? ['再試行 ' + scheduled + '：開始の記録なし。'] :
      started === attempts.length ? ['再試行 ' + started + '：開始の記録あり、試行結果は不明です。'] : []),
    'ツール呼び出し記録：' + (call === undefined ? 'なし' : '+' + call + 'ms') + '。時刻はステップ開始から。',
    'A は要求先の仮名。代替候補の設定・切替の有無、出力差分の中身・実送信先・受理・課金は未確認。設定変更・切替・再送はしません。',
  ].join('\n')
}
