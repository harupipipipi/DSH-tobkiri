import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { fit, pinsFor, reason } from './fit.js'

const ok = text => ({ kind: 'success', text })
const rejected = '照合不可：モデル・版・登録または完了を確認できません。再度プレビューしてください。指示は未適用です。'
const help = [
  '/promptfit preview units：指示IDを指定し、次の手入力1件の応答先と照合。送信・注入はしません。',
  'テスト指示 v1：layout は grid / steps / plain、check は units / bounds。各区画1件、1〜2件を空白で指定。',
  '/promptfit result：選定根拠を表示。/promptfit cancel：照合を取り消す。',
].join('\n')
const publicId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s)
const version = s => typeof s === 'string' && /^[0-9]{1,8}(\.[0-9]{1,8}){0,3}$/.test(s)
const invalidations = new Set(['model/selection', 'permission/preset', 'approval/policy',
  'sandbox/mode', 'workspace-root/change', 'agent-preset/selected'])
const label = (provider, model, revision) => provider + '/' + model + '@' + revision
const guide = 'テスト指示 v1。本人指定を優先し、特性差が正の候補を合計点・優先度・ID順で比較。該当しない場合のみ予備。'

/**
 * The trusted adapter owner supplies a local catalog for the selected route.
 * The adapter can attest to the observed receiver only for the marked call.
 * Nothing here alters a request, sends a prompt, or registers a prompt section.
 */
