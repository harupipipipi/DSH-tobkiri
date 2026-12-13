import { decodeReply, encodeRequest, exact, input, limits, target, tool, version } from './protocol.mjs'

const integer = description => ({ type: 'integer', required: true, description })
const parameters = {
  inputTokens: integer('Input tokens, 0 to 2000000'),
  outputTokens: integer('Output tokens, 0 to 2000000'),
  inputRate: integer('Assumed input price in thousandths of a USD per million tokens, 0 to 1000000'),
  outputRate: integer('Assumed output price in thousandths of a USD per million tokens, 0 to 1000000'),
}
const output = {
  schema: { type: 'object', additionalProperties: false, properties: {
    id: { type: 'string', required: true }, microUsd: integer('Estimated amount in millionths of a USD'),
  } },
  render: (_, result) => [{ type: 'text', text: tool + ' @ ' + target + ' / v1 / ' + result.id
    + ': estimated ' + result.microUsd + ' micro-USD. Assumed rates only; no actual usage or charge.' }],
}
const badConfig = () => { throw Error('Invalid fixed Worker configuration') }

// Compose only inside the chosen Agent's DSH scope. This is not an HTTP,
// credentials, MCP discovery, or remote-execution plugin.
export function attach(ctx, runtime, config = { enabled: false }) {
  if (exact(config, ['enabled']) && config.enabled === false) return
  if (!exact(config, ['enabled', 'target', 'version', 'allow']) || config.enabled !== true
    || config.target !== target || config.version !== version || !Array.isArray(config.allow)
    || config.allow.length !== 1 || config.allow[0] !== tool) badConfig()
  const { owner, worker, defineTool, scopeOf } = runtime
  const session = owner?.session
  if (!session || scopeOf(ctx) !== owner || session.header.parentSession !== undefined
    || session.header.origin !== undefined || ctx.sessions.get(session.id) !== session
    || !exact(worker, ['target', 'version', 'post']) || !Object.isFrozen(worker)
    || worker.version !== version || worker.target !== target || typeof worker.post !== 'function'
    || typeof ctx.approval?.request !== 'function') badConfig()
  const lifetime = new AbortController()
  const approval = ctx.approval
  const seen = new Set()
  const audit = []
  let dispatches = 0, busy = false, uncertain = false
  function live() {
    try {
      return !lifetime.signal.aborted && ctx.sessions.get(session.id) === session && owner.session === session
        && ctx.tools.get(tool, owner) === definition && ctx.approval?.config === approval.config
    } catch { return false }
  }
  function record(id, status, dispatched) {
    if (audit.length === 32) audit.shift()
    audit.push(Object.freeze({ id, tool, target, version, status, dispatched }))
  }
  async function execute(raw, exec) {
    const id = crypto.randomUUID()
    let sent = false
    function fail(status) {
      if (sent && status.endsWith('-unknown')) uncertain = true
      record(id, status, sent)
      throw Error(tool + ' @ ' + target + ' / ' + id + ': ' + status)
    }
    if (exec.agent !== owner || exec.definition !== definition || exec.name !== tool
      || exec.parent !== undefined || exec.host !== undefined || exec.rootCallId !== exec.callId
      || typeof exec.callId !== 'string' || !exec.callId || exec.callId.length > 128 || !live()) return fail('scope-denied')
    let args
    try { args = input(raw) } catch { return fail('invalid-input') }
    if (seen.has(exec.callId)) return fail('duplicate')
    if (uncertain) return fail('prior-outcome-unknown')
    if (busy) return fail('busy')
    if (seen.size >= limits.attempts || dispatches >= limits.dispatches) return fail('budget-exhausted')
    seen.add(exec.callId)
    busy = true
    try {
      const prior = AbortSignal.any([exec.signal, lifetime.signal])
      if (prior.aborted) return fail('cancelled-before-dispatch')
      const before = session.seq
      const started = performance.now()
      const question = new AbortController()
      const deadline = setTimeout(() => question.abort(), limits.approvalMs)
      let answer
      try {
        answer = await approval.request({
          agent: owner, toolName: tool, callId: exec.callId, signal: AbortSignal.any([prior, question.signal]),
          reason: '合成Worker ' + target + ' v1 へ、今回だけ計算を依頼します。外部通信・課金なし。'
            + '入力 ' + args.inputTokens + '、出力 ' + args.outputTokens + ' トークン。'
            + '仮単価（千分の1ドル/百万トークン）は入力 ' + args.inputRate + '、出力 ' + args.outputRate
            + '。承認期限30秒・処理上限1秒。',
        })
      } catch { answer = 'unavailable' } finally { clearTimeout(deadline) }
      if (prior.aborted) return fail('cancelled-before-dispatch')
      if (question.signal.aborted || performance.now() - started >= limits.approvalMs) return fail('approval-expired')
      if (answer !== 'allowed-once') {
        return fail(answer === 'rejected' ? 'approval-rejected' : answer === 'cancelled' ? 'approval-cancelled' : 'approval-unavailable')
      }
      // Only DSH's approval/asked and approval/decided may have advanced
      // the Session. A crossed turn, changed owner or replaced tool invalidates the grant.
      const approved = before + 2
      if (!live() || session.seq !== approved || approval.effectivePolicy(session) !== 'ask') return fail('approval-stale')
      const since = performance.now()
      const expires = Date.now() + limits.workMs
      const data = encodeRequest(id, expires, args)
      const timer = new AbortController()
      const signal = AbortSignal.any([prior, timer.signal])
      const timeout = setTimeout(() => timer.abort(), limits.workMs)
      let reply, end
      try {
        // No await between admission and the one transfer. A rejected or
        // missing acknowledgement cannot establish that the work never ran.
        if (signal.aborted) return fail('cancelled-before-dispatch')
        const lost = new Promise(resolve => { end = () => resolve(null) })
        signal.addEventListener('abort', end, { once: true })
        dispatches++
        sent = true
        try { reply = await Promise.race([worker.post(data, { signal, redirect: 'error' }), lost]) }
        catch { reply = null }
      } finally {
        clearTimeout(timeout)
        if (end) signal.removeEventListener('abort', end)
      }
      if (prior.aborted) return fail('cancelled-unknown')
      if (timer.signal.aborted || performance.now() - since >= limits.workMs || Date.now() >= expires) return fail('timeout-unknown')
      if (!live() || session.seq !== approved) return fail('scope-changed-unknown')
      if (!reply) return fail('delivery-unknown')
      let status, redirected, microUsd, valid
      try {
        status = Object.getOwnPropertyDescriptor(reply, 'status')?.value
        redirected = Object.getOwnPropertyDescriptor(reply, 'redirected')?.value
        valid = exact(reply, ['status', 'redirected', 'body'])
        if (valid && status === 200 && redirected === false) microUsd = decodeReply(reply.body, id, args)
      } catch { return fail('invalid-reply-unknown') }
      if (redirected === true || (Number.isInteger(status) && status >= 300 && status <= 399)) return fail('redirect-refused-unknown')
      if (status === 401 || status === 403) return fail('authentication-refused')
      if (microUsd === undefined) return fail('invalid-reply-unknown')
      record(id, 'success', true)
      return { id, microUsd }
    } finally {
      busy = false
    }
  }
  const definition = defineTool({
    name: tool, parameters, output, execute,
    description: 'Compute a token cost estimate in an isolated, synthetic in-memory Worker from supplied integer rates. No network, actual charges or price lookup. Requires one-shot approval. Never retry an unknown outcome.',
  })
  const unregister = ctx.tools.register(definition)
  const dispose = ctx.effect(() => () => {
    lifetime.abort()
    unregister()
  })
  return Object.freeze({ audit: () => audit.slice(), dispose })
}
