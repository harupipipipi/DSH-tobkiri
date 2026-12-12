import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { contractOf, readTokens } from './budget.js'

const error = text => ({ kind: 'error', text })
const ok = text => ({ kind: 'success', text })
const unavailable = () => error('現在の送信先または思考設定では、この単発問い合わせは使えません。通常送信の設定は変わりません。')
const stale = () => error('プレビューが無効です。送信先と内容を確認し直してください。')
const cancelled = () => error('送信を中止しました。再送しません。')
const failed = () => error('単発の回答を確認できませんでした。自動再送はしません。')
const validEfforts = new Set(['minimal', 'low', 'medium', 'high'])
const ttl = 120_000

/**
 * Used by an opt-in DSH provider owner instead of registering its own NEW
 * PiAiAdapter route separately. Never replace, wrap or read an installed
 * route's credentials. The owner supplies its normal PiAiAdapterOptions,
 * including auth callbacks, plus the receiver's exact supported bounds.
 */
export function registerOneShot(ctx, options, declaration) {
  const contract = contractOf(declaration)
  const { provider, model, min, max, step } = contract
  // The opt-in applies only to this immutable receiver generation. A
  // provider update must register a new contract, not inherit the old one.
  const registered = options.profiles().get(provider)
  const endpoint = registered?.piProvider?.getModels().find(m => m.id === model)
  const address = endpoint?.baseUrl
  const staged = new WeakMap()
  const preparations = new WeakMap()
  const disposed = new AbortController()

  function inspect(agent) {
    const selection = agent.model.current()
    if (selection?.provider !== provider || selection.model !== model) return null
    const profile = options.profiles().get(provider)
    const source = profile?.piProvider
    if (profile !== registered || profile?.provider !== provider || profile.modelErrors.has(model) || source?.id !== provider ||
      source.streamSimple !== streamSimple) return null
    const matches = source.getModels().filter(m => m.id === model)
    const selected = matches[0]
    const effort = selection.reasoningEffort ?? profile.reasoning
    if (matches.length !== 1 || selected !== endpoint || selected.baseUrl !== address ||
      selected.provider !== provider || selected.api !== 'openai-completions' ||
      !selected.reasoning || !validEfforts.has(effort) || selected.thinkingLevelMap?.[effort] === null ||
      selected.compat?.thinkingTokenBudgetField !== 'thinking_token_budget' ||
      !selected.input.includes('text') || !Number.isSafeInteger(selected.maxTokens)) return null
    // pi-ai 1.10 reserves at least 1024 answer tokens under the shared cap.
    // The SDK may also clamp to the context room; verify the final wire value.
    const cap = profile.configuredMaxTokens.get(model) ?? selected.maxTokens
    if (!Number.isSafeInteger(cap) || Math.min(cap, selected.maxTokens) - 1024 < max) return null
    const dest = new URL(selected.baseUrl)
    if (dest.username || dest.password || dest.protocol !== 'https:' || dest.search || dest.hash) return null
    return { profile, selected, effort, explicit: selection.reasoningEffort,
      address: selected.baseUrl, origin: dest.origin }
  }

  function current(job) {
    const now = inspect(job.agent)
    return now && job.profile === now.profile && job.selected === now.selected &&
      job.address === now.address && job.effort === now.effort && job.explicit === now.explicit &&
      !job.signal.aborted && Date.now() < job.deadline
  }

  // The one-shot dispatch is matched by a fresh signal, never "the next
  // request", agent, model or global clock. Ordinary dispatch is unchanged.
  class DedicatedAdapter extends PiAiAdapter {
    async prepareCall(route, id, signal) {
      const job = preparations.get(signal)
      if (!job) return super.prepareCall(route, id, signal)
      if (job.bound || route !== provider || id !== model || !current(job)) throw Error('Stale preview')
      const receiver = job.profile.piProvider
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
          if (payload.thinking_token_budget !== job.tokens) {
            job.mismatch = true
            throw Error('One-shot budget unavailable')
          }
          const content = payload.messages[0].content
          if (job.checked || !current(job) || payload.model !== model ||
            payload.messages.length !== 1 ||
            payload.messages[0].role !== 'user' || !Array.isArray(content) ||
            content.length !== 1 || content[0].type !== 'text' || content[0].text !== job.text ||
            payload.tools !== undefined) throw Error('One-shot payload mismatch')
          job.checked = true
        }
        // Keep the registered transport, but refuse redirects and duplicate
        // dispatch. The command never accepts a destination from the user.
        const transport = opts.fetch ?? globalThis.fetch
        const once = (url, init) => {
          if (job.dispatched || !job.checked || !current(job) ||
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
        ...call.config, signal, messages: [{ role: 'user', content: [{ type: 'text', text: job.text }] }],
      }
      let answer = ''
      let finished = false
      for await (const chunk of call.stream(request)) {
        if (signal.aborted) return cancelled()
        if (finished || chunk.type === 'tool-call-delta') return failed()
        if (chunk.type === 'text-delta') answer += chunk.text
        if (chunk.type === 'finish') {
          if (job.mismatch) return error('指定値が出力枠に収まらないか、送信形式が異なるため、送信していません。')
          if (chunk.reason.kind !== 'stop') return failed()
          finished = true
        }
      }
      return finished && job.dispatched && answer.trim()
        ? ok(`${job.label}｜指定値を送信しました（実使用量ではありません）。\n${answer}`)
        : failed()
    } finally { preparations.delete(signal) }
  }

  async function handler({ agent, commandId, rawInput, attachments, signal }) {
    if (signal.aborted || disposed.signal.aborted) return cancelled()
    const input = rawInput.trim()
    const previous = staged.get(agent)
    if (input.startsWith('send ') && input !== 'send ' + previous?.id) return stale()
    staged.delete(agent)
    if (previous) clearTimeout(previous.timer)
    if (input === 'cancel') return ok('プレビューを破棄しました。送信していません。')
    if (attachments.length) return error('添付は送れません。')
    try {
      if (input.startsWith('send ')) {
        if (!previous) return stale()
        const job = { ...previous, agent, signal: AbortSignal.any([signal, disposed.signal]) }
        if (!current(job)) return stale()
        return await send(job)
      }
      const target = inspect(agent)
      if (!target) return unavailable()
      const help = `${provider} / ${model}・${target.effort}｜${min}〜${max} トークン、${step} 刻み。\n/askonce 数値 -- 今回だけの文面（事前確認のみ。プレビューと回答は会話に記録されます。）`
      if (!input) return ok(help)
      const match = /^([^\s]+) -- (.+)$/u.exec(input)
      if (!match || !match[2].trim() || match[2].length > 4000 ||
        /[\p{Cc}\p{Cf}]/u.test(match[2])) return error('文面は制御文字なしの1行・4000文字以内です。\n' + help)
      const result = readTokens(match[1], contract)
      if (result.error) return error(result.error)
      const label = `${provider} / ${model}（${target.origin}）｜${target.effort}・${result.tokens} トークン`
      const owner = new WeakRef(agent)
      const timer = setTimeout(() => staged.delete(owner.deref()), ttl)
      timer.unref()
      staged.set(agent, { ...target, timer, id: commandId, label, tokens: result.tokens,
        text: match[2], deadline: Date.now() + ttl })
      return ok(`未送信（行を開いて確認）｜${label}\n対応範囲：${min}〜${max}、${step} 刻み。\n今回だけの文面：${JSON.stringify(match[2])}\n履歴・ツールは含めません。送信時に料金が発生する場合があります。\n2分以内に送信：/askonce send ${commandId}\n取り消す：/askonce cancel`)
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
