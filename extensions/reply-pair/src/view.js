// Only inspect an existing, local main view. No listener on a Session or
// event source; the binding, snapshots and access Hooks all belong to DSH.
export function selected(list, workspaces, id) {
  if (list.phase !== 'ready' || workspaces.phase !== 'ready' || workspaces.state !== 'idle'
    || workspaces.error !== null || !list.ids.includes(id)
    || workspaces.archivedSessionIds.includes(id)) return
  const [row, extra] = Object.values(list.byId).filter(item => item.retainedBy.mainView > 0)
  if (extra || !row || list.byId[id] !== row || row.id !== id || row.retainedBy.mainView !== 1 || row.blank !== false
    || row.parentId !== undefined || row.origin !== undefined || row.formatStatus !== 'current') return
  const [area, other] = workspaces.items.filter(item => item.sessionIds.includes(id))
  if (other || !area?.workspaceId || !area.path || area.path !== row.cwd) return
  return area.workspaceId
}

export function open(snapshot, id) {
  return snapshot.sessionId === id && snapshot.openState === 'open' && snapshot.openError === null
    && snapshot.subagent === null && snapshot.removed === false && snapshot.blank === false
    && snapshot.loadingOlder === false && snapshot.historyLoadStatus === 'idle'
}

export function owner(frame) {
  return frame?.type === 'baseline' && frame.owner === true && Object.keys(frame).length === 2
}

// The injected owner baseline is page-scoped. After any carrier replacement
// require a fresh page and its new baseline, even if it names the same Host.
export function connected(scope, page) {
  return owner(page.baseline) && page.baseline === globalThis.__DSH_REMOTE_ACCESS__
    && scope.connection.isLoopback === true && scope.remote.$host.isLoopback === true
    && scope.connection.interactions === 'answer' && scope.connection.state.getSnapshot() === 'connected'
    && scope.connection.generation.getSnapshot()?.id === 1
}

export function current(scope, page, grant) {
  if (grant?.allowed !== true || !page.active() || !connected(scope, page)) return
  const { sessionId, workspaceId } = grant
  if (!workspaceId || selected(scope.sessions.list.getSnapshot(), scope.workspaces.list.getSnapshot(), sessionId) !== workspaceId) return
  const binding = scope.sessions.binding(sessionId)
  if (!binding || binding !== grant.binding?.deref() || binding.sessionId !== sessionId || !open(binding.session.getSnapshot(), sessionId)) return
  const window = binding.eventSource.getSnapshot()
  if (!Number.isSafeInteger(window.revision) || window.revision < 1) return
  return { binding, window }
}
