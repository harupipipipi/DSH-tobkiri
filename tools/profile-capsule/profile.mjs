// A capsule is a closed data format, never a source of modules or patch code.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export const format = 'tobkiri-profile/1'
export const publisher = '@deepseek-ai'
export const version = '0.3.0-rc.1'
export const runtime = publisher + '/dsh'
export const lock = 'profile.capsule.json'
export const encode = value => JSON.stringify(value, null, 2) + '\n'
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const pins = JSON.parse(readFileSync(new URL('./release-0.3.0-rc.1.json', import.meta.url), 'utf8'))

// The shipped PROFILE_TEMPLATES plus DEFAULT_PROFILE_BUNDLES. A user-provided
// name must never become a path, module specifier, log message or extra flag.
const stacks = [
  ['base'], ['base', 'acp-app'], ['base', 'web-app'], ['base', 'headless'],
  ['base', 'sdk-app'], ['base', 'sdk-app', 'sdk-preset'], ['sdk-minimal'],
].map(stack => stack.map(name => runtime + '-' + name))

export class Refusal extends Error {}
export function refuse(message) { throw new Refusal(message) }

export function directory(path) {
  if (/^[/\\]{2}|[\p{Cc}\p{Cf}]/u.test(path) || !isAbsolute(path)
    || resolve(path) !== path || realpathSync.native(path) !== path
    || !lstatSync(path).isDirectory()) refuse('リンクでない通常の絶対パスを指定してください。')
  return path
}

export function bytes(file, limit = 131072) {
  const st = lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || st.size > limit) refuse('通常のファイルではないか、サイズ制限を超えています。')
  const value = readFileSync(file)
  if (value.length !== st.size) refuse('読み取り中にファイルが変更されました。')
  return value
}

function parse(buffer) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) }
  catch { refuse('UTF-8 の JSON を読み取れません。') }
}

function selected(ids) {
  const known = stacks.find(stack => Array.isArray(ids) && ids.length === stack.length
    && stack.every((id, i) => id === ids[i]))
  if (!known) refuse('未対応のバンドル構成です。欠落・追加・順序を確認してください。')
  return known.slice()
}

export function selection(dir) {
  // Never evaluate the selected profile or inspect its other files.
  const manifest = parse(bytes(join(directory(dir), 'package.json')))
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const map = manifest?.[key]
    if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map) || Object.keys(map).length))
      refuse('プロファイル固有の追加依存は移行できません。')
  }
  return selected(manifest?.dsh?.profile?.bundles)
}

function fileSet(root) {
  const files = []
  let remaining = 2048
  function walk(path, depth) {
    if (depth > 24) refuse('パッケージの構造が想定と異なります。')
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      if (--remaining < 0 || entry.name.includes('\\')) refuse('パッケージの構造が想定と異なります。')
      const name = path ? path + '/' + entry.name : entry.name
      if (entry.isDirectory()) walk(name, depth + 1)
      else if (entry.isFile()) files.push(name)
      else refuse('パッケージに通常ファイル以外が含まれています。')
    }
  }
  walk('', 0)
  return files.sort()
}

// Authenticate the file list before reading the contents. Do not recurse
// through any package manifest until its full byte digest matches the pin.
function inspect(base, id) {
  if (!Object.hasOwn(pins, id)) refuse('許可リストにない依存です。')
  const root = join(base, id.slice(publisher.length + 1))
  const status = lstatSync(root, { throwIfNoEntry: false })
  if (!status?.isDirectory()) refuse('パッケージがないかリンクです: ' + id)
  const [shape, digest] = pins[id]
  const names = fileSet(root)
  if (sha256(JSON.stringify(names)) !== shape) refuse('ファイルの欠落・追加があります: ' + id)
  let manifest
  const hashes = names.map(name => {
    const value = bytes(join(root, name), 16 * 1024 * 1024)
    if (name === 'package.json') manifest = parse(value)
    return [name, sha256(value)]
  })
  if (manifest?.name !== id || manifest.version !== version) refuse('ID または導入版が異なります: ' + id)
  if (sha256(JSON.stringify(hashes)) !== digest) refuse('実ファイルのハッシュ不一致: ' + id)
  return manifest
}

export function snapshot(prefix, bundles) {
  const order = selected(bundles)
  const base = directory(join(directory(prefix), 'node_modules', publisher))
  const queue = new Set([runtime, runtime + '-app-boot', runtime + '-official-bundles', ...order])
  for (const id of queue) {
    const manifest = inspect(base, id)
    // The launcher also lists the bundles of every other app. Traverse
    // selected bundles and their DSH dependencies, not unrelated surfaces.
    if (id === runtime) continue
    for (const [name, pin] of Object.entries(manifest.dependencies ?? {})) {
      if (!name.startsWith(runtime + '-')) continue
      if (pin !== version || !Object.hasOwn(pins, name)) refuse('未対応の依存版です。')
      queue.add(name)
    }
  }
  // Only constants from the reviewed release may enter the exchange file.
  const packages = [...queue].sort().map(id => ({ id, sha256: pins[id][1] }))
  return { format, publisher, version, runtime, bundles: order, packages }
}

export function verify(prefix, data) {
  const value = parse(data)
  if (value?.format !== format) refuse('未対応の配布形式です。')
  if (value.version !== version || value.publisher !== publisher || value.runtime !== runtime)
    refuse('未対応の版、発行元またはランタイムです。')
  const bundles = selected(value.bundles)
  if (!Array.isArray(value.packages) || !value.packages.length) refuse('依存一覧がありません。')
  for (const entry of value.packages) {
    if (typeof entry?.id !== 'string' || !Object.hasOwn(pins, entry.id)) refuse('未知の依存 ID です。')
    if (entry.sha256 !== pins[entry.id][1]) refuse('配布定義のハッシュ不一致: ' + entry.id)
  }
  const expected = snapshot(prefix, bundles)
  // A single canonical representation also rejects duplicate keys, hidden
  // fields, reordered dependencies, surplus data and incomplete closures.
  if (!Buffer.from(encode(expected)).equals(data))
    refuse('依存の欠落・重複、余分な項目または非標準の書式があります。')
  return expected
}

export function manifestFor(bundles) {
  return { private: true, dependencies: {}, dsh: { profile: { bundles: selected(bundles) } } }
}
