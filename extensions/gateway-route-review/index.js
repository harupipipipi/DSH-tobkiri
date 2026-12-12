import { isDeepStrictEqual } from 'node:util'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { catalog, evidence, plan } from './routes.js'

const ok = text => ({ kind: 'success', text })
const error = text => ({ kind: 'error', text })
const stale = '経路設定が失効しました。/upstream で送信先を確認してください。'
const unavailable = 'このモデルでは上流の選択を利用できません。'
const blocked = () => { throw Error(stale) }

// Pi's model-specific sampling overrides are applied *after* named fields.
// Reject competing routing or model overrides rather than trying to merge.
function pristine(model) {
  const overrides = [model.samplingParams, ...Object.values(model.samplingParamsByThinkingLevel ?? {})]
  return !model.compat?.openRouterRouting && !model.compat?.vercelGatewayRouting &&
    !overrides.some(x => x && ['model', 'models', 'provider', 'providerOptions', 'route'].some(k => Object.hasOwn(x, k)))
}

function bind(options, specification) {
  const route = catalog(specification)
  const profile = options.profiles().get(route.provider)
  const source = profile?.piProvider
  const model = source?.getModels().find(m => m.id === route.model)
  // Any existing gateway policy stays the owner's, never merge or loosen it.
  function live() {
    return profile !== undefined && profile === options.profiles().get(route.provider) &&
      profile.provider === route.provider && !profile.modelErrors.has(route.model) &&
      profile.retryPolicy?.mode === 'normal' && profile.retryPolicy.maxRetries === 0 &&
      source?.id === route.provider && source === profile.piProvider &&
      source.streamSimple === streamSimple && model !== undefined &&
      source.getModels().filter(m => m.id === route.model).length === 1 &&
      source.getModels().includes(model) && model.provider === route.provider &&
      model.api === 'openai-completions' && model.baseUrl === route.address &&
      pristine(model)
  }
  if (!live()) throw Error('Unsupported gateway route')
  return { route, profile, source, live, sessions: new Map() }
}

// Capture policy and evidence separately per dispatch. Nothing here inspects
// the conversation, credentials, request headers or response text.
async function* reviewed(options, binding, state, request) {
  const { route, profile, source, live } = binding
  const policy = state.policy
  const witness = evidence(route, policy.options.only)
  const result = { requested: policy.label, status: '待機中', upstream: '不明' }
  state.last = result
  let attempted = false
  let checked = false
  let dispatched = false
  let complete = false
  const valid = () => live() && binding.sessions.get(request.sessionId) === state &&
    state.policy === policy && !request.signal?.aborted
  const router = route.gateway === 'openrouter'

  function gatewayStream(selected, context, opts) {
    if (attempted || !valid() || selected.baseUrl !== route.address || selected.id !== route.model ||
      selected.provider !== route.provider || opts.onPayload || opts.onProviderStreamEvent ||
      opts.maxRetries !== 0) blocked()
    attempted = true
    const key = router ? 'openRouterRouting' : 'vercelGatewayRouting'
    const compat = { ...selected.compat, [key]: structuredClone(policy.options) }
    const scoped = Object.create(selected, { compat: { value: compat } })
    const onPayload = payload => {
      const actual = router ? payload.provider : payload.providerOptions?.gateway
      if (checked || !valid() || payload.model !== route.model || payload.models !== undefined || payload.route !== undefined ||
        (router ? payload.providerOptions !== undefined : payload.provider !== undefined) ||
        !isDeepStrictEqual(actual, policy.options)) blocked()
      checked = true
    }
    const transport = opts.fetch ?? globalThis.fetch
    const once = (url, init) => {
      if (dispatched || !checked || !valid() || String(url) !== route.address + '/chat/completions') blocked()
      dispatched = true
      return transport(url, { ...init, redirect: 'error' })
    }
    return streamSimple(scoped, context, Object.create(opts, {
      onPayload: { value: onPayload }, onProviderStreamEvent: { value: witness.read }, fetch: { value: once },
    }))
  }

  try {
    if (!valid()) blocked()
    const local = Object.create(profile, {
      piProvider: { value: Object.create(source, { streamSimple: { value: gatewayStream } }) },
    })
    const adapter = new PiAiAdapter(Object.create(options, {
      profiles: { value: () => new Map([[route.provider, local]]) },
    }))
    for await (const chunk of adapter.stream(request)) {
      if (chunk.type === 'finish') {
        complete = dispatched && ['stop', 'tool-calls', 'max-tokens'].includes(chunk.reason.kind)
        if (!dispatched && !request.signal?.aborted) blocked()
      }
      yield chunk
    }
  } finally {
    result.status = !dispatched ? '未送信' : complete ? '応答あり' : '失敗または中止'
    if (complete) result.upstream = witness.summary()
  }
}

