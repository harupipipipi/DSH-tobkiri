// A finite, in-memory owner for the previews. Nothing in a document can add
// operations, nominate URLs, grant approval, start or stop a real job.
export const phases = Object.freeze({
  running: '進行中', waiting: '待機中', done: '完了', failed: '失敗',
  loading: '更新中', empty: '空', disabled: '無効', removed: '削除済み', expired: '期限切れ',
})

const source = Object.freeze({ id: 'example.proof', version: 1, target: 'booklet', revision: 7 })
const actions = Object.freeze([
  Object.freeze({ kind: 'choice', operation: 'example.range', contract: 'range/1', enabled: true }),
  Object.freeze({ kind: 'stop', operation: 'example.stop', contract: 'stop/1', enabled: false }),
])
const options = Object.freeze([
  Object.freeze({ id: 'cover', label: '表紙のみ' }),
  Object.freeze({ id: 'all', label: '全ページ' }),
  Object.freeze({ id: 'draft', label: '未確定の下書き' }),
])
const allowed = new Set(['cover', 'all'])
const notices = {
  running: { tone: 'info', effect: 'pulse', label: '確認中' },
  waiting: { tone: 'warning', effect: 'none', label: '返答待ち' },
  done: { tone: 'success', effect: 'none', label: '確認済み' },
  failed: { tone: 'danger', effect: 'pulse', label: '再確認が必要' },
}

// Create one per occurrence, never cache on a definition or Session name.
export function example(phase = 'running', now = Date.now()) {
  if (!Object.hasOwn(phases, phase)) throw new TypeError('unknown example')
  const instance = {}
  const expiresAt = phase === 'expired' ? now : now + 300_000
  let removed = phase === 'removed'
  const state = {
    source, instance, expiresAt, phase, actions,
    elapsed: 142, current: phase === 'done' ? 8 : 5, total: 8,
    detail: phase === 'failed' ? '図版が足りません。' : '画面表示と印刷の余白を比較します。',
    attention: notices[phase] ?? null,
    options: phase === 'empty' ? [] : options,
    selected: phase === 'empty' ? null : 'cover',
  }
  return {
    snapshot: () => removed ? null : structuredSnapshot(state),
    remove() { removed = true },
    // Pure decision. The consuming surface must still validate the result
    // against its original intent and current lease before adopting it.
    resolve(intent, captured, time) {
      if (removed || captured !== instance || time >= expiresAt || phase !== 'running' ||
        intent.sourceId !== source.id || intent.version !== source.version ||
        intent.target !== source.target || intent.revision !== source.revision ||
        intent.operation !== actions[0].operation || intent.contract !== actions[0].contract ||
        !allowed.has(intent.value)) return { kind: 'denied' }
      return { kind: 'selected', ...intent }
    },
  }
}

function structuredSnapshot(state) {
  return { ...state, attention: state.attention ? { ...state.attention } : null }
}
