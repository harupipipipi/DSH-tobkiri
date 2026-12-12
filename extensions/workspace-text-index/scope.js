import { createHash } from 'node:crypto'
import { closeSync, constants as C, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { extname, resolve } from 'node:path'

export const hash = value => createHash('sha256').update(value).digest('hex')
export const kinds = ['md', 'markdown', 'txt', 'rst']
export const kindOf = path => extname(path).slice(1).toLowerCase()
export const child = (dir, name) => '/proc/self/fd/' + dir + '/' + name
export const identity = stat => stat.dev + ':' + stat.ino
export const inside = (file, prefix) => file === prefix || file.startsWith(prefix + '/')

export function requireValid(valid, code = 'INVALID_SELECTION') {
  if (!valid) throw Object.assign(new Error(code), { code })
}

export function relative(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 1024 && path.isWellFormed()
    && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..')
}

function absolute(path) {
  return typeof path === 'string' && path.startsWith('/') && relative(path.slice(1)) && resolve(path) === path
}

const privateName = /secret|password|passwd|credential|token|private|api[-_ ]?key|^id_(rsa|ed25519)|^(auth|keys?|env)(\.|$)/i
const sensitive = /-----BEGIN [^\r\n]*PRIVATE KEY-----|\bbearer\s+\S+|(?:api[-_ ]?key|password|passwd|credential|secret|token|authorization)["']?\s*[:=]/i

function allowed(path) {
  return kinds.includes(kindOf(path)) && path.split('/').every(part =>
    !part.startsWith('.') && !privateName.test(part) && !/^(node_modules|vendor|dist|build)$/i.test(part))
}

// Component-by-component openat equivalent on Linux. Do not fall back to following
// paths on systems without descriptor-relative lookup.
export function directory(path, scope) {
  requireValid(process.platform === 'linux' && absolute(path), 'UNSAFE_ROOT')
  const flags = C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW
  let fd = openSync('/', flags)
  try {
    let current = ''
    for (const part of path.slice(1).split('/')) {
      current += '/' + part
      const next = openSync(child(fd, part), flags)
      closeSync(fd)
      fd = next
      if (current === scope?.workspace) requireValid(identity(fstatSync(fd, { bigint: true })) === scope.rootId)
    }
    return fd
  } catch {
    closeSync(fd)
    throw new Error('UNSAFE_ROOT')
  }
}

export function selection({ profileId, workspace, storage, files, exclude = [], authorize, enabled = true }) {
  requireValid(typeof profileId === 'string' && profileId.trim() && profileId.length <= 128 && profileId.isWellFormed())
  requireValid(absolute(workspace) && absolute(storage) && !inside(storage, workspace) && !inside(workspace, storage))
  requireValid(typeof authorize === 'function' && typeof enabled === 'boolean')
  for (const list of [files, exclude]) {
    requireValid(Array.isArray(list) && list.length <= 1024 && Array.from(list).every(relative))
  }
  const requested = [...new Set(files)].sort()
  const paths = requested.filter(path => allowed(path) && !exclude.some(prefix => inside(path, prefix)))
  const owner = hash(JSON.stringify([profileId, workspace]))
  const policy = hash(JSON.stringify([owner, paths]))
  const grant = Object.freeze({ profileId, workspace, files: Object.freeze(paths), policy })
  const permitted = () => {
    try { return authorize(grant) === true } catch { return false }
  }
  return { owner, policy, workspace, storage, paths, permitted, enabled, excluded: requested.length - paths.length }
}

function stamp(s) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
}

const maxBytes = 256 * 1024

// With 'metadata' stop at fstat; with a known stamp, unchanged files need no body read.
export function inspect(scope, path, previous) {
  let parent, fd
  try {
    const slash = path.lastIndexOf('/')
    const root = scope.workspace + (slash < 0 ? '' : '/' + path.slice(0, slash))
    parent = directory(root, scope)
    const target = child(parent, path.slice(slash + 1))
    const before = lstatSync(target, { bigint: true })
    if (!before.isFile() || before.nlink !== 1n) return { reason: 'unsafe' }
    if (before.size > maxBytes) return { reason: 'oversize' }
    fd = openSync(target, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK)
    const stat = fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stamp(stat) !== stamp(before)) return { reason: 'changed' }
    if (!(stat.mode & 0o444n)) return { reason: 'inaccessible' }
    const meta = { path, stamp: stamp(stat), modifiedMs: Number(stat.mtimeNs / 1000000n), size: Number(stat.size) }
    if (previous === 'metadata' || previous === meta.stamp) return meta

    // Bounded even if the file grows while the descriptor is open.
    const bytes = Buffer.alloc(meta.size)
    const count = readSync(fd, bytes)
    if (count !== bytes.length || stamp(fstatSync(fd, { bigint: true })) !== meta.stamp) return { reason: 'changed' }
    let text
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return { reason: 'nonText' } }
    if (text.includes('\0')) return { reason: 'nonText' }
    if (sensitive.test(text)) return { reason: 'sensitive' }
    const lines = text.split(/\r\n?|\n/)
    if (lines.length > 8192) return { reason: 'oversize' }
    return { ...meta, lines, sha256: hash(bytes) }
  } catch (error) {
    return { reason: error.code === 'ENOENT' ? 'missing' : 'inaccessible' }
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (parent !== undefined) closeSync(parent)
  }
}
