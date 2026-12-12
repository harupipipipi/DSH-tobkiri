import { openSurface } from './surface.js'
import { example } from './example.js'

const renderer = { api: 'standard/1', kinds: ['display', 'status', 'choice', 'stop'] }

// The recorder retains semantic frames rather than DOM, labels or animation
// timing. Each attempted input is recorded even if it fails or rolls back.
export function record(json, values = [], owner = example(), clock = Date.now) {
  const surface = openSurface(json, owner, renderer, clock)
  const initial = surface.view()
  const attempts = values.map(value => {
    const start = surface.choose(value)
    if (start.kind !== 'pending') return { value, outcome: start, after: surface.view() }
    const beforeReply = surface.view()
    const outcome = surface.complete(start.token)
    return { value, beforeReply, outcome, after: surface.view() }
  })
  surface.close()
  return { initial, attempts }
}
