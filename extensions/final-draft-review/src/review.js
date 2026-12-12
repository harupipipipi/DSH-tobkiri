import { createHash, randomUUID } from 'node:crypto'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { actions, check, digest, endpoint, exact, message, models, modes, namespace, plain, provider, root, system } from './contract.js'

function unique(rows) {
  check(rows.length === 1)
  return rows[0]
}

// Only support the built-in API-key adapter with an explicit, known base.
// No discovery, environment fallback, credential reads, or session inspection.
export function snapshot(ctx) {
  const rows = ctx.settings.describe({ redactSecrets: true })
  function read(ns) {
    const row = unique(rows.filter(row => row.ns === ns))
    check(Number.isSafeInteger(row.revision) && row.revision >= 0)
    return row
  }
  const own = read(namespace)
  const { mode, action, reviewer } = own.value
  check(modes.includes(mode) && [...actions, 'both'].includes(action) && models.includes(reviewer))
  const state = { mode, action, reviewer, revision: own.revision }
  if (mode === 'off') return { ...state, problem: 'off' }
  try {
    const main = read('agent-default-model')
    const route = read('llm-deepseek')
    const info = unique(ctx.llm.listConfigurableProviders().filter(p => p.provider === provider))
    check(info.settingsNs === route.ns && info.settingsPath.length === 0)
    check(ctx.llm.listProviders().some(p => p.id === provider) && ctx.deepseekAuth.routeKind(provider) === 'api-key')
    check([root, root + '/v1'].includes(route.value.baseURL))
    check(route.value.models.some(model => model.id === reviewer))
    check(plain(main.value.provider, 96) && plain(main.value.model, 128))
    if (main.value.model === reviewer) return { ...state, problem: 'same-model' }
    const binding = [state, main.revision, main.value.provider, main.value.model, route.revision, endpoint, provider, system]
    const stamp = createHash('sha256').update(JSON.stringify(binding)).digest('hex')
    return { ...state, stamp, endpoint, provider }
  } catch {
    return { ...state, problem: 'route' }
  }
}

// A closed, advisory protocol. The reviewer cannot grant authority, replace the
// target, request tools, or provide a token that settles a later operation.
export async function findings(stream) {
  const assembler = new BlockAssembler()
  let finished = false, chunks = 0, size = 0
  for await (const chunk of stream) {
    check(!finished && ++chunks <= 16384)
    if (chunk.type === 'block-start') check(['reasoning', 'text'].includes(chunk.blockType))
    if (chunk.type === 'block-end') {
      check(['reasoning', 'text'].includes(chunk.block.type))
      size += chunk.block.text.length
    } else if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') size += chunk.text.length
    else if (chunk.type === 'finish') {
      check(chunk.reason.kind === 'stop')
      finished = true
    } else check(chunk.type === 'block-start' || chunk.type === 'usage')
    check(size <= 65536)
    assembler.push(chunk)
  }
  check(finished)
  const blocks = assembler.blocks()
  check(blocks.at(-1)?.type === 'text' && blocks.slice(0, -1).every(b => b.type === 'reasoning'))
  const result = JSON.parse(blocks.at(-1).text)
  check(Array.isArray(result) && result.length === 3)
  const [verdict, issues, risk] = result
  check(['changes', 'uncertain', 'no_findings'].includes(verdict) && plain(risk, 400))
  check(Array.isArray(issues) && issues.length <= 6 && issues.every(item => plain(item, 400)))
  check((verdict === 'no_findings') === (issues.length === 0))
  return { verdict, issues, risk }
}

// One live review per Host instance, not a queue or a cache. The nonce dies on
// disposal. No text or findings are persisted, including in profile settings.
export function createReview(ctx, now = Date.now) {
  let pending, running = false, disposed = false
  function cancel() {
    pending?.controller.abort()
    pending = undefined
  }
  function current(ticket) {
    check(pending === ticket && !disposed && now() >= ticket.start && now() < ticket.expires)
    const state = snapshot(ctx)
    check(state.stamp && state.stamp === ticket.stamp)
    return state
  }
  async function handle(data, requestSignal) {
    check(!disposed)
    if (pending && now() >= pending.expires) cancel()
    if (data.op === 'status') {
      exact(data, ['op'])
      return snapshot(ctx)
    }
    if (data.op === 'prepare') {
      exact(data, ['op', 'stamp', 'action', 'hash'])
      const state = snapshot(ctx)
      check(!running && !pending && state.stamp && state.stamp === data.stamp)
      check(actions.includes(data.action) && [data.action, 'both'].includes(state.action))
      check(typeof data.hash === 'string' && /^[0-9a-f]{64}$/.test(data.hash))
      const start = now(), expires = start + 120000, id = randomUUID()
      pending = { start, expires, id, stamp: data.stamp, hash: data.hash, action: data.action,
        phase: 'ready', controller: new AbortController() }
      return { id, expires }
    }
    const ticket = pending
    check(ticket && ticket.id === data.id)
    if (data.op === 'cancel') {
      cancel()
      return { cancelled: true }
    }
    check(!running)
    if (data.op === 'ack') {
      try {
        exact(data, ['op', 'id', 'hash'])
        current(ticket)
        check(ticket.phase === 'reviewed' && data.hash === ticket.hash)
        return { read: true, needsRevision: ticket.needsRevision }
      } finally { cancel() }
    }
    check(ticket.phase === 'ready')
    running = true
    try {
      exact(data, ['op', 'id', 'draft'])
      check(data.op === 'review' && data.draft.action === ticket.action && await digest(data.draft) === ticket.hash)
      const state = current(ticket)
      const signal = AbortSignal.any([ticket.controller.signal, requestSignal, AbortSignal.timeout(Math.min(45000, ticket.expires - now()))])
      signal.throwIfAborted()
      // Only after the owner clicked Send. DSH pins the adapter generation
      // and its prepared stream is single-use. No Agent loop or retry policy.
      const call = await ctx.llm.prepareCall({ provider, model: state.reviewer, maxTokens: 2048 }, signal)
      current(ticket)
      signal.throwIfAborted()
      check(call.config.provider === provider && call.config.model === state.reviewer)
      const result = await findings(call.stream({
        ...call.config, system, messages: [{ role: 'user', content: [{ type: 'text', text: message(data.draft) }] }],
        purpose: 'tobkiri-draft-review', signal,
      }))
      signal.throwIfAborted()
      current(ticket)
      ticket.phase = 'reviewed'
      ticket.needsRevision = state.mode === 'block' && result.verdict !== 'no_findings'
      return { ...result, hash: ticket.hash, needsRevision: ticket.needsRevision }
    } catch (error) {
      cancel()
      throw error
    } finally { running = false }
  }
  return { handle, dispose: () => { disposed = true; cancel() } }
}
