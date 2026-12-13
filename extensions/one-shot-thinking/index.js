import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { clampMaxTokensToContext, MIN_ANSWER_TOKENS } from '@earendil-works/pi-ai/api/simple-options'
import { contractOf, matchesPreview, messages, readTokens } from './budget.js'

const error = text => ({ kind: 'error', text })
const ok = text => ({ kind: 'success', text })
const unavailable = () => error('現在の送信先または思考設定では、この単発問い合わせは使えません。通常送信の設定は変わりません。')
const stale = () => error('プレビューが無効です。送信先と内容を確認し直してください。')
const cancelled = () => error('送信を中止しました。再送しません。')
const failed = job => job?.dispatched
  ? error(`${job.label}｜送信処理は開始済みです。回答・受理状況や料金は確認できません。自動再送はしません。`)
  : error('指定値・出力枠・送信形式を確認できないため、送信していません。再確認してください。')
const validEfforts = new Set(['minimal', 'low', 'medium', 'high'])
const ttl = 120_000
// pi-ai applies sampling parameters *after* all named fields. Only keep
// scalar sampling controls here, never a second source for the route or cap.
const sampling = new Set(['temperature', 'top_p', 'top_k', 'min_p', 'seed',
  'presence_penalty', 'frequency_penalty', 'repetition_penalty'])
const validSampling = params => params === undefined || (params !== null && typeof params === 'object' &&
  !Array.isArray(params) && Object.entries(params).every(([key, n]) => sampling.has(key) && Number.isFinite(n)))

/**
 * Used by an opt-in DSH provider owner instead of registering its own NEW
 * PiAiAdapter route separately. Never replace, wrap or read an installed
 * route's credentials. The owner supplies its normal PiAiAdapterOptions,
 * including auth callbacks, plus the receiver's exact supported bounds.
 */
