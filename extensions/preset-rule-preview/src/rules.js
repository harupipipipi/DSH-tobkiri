// The only authority a stored row has is to participate in a local comparison.
export const modes = new Map([['contains', '含む'], ['prefix', 'で始まる'], ['equals', '完全一致']])
const fields = ['id', 'version', 'mode', 'text', 'preset', 'pin', 'enabled']
const maxRules = 12
const retained = 8
const limit = 196608

export const literal = (value, max) => typeof value === 'string' && value.length <= max &&
  value.trim().length > 0 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)

function validate(row) {
  if (!row || Object.keys(row).length !== fields.length || !fields.every(key => Object.hasOwn(row, key))
      || !literal(row.id, 32) || row.id !== row.id.trim() || !modes.has(row.mode) || !literal(row.text, 96)
      || !literal(row.preset, 96) || typeof row.pin !== 'string' || !/^[a-f0-9]{64}$/.test(row.pin)
      || !Number.isSafeInteger(row.version) || row.version < 1 || typeof row.enabled !== 'boolean') {
    throw new Error('invalid-rule')
  }
}

export function latest(history) {
  return [...new Map(history.map(rule => [rule.id, rule])).values()]
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

// Hex is not encryption. It keeps literal conditions out of the configuration
// language, including interpolation and YAML tags. Only the editor decodes it.
export function encode(history) {
  const bytes = new TextEncoder().encode(JSON.stringify({ schema: 1, history }))
  if (bytes.length * 2 > limit) throw new Error('limit')
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function decode(value) {
  if (value === '') return []
  if (typeof value !== 'string' || value.length > limit || value.length % 2 || !/^[a-f0-9]+$/.test(value)) {
    throw new Error('invalid-journal')
  }
  const bytes = Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16))
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (data?.schema !== 1 || Object.keys(data).length !== 2 || !Array.isArray(data.history)
      || data.history.length > maxRules * retained) throw new Error('invalid-journal')
  const seen = new Map()
  for (const row of data.history) {
    validate(row)
    const prior = seen.get(row.id)
    if (prior && row.version !== prior.version + 1) throw new Error('invalid-journal')
    seen.set(row.id, { version: row.version, count: (prior?.count ?? 0) + 1 })
    if (seen.size > maxRules || seen.get(row.id).count > retained) throw new Error('limit')
  }
  return data.history
}

export function append(history, row) {
  validate(row)
  const current = latest(history)
  const prior = current.find(rule => rule.id === row.id)
  if (row.version !== (prior?.version ?? 0) + 1) throw new Error('conflict')
  if (!prior && current.length >= maxRules) throw new Error('limit')
  return [...history.filter(rule => rule.id !== row.id || rule.version > row.version - retained), row]
}

export function matching(history, sample) {
  if (typeof sample !== 'string' || !sample.trim() || sample.length > 4096) throw new Error('invalid-input')
  return latest(history).filter(rule => rule.enabled && (
    rule.mode === 'equals' ? sample === rule.text :
    rule.mode === 'prefix' ? sample.startsWith(rule.text) :
    rule.mode === 'contains' && sample.includes(rule.text)
  ))
}
