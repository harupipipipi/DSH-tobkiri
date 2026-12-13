// Renderer-neutral finite vocabulary. Definitions cross this boundary only
// as JSON text. Sources and renderers are supplied separately by trusted code.
const kinds = ['display', 'status', 'choice', 'stop']
const phases = ['running', 'waiting', 'done', 'failed', 'loading', 'empty', 'disabled']
const surfaceKeys = ['schema', 'renderer', 'id', 'source', 'parts']
const sourceKeys = ['id', 'version', 'target', 'revision']
const commandKeys = ['kind', 'operation', 'contract']
const natural = n => Number.isSafeInteger(n) && n >= 0
const word = s => typeof s === 'string' && /^[a-z][a-z0-9._-]{0,63}$/.test(s)
const versioned = s => typeof s === 'string' && /^[a-z][a-z0-9._-]{0,63}\/[1-9]\d{0,5}$/.test(s)
const label = s => typeof s === 'string' && s.length <= 180 && s.trim() &&
  /^[\p{L}\p{M}\p{N} 、。！？・「」【】（），…!?%+-]+$/u.test(s)
const matches = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const same = (a, b, keys) => keys.every(key => a[key] === b[key])

class Diagnostic extends Error {
  constructor(kind, reason) {
    super(reason)
    this.kind = kind
  }
}
function check(ok, code = 'schema') {
  if (!ok) throw new Diagnostic('error', code)
}
function support(ok, code) {
  if (!ok) throw new Diagnostic('unsupported', code)
}
function diagnostic(error) {
  return error instanceof Diagnostic ? { kind: error.kind, code: error.message } :
    { kind: 'error', code: 'source' }
}

function parse(json, renderer) {
  check(typeof json === 'string' && json.length <= 8192 && new TextEncoder().encode(json).length <= 8192, 'size')
  let doc
  try { doc = JSON.parse(json) } catch { throw new Diagnostic('error', 'json') }
  check(matches(doc, surfaceKeys))
  support(doc.schema === 'tobkiri.surface/1', 'schema-version')
  support(renderer?.api === 'standard/1' && doc.renderer === renderer.api && Array.isArray(renderer.kinds), 'renderer')
  check(word(doc.id) && matches(doc.source, sourceKeys) && word(doc.source.id) && word(doc.source.target) &&
    natural(doc.source.revision) && natural(doc.source.version))
  check(Array.isArray(doc.parts) && doc.parts.length > 0 && doc.parts.length <= kinds.length)
  const seen = new Set()
  let fields = surfaceKeys.length + sourceKeys.length
  for (const part of doc.parts) {
    check(typeof part?.kind === 'string')
    support(kinds.includes(part.kind) && renderer.kinds.includes(part.kind), 'pattern')
    check(!seen.has(part.kind))
    seen.add(part.kind)
    if (part.kind === 'display') {
      check(matches(part, ['kind', 'title', 'text']) && label(part.title) && label(part.text))
    } else if (part.kind === 'status') check(matches(part, ['kind']))
    else check(matches(part, commandKeys) && word(part.operation) && versioned(part.contract))
    fields += Object.keys(part).length
  }
  // JSON.parse collapses duplicate names. Every colon outside quoted strings
  // must account for exactly one of the fields we validated above.
  let actual = 0
  for (const [token] of json.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ':') actual++
  check(actual === fields, 'duplicate')
  return doc
}

function validateState(doc, state, lease, now) {
  check(natural(now), 'time')
  support(state, 'removed')
  support(state.instance && state.instance === lease.instance, 'replaced')
  support(matches(state.source, sourceKeys) && same(state.source, doc.source, sourceKeys), 'binding')
  support(natural(state.expiresAt) && now < Math.min(lease.expiresAt, state.expiresAt), 'expired')
  check(phases.includes(state.phase), 'state')
  check(natural(state.elapsed) && natural(state.current) && natural(state.total) &&
    state.current <= state.total && state.total > 0 && label(state.detail), 'state')
  const attention = state.attention
  check(attention === null || (matches(attention, ['tone', 'effect', 'label']) &&
    ['info', 'warning', 'success', 'neutral', 'danger'].includes(attention.tone) &&
    ['none', 'pulse'].includes(attention.effect) && label(attention.label)), 'attention')
  check(Array.isArray(state.options) && state.options.length <= 20 &&
    state.options.every(o => matches(o, ['id', 'label']) && word(o.id) && label(o.label)) &&
    new Set(state.options.map(o => o.id)).size === state.options.length, 'options')
  const noChoices = !state.options.length && !doc.parts.some(part => part.kind === 'choice')
  check(state.phase === 'empty' || noChoices ? !state.options.length && state.selected === null :
    state.options.some(o => o.id === state.selected), 'options')
  check(Array.isArray(state.actions) && state.actions.length <= 16, 'state')
  for (const part of doc.parts) {
    if (part.kind !== 'choice' && part.kind !== 'stop') continue
    const found = state.actions.filter(a => a.operation === part.operation)
    support(found?.length === 1 && same(part, found[0], commandKeys) &&
      typeof found[0].enabled === 'boolean', 'operation')
  }
}

