// A local chooser for the bundled examples, not a DSH plugin or Pack loader.
// The two selected data files are the only things placed in a Skill root.
import {
  closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, readSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { isAbsolute, join, parse, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./recipes', import.meta.url))
const validName = /^tobkiri-[a-z0-9]+(?:-[a-z0-9]+)*$/
const usage = 'node recipes.mjs list | check | preview NAME [--root ABSOLUTE_DIRECTORY] | create NAME --root ABSOLUTE_DIRECTORY'

function directory(path) {
  if (!lstatSync(path).isDirectory()) throw Error('通常のディレクトリを指定してください: ' + path)
}

function file(path) {
  const info = lstatSync(path)
  if (!info.isFile() || info.size > 64 * 1024) throw Error('同梱ファイルが不正です: ' + path)
  return path
}

// Our own SKILL.md files use just two YAML fields and a quoted description.
// Listing reads only a bounded prefix; it never opens the referenced examples.
function metadata(name) {
  if (!validName.test(name)) throw Error('不正なレシピ名です')
  const dir = join(source, name)
  directory(dir)
  const path = file(join(dir, 'SKILL.md'))
  const prefix = Buffer.alloc(512)
  const fd = openSync(path, 'r')
  try { readSync(fd, prefix) } finally { closeSync(fd) }
  const match = /^---\r?\nname: (\S+)\r?\ndescription: ("[^\r\n]+")\r?\n---\r?\n/.exec(prefix.toString())
  if (!match || name !== match[1]) throw Error('名前または説明が不正です: ' + name)
  const description = JSON.parse(match[2])
  if (!description.trim() || /[\u0000-\u001f]/.test(description)) throw Error('説明が不正です: ' + name)
  return { dir, path, description }
}

function selected(name) {
  const { dir, path } = metadata(name)
  const refs = join(dir, 'references')
  directory(refs)
  const skill = readFileSync(path, 'utf8')
  const example = readFileSync(file(join(refs, 'example.json')), 'utf8')
  const data = JSON.parse(example)
  const required = ['## 必要入力', '## 進め方', '## 入力例と出力例', '(references/example.json)',
    '## 確認表', '## 未対応・引き渡し', '未実行', '## 出典', 'https://github.com/harupipipipi/tobkiri/pull/']
  if (required.some(part => !skill.includes(part)) || (skill.match(/^- \[ \] .+/gm) ?? []).length < 2 ||
      data?.synthetic !== true || !data.handoff?.to || data.handoff.status !== '未実行' || !data.handoff.reason) {
    throw Error('出典・確認表・合成例を点検してください: ' + name)
  }
  for (const [key, label] of [['input', '入力欄'], ['output', '出力欄']]) {
    const obj = data[key]
    const fields = skill.split('\n').find(line => line.startsWith('- ' + label + '：')) ?? ''
    const keys = [...fields.matchAll(/`([a-z0-9_]+)`/g)].map(match => match[1])
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length === 0 ||
        keys.length !== Object.keys(obj).length || Object.keys(obj).some(k => !keys.includes(k))) {
      throw Error('記入例と欄が一致しません: ' + name)
    }
  }
  return { skill, example }
}

function destination(name, root) {
  const parts = root.slice(parse(root).root.length).split(sep === '/' ? '/' : /[\\/]/).filter(Boolean)
  if (!isAbsolute(root) || parts.includes('..')) throw Error('既存の保存先を絶対パスで指定してください')
  let cursor = parse(root).root
  for (const part of parts) {
    cursor = join(cursor, part)
    directory(cursor) // Also refuses symlinked ancestors.
  }
  if (cursor === parse(root).root) throw Error('ファイルシステム直下は指定できません')
  const target = join(cursor, name)
  if (lstatSync(target + '.md', { throwIfNoEntry: false })) throw Error('同名の単体Skillが既にあります')
  if (lstatSync(target, { throwIfNoEntry: false })) throw Error('同名の保存先が存在します。上書きしません。')
  return target
}

function create(target, { skill, example }) {
  // Reserve the name exclusively, then publish a complete SKILL.md last.
  // linkSync fails instead of replacing an existing file, unlike renameSync.
  mkdirSync(target, { mode: 0o700 })
  const refs = join(target, 'references')
  const sample = join(refs, 'example.json')
  const pending = join(target, '.pending')
  const cleanup = [() => rmdirSync(target)]
  function writeNew(path, text) {
    const fd = openSync(path, 'wx', 0o600)
    cleanup.unshift(() => unlinkSync(path))
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
  }
  try {
    mkdirSync(refs, { mode: 0o700 })
    cleanup.unshift(() => rmdirSync(refs))
    writeNew(sample, example)
    writeNew(pending, skill)
    linkSync(pending, join(target, 'SKILL.md'))
  } catch (error) {
    for (const remove of cleanup) {
      try { remove() } catch { /* Never recursively delete unexpected files. */ }
    }
    throw error
  }
  try { unlinkSync(pending) } catch { console.error('作成済みですが一時ファイルが残っています: ' + pending) }
  console.log('作成しました: ' + target)
}

function run(args) {
  const [command, name, flag, root] = args
  directory(source)
  if ((command === 'list' || command === 'check') && args.length === 1) {
    const names = readdirSync(source).filter(n => validName.test(n)).sort()
    if (!names.length) throw Error('レシピがありません')
    for (const id of names) {
      if (command === 'list') console.log(id + '\t' + metadata(id).description)
      else selected(id)
    }
    if (command === 'check') console.log(names.length + ' 件のテンプレートを確認しました')
  } else if (command === 'preview' && (args.length === 2 || (args.length === 4 && flag === '--root'))) {
    const { skill, example } = selected(name)
    if (root !== undefined) console.log('作成予定（書き込みなし）: ' + destination(name, root))
    console.log(skill + '\n--- references/example.json ---\n' + example)
  } else if (command === 'create' && args.length === 4 && flag === '--root') {
    const recipe = selected(name)
    create(destination(name, root), recipe)
  } else throw Error(usage)
}

try {
  run(process.argv.slice(2))
} catch (error) {
  console.error(error.code === 'EEXIST' ? '同名のファイルまたはフォルダーが存在します。上書きしません。' : error.message)
  process.exitCode = 1
}
