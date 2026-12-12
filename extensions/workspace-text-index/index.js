import { closeSync, fstatSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { directory, hash, identity, inside, inspect, kindOf, kinds, relative, requireValid, selection } from './scope.js'
import { openStore, removeStore } from './store.js'

export const name = 'tobkiri-workspace-text-index'
export const provide = ['tobkiriWorkspaceTextIndex']

const maxTotalBytes = 16 * 1024 * 1024
const maxTotalLines = 100000
const owners = new Set()

function failureState(error) {
  return ['CACHE_CHANGED', 'CORRUPT'].includes(error.code) || [11, 26].includes(error.errcode)
    ? 'corrupt' : 'unavailable'
}

function queryText(query) {
  requireValid(typeof query === 'string' && query.isWellFormed() && query.trim()
    && query.length <= 256 && !/[\x00\r\n]/.test(query), 'INVALID_QUERY')
  return query
}

function filter({ path, kind, fromMs, toMs, limit = 20, cursor, ...extra }) {
  requireValid(!Object.keys(extra).length && (path === undefined || relative(path))
    && (kind === undefined || kinds.includes(kind))
    && (fromMs === undefined || Number.isSafeInteger(fromMs))
    && (toMs === undefined || Number.isSafeInteger(toMs))
    && !(fromMs > toMs) && Number.isInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_FILTER')
  return {
    limit, cursor, key: [path, kind, fromMs, toMs],
    matches: doc => (!path || inside(doc.path, path)) && (!kind || kindOf(doc.path) === kind)
      && !(doc.modifiedMs < fromMs || doc.modifiedMs > toMs),
  }
}

function handle(scope, release) {
  let store, failure, closed = false, building = false
  let revoked = !scope.permitted()
  if (!revoked) {
    try {
      const fd = directory(scope.workspace)
      try { scope.rootId = identity(fstatSync(fd, { bigint: true })) } finally { closeSync(fd) }
    } catch { failure = 'unavailable' }
    if (scope.enabled && !failure) {
      try { store = openStore(scope) } catch (error) {
        failure = failureState(error)
      }
    }
  }

  function blocked() {
    if (closed) return 'closed'
    if (!revoked && !scope.permitted()) revoked = true
    if (revoked) return 'revoked'
    if (!scope.enabled) return 'disabled'
    return failure || (building ? 'building' : null)
  }

  function unavailable(state) {
    return {
      state, complete: false, indexed: 0, unverified: scope.paths.length, excluded: scope.excluded,
      fallback: scope.rootId && !revoked && !closed ? 'grep' : null,
    }
  }

  // Recheck current access and identity before handing out any cached text.
  function coverage() {
    const state = blocked()
    if (state) return { status: unavailable(state) }
    const { policy, docs, generation } = store.snapshot()
    if (policy !== scope.policy) return { status: unavailable(policy ? 'stale' : 'unindexed') }
    const live = []
    let stale = false
    for (const path of scope.paths) {
      const doc = docs.get(path)
      if (!doc) continue
      if (inspect(scope, path, 'metadata').stamp === doc.stamp) live.push(doc)
      else stale = true
    }
    const unverified = scope.paths.length - live.length
    return {
      live, generation,
      status: {
        state: stale ? 'stale' : unverified ? 'partial' : 'ready',
        complete: !unverified, indexed: live.length, unverified, excluded: scope.excluded,
        fallback: unverified ? 'grep' : null,
      },
    }
  }

  function status() {
    try { return coverage().status } catch (error) { return unavailable(failure = failureState(error)) }
  }

  async function refresh() {
    const state = blocked()
    if (state) return unavailable(state)
    building = true
    const skipped = {}
    let added = 0, updated = 0, unchanged = 0, used = 0, lineCount = 0, removed = 0
    try {
      const previous = store.snapshot()
      const drop = new Set(previous.docs.keys())
      const changes = []
      for (const [index, path] of scope.paths.entries()) {
        if (index % 16 === 0) await setImmediate()
        if (blocked() !== 'building') return unavailable(blocked())
        const old = previous.docs.get(path)
        const file = inspect(scope, path, old?.stamp)
        const lines = file.lines?.length ?? old?.lineCount ?? 0
        const reason = file.reason || (used + file.size > maxTotalBytes || lineCount + lines > maxTotalLines ? 'budget' : null)
        if (reason) {
          skipped[reason] = (skipped[reason] ?? 0) + 1
          continue
        }
        used += file.size
        lineCount += lines
        if (file.lines) {
          if (old) updated++
          else added++
          changes.push(file)
        } else {
          unchanged++
          drop.delete(path)
        }
      }
      if (blocked() !== 'building') return unavailable(blocked())
      removed = drop.size - updated
      if (changes.length || drop.size || previous.policy !== scope.policy) {
        store.commit(previous, [...drop], changes)
      }
    } catch (error) {
      return unavailable(failure = failureState(error))
    } finally {
      building = false
    }
    return { ...status(), added, updated, unchanged, removed, skipped }
  }

  function search(query, options = {}) {
    queryText(query)
    const { limit, cursor, key, matches } = filter(options)
    let view
    try { view = coverage() } catch (error) { view = { status: unavailable(failure = failureState(error)) } }
    if (!view.live) return { ...view.status, hits: [], next: null }
    const paths = view.live.filter(matches).map(doc => doc.path)
    const bind = offset => hash(JSON.stringify([scope.policy, view.generation, paths, query, key, offset]))
    const offset = cursor === undefined ? 0 : cursor?.offset
    if (cursor !== undefined) {
      requireValid(Number.isSafeInteger(offset) && offset > 0 && cursor?.binding === bind(offset), 'STALE_CURSOR')
    }
    let rows
    try { rows = store.page(paths, query, limit, offset) } catch (error) {
      return { ...unavailable(failure = failureState(error)), hits: [], next: null }
    }
    const more = rows.length > limit
    const hits = rows.slice(0, limit).map(({ path, line, body, sha256, modifiedMs }) => {
      const start = Math.max(0, body.indexOf(query) - 60)
      return { path, lineStart: line, lineEnd: line, sha256, modifiedMs, preview: body.slice(start, start + 360) }
    })
    return { ...view.status, hits, complete: view.status.complete && !more, next: more ? { binding: bind(offset + limit), offset: offset + limit } : null }
  }

  function current(path) {
    blocked()
    requireValid(!closed && !revoked && scope.rootId && scope.paths.includes(path), 'NOT_AUTHORIZED')
    return inspect(scope, path)
  }

  function source({ path, lineStart, lineEnd, sha256 }) {
    const file = current(path)
    if (file.reason || file.sha256 !== sha256) return { verified: false, reason: file.reason || 'changed' }
    requireValid(Number.isInteger(lineStart) && lineStart === lineEnd
      && lineStart > 0 && lineStart <= file.lines.length, 'INVALID_LINE')
    return { verified: true, path, lineStart, lineEnd, sha256, text: file.lines[lineStart - 1] }
  }

  // Existing DSH grep is a bound tool. Return a single exact-file request for
  // the authorized local host, never launch rg or silently broaden to a tree.
  function grep(query, path) {
    queryText(query)
    const file = current(path)
    requireValid(!file.reason, 'UNVERIFIED_SOURCE')
    const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return { tool: 'grep', localOnly: true, input: { pattern, path }, sha256: file.sha256 }
  }

  function close() {
    if (closed) return
    closed = true
    try { store?.close() } finally { release() }
  }

  function remove() {
    requireValid(!closed && scope.rootId, 'NOT_AUTHORIZED')
    close()
    try { return removeStore(scope) } catch { return { removed: false, reason: 'unsafeOrUnavailable' } }
  }

  return Object.freeze({ status, refresh, search, source, grep, close, remove })
}

export function createWorkspaceTextIndex() {
  const handles = new Set()
  let closed = false
  return Object.freeze({
    select(options) {
      requireValid(!closed, 'CLOSED')
      const scope = selection(options)
      const key = scope.storage + '/' + scope.owner
      requireValid(!owners.has(key), 'ALREADY_OPEN')
      const selected = handle(scope, () => { owners.delete(key); handles.delete(selected) })
      owners.add(key)
      handles.add(selected)
      return selected
    },
    close() {
      closed = true
      for (const selected of handles) selected.close()
    },
  })
}

export function apply(ctx) {
  const service = createWorkspaceTextIndex()
  ctx.provide('tobkiriWorkspaceTextIndex', service)
  ctx.effect(() => () => service.close())
}