// A surface captures one owner epoch. A pending token is local to this object;
// a JSON caller cannot supply it, choose a different operation, or transfer it.
export function openSurface(json, owner, renderer, clock = Date.now) {
  let doc, lease, failure, pending, result
  let closed = false, revoked = false
  try {
    doc = parse(json, renderer)
    const state = owner?.snapshot()
    support(state, 'removed')
    lease = { instance: state.instance, expiresAt: state.expiresAt }
    validateState(doc, state, lease, clock())
  } catch (error) { failure = diagnostic(error) }

  function inspect() {
    support(!closed, 'removed')
    const state = owner.snapshot()
    validateState(doc, state, lease, clock())
    lease.expiresAt = Math.min(lease.expiresAt, state.expiresAt)
    return state
  }

  function view() {
    if (failure) return { ...failure }
    try {
      const state = inspect()
      const parts = doc.parts.map(part => {
        if (part.kind === 'display') return { ...part }
        if (part.kind === 'status') {
          const { phase, current, total, elapsed, detail, attention } = state
          return { kind: 'status', phase, current, total, elapsed, detail, attention: attention && { ...attention } }
        }
        // Stop is an explicitly unavailable capability, never a choice alias.
        if (part.kind === 'stop') return { ...part, enabled: false, reason: 'read-only' }
        const action = state.actions.find(a => a.operation === part.operation)
        if (!action.enabled || state.phase === 'disabled') revoked = true
        const enabled = !revoked && state.phase === 'running'
        if (!enabled || !state.options.some(o => o.id === pending?.intent.value)) pending = undefined
        if (!state.options.some(o => o.id === result?.value)) result = undefined
        return { ...part, enabled: enabled && !pending,
          options: state.options.map(o => ({ ...o })), selected: pending?.intent.value ?? result?.value ?? state.selected }
      })
      return {
        kind: state.phase === 'failed' ? 'error' : 'ready',
        code: state.phase, id: doc.id, source: { ...doc.source },
        parts, busy: !!pending, result: result ? { ...result } : null,
      }
    } catch (error) {
      pending = undefined
      failure = diagnostic(error)
      return { ...failure }
    }
  }

  function choose(value) {
    const current = view()
    if (!current.parts) return current
    const part = current.parts.find(p => p.kind === 'choice')
    if (!part?.enabled) return { kind: 'unsupported', code: 'read-only' }
    if (!part.options.some(o => o.id === value)) return { kind: 'error', code: 'option' }
    const { id: sourceId, version, target, revision } = doc.source
    const intent = Object.freeze({ widget: doc.id, sourceId, version, target, revision,
      operation: part.operation, contract: part.contract, value })
    const token = {}
    pending = { token, intent }
    return { kind: 'pending', token }
  }

  function currentIntent(intent) {
    const current = view()
    if (!current.parts) return current
    const part = current.parts.find(p => p.kind === 'choice')
    support(part.enabled && part.options.some(o => o.id === intent.value), 'read-only')
  }

  function complete(token) {
    if (!pending || pending.token !== token) return { kind: 'unsupported', code: 'stale' }
    const { intent } = pending
    pending = undefined
    try {
      const unavailable = currentIntent(intent)
      if (unavailable) return unavailable
      const answer = owner.resolve(intent, lease.instance, clock())
      if (answer?.kind === 'denied') return { kind: 'error', code: 'denied' }
      const keys = Object.keys(intent)
      check(matches(answer, ['kind', ...keys]) && answer.kind === 'selected' && same(answer, intent, keys), 'outcome')
      const withdrawn = currentIntent(intent)
      if (withdrawn) return withdrawn
      result = { kind: 'selected', ...intent }
      return { ...result }
    } catch (error) { return diagnostic(error) }
  }

  return { view, choose, complete, close() { closed = true; pending = undefined; result = undefined } }
}
