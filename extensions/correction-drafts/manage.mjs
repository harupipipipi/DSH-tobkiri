// Separate, explicit local handoff. Never infer the write target from a draft.
import {
  closeSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, parse, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import contract from './lib/client.cjs'

const { skill, skillName, suffix, maxBytes } = contract
const usage = 'node manage.mjs review|delete DRAFT または enable|disable DRAFT --project PROJECT（絶対パス）'
const stat = file => lstatSync(file, { throwIfNoEntry: false })

function directory(path) {
  const { root } = parse(path)
  if (!isAbsolute(path) || path === root || normalize(path) !== path ||
      /^(?:\\\\|\/\/)|[\p{Cc}\p{Cf}]/u.test(path)) throw Error('ローカルの絶対パスが必要です。')
  let current = root
  for (const part of path.slice(root.length).split(sep)) {
    current = join(current, part)
    if (!stat(current)?.isDirectory()) throw Error('通常のフォルダーが必要です。リンクは使えません。')
  }
}

function read(file) {
  const info = stat(file)
  if (!info?.isFile() || info.nlink !== 1 || info.size > maxBytes) {
    throw Error('選んだファイルがないか、安全に読めません。')
  }
  return readFileSync(file)
}

function targetFor(draft, project) {
  if (project !== draft.project || relative(homedir(), project) === '') {
    throw Error('草稿と同じ専用プロジェクトを指定してください。')
  }
  directory(project)
  const marker = stat(join(project, '.git'))
  if (!marker?.isDirectory() && !marker?.isFile()) throw Error('Gitプロジェクトのルートではありません。')
  const root = join(project, '.dsh', 'skills')
  directory(root)
  const bundle = join(root, skillName(draft))
  if (stat(bundle)) throw Error('同名のSkillフォルダーがあります。')
  return bundle + '.md'
}

// Write complete bytes before the flat Skill becomes discoverable. A hard
// link cannot replace a file concurrently created with the same name.
function install(target, bytes) {
  const temp = join(dirname(target), '.' + randomUUID() + '.pending')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, bytes) } finally { closeSync(fd) }
    linkSync(temp, target)
  } finally {
    unlinkSync(temp)
  }
}

async function confirm(phrase) {
  const lines = createInterface({ input: process.stdin })
  try {
    process.stdout.write('実行するには「' + phrase + '」と入力してください。それ以外は取り消し：')
    for await (const answer of lines) return answer === phrase
    return false
  } finally { lines.close() }
}

async function main([command, file, flag, project, ...extra]) {
  const managesSkill = command === 'enable' || command === 'disable'
  if (!file || extra.length || (managesSkill ? flag !== '--project' || !project
    : !['review', 'delete'].includes(command) || flag !== undefined)) throw Error(usage)
  if (!file.endsWith(suffix) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(basename(file, suffix))) {
    throw Error('保存時のファイル名を指定してください。')
  }
  directory(dirname(file))
  const bytes = read(file)
  const draft = contract.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const markdown = skill(draft)
  const content = Buffer.from(markdown)
  console.log('無効草稿：', file, '\n', JSON.stringify(draft, null, 2))
  console.log('別操作で有効化する内容（/指定時のみ。モデルに本文が渡ります）：')
  console.log(markdown.split('\n').map(line => '│ ' + line).join('\n'))
  if (command === 'review') return

  function preflight() {
    if (!managesSkill) return file
    const target = targetFor(draft, project)
    if (command === 'enable' && stat(target)) throw Error('既存のSkillは上書きしません。')
    if (command === 'disable' && !read(target).equals(content)) {
      throw Error('内容が変わっているため削除しません。')
    }
    return target
  }
  const target = preflight()
  const action = {
    enable: 'プロジェクトの手動Skillを追加',
    disable: '手動Skillを取り除く（既に使った会話は変更しません）',
    delete: '草稿だけを削除（有効化済みのSkillは残ります）',
  }[command]
  console.log(action + '：', target)
  if (!await confirm(command + ' ' + skillName(draft))) return console.log('取り消しました。')
  directory(dirname(file))
  if (!read(file).equals(bytes) || preflight() !== target) throw Error('確認中に草稿または保存先が変わりました。')
  if (command === 'enable') install(target, content)
  else unlinkSync(target)
  console.log('完了：', target)
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error.code === 'EEXIST' ? '既存のファイルは上書きしません。' : error.message)
  process.exitCode = 1
}
