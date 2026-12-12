import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import contract from '../lib/client.cjs'
import * as host from '../lib/index.js'

const entry = fileURLToPath(new URL('../manage.mjs', import.meta.url))
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))
const raw = '<script>/not-a-command</script>\n---\nuser-invocable: false'
const name = 'tobkiri-fix-report'
const preview = '保存内容を確認'
const save = '無効のJSONを保存'
const cancel = '取り消して欄を消す'
const select = '選択中の訂正を取り込む'

function setup(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'corrections-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function project(dir) {
    const path = join(root, dir)
    mkdirSync(join(path, '.git'), { recursive: true })
    mkdirSync(join(path, '.dsh', 'skills'), { recursive: true })
    return path
  }
  const a = project('Project A')
  const b = project('Project B')
  const draft = { format: 'tobkiri-correction/1', enabled: false, correction: raw,
    source: 'メモだけ', project: a, name: 'report', when: '週報', rule: '日付の表記を揃える。' }
  const file = join(root, randomUUID() + contract.suffix)
  const skills = join(a, '.dsh', 'skills')
  const active = join(skills, name + '.md')
  function run(command, input = '', path = a) {
    const args = [entry, command, file]
    if (['enable', 'disable'].includes(command)) args.push('--project', path)
    return spawnSync(process.execPath, args, { encoding: 'utf8', input, timeout: 5000 })
  }
  return { root, a, b, draft, file, skills, active, run }
}

// Render the actual opt-in DSH registration and controls without a browser
// dependency. No Session or message surface is supplied to the plugin.
function editor() {
  let bundle, body, definition, selectionReads = 0
  const downloads = []
  const denied = () => assert.fail('unexpected storage, chat or transport access')
  const window = {
    __ModuleLoader__: { load: b => { bundle = b } }, crypto: { randomUUID },
    getSelection() { selectionReads++; return { rangeCount: 1, isCollapsed: false, toString: () => raw } },
    get localStorage() { return denied() }, get sessionStorage() { return denied() }, fetch: denied,
  }
  const blobs = new Map()
  const URL = {
    createObjectURL(blob) { const key = randomUUID(); blobs.set(key, blob); return key },
    revokeObjectURL(key) { blobs.delete(key) },
  }
  const document = { createElement(tag) {
    assert.equal(tag, 'a')
    return { click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }) } }
  } }
  vm.runInNewContext(read(manifest.exports['./client']), {
    window, document, URL, Blob, setTimeout: fn => fn(), fetch: denied,
  })
  assert.equal(bundle.id, manifest.name)
  let hooks, index
  const plugin = bundle.factory(key => {
    assert.equal(key, 'react')
    return {
      createElement: (tag, props, ...children) => ({ tag, props, children: children.flat() }),
      useEffect() {},
      useRef(value) { return hooks[index++] ??= { current: value } },
      useState(value) {
        const i = index++, state = hooks
        state[i] ??= typeof value === 'function' ? value() : value
        return [state[i], next => { state[i] = next }]
      },
    }
  })
  host.apply(new Proxy({}, { get: denied }))
  plugin.apply({ inject(keys, apply) {
    assert.deepEqual([...keys], ['slots', 'sidebarRightTabs'])
    apply({
      effect: fn => fn(), sidebarRightTabs: { register: def => { definition = def } },
      slots: { inject: (slot, fn) => fn(), register(options, component) {
        assert.equal(options.name, 'sidebar.right.pane.tab')
        assert.equal(options.key, manifest.name)
        body = component
      } },
    })
  } })
  assert.equal(definition.kind, 'tobkiri-correction-drafts')
  function tab(sessionId) {
    const state = [], controller = new AbortController()
    const tab = { id: 'one', signal: controller.signal, visible: true }
    function nodes(tree) {
      return typeof tree === 'object' && tree ? [tree, ...tree.children.flatMap(nodes)] : []
    }
    function render() {
      hooks = state; index = 0
      const view = body({ sessionId, useTabInfo: () => ({ tab }) })
      assert.equal(view.props.key, JSON.stringify([sessionId, tab.id]))
      return nodes(view.tag(view.props))
    }
    const button = label => render().find(c => c.tag === 'button' && c.children[0] === label)
    const click = label => button(label).props.onClick()
    const open = file => render().find(c => c.props?.type === 'file').props.onChange({ target: { files: [file] } })
    const fields = () => render().filter(c => c.props?.value !== undefined).map(c => c.props)
    const edit = (i, value) => fields()[i].onChange({ target: { value } })
    return { render, click, button, open, fields, edit, abort: () => controller.abort() }
  }
  return { tab, downloads, reads: () => selectionReads, blobs }
}

test('selection is explicit, review is inert, cancel and tab switches do not persist', t => {
  const { draft } = setup(t)
  const ui = editor(), a = ui.tab('A'), b = ui.tab('B')
  assert.equal(a.fields().length, 6)
  assert.equal(ui.reads(), 0)
  a.click(select)
  assert.equal(a.fields()[0].value, raw)
  assert.equal(ui.reads(), 1)
  assert.equal(b.fields()[0].value, '')
  Object.values(draft).slice(3).forEach((value, i) => a.edit(i + 1, value))
  assert(!a.button(save))
  a.click(preview)
  assert(a.button(save))
  assert(!a.render().some(c => c.tag === 'script' || c.props?.dangerouslySetInnerHTML))
  a.click(cancel)
  assert.equal(a.fields()[0].value, '')
  assert.equal(ui.downloads.length, 0)
})

