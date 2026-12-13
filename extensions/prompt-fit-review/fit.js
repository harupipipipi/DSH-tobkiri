// Public test catalog v1. Only these IDs and tag names may reach the trace.
// The corresponding exercise instructions in exercises.json are never imported here.
// No caller supplies candidate text, policy sections or interpolation syntax.
export const exerciseVersion = 1
const definitions = [
  ['layout', 'grid', ['format.strict', 'format.columns'], 5],
  ['layout', 'steps', ['instruction.explicit', 'format.steps'], 5],
  ['layout', 'plain', [], 0, true],
  ['check', 'units', ['check.units'], 3],
  ['check', 'bounds', ['check.bounds'], 3],
]
const cards = definitions.map(([slot, id, tags, priority, fallback = false]) =>
  Object.freeze({ slot, id, tags: Object.freeze(tags), priority, fallback }))
const vocabulary = new Set(cards.flatMap(card => card.tags))
const slots = ['layout', 'check']
const record = x => x !== null && typeof x === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(x))
const invalid = () => { throw Error('Invalid trait metadata') }

// Read declared public data fields only. Do not spread an adapter object,
// invoke an accessor, or include extra configuration in comparison keys.
export function field(object, key) {
  const property = Object.getOwnPropertyDescriptor(object, key)
  if (!property || !Object.hasOwn(property, 'value')) invalid()
  return property.value
}

function weights(metadata) {
  if (!record(metadata) || Object.keys(metadata).some(k => !['prefer', 'avoid'].includes(k))) invalid()
  const weights = new Map()
  for (const [key, sign] of [['prefer', 1], ['avoid', -1]]) {
    if (!Object.hasOwn(metadata, key)) continue
    const group = field(metadata, key)
    let entries
    if (Array.isArray(group)) {
      if (group.length > vocabulary.size) invalid()
      entries = Array.from({ length: group.length }, (_, i) => [field(group, i), 100])
    } else {
      if (!record(group)) invalid()
      const keys = Object.keys(group)
      if (keys.length > vocabulary.size || keys.some(tag => !vocabulary.has(tag))) invalid()
      entries = keys.map(tag => [tag, field(group, tag)])
    }
    for (const [tag, weight] of entries) {
      if (!vocabulary.has(tag) || weights.has(tag) || !Number.isInteger(weight) || weight < 1 || weight > 100) invalid()
      weights.set(tag, sign * weight)
    }
  }
  return weights
}

// Canonicalize each layer separately: a change to an overridden provider
// weight must invalidate review even when the winning score is unchanged.
export function publicTraits(metadata) {
  const values = weights(metadata)
  const prefer = {}, avoid = {}
  for (const tag of vocabulary) {
    const weight = values.get(tag)
    if (weight > 0) prefer[tag] = weight
    if (weight < 0) avoid[tag] = -weight
  }
  return { prefer, avoid }
}

export function pinsFor(ids) {
  const pins = new Map()
  for (const id of ids) {
    const card = cards.find(c => c.id === id)
    if (!card || pins.has(card.slot)) return undefined
    pins.set(card.slot, id)
  }
  return pins
}

/** Exact model weights supersede provider defaults for the same tag.
 * The output is built field by field from closed vocabularies; no raw
 * declaration, candidate, text excerpt or model response is copied. */
export function fit(providerTraits, modelTraits, pins = new Map()) {
  try {
    const prefs = new Map([...weights(providerTraits), ...weights(modelTraits)])
    return slots.map(slot => {
      const ranked = cards.filter(c => c.slot === slot).map(c => {
        const matched = c.tags.filter(tag => prefs.has(tag)).map(tag => [tag, prefs.get(tag)])
        const net = matched.reduce((sum, [, weight]) => sum + weight, 0)
        return { id: c.id, priority: c.priority, matched, score: net + c.priority,
          kind: c.id === pins.get(slot) ? 'pin' : c.fallback ? 'fallback' : net > 0 ? 'match' : 'skip' }
      })
      const order = { pin: 0, match: 1, fallback: 2, skip: 3 }
      ranked.sort((a, b) => order[a.kind] - order[b.kind] || b.score - a.score || b.priority - a.priority ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const first = ranked[0]
      return { slot, winner: first.kind === 'skip' ? null : first.id, ranked }
    })
  } catch { return undefined }
}

export function reason(rows) {
  const labels = { pin: '本人指定', match: '特性一致', fallback: '予備', skip: '一致不足' }
  return rows.map(row => {
    const detail = row.ranked.map(r => {
      const matches = r.matched.map(([tag, weight]) => tag + (weight > 0 ? '+' : '') + weight)
      return [r.id, labels[r.kind], ...matches, '優先' + r.priority, '計' + r.score].join(' ')
    })
    return row.slot + ' → ' + (row.winner ?? '候補なし') + '\n' + detail.join('\n')
  }).join('\n')
}
