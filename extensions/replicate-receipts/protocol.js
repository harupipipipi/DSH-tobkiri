import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/)
const ownerName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}$/)
const base = {
  alias: slug, model: ownerName, version: z.string().regex(/^[a-f0-9]{64}$/),
  field: z.enum(['text', 'prompt']), seconds: z.int().min(5).max(300),
  output: z.enum(['score', 'scores']),
}
const pinned = z.strictObject({ ...base, kind: z.literal('public') })
const deployment = z.strictObject({
  ...base, kind: z.literal('deployment'), deployment: ownerName, release: z.int().positive(),
})
const account = z.string().regex(/^acct-[a-z0-9-]{1,26}$/)
const settings = z.strictObject({
  account, routes: z.array(z.discriminatedUnion('kind', [pinned, deployment])).min(1).max(8),
})
export function catalog(config) {
  const result = settings.safeParse(config)
  if (!result.success || new Set(result.data.routes.map(r => r.alias)).size !== result.data.routes.length) {
    throw Error('Invalid Replicate route inventory')
  }
  return { account: result.data.account, routes: result.data.routes.map(r => Object.freeze(r)) }
}

export const maxChecks = 12
const predictionId = z.string().regex(/^[a-z0-9]{26}$/)
const score = z.number().min(0).max(1)
const outputs = { score, scores: z.array(score).min(1).max(16) }
export const labels = {
  unsent: '未送信', queued: '受付済み・起動待ち', running: '実行中', completed: '完了',
  failed: '予測失敗', canceled: '取消確認済み', aborted: '開始前の期限切れ',
  unavailable: 'サービス完了・成果物なし', unknown: '状態不明', rejected: '要求拒否',
}
export const reasons = {
  pending: '応答未確認', offline: '応答喪失または通信中断', mismatch: 'ID・出所・版が不一致',
  permission: '認証または権限不足', limit: '利用上限', invalid: '要求形式の拒否',
  service: 'サービス応答を確認できません', missing: '既存IDを照合できません',
  status: '未対応または矛盾する状態', output: '出力削除または対象外の形式',
}
export const terminal = row => !['queued', 'running', 'unknown'].includes(row.state)
const receipt = z.strictObject({
  session: z.string().min(1).max(160), created: z.int().nonnegative(),
  call: z.string().regex(/^[a-f0-9]{24}$/), account, route: pinned,
  requested: z.int().nonnegative(), prediction: predictionId.nullable(),
  checks: z.int().min(0).max(maxChecks), cancel: z.boolean(), ran: z.boolean(),
  state: z.enum(Object.keys(labels)), reason: z.enum(Object.keys(reasons)).nullable(),
  output: z.union([score, outputs.scores]).nullable(),
}).refine(r => (r.prediction !== null || (['unknown', 'rejected', 'unsent'].includes(r.state) && !r.checks && !r.cancel && !r.ran))
  && (r.state === 'completed' ? outputs[r.route.output].safeParse(r.output).success : r.output === null))
export const receipts = defineDomain({
  name: 'tobkiri_replicate_receipts', version: 1, tables: { calls: domainTable(receipt) },
})

// A deployment's latest release cannot be pinned atomically in its creation
// request. Never substitute a public version call or send a deployment POST.
export function request(row, action, text) {
  const route = pinned.parse(row.route)
  const base = 'https://api.replicate.com/v1/predictions'
  const policy = { redirect: 'error', retries: 0, maxResponseBytes: 65536 }
  if (action === 'submit' && !row.prediction) {
    return {
      ...policy, method: 'POST', url: base,
      headers: { 'Content-Type': 'application/json', 'Cancel-After': route.seconds + 's' },
      body: { version: route.model + ':' + route.version, input: { [route.field]: text } },
    }
  }
  if (!['cancel', 'refresh'].includes(action)) throw Error('Invalid prediction operation')
  const cancel = action === 'cancel'
  return { ...policy, method: cancel ? 'POST' : 'GET',
    url: base + '/' + predictionId.parse(row.prediction) + (cancel ? '/cancel' : '') }
}

const remoteStates = new Map([
  ['starting', 'queued'], ['processing', 'running'], ['failed', 'failed'],
  ['succeeded', 'completed'], ['canceled', 'canceled'], ['aborted', 'aborted'],
])
const denials = new Map([[401, 'permission'], [403, 'permission'], [402, 'limit'], [429, 'limit'],
  [400, 'invalid'], [422, 'invalid']])

// Only read the small response subset below. Never follow URLs, redirects,
// Location or retry hints, and never surface logs, raw errors or echoed input.
export function observe(row, action, reply, occupied) {
  const { status, body } = reply ?? {}
  const create = action === 'submit'
  if (!(status === 200 || (create && status === 201))) {
    const reason = denials.get(status)
    if (create && reason && !body?.id) return { ...row, state: 'rejected', reason }
    return { ...row, reason: reason ?? (status === 404 ? 'missing' : 'service') }
  }
  if (!predictionId.safeParse(body?.id).success || body.model !== row.route.model ||
      body.version !== row.route.version || (body.source !== undefined && body.source !== 'api') ||
      (create ? occupied(body.id) : row.prediction !== body.id)) {
    return { ...row, reason: 'mismatch' }
  }
  const checked = { ...row, prediction: body.id }
  const state = remoteStates.get(body.status)
  if (!state || (row.ran && ['queued', 'aborted'].includes(state)) ||
      (state === 'completed' && body.error != null)) return { ...checked, reason: 'status' }
  const next = { ...checked, state, reason: null, ran: row.ran || state === 'running' }
  if (state !== 'completed') return next
  const numeric = body.output
  if (Array.isArray(numeric) && numeric.length > 16) {
    return { ...next, state: 'unavailable', reason: 'output' }
  }
  const result = outputs[row.route.output].safeParse(numeric)
  if (!result.success || (body.data_removed !== undefined && body.data_removed !== false)) {
    return { ...next, state: 'unavailable', reason: 'output' }
  }
  return { ...next, output: result.data }
}
