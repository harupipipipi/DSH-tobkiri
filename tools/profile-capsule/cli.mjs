import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import {
  Refusal, bytes, directory, encode, lock, manifestFor, refuse, selection, sha256, snapshot, verify,
} from './profile.mjs'

const usage = [
  'node cli.mjs export  RUNTIME PROFILE NEW.json',
  'node cli.mjs preview RUNTIME INPUT.json NEW_PROFILE [COMPARE_PROFILE]',
  'node cli.mjs import  RUNTIME INPUT.json NEW_PROFILE [COMPARE_PROFILE]',
  'node cli.mjs verify  RUNTIME IMPORTED_PROFILE',
  'すべてリンクでないローカルの絶対パスを明示します。既存の出力先は使えません。',
].join('\n')
const exists = name => lstatSync(name, { throwIfNoEntry: false }) !== undefined

function location(path) {
  if (!isAbsolute(path) || resolve(path) !== path || /[\p{Cc}\p{Cf}]/u.test(path)) refuse('通常の絶対パスを指定してください。')
  directory(dirname(path))
  return path
}

function unused(target, forbidden) {
  location(target)
  if (exists(target)) refuse('出力先が既にあります。別の新規名を指定してください。')
  if (forbidden.some(root => root && (target === root || target.startsWith(root + sep))))
    refuse('入力または配布パッケージとは別の場所に出力してください。')
}

// Stage complete bytes before publishing. link() fails rather than replacing
// an existing destination, including one created after the preview.
function create(file, data) {
  const stage = join(dirname(file), '.' + randomUUID() + '.pending')
  const fd = openSync(stage, 'wx', 0o600)
  try {
    try { writeFileSync(fd, data); fsyncSync(fd) }
    finally { closeSync(fd) }
    linkSync(stage, file)
  } finally {
    try { unlinkSync(stage) }
    catch { console.error('一時ファイルを除去できませんでした。出力先を確認してください。') }
  }
}

function writeProfile(dir, data) {
  mkdirSync(dir, { mode: 0o700 })
  let receipt = false
  try {
    create(join(dir, lock), encode(data))
    receipt = true
    // Only this last file makes the fresh directory a profile.
    create(join(dir, 'package.json'), encode(manifestFor(data.bundles)))
  } catch (error) {
    if (receipt) unlinkSync(join(dir, lock))
    rmdirSync(dir)
    throw error
  }
}

async function approval(code) {
  const input = createInterface({ input: process.stdin })
  try {
    console.log('新しい定義を作る場合のみ「import ' + code + '」と入力。それ以外は取消。')
    for await (const line of input) return line === 'import ' + code
    return false
  } finally { input.close() }
}

function describe(data) {
  console.log('発行元 ' + data.publisher + ' / ' + data.version + ' / SHA-256 照合済み ' + data.packages.length + ' 件')
  console.log('バンドル順: ' + data.bundles.join(' → '))
  for (const item of data.packages) {
    if (item.id === data.runtime || data.bundles.includes(item.id)) console.log(item.id + ' ' + item.sha256)
  }
  console.log('設定上限 0。個別設定・資格情報・承認・履歴は対象外。自動導入・選択・起動なし。')
}

async function main([action, prefix, input, output, compare, ...extra]) {
  if (action === '--help' || !action) return console.log(usage)
  const reading = action === 'preview' || action === 'import'
  if (!prefix || !input || extra.length || (!reading && compare)
    || (action !== 'export' && action !== 'verify' && !reading)
    || (action === 'verify' ? output : !output)) refuse(usage)
  if (action === 'export') {
    if (!output.endsWith('.json') || basename(output) === 'package.json') refuse('新しい JSON の保存先が必要です。')
    unused(output, [prefix, input])
    const data = snapshot(prefix, selection(input))
    describe(data)
    create(output, encode(data))
    return console.log('配布用定義だけを書き出しました。')
  }
  if (action === 'verify') {
    const data = verify(prefix, bytes(join(directory(input), lock)))
    const canonical = Buffer.from(encode(manifestFor(data.bundles)))
    if (!bytes(join(input, 'package.json')).equals(canonical)) refuse('取込後にマニフェストが変更されています。')
    describe(data)
    return
  }

  const plan = () => {
    unused(output, [prefix, compare])
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(basename(output))) refuse('新しいプロファイル名には英小文字・数字・ハイフンを使用してください。')
    const data = verify(prefix, bytes(location(input)))
    return { data, baseline: compare ? selection(compare) : [] }
  }
  const { data, baseline } = plan()
  describe(data)
  console.log('既存の定義は変更しません。新しいディレクトリにマニフェストと照合用定義だけを作成します。')
  console.log('比較元: ' + (baseline.join(' → ') || '空'))
  console.log('追加: ' + (data.bundles.filter(id => !baseline.includes(id)).join(', ') || 'なし'))
  console.log('新規側に含めない項目: ' + (baseline.filter(id => !data.bundles.includes(id)).join(', ') || 'なし'))
  if (action === 'preview') return
  const reviewed = encode({ data, baseline })
  if (!await approval(sha256(reviewed).slice(0, 16))) return console.log('取り消しました。')
  if (encode(plan()) !== reviewed) refuse('確認中に定義が変わりました。取り込みを中止しました。')
  writeProfile(output, data)
  console.log('新規定義を作成しました。使用前に verify で再照合し、必要な設定と承認は移行先で行ってください。')
}

try { await main(process.argv.slice(2)) }
catch (error) {
  // Never echo arbitrary package strings, parse errors, environment or paths.
  console.error(error instanceof Refusal ? error.message : '読み書きできないか、入力が欠落しています。処理を中止しました。')
  process.exitCode = 1
}
