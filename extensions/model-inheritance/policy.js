// This is a display model only. It never builds a callable request.
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,79}$/.test(value) &&
  !value.includes('://') && !value.includes('..')

export function selection(source) {
  if (!source || !id(source.provider) || !id(source.model)) return
  const { provider, model, reasoningEffort } = source
  if (reasoningEffort !== undefined && !id(reasoningEffort)) return
  return { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } }
}
const same = (a, b) => a.provider === b.provider && a.model === b.model
const noEffort = ({ provider, model }) => ({ provider, model })

// Compare a policy with three distinct *request* boundaries. A registered
// provider is not proof that its models, credentials or efforts are available.
export function compare({ current, snapshot, fixed, header, childDefault, allowed, providers }) {
  const states = {}
  for (const [name, desired] of Object.entries({ inherit: current, fixed, snapshot })) {
    if (!desired) continue
    function compareTo(route, mismatch) {
      if (!route) return { status: 'unknown' }
      if (!providers.includes(desired.provider) || !providers.includes(route.provider))
        return { status: 'unavailable' }
      const status = !same(route, desired) ? mismatch :
        route.reasoningEffort !== desired.reasoningEffort ? 'effort' : 'match'
      return { status, route }
    }
    const inherit = name === 'inherit'
    // On standard Web, an explicit provider/model pair resets inherited
    // effort even on the same route. Preserve the requested level if present.
    const permitted = allowed === undefined ? same(current, desired) : allowed.some(r => same(r, desired))
    const child = !inherit && !permitted ? { status: 'denied' } :
      compareTo(inherit && childDefault ? noEffort(childDefault) : desired, 'default')
    // PTC agent() accepts a route, not an effort override. The in-process
    // merger retains explicit parent effort only on an unchanged route.
    const workflow = compareTo(same(current, desired) ? current : noEffort(desired), 'unknown')
    // The experimental auto-review path reads a request header, never
    // model.current(). It does not copy even the header's explicit effort.
    const review = compareTo(header && noEffort(header), 'header')
    states[name] = { desired, child, workflow, review }
  }
  return states
}