function status(binding, state) {
  const { route } = binding
  const choices = route.entries.map((e, i) => (i + 1) + ': ' + e.slug).join('、')
  const lines = [
    `送信先：${route.gateway} / ${route.model}`,
    '現在の希望：' + (state?.policy?.label ?? '自動'),
  ]
  if (state?.last) {
    const { requested, status, upstream } = state.last
    lines.push('直近の指定付き要求：' + requested + '（' + status + '）', '応答で確認できた上流：' + upstream)
  } else lines.push('応答で確認できた上流：不明（指定付き要求なし）')
  if (!binding.live()) return error(lines.join('\n') + '\n' + stale)
  lines.push(choices, 'プレビュー：/upstream only 1 または order 1,2。自動に戻すには /upstream auto。')
  if (route.gateway === 'openrouter') lines.push('並べ替え：/upstream sort price 1,2（price / throughput / latency）。')
  return ok(lines.join('\n'))
}

/**
 * Register new, dedicated Chat Completions routes in their trusted provider
 * plugin. Existing providers are never replaced. The owner retains all auth.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('@deepseek-ai/dsh-llm-pi-ai').PiAiAdapterOptions} options
 * @param {import('./routes.js').GatewaySpec[]} specifications
 */
export function registerGatewayReview(ctx, options, specifications) {
  const bindings = specifications.map(spec => bind(options, spec))
  const staged = new WeakMap()
  const active = (provider, model) => bindings.find(b => b.route.provider === provider && b.route.model === model)
  if (!bindings.length || bindings.some(b => active(b.route.provider, b.route.model) !== b)) {
    throw Error('Missing or ambiguous gateway route')
  }

  class GatewayAdapter extends PiAiAdapter {
    async prepareCall(provider, model, signal) {
      const original = await super.prepareCall(provider, model, signal)
      const binding = active(provider, model)
      if (!binding) return original
      return {
        model: original.model,
        stream(request) {
          const state = binding.sessions.get(request.sessionId)
          if (!state?.policy || request.purpose !== undefined) return original.stream(request)
          if (request.provider !== provider || request.model !== model) blocked()
          return reviewed(options, binding, state, request)
        },
      }
    }
  }

  function handler({ agent, rawInput, commandId, signal }) {
    if (signal.aborted) { staged.delete(agent); return error('中止しました。') }
    const input = rawInput.trim()
    const before = staged.get(agent)
    const chosen = agent.model.current()
    const binding = chosen && active(chosen.provider, chosen.model)
    if (input === 'cancel') { staged.delete(agent); return ok('未確定の変更を破棄しました。') }
    if (!binding) { staged.delete(agent); return error(unavailable) }
    const { route, sessions } = binding
    const state = sessions.get(agent.id)
    if (!input) return status(binding, state)
    if (agent.status !== 'idle') return error('会話の処理が終わってから変更してください。')
    if (input.startsWith('apply ')) {
      staged.delete(agent)
      if (!before || before.binding !== binding || input !== 'apply ' + before.id ||
        before.until <= Date.now() || before.previous !== state || !binding.live()) return error(stale)
      sessions.set(agent.id, { policy: before.next.options ? before.next : null, last: state?.last })
      return ok(`確定：${route.gateway} / ${route.model}｜${before.next.label}\n送信していません。/upstream で設定と応答根拠を確認できます。`)
    }
    staged.delete(agent)
    if (!binding.live()) return error(stale)
    const next = plan(route, input)
    if (next.error) return error(next.error)
    staged.set(agent, { id: commandId, next, binding, previous: state, until: Date.now() + 120000 })
    return ok([
      `未確定：${route.gateway} / ${route.model}｜${next.label}`,
      'この起動中、同じ会話・同じ送信先の通常要求のみ。既定や他の会話は変わりません。',
      next.options
        ? '順序は希望です。指定先の中からゲートウェイが選びます。実際の上流は応答後に確認してください。'
        : 'この会話の限定を解除し、以降の要求をゲートウェイの自動選択に戻します。',
      `2分以内に確定：/upstream apply ${commandId}`, '破棄：/upstream cancel',
    ].join('\n'))
  }

  return ctx.effect(function* () {
    const providers = [...new Set(bindings.map(b => b.route.provider))]
    yield ctx.llm.registerAdapter(providers, new GatewayAdapter(options))
    yield ctx.commands.register({
      name: 'upstream', recordInput: false, description: '上流の希望と応答の根拠を確認',
      input: { hint: '何も付けずに実行すると、利用できる条件を確認できます。' }, handler,
    })
    yield () => { for (const b of bindings) b.sessions.clear() }
  }, 'gateway route review')
}
