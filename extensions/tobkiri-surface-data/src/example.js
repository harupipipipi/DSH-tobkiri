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

// One explicitly installed, display-only fixture per Client. The Slot sees
// only the observable, never the publisher or a Session/connection object.
export const noProof = Object.freeze({ getSnapshot: () => null, subscribe: () => () => {} })
const proofSource = Object.freeze({ id: 'proof.progress', version: 1, target: 'fixture', revision: 1 })
export const proofJson = JSON.stringify({
  schema: 'tobkiri.surface/1', renderer: 'standard/1', id: 'proof-status',
  source: proofSource, parts: [{ kind: 'status' }],
})

// The logic sees only one in-memory document, never the editor or a Job.
const booklet = '{"schema":"booklet/1","pages":[1,2,3]}'
const bookletSource = Object.freeze({ id: 'booklet.check', version: 1, target: 'fixed-booklet', revision: 1 })
const bookletJson = JSON.stringify({
  schema: 'tobkiri.surface/1', renderer: 'standard/1', id: 'booklet-check',
  source: bookletSource, parts: [{ kind: 'status' }],
})

function inspectBooklet(current, report) {
  let doc
  try { doc = JSON.parse(booklet) } catch { return report('invalid-json') }
  report('parsed')
  // A subscriber may withdraw or replace this registration during publication.
  if (!current()) return
  if (doc?.schema !== 'booklet/1' || Object.keys(doc).length !== 2 || JSON.stringify(doc) !== booklet ||
    !Array.isArray(doc.pages) || doc.pages.length !== 3 ||
    !doc.pages.every((page, index) => page === index + 1)) return report('invalid-booklet')
  report('validated', doc.pages.length)
}

export function registerProof(ctx, binding) {
  if (!ctx.connection.isLoopback || typeof binding?.sessionId !== 'string' || !binding.sessionId) return
  const { sessionId } = binding
  const generation = ctx.connection.generation.getSnapshot()
  const current = () => ctx.connection.generation.getSnapshot() === generation &&
    ctx.sessions.binding(sessionId) === binding
  if (!Number.isSafeInteger(generation?.id) || !current()) return
  const listeners = new Set()
  let value = null, disabled = false, mode = null
  const source = Object.freeze({
    getSnapshot: () => !disabled && current() ? value : null,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  })
  const release = ctx.uiSession.provide({
    props: ['tobkiriSurfaceProof'],
    resolve: target => ({ props: { tobkiriSurfaceProof: target === binding ? source : noProof } }),
  })
  function update(next) {
    value = next
    for (const fn of [...listeners]) fn()
  }
  function disable() {
    if (disabled) return
    disabled = true
    update(null)
  }
  return {
    source,
    checkSelected(target) {
      if (target !== bookletSource.target || mode || disabled || !current()) return
      mode = 'booklet'
      const started = performance.now()
      const active = () => !disabled && current()
      return inspectBooklet(active, (event, pages = null) => {
        if (active()) update(Object.freeze({
          sessionId, generation: generation.id, ...bookletSource, event, pages,
          elapsed: Math.floor((performance.now() - started) / 1000),
        }))
      })
    },
    publish(step, version = 1, revision = 1) {
      if (disabled || !current() || mode === 'booklet') return
      mode = 'demo'
      if ((step !== 1 && step !== 2) || version !== proofSource.version ||
        revision !== proofSource.revision) return update(null)
      update(Object.freeze({ sessionId, generation: generation.id, step, version, revision }))
    },
    disable,
    dispose() { disable(); release() },
  }
}

const events = {
  parsed: ['running', 1, '冊子のデータを読み取りました。'],
  'invalid-json': ['failed', 0, '冊子のデータを読み取れません。'],
  'invalid-booklet': ['failed', 1, '冊子の形式かページ順が違います。'],
  validated: ['done', 2, '冊子の形式と全三ページの順序を確認しました。'],
}

function bookletOwner(value, feed) {
  if (!Object.isFrozen(value) || feed?.getSnapshot() !== value ||
    !Number.isSafeInteger(value.elapsed) || value.elapsed < 0 || Object.keys(value).length !== 9 ||
    value.id !== bookletSource.id || value.target !== bookletSource.target ||
    value.version !== bookletSource.version || value.revision !== bookletSource.revision ||
    typeof value.event !== 'string' || !Object.hasOwn(events, value.event) ||
    value.pages !== (value.event === 'validated' ? 3 : null)) return
  const [phase, current, detail] = events[value.event]
  const state = Object.freeze({
    source: bookletSource, instance: value, expiresAt: Number.MAX_SAFE_INTEGER,
    phase, current, total: 2, elapsed: value.elapsed,
    detail, attention: null, options: Object.freeze([]), selected: null, actions: Object.freeze([]),
  })
  return { json: bookletJson, snapshot: () => feed.getSnapshot() === value ? state : null }
}

export function proofOwner(value, sessionId, generation, feed) {
  if (!value || !Number.isSafeInteger(generation?.id) || value.generation !== generation.id ||
    value.sessionId !== sessionId) return
  if (Object.hasOwn(value, 'event') || Object.hasOwn(value, 'id')) return bookletOwner(value, feed)
  if (value.version !== proofSource.version || value.revision !== proofSource.revision ||
    (value.step !== 1 && value.step !== 2)) return
  const state = {
    source: proofSource, instance: {}, expiresAt: Number.MAX_SAFE_INTEGER,
    phase: value.step === 1 ? 'running' : 'done', current: value.step, total: 2, elapsed: value.step,
    detail: '固定の合成データです。', attention: null, options: [], selected: null, actions: [],
  }
  return { json: proofJson, snapshot: () => state }
}
