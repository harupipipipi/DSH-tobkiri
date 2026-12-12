import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, parse } from 'node:path'
import { boardStore, check, Refusal } from './board.js'

export const toolName = 'tobkiri_workspace_kanban'
const sessionKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,255}$/.test(value)

function canonical(path) {
  try {
    if (typeof path !== 'string' || !isAbsolute(path)) return
    if (process.platform === 'win32' && parse(path).root.length < 3) return
    const actual = realpathSync(path)
    if (statSync(actual).isDirectory()) return actual
  } catch { /* Missing and unverified directories grant no access. */ }
}

// DSH's Workspace Registry, not process.cwd(), a supplied workspace ID,
// a current shell directory, or the project title, determines membership.
function membership(ctx, id) {
  const registry = ctx.workspaceRegistry
  check(sessionKey(id) && !registry.archivedSessionIds.includes(id), 'WORKSPACE')
  const matches = registry.list().filter(item => item.sessionIds.includes(id))
  check(matches.length === 1, 'WORKSPACE')
  const workspace = matches[0]
  const headers = workspace.getSessionHeaders()
  const archived = new Set(registry.archivedSessionIds)
  // The registry retains an old candidate whose directory went missing.
  // Don't expose even that Session ID as a selectable/visible reference.
  const paths = new Map()
  const members = headers.filter(h => {
    if (!sessionKey(h.id) || archived.has(h.id) || h.origin === 'subagent') return false
    if (!paths.has(h.cwd)) paths.set(h.cwd, canonical(h.cwd))
    return paths.get(h.cwd) === workspace.path
  })
  const current = members.find(h => h.id === id)
  check(current && workspace.id && workspace.path, 'WORKSPACE')
  const session = ctx.sessions.get(id)
  if (session) {
    check(session.header.id === id && session.header.createdAt === current.createdAt &&
      canonical(session.header.cwd) === workspace.path && !ctx.workingDirectory.host(session) &&
      canonical(ctx.workingDirectory.get(session)) === workspace.path, 'WORKSPACE')
  }
  const allowed = new Set(members.map(h => h.id))
  return { workspace, session, members: [...allowed], linkable: target => allowed.has(target) }
}

function visible(board, members) {
  const eligible = new Set(members)
  return { ...board, cards: board.cards.map(card => {
    const column = board.columns.find(c => c.id === card.columnId)
    check(column, 'STORAGE')
    const link = !card.sessionLink || eligible.has(card.sessionLink)
    return { ...card, sessionLink: link ? card.sessionLink : '', unavailableLink: !link, done: column.done }
  }) }
}

export function access(ctx) {
  const store = boardStore(ctx.profileContext)
  const permissions = new Map()
  const forget = id => permissions.delete(id)
  ctx.on('agent/disposed', ({ agent }) => forget(agent.id), { global: true })
  ctx.on('session/disposed', session => forget(session.id), { global: true })
  ctx.on('workspace/session-archived', ({ sessionId }) => forget(sessionId))
  ctx.on('session/event', (session, event) => {
    if (['agent-preset/selected', 'workspace-root/change', 'sandbox/mode', 'plan/mode',
      'permission/preset', 'approval/policy'].includes(event.type)) {
      forget(session.id)
    }
  }, { global: true })

  ctx.on('tools/change', () => {
    for (const [id, entry] of permissions) {
      try {
        if (!ctx.tools.get(toolName, entry.agent)) forget(id)
      } catch { forget(id) }
    }
  }, { global: true })

  function permission(id, member) {
    try { return resolvePermission(id, member) }
    catch { forget(id) } // unavailable policy or registry: no Agent access
  }

  function resolvePermission(id, member) {
    const agent = ctx.agents.get(id)
    const old = permissions.get(id)
    if (!agent || !member.session || agent.session !== member.session ||
        !ctx.tools.get(toolName, agent)) {
      forget(id)
      return
    }
    const sandbox = agent.ctx.get('sandboxPolicy')?.resolve({ session: member.session })
    const plan = agent.ctx.get('planMode')?.get(agent)
    if (!['workspace-write', 'danger-full-access'].includes(sandbox?.mode) ||
        canonical(sandbox.workspaceRoot) !== member.workspace.path || plan?.active || plan?.pending) {
      forget(id)
      return
    }
    const now = Date.now()
    if (old?.agent === agent && old.workspaceId === member.workspace.id &&
        !old.signal?.aborted && (!old.until || old.until > now)) return old
    const entry = { agent, workspaceId: member.workspace.id, nonce: randomUUID() }
    permissions.set(id, entry)
    return entry
  }

  function resolve(id) {
    try { return membership(ctx, id) }
    catch (error) { forget(id); throw error }
  }

  function ui(id, input, peer) {
    check(peer?.principal?.kind === 'owner' && !peer.signal.aborted, 'DENIED')
    const member = resolve(id)
    const { workspace, linkable, members } = member
    let entry = permission(id, member)
    const op = input?.op
    const control = op === 'grant' || op === 'revoke'
    if (op === 'revoke') {
      forget(id)
      entry = permission(id, member)
    }
    const board = store(workspace.id, control ? { op: 'read' } : input, linkable, { initialize: op === 'read' })
    if (entry?.boardId && entry.boardId !== board.id) {
      forget(id)
      entry = permission(id, member)
    }
    if (op === 'grant') {
      check(entry && entry.nonce === input.nonce, 'DENIED')
      check(board.id === input.boardId && board.version === input.version, 'CONFLICT')
      entry.boardId = board.id
      entry.signal = peer.signal
      entry.until = Date.now() + 15 * 60 * 1000
      entry.nonce = randomUUID()
    }
    return {
      board: visible(board, members), workspace: workspace.title,
      members: [id, ...members.filter(key => key !== id).slice(0, 99)],
      permission: entry ? { nonce: entry.nonce, until: entry.until ?? 0 } : null,
    }
  }

  // Only the official tool dispatcher supplies the live Agent identity.
  // No session selector, permission grant or raw filesystem path in tool args.
  function tool(input, exec) {
    exec.signal.throwIfAborted()
    const agent = exec.agent
    check(agent?.id && !exec.host && !exec.parent?.host, 'DENIED')
    const member = resolve(agent.id)
    const entry = permission(agent.id, member)
    check(entry?.agent === agent && entry.until > Date.now(), 'DENIED')
    exec.signal.throwIfAborted()
    const board = store(member.workspace.id, input, member.linkable, { authorizedBoard: entry.boardId })
    return visible(board, member.members)
  }
  return { ui, tool }
}

export function errorCode(error) {
  return error instanceof Refusal ? error.message : 'STORAGE'
}
