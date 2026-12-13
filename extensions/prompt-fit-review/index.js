import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { exerciseVersion, field, fit, pinsFor, publicTraits, reason } from './fit.js'

const ok = text => ({ kind: 'success', text })
const rejected = '照合不可：モデル・版・登録または完了を確認できません。再度プレビューしてください。指示は未適用です。'
const help = [
  '/promptfit preview units：指示IDを指定し、次の手入力1件の応答先と照合。送信・注入はしません。',
  'テスト指示 v' + exerciseVersion + '：layout は grid / steps / plain、check は units / bounds。各区画1件、1〜2件を空白で指定。',
  '/promptfit result：選定根拠を表示。/promptfit cancel：照合を取り消す。',
].join('\n')
const publicId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s)
const version = s => typeof s === 'string' && /^[0-9]{1,8}(\.[0-9]{1,8}){0,3}$/.test(s)
const invalidations = new Set(['model/selection', 'permission/preset', 'approval/policy',
  'sandbox/mode', 'workspace-root/change', 'agent-preset/selected'])
const label = (provider, model, revision) => provider + '/' + model + '@' + revision
const guide = 'テスト指示 v' + exerciseVersion + '。本人指定を優先し、特性差が正の候補を合計点・優先度・ID順で比較。該当しない場合のみ予備。'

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
    const generation = field(catalog, 'generation')
    const expires = field(catalog, 'expires')
    const models = field(catalog, 'models')
    if (typeof generation !== 'symbol' || (state.generation && state.generation !== generation) ||
        !Number.isSafeInteger(expires) || expires <= Date.now() ||
        field(catalog, 'provider') !== provider || field(catalog, 'requested') !== model ||
        !Array.isArray(models) || models.length > 16) return
    const traits = publicTraits(field(catalog, 'traits'))
    const seen = new Set(), approved = []
    for (let i = 0; i < models.length; i++) {
      const entry = field(models, i)
      const modelId = field(entry, 'id')
      const allowed = field(entry, 'approved')
      if (!publicId(modelId) || seen.has(modelId) || typeof allowed !== 'boolean') return
      seen.add(modelId)
      if (!allowed) continue
      const revision = field(entry, 'version')
      if (!version(revision)) return
      approved.push({ id: modelId, version: revision, traits: publicTraits(field(entry, 'traits')) })
    }
    approved.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const actual = approved.find(m => m.id === target)
    if (!actual || !approved.some(m => m.id === model)) return

    // Compare detached, bounded public data, not object identities or just
    // the requested model's winning score. Never serialize the catalog.
    const snapshot = JSON.stringify([exerciseVersion, [...state.pins], provider, model, expires, traits, approved])
    if (state.snapshot !== undefined && (states.get(id) !== state || snapshot !== state.snapshot)) return
    const rows = fit(traits, actual.traits, state.pins)
    const now = Date.now()
    if (!rows || expires <= now || (state.deadline !== undefined && state.deadline <= now)) return
    return { rows, generation, expires, version: actual.version, snapshot }
  }

  ctx.commands.register({
    name: 'promptfit', recordInput: false, description: 'テスト指示の選定理由をモデル別に照合',
    input: { hint: 'preview units / result / cancel' },
    handler({ agent, rawInput, signal, attachments }) {
      const id = agent.session.id
      if (signal.aborted || attachments.length) { clear(id); return ok('照合を開始しませんでした。') }
      const arg = rawInput.trim()
      if (arg === 'cancel') { clear(id); return ok('照合を取り消しました。指示は未適用です。') }
      try {
        if (arg === 'result') {
          const s = states.get(id)
          if (!s) return ok('有効な照合はありません。')
          const selected = agent.model.current()
          if (s.failed || selected?.provider !== s.provider || selected.model !== s.model ||
              selected.reasoningEffort !== undefined) { clear(id); return ok(rejected) }
          const resolved = lookup(id, s, s.completed ? s.receiver : s.model)
          if (!resolved) { clear(id); return ok(rejected) }
          if (!s.completed) return ok('手入力の完了待ちです。指示は未適用です。')
          if (resolved.version !== s.receiverVersion || reason(resolved.rows) !== s.explanation) {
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
        const preview = reason(source.rows)
        s.generation = source.generation
        s.version = source.version
        s.snapshot = source.snapshot
        s.deadline = Math.min(source.expires, Date.now() + 300_000)
        s.timer = setTimeout(() => clear(id), s.deadline - Date.now())
        s.timer.unref()
        states.set(id, s)
        return ok('仮選定：' + label(s.provider, s.model, s.version) + '（未送信・未適用）\n' +
          '登録期限内かつ最長5分間、次の手入力1件を対象にします。通常送信には料金がかかる場合があります。\n' +
          guide + '\n' + preview + '\n/promptfit result で応答先を確認。/promptfit cancel で取消。')
      } catch { clear(id); return ok(rejected) }
    },
  })

  // A preview is not evidence of the serving model. Bind the session, marked
  // loop attempt and adapter's response to the same turn, without reading a
  // request message or retaining its signal.
  ctx.on('llm/stream', (o, next) => {
    const s = states.get(o.sessionId)
    if (s?.turn && !s.completed && !s.failed) {
      try {
        if (isAgentLoopRequest(o)) {
          if (!s.started || !s.owner || s.token || !o.signal || o.signal.aborted || marked.has(o.signal) ||
              o.purpose !== undefined || o.provider !== s.provider || o.model !== s.model ||
              o.reasoningEffort !== undefined || !lookup(o.sessionId, s)) s.failed = true
          else {
            s.token = Symbol()
            marked.set(o.signal, s.token)
          }
        }
      } catch { s.failed = true }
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
      const model = field(proof, 'model')
      const revision = field(proof, 'version')
      if (s.receiver || signal.aborted || field(proof, 'generation') !== s.generation ||
          field(proof, 'provider') !== s.provider || field(proof, 'kind') !== 'verified-response' ||
          field(proof, 'attempts') !== 1 || !publicId(model) || !version(revision)) {
        s.failed = true
        return
      }
      const actual = lookup(sessionId, s, model)
      if (!actual || actual.version !== revision) { s.failed = true; return }
      s.receiver = model
      s.receiverVersion = revision
    } catch { s.failed = true }
  }
}
