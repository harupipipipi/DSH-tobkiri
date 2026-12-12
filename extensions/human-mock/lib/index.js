// A DSH bundle needs a Host entry. This one must never register a provider,
// tool, session handler or persistence service. Only the local Web tab runs.
export const name = 'dsh-tobkiri-human-mock'
export function apply() {}
