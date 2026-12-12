// These are the same sources the Workspace browser uses. Never retain a
// Session, call a tool, create a second reading marker or copy a draft.
export function current(list, workspaces) {
  if (list.phase !== 'ready' || workspaces.phase !== 'ready') return
  const main = Object.values(list.byId).filter(row => row.retainedBy.mainView > 0)
  if (main.length !== 1) return
  const active = main[0].id
  const owners = workspaces.items.filter(w => w.sessionIds.includes(active))
  if (owners.length !== 1) return
  const workspace = owners[0]
  const archived = new Set(workspaces.archivedSessionIds)
  const members = new Set(workspace.sessionIds.filter(id => {
    const row = list.byId[id]
    return row?.id === id && row.origin !== 'subagent' && row.origin !== 'side' && !archived.has(id)
  }))
  if (members.has(active)) return { workspaceId: workspace.workspaceId, active, members }
}

export function describe(list, statuses, id) {
  const row = list.byId[id]
  const status = statuses.get(id)
  const wait = status?.pendingInteraction?.kind
  const waiting = wait === 'approval' ? '承認待ち' : wait === 'plan-review' ? '計画の確認待ち'
    : wait === 'question' ? '入力待ち' : undefined
  const children = list.projectionsBySession[id]?.values.subagentCatalog ?? []
  const running = status?.running ?? row.running
  const childCount = children.filter(child => statuses.get(child.id)?.running ?? list.byId[child.id]?.running).length
  const unread = status?.completionUnread ? status.completionFailed ? '未読のエラー' : '未読' : ''
  const activity = waiting ?? (running ? '実行中' : '')
  return {
    title: row.blank ? '新しいセッション' : row.title?.trim() || '無題',
    activity, waiting: !!waiting, unread, childCount,
  }
}

// The book lives on the Client plugin instance, not in a shared profile. It
// contains only IDs and restoration positions. DSH owns the active selection.
export function reconcile(book, view) {
  const prior = book.get(view.workspaceId)
  const ids = prior?.ids.filter(id => view.members.has(id)) ?? []
  if (!ids.includes(view.active)) ids.push(view.active)
  const closed = prior?.closed.filter(item => view.members.has(item.id) && !ids.includes(item.id)) ?? []
  return { ids, closed }
}

export function transition(state, active, action, id = active) {
  const ids = [...state.ids], closed = [...state.closed]
  const index = ids.indexOf(id)
  if (action === 'select' && index >= 0 && id !== active) return { ids, closed, show: id }
  if (action === 'close' && index >= 0 && ids.length > 1) {
    ids.splice(index, 1)
    closed.push({ id, index })
    return { ids, closed, show: id === active ? ids[index] ?? ids[index - 1] : undefined }
  }
  if (action === 'reopen' && closed.length) {
    const entry = closed.pop()
    ids.splice(entry.index, 0, entry.id)
    return { ids, closed, show: entry.id }
  }
}

// Reject stale buttons and menu commands. Navigation is synchronous, so if
// the Controller refuses a target we do not commit the tab mutation either.
export function navigate(book, expected, fresh, action, id, openSession) {
  if (!fresh || expected.workspaceId !== fresh.workspaceId || expected.active !== fresh.active) return false
  const next = transition(reconcile(book, fresh), fresh.active, action, id)
  if (!next) return false
  if (next.show !== undefined) openSession(next.show)
  book.set(fresh.workspaceId, { ids: next.ids, closed: next.closed })
  return true
}
