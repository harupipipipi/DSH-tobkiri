import { append, decode, encode, latest, literal, matching } from './rules.js'

export const namespace = 'tobkiri-preset-rule-preview'

// Use exactly one matching entry; duplicates are never a tie-breaker.
function unique(rows, id, key = 'id') {
  const found = rows.filter(row => row?.[key] === id)
  return found.length === 1 ? found[0] : undefined
}

function readPreset(row, groups, coding) {
  const { id, name } = row
  const group = unique(groups, id)
  let reason
  if (row.broken !== undefined || group?.broken !== undefined) reason = 'broken'
  else if (!name && !coding && ['ptc', 'minimal'].includes(id)) reason = 'restricted'
  else if (!Array.isArray(group?.rows)) reason = 'no-inventory'
  const tools = []
  if (!reason) {
    for (const item of group.rows) {
      // Never surface raw paths, plugin config, expression text or diagnostics.
      if (!item || item.enabled !== true || typeof item.moduleName !== 'string') continue
      if (/^@deepseek-ai\/dsh-tool-[a-z0-9-]{1,80}$/.test(item.moduleName)) {
        tools.push(item.moduleName.slice('@deepseek-ai/dsh-tool-'.length))
      }
    }
  }
  return { id, reason, tools }
}

export async function load(remote) {
  const settings = await remote.settings.describe()
  if (!settings?.ok || !Array.isArray(settings.value?.namespaces)) throw new Error('unavailable')
  const own = id => unique(settings.value.namespaces, id, 'ns')
  const view = own(namespace)
  if (!Number.isSafeInteger(view?.revision) || view.revision < 0) throw new Error('unavailable')
  let history
  try { history = decode(view.value?.journal) } catch { throw new Error('invalid-journal') }
  const { provider, model } = own('agent-default-model')?.value ?? {}
  const coding = own('ui-settings')?.value?.enabled === true
  const roster = await remote.agentPresets.list()
  const inventory = await remote.pluginInventory.list()
  const groups = inventory?.ok && Array.isArray(inventory.value?.agentPresets) ? inventory.value.agentPresets : []
  const options = new Map()
  const rosterKnown = roster?.ok === true && Array.isArray(roster.value?.presets)
  if (rosterKnown) {
    for (const row of roster.value.presets) {
      if (!literal(row?.id, 96)) continue
      if (options.has(row.id)) options.set(row.id, { id: row.id, reason: 'duplicate', tools: [] })
      else options.set(row.id, readPreset(row, groups, coding))
    }
  }
  return {
    writable: settings.value.writable === true, revision: view.revision, history, options, rosterKnown,
    defaultModel: literal(model, 120) && literal(provider, 96) ? provider + ' / ' + model : null,
  }
}

function optionFor(state, id) {
  return state.options.get(id) ?? { id, reason: state.rosterKnown ? 'missing' : 'roster-unavailable' }
}

// The public API provides the declaration, not a server revision token.
// Hash only requested documents. Never parse, persist or evaluate their YAML.
export async function inspect(remote, state, id) {
  const option = optionFor(state, id)
  if (option.reason) return option
  try {
    const read = await remote.agentPresets.read(id)
    if (read?.ok && read.value?.agentPreset === id && typeof read.value.content === 'string') {
      const bytes = new TextEncoder().encode(JSON.stringify([id, read.value.content, option.tools]))
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      const pin = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
      return { ...option, pin }
    }
  } catch { /* fail closed without displaying Host errors */ }
  return { id, reason: 'unreadable' }
}

function checkRevision(before, current) {
  if (before.revision !== current.revision || encode(before.history) !== encode(current.history)) {
    throw new Error('conflict')
  }
}

// Only the explicit “latest version” action reads two fresh snapshots.
// Bind the displayed pin to the same inventory as the returned option.
export async function refreshTarget(remote, before, id) {
  const first = await load(remote)
  checkRevision(before, first)
  const prior = await inspect(remote, first, id)
  if (prior.reason) throw new Error(prior.reason)
  const state = await load(remote)
  checkRevision(first, state)
  const option = await inspect(remote, state, id)
  if (option.reason || option.pin !== prior.pin) throw new Error(option.reason ?? 'changed')
  return { state, pin: option.pin }
}

export async function preview(remote, sample, before) {
  const state = await load(remote)
  if (before) checkRevision(before, state)
  const rules = matching(state.history, sample)
  const targets = new Map()
  for (const rule of rules) {
    if (!targets.has(rule.preset)) targets.set(rule.preset, await inspect(remote, state, rule.preset))
  }
  // The registry does not expose a common revision for settings, inventory
  // and documents. Compare two observations, not a stale pin with a new list.
  // This is a preview only, never a lease on a preset or an adoption decision.
  for (const [id, first] of targets) {
    if (first.reason) continue
    const next = await inspect(remote, state, id)
    if (next.reason || next.pin !== first.pin) targets.set(id, { reason: next.reason ?? 'changed' })
  }
  const end = rules.length ? await load(remote) : state
  checkRevision(state, end)
  const matches = rules.map(rule => {
    const option = targets.get(rule.preset)
    const current = optionFor(end, rule.preset)
    const reason = option.reason ?? current.reason ??
      (rule.pin === option.pin && JSON.stringify(option.tools) === JSON.stringify(current.tools) ? 'matched' : 'changed')
    return { rule, reason, tools: reason === 'matched' ? option.tools : [] }
  })
  // Never fall through to a working preset when a matching target has gone stale.
  const confirmed = matches.filter(m => m.reason === 'matched').length
  let status = 'unavailable'
  if (!matches.length) status = 'no-match'
  else if (targets.size > 1 && confirmed) status = 'ambiguous'
  else if (confirmed === matches.length) status = 'suggested'
  return { status, matches, candidate: status === 'suggested' ? matches[0].rule.preset : null,
    defaultModel: end.defaultModel, fallback: 'unchanged' }
}

// The only mutation is a deliberate editor save in our own profile namespace.
// The existing DSH settings service owns write permission and the revision fence.
export async function save(remote, before, draft, disable = false) {
  const now = await load(remote)
  if (!now.writable) throw new Error('read-only')
  checkRevision(before, now)
  const prior = latest(now.history).find(row => row.id === draft.id)
  if (disable && !prior?.enabled) throw new Error('conflict')
  const row = disable ? { ...prior, version: prior.version + 1, enabled: false } :
    { ...draft, version: draft.version + 1, enabled: true }
  const history = append(now.history, row)
  if (!disable) {
    const target = await inspect(remote, now, row.preset)
    if (target.reason || target.pin !== row.pin) throw new Error('changed')
  }
  const journal = encode(history)
  const written = await remote.settings.update(namespace, { journal }, now.revision)
  if (!written?.ok || written.value?.ns !== namespace || written.value?.value?.journal !== journal
      || !Number.isSafeInteger(written.value?.revision) || written.value.revision <= now.revision) {
    throw new Error('write-failed')
  }
  return { ...now, revision: written.value.revision, history }
}
