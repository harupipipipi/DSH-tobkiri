// Only local, owner-confirmed, per-generation facts are accepted. No discovery,
// auth calls, provider-name guesses or built-in prices.
export const windowMs = 15 * 60_000
export const required = 3
const positive = (n, max = 10_000_000) => Number.isSafeInteger(n) && n > 0 && n <= max
const rate = n => Number.isSafeInteger(n) && n >= 0 && n <= 100_000_000
const name = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(s)
const id = r => r.provider + '/' + r.model

/** Only opaque generation identity survives activation; the owner supplies a
 * new symbol on any change of policy, account, deployment or request class. */
export function validPlan(p, now) {
  return typeof p?.revision === 'symbol' && Number.isSafeInteger(p.validUntil) && p.validUntil > now &&
    positive(p.input) && positive(p.reference) && positive(p.output) && p.reference <= p.output &&
    typeof p.tools === 'boolean' && positive(p.budgetMicroUSD, 1e9) &&
    Array.isArray(p.routes) && p.routes.length > 0 && p.routes.length <= 16 &&
    p.routes.every(r => name(r?.provider) && name(r?.model)) && new Set(p.routes.map(id)).size === p.routes.length
}

// Class: one successful turn of streaming text with no reasoning, same tool
// availability and output ceiling. Upper-half input/output bins never overlap
// across policy revisions. No extrapolation from cached or partial deliveries.
export function comparable(p, usage) {
  const { inputTokens: input, outputTokens: output, totalTokens: total,
    cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0 } = usage ?? {}
  return positive(input, p.input) && input > p.input / 2 &&
    positive(output, p.reference) && output > p.reference / 2 &&
    cacheReadTokens === 0 && cacheWriteTokens === 0 && reasoningTokens === 0 &&
    (total === undefined || total === input + output)
}

function median(values) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function estimate(r, p) {
  if (!rate(r.inputNanoUSD) || !rate(r.outputNanoUSD)) return undefined
  // Per-token integer nUSD, rounded UP once for the whole declared envelope.
  return Math.ceil((p.input * r.inputNanoUSD + p.output * r.outputNanoUSD) / 1000)
}

export function review({ plan: p, samples, now, current, providers, ceiling }) {
  const keep = '現在の選択を維持'
  if (!validPlan(p, now) || !positive(ceiling, 1e9) || !current || current.reasoningEffort !== undefined)
    return keep + '：条件を確認できません。'
  const budget = Math.min(ceiling, p.budgetMicroUSD)
  const ready = [], excluded = []
  for (const r of p.routes) {
    const key = id(r)
    if (r.allowed !== true || r.direct !== true) continue
    const cost = estimate(r, p)
    const exclude = why => excluded.push(key + '：' + why)
    if (!providers.has(r.provider) || r.available !== true) { exclude('未登録または利用不可'); continue }
    if (r.text !== true || r.noReasoning !== true || (p.tools && r.tools !== true) ||
        !positive(r.context, 1e9) || r.context < p.input + p.output ||
        !positive(r.maxOutput, 1e9) || r.maxOutput < p.output) { exclude('必要能力・容量不足'); continue }
    if (cost === undefined || cost > budget) { exclude(cost === undefined ? '単価不明' : '予算超過'); continue }
    const measured = samples.filter(s => s.key === key && s.revision === p.revision &&
      Number.isSafeInteger(s.at) && s.at >= 0 && s.at <= now &&
      positive(s.first, windowMs) && positive(s.decode, windowMs) &&
      positive(s.tokens, p.reference) && s.tokens > p.reference / 2)
    // "Recent" covers the complete measured step, not just its settlement.
    const rows = measured.filter(s => now - s.at + s.first + s.decode <= windowMs)
    const count = rows.length
    const last = measured.length ? '・最新 ' + new Date(Math.max(...measured.map(s => s.at))).toISOString() +
      (count ? '' : '（期限外）') : '・同条件の計測なし'
    if (count < required) { exclude('直近 ' + count + '/' + required + ' 件' + last); continue }
    const first = median(rows.map(s => s.first))
    const speed = median(rows.map(s => s.tokens * 1000 / s.decode))
    const score = median(rows.map(s => s.first + s.decode * p.reference / s.tokens))
    ready.push({ key, score, line: key + '：推定 ' + Math.round(score) + ' ms、初回 ' +
      Math.round(first) + ' ms、' + speed.toFixed(1) + ' token/s、' + cost + ' µUSD、' + count + ' 件' + last })
  }
  ready.sort((a, b) => a.score - b.score)
  const [top, next] = ready
  const baseline = ready.find(r => r.key === id(current))
  let headline = keep + '：現在を含む適格な2候補の実測が揃っていません。'
  if (baseline && next) {
    if (top.score > next.score * 0.9) headline = keep + '：上位差が10%未満です。'
    else if (top === baseline) headline = keep + '：現モデルが最短の見込みです。'
    else headline = '速さの参考候補：' + top.key + '（未変更）'
  }
  return [headline, '許可済み直結のみ。文章・思考なし・ツール' + (p.tools ? '対応' : 'なし') +
    '。入力上限 ' + p.input + '、出力上限 ' + p.output + ' token、1回の概算枠 ' + budget + ' µUSD。',
    '直近15分内に開始・完了した各3件以上。' + p.reference + ' token 相当までの推定時間の中央値（初回・生成速度も中央値）。',
    ...ready.map(r => (r === baseline ? '現在：' : '') + r.line),
    ...excluded, '速度や請求額を保証しません。切替・送信はせず、実際の選択は通常のモデル欄で行ってください。'].join('\n')
}