export function registerOneShot(ctx, options, declaration) {
  const contract = contractOf(declaration)
  const { provider, model, min, max, step, revision } = contract
  // The opt-in applies only to this immutable receiver generation. A
  // provider update must register a new contract, not inherit the old one.
  const generation = options.profiles()
  const registered = generation.get(provider)
  const receiver = registered?.piProvider
  const endpoint = receiver?.getModels().find(m => m.id === model)
  const address = endpoint?.baseUrl
  const staged = new WeakMap()
  const sending = new WeakSet()
  const preparations = new WeakMap()
  const disposed = new AbortController()

  function inspect(agent, text) {
    const selection = agent.model.current()
    if (selection?.provider !== provider || selection.model !== model) return null
    const profiles = options.profiles()
    if (profiles !== generation || Object.keys(contract).some(key => declaration[key] !== contract[key])) return null
    const profile = profiles.get(provider)
    const source = profile?.piProvider
    if (profile !== registered || profile?.provider !== provider || profile.modelErrors.has(model) || source?.id !== provider ||
      source !== receiver || source.streamSimple !== streamSimple) return null
    const matches = source.getModels().filter(m => m.id === model)
    const selected = matches[0]
    const effort = selection.reasoningEffort ?? profile.reasoning
    if (matches.length !== 1 || selected !== endpoint || selected.baseUrl !== address ||
      selected.provider !== provider || selected.api !== 'openai-completions' ||
      !selected.reasoning || !validEfforts.has(effort) || selected.thinkingLevelMap?.[effort] === null ||
      selected.compat?.thinkingTokenBudgetField !== 'thinking_token_budget' ||
      (selected.compat.thinkingFormat ?? 'openai') !== 'openai' ||
      selected.compat.openRouterRouting || selected.compat.vercelGatewayRouting ||
      !validSampling(selected.samplingParams) || !validSampling(selected.samplingParamsByThinkingLevel?.[effort]) ||
      !selected.input.includes('text') || !Number.isSafeInteger(selected.maxTokens) ||
      !Number.isSafeInteger(selected.contextWindow) || selected.contextWindow <= 0) return null
    const wireEffort = selected.compat.supportsReasoningEffort === false
      ? undefined : selected.thinkingLevelMap?.[effort] ?? effort
    if (wireEffort !== undefined && !validEfforts.has(wireEffort)) return null
    const configured = profile.configuredMaxTokens.get(model)
    const cap = configured ?? selected.maxTokens
    if (!Number.isSafeInteger(cap) || cap > selected.maxTokens) return null
    // Use the pinned SDK's own input estimate. Reduce the *available range*,
    // not the user's number. The first step is measured from min, not zero.
    const ceiling = clampMaxTokensToContext(selected, { messages: messages(text) }, cap)
    const room = Math.min(max, ceiling - MIN_ANSWER_TOKENS)
    const effectiveMax = room < min ? 0 : room - (room - min) % step
    const dest = new URL(selected.baseUrl)
    if (dest.username || dest.password || dest.protocol !== 'https:' || dest.search || dest.hash) return null
    return { profile, selected, model, effort, explicit: selection.reasoningEffort, wireEffort,
      configured, contextWindow: selected.contextWindow, modelMax: selected.maxTokens,
      ceiling, min, max: effectiveMax, step,
      address: selected.baseUrl, origin: dest.origin }
  }

  function current(job) {
    const now = inspect(job.agent, job.text)
    return now && Object.keys(now).every(key => job[key] === now[key]) &&
      !job.signal.aborted && Date.now() < job.deadline
  }

  // The one-shot dispatch is matched by a fresh signal, never "the next
  // request", agent, model or global clock. Ordinary dispatch is unchanged.
  class DedicatedAdapter extends PiAiAdapter {
    async prepareCall(route, id, signal) {
      const job = preparations.get(signal)
      if (!job) return super.prepareCall(route, id, signal)
      if (job.bound || route !== provider || id !== model || !current(job)) throw Error('Stale preview')
      const checkedStream = (selected, context, opts) => {
        if (job.attempted || !current(job) || selected.baseUrl !== job.address ||
          selected.id !== model || selected.provider !== provider ||
          opts.reasoning !== job.effort || opts.maxRetries !== 0 || opts.onPayload) {
          throw Error('Unexpected one-shot dispatch')
        }
        job.attempted = true
        // Inherit normal request options. Inspect, never rewrite, the typed
        // SDK payload immediately before I/O. A rounded budget is not success.
        const onPayload = payload => {
          if (job.checked || !current(job) || !matchesPreview(job, payload)) throw Error('One-shot payload mismatch')
          job.checked = true
        }
        // Keep the registered transport, but refuse redirects and duplicate
        // dispatch. The command never accepts a destination from the user.
        const transport = opts.fetch ?? globalThis.fetch
        const once = (url, init) => {
          if (job.dispatched || !job.checked || !current(job) || init?.method !== 'POST' ||
            typeof init.body !== 'string' || !matchesPreview(job, JSON.parse(init.body)) ||
            String(url) !== job.address.replace(/\/$/, '') + '/chat/completions') {
            throw Error('Unexpected one-shot destination')
          }
          job.dispatched = true
          return transport(url, { ...init, redirect: 'error' })
        }
        return streamSimple(selected, context, Object.create(opts, {
          onPayload: { value: onPayload }, fetch: { value: once },
        }))
      }
      const local = Object.create(job.profile, {
        piProvider: { value: Object.create(receiver, { streamSimple: { value: checkedStream } }) },
        thinkingBudgets: { value: { ...job.profile.thinkingBudgets, [job.effort]: job.tokens } },
      })
      const privateOptions = Object.create(options, {
        profiles: { value: () => new Map([[provider, local]]) },
      })
      const prepared = await new PiAiAdapter(privateOptions).prepareCall(route, id, signal)
      job.bound = true
      return prepared
    }
  }

  async function send(job) {
    const { signal } = job
    preparations.set(signal, job)
    try {
      const call = await ctx.llm.prepareCall({ provider, model, reasoningEffort: job.effort }, signal)
      if (!job.bound || !current(job) || call.config.reasoningEffort !== job.effort) return stale()
      const request = {
        ...call.config, signal, messages: messages(job.text),
      }
      let answer = ''
      let finished = false
      for await (const chunk of call.stream(request)) {
        if (signal.aborted || finished || chunk.type === 'tool-call-delta') return failed(job)
        if (chunk.type === 'text-delta') answer += chunk.text
        if (chunk.type === 'finish') {
          if (chunk.reason.kind !== 'stop') return failed(job)
          finished = true
        }
      }
      return finished && job.dispatched && answer.trim()
        ? ok(`${job.label}｜指定値を送信しました（実使用量ではありません）。思考と回答の合計出力枠：${job.ceiling}。\n${answer}`)
        : failed(job)
    } catch { return failed(job) }
    finally { preparations.delete(signal) }
  }

  async function handler({ agent, commandId, rawInput, attachments, signal }) {
    if (signal.aborted || disposed.signal.aborted) return cancelled()
    const input = rawInput.trim()
    if (sending.has(agent)) return error('確定した単発問い合わせの処理中です。プレビューの取消はできません。')
    const previous = staged.get(agent)
    if (input.startsWith('send ') && input !== 'send ' + previous?.id) return stale()
    staged.delete(agent)
    if (previous) clearTimeout(previous.timer)
    if (input === 'cancel') return previous
      ? ok('プレビューを破棄しました。この文面は送信していません。')
      : error('取り消せるプレビューがありません。送信確定後の取消はできません。')
    if (attachments.length) return error('添付は送れません。')
    try {
      if (input.startsWith('send ')) {
        if (!previous) return stale()
        const job = { ...previous, agent, signal: AbortSignal.any([signal, disposed.signal]) }
        if (!current(job)) return stale()
        sending.add(agent)
        try { return await send(job) } finally { sending.delete(agent) }
      }
      const match = /^([^\s]+) -- (.+)$/u.exec(input)
      // The usage hint is an upper bound for a one-character request.
      const target = inspect(agent, match && match[2].length <= 4000 ? match[2] : 'x')
      if (!target) return unavailable()
      if (!target.max) return error('この文面と現在の出力枠では、回答に必要な余裕を確保できません。送信していません。')
      const help = `${provider} / ${model}・${target.effort}｜${min}〜${target.max} トークン、${step} 刻み。文の長さで上限が下がります。\n/askonce 数値 -- 今回だけの文面（事前確認のみ。プレビューと回答は会話に記録されます。）`
      if (!input) return ok(help)
      if (!match || !match[2].trim() || match[2].length > 4000 ||
        /[\p{Cc}\p{Cf}]/u.test(match[2])) return error('文面は制御文字なしの1行・4000文字以内です。\n' + help)
      const result = readTokens(match[1], target)
      if (result.error) return error(result.error)
      const mode = target.wireEffort === target.effort ? target.effort
        : `${target.effort}（送出：${target.wireEffort ?? '数値のみ'}）`
      const label = `${provider} / ${model}（${target.origin}）${revision ? ' 版 ' + revision : ''}｜${mode}・${result.tokens} トークン`
      const owner = new WeakRef(agent)
      const timer = setTimeout(() => staged.delete(owner.deref()), ttl)
      timer.unref()
      staged.set(agent, { ...target, timer, id: commandId, label, tokens: result.tokens,
        text: match[2], deadline: Date.now() + ttl })
      return ok(`未送信（行を開いて確認）｜${label}\nこの文面の対応範囲：${min}〜${target.max}、${step} 刻み。思考と回答の合計出力枠：${target.ceiling}。\n今回だけの文面：${JSON.stringify(match[2])}\n履歴・ツールは含めません。送信時に料金が発生する場合があります。\n2分以内に送信：/askonce send ${commandId}\n取り消す：/askonce cancel`)
    } catch {
      return signal.aborted || disposed.signal.aborted ? cancelled() : failed()
    }
  }

  return ctx.effect(function* () {
    yield ctx.llm.registerAdapter([provider], new DedicatedAdapter(options))
    yield ctx.commands.register({
      name: 'askonce', recordInput: false, description: '選択中のモデルで単発問い合わせの可否を確認',
      input: { hint: '使い方を確認するには、何も付けずに実行' }, handler,
    })
    yield () => disposed.abort()
  }, 'one-shot thinking route')
}
