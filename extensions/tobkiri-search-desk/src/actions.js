import { plan } from './routes.js'

export const ID = 'tobkiri-search-desk'

function permitted(scope, id) {
  let allowed = false
  const release = scope.uiSession.whenAccess(id, 'session/prompt', () => {
    allowed = true
    return () => {}
  })
  release()
  return allowed
}

// Only an existing selected blank conversation. No create, retain, read events,
// send, attachment staging or navigation to another Session.
function current(scope) {
  const list = scope.sessions.list.getSnapshot()
  const spaces = scope.workspaces.list.getSnapshot()
  if (list.phase !== 'ready' || spaces.phase !== 'ready' || spaces.state !== 'idle') return
  const selected = list.ids.filter(id => list.byId[id]?.retainedBy?.mainView > 0)
  if (selected.length !== 1) return
  const id = selected[0], row = list.byId[id]
  if (!/^[a-zA-Z0-9_-]{8,96}$/.test(id) || row.id !== id || row.blank !== true || row.running !== false ||
      row.origin === 'subagent' || row.parentId || spaces.archivedSessionIds.includes(id) ||
      scope.sessions.subagentAddress(id) || !permitted(scope, id)) return
  const binding = scope.sessions.binding(id)
  return binding?.sessionId === id ? binding : undefined
}

// The caller stores a single short-lived preview, not a destination from a URL,
// the address bar or a history record. Rebuild and compare when the user clicks.
export function prepare(scope, raw, route, site, now) {
  const detail = plan(raw, route, site)
  const generation = scope.connection.generation.getSnapshot()
  if (!scope.connection.isLoopback || !generation || scope.layout.panelInfo.getSnapshot().activePanelId !== ID ||
      !detail) return
  const binding = detail.prompt ? current(scope) : undefined
  if (detail.prompt && !binding) return
  return { detail, binding, generation, expires: now + 60_000 }
}

export function act(scope, preview, raw, route, site, now, open) {
  if (!preview || preview.used || now >= preview.expires) return 'stale'
  preview.used = true
  const latest = prepare(scope, raw, route, site, now)
  if (!latest || latest.generation !== preview.generation || latest.binding !== preview.binding ||
      JSON.stringify(latest.detail) !== JSON.stringify(preview.detail)) return 'stale'
  const { detail, binding } = latest
  if (detail.href) {
    // Same browser gesture as the official external-link action. Desktop DSH
    // intercepts window.open and passes the URL through its Rust allow-list.
    try {
      open(detail.href, '_blank', 'noopener,noreferrer')
      // noopener and the native bridge both return null even on success.
      return 'requested'
    } catch { return 'open-failed' }
  }
  const resolver = binding.ctx.get('conversation')?.input
  if (!resolver?.for(binding.ctx).canInsertReferences()) return 'blocked'
  const result = resolver.requestDraftInitialization(binding, { prompt: detail.prompt, whenDraftExists: 'keep' })
  if (result === 'preserved') return 'preserved'
  if (result !== 'applied') return 'blocked'
  try { scope.layout.selectPanel(null) } catch { return 'prepared' }
  return 'prepared'
}
