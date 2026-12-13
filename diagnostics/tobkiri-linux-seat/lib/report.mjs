import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'

// Fixed public files from the published 0.3.0-rc.1 distribution. No profile
// discovery, environment dump, dynamic import or evaluation of the package.
const known = {
  'dsh-cua-bundle/package.json': '9e9929e048f742b067b8f7f8abc439d13ac02d17700707e33721b5b7729fc665',
  'dsh-cua-bundle/cordis.patch.yml': 'cfafdf7e0fb292f59336260b97f925fcc4371d0121338eb783e1d2460f78ceab',
  'dsh-cua/src/access.ts': '251a6565dc9cd5ab74a89772a1e15d37262dc88d2cc96a62df1c7ecd739ab5e1',
  'dsh-cua/lib/index.js': '4a5f1e71912a620ea4a4a8ec2ac92e99507cca802c007a84d66e6b9f95fcbc8b',
  'dsh-computer-use/src/index.ts': 'e3b5cf7e237429e7099eb3e00e5cee04488db09b352f8a2eafebf47a5d6382b1',
  'dsh-computer-use/lib/index.js': '99a61d30a4148388a76a654d183606b95080bca8e04c49b6d6e0ec83c6f119bc',
}
function matches(root, file) {
  if (!root || !isAbsolute(root) || basename(root) !== 'node_modules') return 'not-specified'
  let fd
  try {
    let parent = root
    if (!lstatSync(parent).isDirectory()) return 'unverified'
    for (const dir of ['@deepseek-ai', ...file.split('/').slice(0, -1)]) {
      parent = join(parent, dir)
      if (!lstatSync(parent).isDirectory()) return 'unverified'
    }
    const path = join(root, '@deepseek-ai', file)
    if (!lstatSync(path).isFile()) return 'unverified'
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size === 0 || stat.size > 1024 * 1024) return 'unverified'
    const bytes = Buffer.alloc(stat.size + 1)
    if (readSync(fd, bytes) !== stat.size) return 'unverified'
    return createHash('sha256').update(bytes.subarray(0, -1)).digest('hex') === known[file] ? 'pinned' : 'different'
  } catch (e) {
    return e.code === 'ENOENT' ? 'missing' : 'unverified'
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
function fileState(path) {
  try {
    const info = lstatSync(path)
    return info.isFile() && (info.mode & 0o111) ? 'candidate-file-only' : 'unverified'
  } catch (e) {
    return e.code === 'ENOENT' ? 'absent-at-fixed-path' : 'unverified'
  }
}

// No branch here can certify a seat. A file is not a running server, exclusive
// name registration is not a reservation, and exit is not proof of revocation.
export function diagnose(platform, modules, inspect = fileState) {
  const output = {
    warning: '実デスクトップの選択・制御はできません。SDL 試験はプロセス内だけです。',
    linuxSeat: 'not-established',
    host: platform === 'linux' ? 'linux' : 'unsupported-host',
    displayCandidates: { xvfb: 'not-checked', waylandWeston: 'not-checked' },
    bundle: 'unverified', applicationAndInputPermission: 'unverified',
    exclusiveSeat: 'unverified', stopAndRevoke: 'unverified',
  }
  if (platform !== 'linux') return output
  output.displayCandidates.xvfb = inspect('/usr/bin/Xvfb')
  output.displayCandidates.waylandWeston = inspect('/usr/bin/weston')
  const files = Object.entries(known).map(([file]) => matches(modules, file))
  output.packageChecks = { bundle: files.slice(0, 2), access: files.slice(2, 4), registry: files.slice(4) }
  const pinned = pair => pair.every(result => result === 'pinned')
  if (pinned(output.packageChecks.bundle)) output.bundle = '0.3.0-rc.1:darwin-and-win32-only'
  if (pinned(output.packageChecks.access)) output.applicationAndInputPermission = 'no-linux-system-permission-tag'
  if (pinned(output.packageChecks.registry)) output.exclusiveSeat = 'provider-name-only'
  output.stopAndRevoke = 'no-owned-linux-seat-to-test'
  return output
}
