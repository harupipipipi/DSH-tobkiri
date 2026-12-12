import { Zip, ZipPassThrough } from 'fflate'

const MiB = 1024 * 1024
export const MAX_COUNT = 16
const MAX_FILE = 8 * MiB, MAX_TOTAL = 24 * MiB
const encoder = new TextEncoder()

// The UI only sees these messages, never a raw RPC error or a Host path.
export class ZipProblem extends Error {}
function refuse(message, number) {
  throw new ZipProblem(number ? '提示 ' + number + '：' + message : message)
}

const drive = /^[A-Za-z]:[\\/]/
const hidden = /^(?:[.~]|__MACOSX$)/iu
const secret = /(?:^|[\s_.-])(?:credentials?|(?:client[-_]?)?secrets?|(?:access[-_]?|refresh[-_]?)?tokens?|passwords?|passwds?|auth|oauth2?|(?:api|access|private|secret|signing)[-_]?keys?|service[-_]?account|id_(?:rsa|ed25519|ecdsa|dsa)|npmrc|netrc|kubeconfig|cookies?|env|ssh|aws|gnupg|kube|認証情報|秘密鍵|パスワード)(?:$|[\s_.-])/iu
const keyFile = /\.(?:key|pem|pfx|p12|p8|jks|kdbx?|keystore|ppk|gpg|ovpn|keychain(?:-db)?)(?:$|\.)/iu
const archive = /\.(?:zip|rar|7z|tar|tgz|gz|bz2|xz|zst|dmg|iso|jar|apk|cab|lha|lzh|tarball)$/iu
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9])(?:\s*\.|$)/iu
const unsafe = /[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|^[\s.]|[\s.]$/u

function normalize(path, windows) {
  return windows ? path.replaceAll('\\', '/').replace(/^[a-z]:/, s => s.toUpperCase()) : path
}

function candidate(path, cwd, number) {
  const reject = reason => ({ number, reason })
  if (typeof path !== 'string' || !path || path.length > 4096 ||
      typeof cwd !== 'string' || !cwd || cwd.length > 4096) return reject('場所を確認できません')
  const windows = drive.test(cwd)
  const root = normalize(cwd, windows).replace(/\/$/, '')
  // No disk roots, UNC shares, URLs, traversal, or ambiguous path spelling.
  if (!(windows ? /^[A-Z]:\/.+/ : /^\/[^/]/).test(root) ||
      root.split('/').slice(1).some(part => !part || part === '.' || part === '..' || secret.test(part))) {
    return reject('対象外の作業場所')
  }
  const source = normalize(path, windows)
  const relative = source.startsWith(root + '/') ? source.slice(root.length + 1) : source
  if (relative.startsWith('/') || drive.test(relative)) return reject('作業場所の外')
  const parts = relative.split('/')
  for (const part of parts) {
    const folded = part.normalize('NFKC')
    if (!part || hidden.test(folded) || secret.test(folded) || keyFile.test(folded)) {
      return reject('非表示・機密の可能性がある名前')
    }
    if (unsafe.test(part) || unsafe.test(folded) || device.test(folded)) return reject('安全に展開できない名前')
  }
  const name = parts.at(-1)
  if (archive.test(name.normalize('NFKC'))) return reject('アーカイブは対象外')
  if (encoder.encode(name).length > 180) return reject('名前が長すぎます')
  return { number, name, path, windows, expected: root + '/' + relative }
}

function uniqueName(name, used) {
  const at = name.lastIndexOf('.')
  const stem = at < 0 ? name : name.slice(0, at)
  const ext = at < 0 ? '' : name.slice(at)
  let output = name
  for (let n = 2; ; n++) {
    const key = output.normalize('NFKC').toUpperCase()
    if (!used.has(key)) {
      used.add(key)
      return output
    }
    output = stem + ' (' + n + ')' + ext
  }
}

async function checked(row, signal, request) {
  signal.throwIfAborted()
  let result
  try { result = await request() } catch { /* Never relay transport details. */ }
  signal.throwIfAborted()
  if (!result?.ok) {
    switch (result?.error?.code) {
      case 'workspace-file/not-found': refuse('見つかりません', row.number); break
      case 'workspace-file/not-regular-file': refuse('通常のファイルではありません', row.number); break
      case 'workspace-file/too-large': refuse('ホストの読取上限を超えています', row.number); break
      default: refuse('読み取れません。権限と接続を確認してください', row.number)
    }
  }
  const meta = result.value
  if (typeof meta?.absolutePath !== 'string' || normalize(meta.absolutePath, row.windows) !== row.expected) {
    refuse('解決後の場所が一致しません', row.number)
  }
  if (!Number.isSafeInteger(meta.bytes) || meta.bytes < 0 || typeof meta.version !== 'string' || !meta.version) {
    refuse('サイズまたは版を確認できません', row.number)
  }
  if (meta.bytes > MAX_FILE) refuse('1件 8 MiB の上限を超えています', row.number)
  if (row.version !== undefined && (row.version !== meta.version || row.bytes !== meta.bytes)) {
    refuse('確認後に変更されました。選択を再確認してください', row.number)
  }
  return meta
}

// The public API accepts only the original card numbers, not caller-supplied paths.
// Match DSH presentedForClosing: latest declaration at each path, first-seen order.
export function offer(presented, cwd, sessionId, files) {
  if (!sessionId || !Array.isArray(presented) || presented.length > 128) refuse('提示一覧を確認できません（上限 128 件）')
  const paths = new Map()
  for (const item of presented) {
    if (typeof item?.path !== 'string' || !Number.isSafeInteger(item.seq) || item.seq < 0 ||
        !Number.isSafeInteger(item.index) || item.index < 0) refuse('不正な提示データです')
    paths.set(item.path, item)
  }
  const rows = [...paths.keys()].map((path, i) => candidate(path, cwd, i + 1))
  return {
    choices: rows.map(({ number, name, reason }) => ({ number, name, reason })),
    async inspect(numbers, signal) {
      if (!Array.isArray(numbers) || numbers.length > MAX_COUNT) refuse('選択は16件までです')
      const selected = rows.filter(r => !r.reason && numbers.includes(r.number))
      if (!selected.length || selected.length !== numbers.length) {
        refuse('提示された対象から 1〜16 件を選んでください')
      }
      let total = 0
      const plan = [], names = new Set(), targets = new Set()
      for (const row of selected) {
        const meta = await checked(row, signal, () => files.stat(sessionId, row.path, signal))
        if (targets.has(row.expected)) refuse('同じファイルが重複しています', row.number)
        targets.add(row.expected)
        total += meta.bytes
        if (total > MAX_TOTAL) refuse('合計 24 MiB の上限を超えています')
        plan.push({ ...row, path: meta.absolutePath, bytes: meta.bytes, version: meta.version,
          output: uniqueName(row.name, names) })
      }
      return {
        total,
        entries: plan.map(({ number, name, output, bytes }) => ({ number, name, output, bytes })),
        build: (signal, progress) => build(plan, sessionId, files, signal, progress),
      }
    },
  }
}

async function build(plan, sessionId, files, signal, progress = () => {}) {
  const parts = []
  let complete = false
  const zip = new Zip((error, chunk, final) => {
    if (error) refuse('ZIPの作成に失敗しました')
    parts.push(chunk)
    complete = final
  })
  try {
    for (const [index, row] of plan.entries()) {
      signal.throwIfAborted()
      progress(index, plan.length)
      const check = () => checked(row, signal, () => files.stat(sessionId, row.path, signal))
      await check()
      // No baseFile, ranges or page concatenation: respect the Host's full-file cap.
      const content = await checked(row, signal, () => files.readBytes(sessionId, row.path, {}, signal))
      if (!(content.data instanceof Uint8Array) || content.data.length !== row.bytes ||
          content.offset !== 0 || content.eof !== true) refuse('読み取りが不完全です', row.number)
      await check()
      const entry = new ZipPassThrough(row.output)
      entry.mtime = new Date(2000, 0, 1)
      zip.add(entry)
      // STORE, one bounded file at a time. Yield so cancel can fire even with a fast Host.
      for (let start = 0; start < row.bytes; start += MiB) {
        entry.push(content.data.subarray(start, start + MiB), false)
        await new Promise(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
      }
      entry.push(new Uint8Array(), true)
    }
    signal.throwIfAborted()
    zip.end()
    if (!complete) refuse('ZIPを完了できませんでした')
    return new Blob(parts, { type: 'application/zip' })
  } finally {
    if (!complete) zip.terminate()
  }
}
