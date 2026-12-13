import { compare, selection } from './policy.js'

export const inject = ['commands', 'agents', 'llm']
const reply = text => ({ kind: 'success', text })
const help = '/modelinherit start：比較開始 / fix [default]：現在の選択を固定候補に / show：比較 / clear：破棄'
const unavailable = '照合不可：親の選択・登録・プリセットを確認してください。実行や設定変更はしません。'
const expired = '比較なし：登録・構成の更新、連番の巻き戻り、期限切れ、または未開始です。/modelinherit start で比較を開始してください。'
const label = (route, omitted = '指定なし・既定値未確認') =>
  route.provider + ' / ' + route.model + '（思考：' + (route.reasoningEffort ?? omitted) + '）'
const names = { inherit: '呼出時に継承', fixed: '明示固定', snapshot: '比較開始時に固定' }
const reason = {
  match: '指定値と同じ', unavailable: '提供元の登録なし', header: '親の要求ヘッダーを使用',
  effort: '希望の思考指定を再現できない', default: '子の既定を優先',
  denied: '子の明示選択は許可外', unknown: '根拠なし',
  retained: '親の思考指定を維持', omitted: '思考指定は渡さない',
}
// Matching inputs do not prove where they came from or which model ran.
function describe(cell, source) {
  if (!cell.route) return reason[cell.status]
  return label(cell.route) + ' · ' + reason[cell.status] +
    (source && source !== cell.status ? ' · ' + reason[source] : '')
}

function requestFacts(header) {
  if (header === undefined) return {}
  const route = selection(header?.config)
  const marker = header?.adapterDefaults?.reasoningEffort
  if (!route || (marker !== undefined && (marker !== true || route.reasoningEffort === undefined))) {
    return { incomplete: true }
  }
  return { header: route, defaulted: marker === true }
}

function render(state, facts) {
  const rows = compare(facts)
  const lines = [
    'モデル継承の比較（試算のみ・seq ' + facts.seq + ' 時点）',
    '現在の親：' + label(facts.current) + ' ※試算時の次回選択',
    '直近の親要求：' + (facts.header ? label(facts.header, '記録なし') : facts.incomplete ? '記録不明' : '記録なし') +
      (facts.defaulted ? ' ※思考はアダプターが補完' : ''),
    '比較開始 seq ' + state.at + (state.fixed ? '、固定候補 seq ' + state.fixedAt : '。fix で固定候補を追加できます。'),
  ]
  for (const [name, row] of Object.entries(rows)) {
    lines.push('', '希望：' + names[name] + ' → ' + label(row.desired),
      '子Agent：' + describe(row.child, name === 'inherit' && facts.childDefault ? 'default' : undefined),
      'Workflow：' + describe(row.workflow, row.workflow.route?.reasoningEffort === undefined ? 'omitted' : 'retained'),
      'Auto review：' + describe(row.review, 'header'))
  }
  lines.push('', '公式 standard の入力規則の比較です。実行許可を示しません。レビューは直近の親要求が例です。',
    '実行なし。入力値の一致は使用モデルや思考設定の確定ではありません。版・利用可否・思考設定の対応・認証状態は未確認です。')
  return lines.join('\n')
}

function capture(source) {
  const value = selection(source)
  if (!value) throw Error('No comparable selection')
  return value
}

export function apply(ctx) {
  let states = new WeakMap()
  const invalidate = () => { states = new WeakMap() }
  // Even replacing an adapter under the same ID voids both comparisons.
  ctx.on('llm/adapters-updated', invalidate)
  ctx.on('tools/change', invalidate)
  ctx.commands.register({
    name: 'modelinherit', recordInput: false, description: '子Agent・レビュー・Workflow のモデル継承を比較',
    input: { hint: 'start / fix / fix default / show / clear' },
    handler({ agent, rawInput, signal, attachments }) {
      const command = rawInput.trim()
      if (attachments.length || !['start', 'fix', 'fix default', 'show', 'clear'].includes(command)) return reply(help)
      if (command === 'clear') {
        states.delete(agent)
        return reply('比較を破棄しました。通常の設定や記録は変わりません。')
      }
      try {
        const generation = states
        const state = generation.get(agent)
        const session = agent.session
        const seq = session.seq
        const registry = ctx.get('agentPresets')
        const provider = ctx.get('subagents')?.getProvider('spawn')
        // This reference comparison does not infer a role from the body of
        // a delegation. No alternate presets, forks or external backends.
        if (signal.aborted || ctx.agents.get(agent.id) !== agent || agent.status !== 'idle' ||
            !Number.isSafeInteger(seq) || seq < 0 || session.inheritedEventCount !== 0 ||
            registry?.composedPreset(agent.ctx) !== 'standard' || provider?.continuable !== true ||
            provider.inheritsParentContext !== false || provider.capabilities?.agentOptions !== true ||
            provider.agentRouteDefaults !== undefined) {
          states.delete(agent)
          return reply(unavailable)
        }
        const current = capture(agent.model.current())
        const providers = ctx.llm.listProviders().map(entry => entry.id)
        if (!providers.includes(current.provider)) {
          states.delete(agent)
          return reply('提供元の登録なし：親の代わりに別モデルを選ぶことはありません。')
        }
        const now = performance.now()
        if (command !== 'start' && (state?.session !== session || !(now < state.expires) || state.last > seq)) {
          states.delete(agent)
          return reply(expired)
        }
        // Settings and header reads must not mix two selections. A change
        // *between* commands is expected; snapshots intentionally survive it.
        function finish(text, next) {
          const check = capture(agent.model.current())
          if (check.provider !== current.provider || check.model !== current.model ||
              check.reasoningEffort !== current.reasoningEffort || ctx.agents.get(agent.id) !== agent ||
              agent.session !== session || agent.status !== 'idle' || session.seq !== seq ||
              signal.aborted || generation !== states || states.get(agent) !== state) {
            throw Error('Selection changed during comparison')
          }
          if (!(performance.now() < next.expires)) {
            states.delete(agent)
            return reply(expired)
          }
          states.set(agent, { ...next, last: seq })
          return reply(text)
        }
        if (command === 'start') {
          return finish('比較開始：' + label(current) + '。10 分以内に show で比較。実行や適用はしません。',
            { session, snapshot: current, at: seq, expires: now + 600_000 })
        }
        if (command === 'fix' || command === 'fix default') {
          const fixed = command === 'fix' ? current : { provider: current.provider, model: current.model }
          return finish('固定候補：' + label(fixed) + '。比較専用で、親や子の設定は変わりません。',
            { ...state, fixed, fixedAt: seq })
        }
        const settings = ctx.get('subagentModelSelection')
        const childDefault = settings?.defaultRoute()
        const allowed = settings?.allowedRoutes()
        if (allowed !== undefined && (!Array.isArray(allowed) || !allowed.length)) throw Error('Invalid policy')
        return finish(render(state, { seq, current, providers, snapshot: state.snapshot, fixed: state.fixed,
          ...requestFacts(session.requestHeader()),
          childDefault: childDefault === undefined ? undefined : capture(childDefault),
          allowed: allowed?.map(capture),
        }), state)
      } catch {
        states.delete(agent)
        return reply(unavailable)
      }
    },
  })
}