test('saved browser JSON reopens for editing; new file, fresh review, no stale import', async t => {
  const { draft, file, run } = setup(t)
  const ui = editor(), tab = ui.tab('unrelated-session')
  tab.click(select)
  Object.values(draft).slice(3).forEach((value, i) => tab.edit(i + 1, value))
  tab.click(preview)
  tab.click(save)
  const first = ui.downloads[0]
  assert(first.name.endsWith(contract.suffix))
  const text = await first.blob.text()
  assert.deepEqual(JSON.parse(text), draft)
  writeFileSync(file, text, { flag: 'wx' })
  assert.equal(run('review').status, 0)
  tab.click(cancel)
  await tab.open({ name: first.name, size: first.blob.size, text: () => first.blob.text() })
  assert.equal(tab.fields()[0].value, raw)
  tab.edit(5, '修正済み')
  assert(!tab.button(save))
  tab.click(preview)
  tab.click(save)
  assert.notEqual(ui.downloads[1].name, first.name)
  assert.equal(JSON.parse(await ui.downloads[1].blob.text()).rule, '修正済み')
  assert.equal(await first.blob.text(), text)
  assert.equal(ui.blobs.size, 0)
  tab.click(cancel)
  const wait = Promise.withResolvers()
  const pending = tab.open({ name: first.name, size: 10, text: () => wait.promise })
  tab.click(cancel)
  wait.resolve(text)
  await pending
  assert.equal(tab.fields()[0].value, '')
})

test('review, wrong project, absent confirmation and cancellation do not activate', t => {
  const { draft, file, b, skills, run } = setup(t)
  writeFileSync(file, JSON.stringify(draft))
  const result = run('review')
  assert.equal(result.status, 0)
  assert.match(result.stdout, /メモだけ/)
  assert.match(result.stdout, /Project A/)
  assert.equal(run('enable', 'enable ' + name, b).status, 1)
  assert.match(run('enable', '').stdout, /取り消し/)
  assert.match(run('enable', 'yes\n').stdout, /取り消し/)
  assert.deepEqual(readdirSync(skills), [])
  assert.deepEqual(readdirSync(join(b, '.dsh', 'skills')), [])
})

test('promote only reviewed fields to user-only Skill; undo and delete are independent', t => {
  const { draft, file, b, skills, active, run } = setup(t)
  writeFileSync(file, JSON.stringify(draft))
  assert.equal(run('enable', 'enable ' + name).status, 0)
  assert.deepEqual(readdirSync(skills), [name + '.md'])
  const md = readFileSync(active, 'utf8')
  assert.equal(md, '---\nname: tobkiri-fix-report\ndescription: "週報"\ndisable-model-invocation: true\nuser-invocable: true\n---\n\n日付の表記を揃える。\n')
  assert.deepEqual(readdirSync(join(b, '.dsh', 'skills')), [])
  assert.equal(run('enable', 'enable ' + name).status, 1)
  assert.equal(readFileSync(active, 'utf8'), md)
  assert.equal(run('disable', 'disable ' + name).status, 0)
  assert(!existsSync(active))
  assert(existsSync(file))
  run('delete', 'no')
  assert(existsSync(file))
  assert.equal(run('delete', 'delete ' + name).status, 0)
  assert(!existsSync(file))
})

test('no overwrite or removal of unrelated flat or directory Skills', t => {
  const { draft, file, active, skills, run } = setup(t)
  writeFileSync(file, JSON.stringify(draft))
  writeFileSync(active, 'unrelated')
  assert.equal(run('enable', 'enable ' + name).status, 1)
  assert.equal(run('disable', 'disable ' + name).status, 1)
  assert.equal(readFileSync(active, 'utf8'), 'unrelated')
  rmSync(active)
  mkdirSync(join(skills, name))
  assert.equal(run('enable', 'enable ' + name).status, 1)
  assert(!existsSync(active))
})

test('refuse directory aliases, including a link to a second project', t => {
  const { root, b, draft, file, run } = setup(t)
  const alias = join(root, 'Link')
  symlinkSync(b, alias, 'junction')
  writeFileSync(file, JSON.stringify({ ...draft, project: alias }))
  assert.equal(run('enable', 'enable ' + name, alias).status, 1)
  assert.deepEqual(readdirSync(join(b, '.dsh', 'skills')), [])
})

test('invalid, excessive, secret-like or unexpected payloads cannot be reviewed', t => {
  const { draft } = setup(t)
  const invalid = [
    { correction: '' }, { source: 'test\nmore' }, { name: '../other' },
    { project: '/ok/../other' }, { project: 'relative' }, { when: '\n---\nenabled: true' },
    { enabled: true }, { history: ['private'] }, { correction: 'API_KEY=fake-value' },
    { rule: 'X'.repeat(2049) }, { rule: 'control\u001b' }, { source: '\u202eabc' },
  ]
  for (const patch of invalid) assert.throws(() => contract.parse(JSON.stringify({ ...draft, ...patch })))
  assert.throws(() => contract.parse('{'))
  const ui = editor(), tab = ui.tab('A')
  Object.values(draft).slice(2).forEach((value, i) => tab.edit(i, value))
  tab.edit(0, 'API_KEY=fake-value')
  tab.click(preview)
  assert(!tab.button(save))
  assert.equal(ui.downloads.length, 0)
})

test('changing the draft during confirmation invalidates approval', { timeout: 5000 }, async t => {
  const { draft, file, a, active } = setup(t)
  writeFileSync(file, JSON.stringify(draft))
  const child = spawn(process.execPath, [entry, 'enable', file, '--project', a])
  t.after(() => child.kill())
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    output += chunk
    if (output.includes('と入力してください。')) {
      output = ''
      writeFileSync(file, JSON.stringify({ ...draft, rule: '別の内容' }))
      child.stdin.end('enable ' + name + '\n')
    }
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, 1)
  assert(!existsSync(active))
})