export function installPromptFit(ctx, catalogFor) {
  const states = new Map()
  const marked = new WeakMap()
  const clear = id => {
    clearTimeout(states.get(id)?.timer)
    states.delete(id)
  }
  const reset = () => { for (const id of states.keys()) clear(id) }
  ctx.effect(() => reset, 'prompt fit review')
  for (const event of ['llm/adapters-updated', 'llm/models-updated', 'loader/volatile-update']) ctx.on(event, reset)
  ctx.on('session/disposed', session => clear(session.id))

  function lookup(id, state, target = state.model) {
    const { provider, model } = state
    if ((state.deadline && state.deadline <= Date.now()) || !publicId(provider) || !publicId(model) || !publicId(target) ||
        !ctx.llm.listProviders().some(p => p.id === provider)) return
    const catalog = catalogFor(id, provider, model)
    if (typeof catalog?.generation !== 'symbol' || (state.generation && state.generation !== catalog.generation) ||
        !Number.isSafeInteger(catalog.expires) || catalog.expires <= Date.now() ||
        catalog.provider !== provider || catalog.requested !== model ||
        !Array.isArray(catalog.models) || catalog.models.length > 16 ||
        new Set(catalog.models.map(m => m.id)).size !== catalog.models.length) return
    const main = catalog.models.find(m => m.id === model)
    const actual = catalog.models.find(m => m.id === target)
    if (main?.approved !== true || !version(main.version) || (state.version && state.version !== main.version) ||
        actual?.approved !== true || !version(actual.version)) return
    const rows = fit(catalog.traits, actual.traits, state.pins)
    if (rows && !(target === model && state.preview && reason(rows) !== state.preview)) {
      return { rows, generation: catalog.generation, version: actual.version }
    }
  }

  ctx.commands.register({
    name: 'promptfit', recordInput: false, description: 'テスト指示の選定理由をモデル別に照合',
    input: { hint: 'preview units / result / cancel' },
    handler({ agent, rawInput, signal, attachments }) {
      const id = agent.session.id
      if (signal.aborted || attachments.length) return ok('照合を開始しませんでした。')
      const arg = rawInput.trim()
      if (arg === 'cancel') { clear(id); return ok('照合を取り消しました。指示は未適用です。') }
      try {
        if (arg === 'result') {
          const s = states.get(id)
          if (!s) return ok('有効な照合はありません。')
          const selected = agent.model.current()
          if (s.failed || selected?.provider !== s.provider || selected.model !== s.model ||
              selected.reasoningEffort !== undefined || !lookup(id, s)) { clear(id); return ok(rejected) }
          if (!s.completed) return ok('手入力の完了待ちです。指示は未適用です。')
          const resolved = lookup(id, s, s.receiver)
          if (!resolved || resolved.version !== s.receiverVersion || reason(resolved.rows) !== s.explanation) {
            clear(id)
            return ok(rejected)
          }
          const header = s.receiver === s.model ? '一致' : '代替先で再評価'
          const line = label(s.provider, s.model, s.version) + ' → ' + label(s.provider, s.receiver, s.receiverVersion)
          return ok('照合結果：' + header + '（未適用）\n' + line + '・ターン ' + s.turn + '・' +
            new Date(s.completed).toISOString() + '\n' + guide + '\n' + s.explanation)
        }
        if (!arg) return ok(help)
        clear(id)
        const [verb, ...ids] = arg.split(/ +/)
        const pins = pinsFor(ids)
        if (verb !== 'preview' || !ids.length || !pins) return ok(help)
        if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
          return ok('会話が待機状態になってからプレビューしてください。')
        }
        const selected = agent.model.current()
        if (!selected || selected.reasoningEffort !== undefined || states.size >= 16) return ok(rejected)
        const s = { provider: selected.provider, model: selected.model, pins }
        const source = lookup(id, s)
        if (!source) return ok(rejected)
        s.preview = reason(source.rows)
        s.generation = source.generation
        s.version = source.version
        s.deadline = Date.now() + 300_000
        s.timer = setTimeout(() => clear(id), 300_000)
        s.timer.unref()
        states.set(id, s)
        return ok('仮選定：' + label(s.provider, s.model, s.version) + '（未送信・未適用）\n' +
          '5分以内の次の手入力1件を対象にします。通常送信には料金がかかる場合があります。\n' +
          guide + '\n' + s.preview + '\n/promptfit result で応答先を確認。/promptfit cancel で取消。')
      } catch { clear(id); return ok(rejected) }
    },
  })

  // A preview is not evidence of the serving model. Bind the session, marked
  // loop attempt and adapter's response to the same turn, without reading a
  // request message or retaining its signal.
  ctx.on('llm/stream', (o, next) => {
    const s = states.get(o.sessionId)
    if (s?.turn && !s.completed && !s.failed && isAgentLoopRequest(o)) {
      if (!s.started || !s.owner || s.token || !o.signal || o.signal.aborted || o.purpose !== undefined ||
          o.provider !== s.provider || o.model !== s.model || o.reasoningEffort !== undefined) s.failed = true
      else {
        s.token = Symbol()
        marked.set(o.signal, s.token)
      }
    }
    return next()
  }, { global: true })

  ctx.on('session/event', (session, { type, data: d, time }) => {
    const id = session.id
    const s = states.get(id)
    if (!s) return
    if (invalidations.has(type)) return clear(id)
    if (s.failed || s.completed) return
    try {
      if (type === 'turn/start') {
        if (s.turn || !Number.isSafeInteger(d.turn) || d.turn <= 0) s.failed = true
        else s.turn = d.turn
      }
      if (!s.turn) return
      switch (type) {
        case 'step/start':
          if (d.turn !== s.turn || d.step !== 1 || s.started) s.failed = true
          else s.started = true
          break
        case 'user/message':
          if (d.source.kind !== 'user') break
          if (s.owner || d.source.principal !== undefined || typeof d.source.rpcId !== 'string' || !d.source.rpcId)
            s.failed = true
          else s.owner = true
          break
        case 'assistant/attempt':
        case 'tool/call':
        case 'tool/result':
          s.failed = true
          break
        case 'assistant/message': {
          const src = d.message.source
          if (!s.receiver || s.answered || d.turn !== s.turn || d.step !== 1 || d.interrupted ||
              src.kind !== 'model' || src.provider !== s.provider || src.model !== s.model) s.failed = true
          else s.answered = true
          break
        }
        case 'step/end':
          if (d.turn !== s.turn || d.step !== 1 || !s.answered || s.closed) s.failed = true
          else s.closed = true
          break
        case 'turn/end': {
          if (!s.closed || d.turn !== s.turn || d.reason.kind !== 'completed' ||
              !Number.isSafeInteger(time) || time <= 0 || time > Date.now()) { s.failed = true; break }
          const actual = lookup(id, s, s.receiver)
          if (!actual || actual.version !== s.receiverVersion) { s.failed = true; break }
          s.explanation = reason(actual.rows)
          s.completed = time
          break
        }
      }
    } catch { s.failed = true }
  })

  // Called only by the trusted adapter owner upon a single, verified, live
  // response. This callback has no ability to submit, edit or authorize calls.
  return function observe({ sessionId, signal }, proof) {
    const s = states.get(sessionId)
    if (!s?.token || s.failed || s.completed || marked.get(signal) !== s.token) return
    try {
      if (s.receiver || signal.aborted || proof?.generation !== s.generation ||
          proof.provider !== s.provider || proof.kind !== 'verified-response' ||
          proof.attempts !== 1 || !publicId(proof.model) || !version(proof.version)) {
        s.failed = true
        return
      }
      const actual = lookup(sessionId, s, proof.model)
      if (!actual || actual.version !== proof.version) { s.failed = true; return }
      s.receiver = proof.model
      s.receiverVersion = proof.version
    } catch { s.failed = true }
  }
}
