import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as host from '../lib/index.js'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))
const slot = 'sidebar.right.pane.tab'

// A small renderer for the actual Web entry. Exercise only the public UI;
// there is no test-only API for injecting responses into a Session.
function mount(language = 'en') {
  let bundle, definition, component, active
  const disposers = []
  const forbidden = () => assert.fail('unexpected host, persistence or transport access')
  const window = {
    navigator: { language }, __ModuleLoader__: { load: value => { bundle = value } },
    get localStorage() { return forbidden() }, get sessionStorage() { return forbidden() },
    fetch: forbidden, open: forbidden,
  }
  vm.runInNewContext(read('lib/client.js'), { window, fetch: forbidden })
  assert.equal(bundle.id, manifest.name)
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props, children: children.flat() }),
    useEffect() {},
    useRef: () => ({ current: null }),
    useReducer(reduce, seed, init) {
      const tab = active
      tab.state ??= init(seed)
      return [tab.state, action => { tab.state = reduce(tab.state, action) }]
    },
  }
  const plugin = bundle.factory(name => {
    assert.equal(name, 'react')
    return react
  })
  assert.equal(plugin.inject.length, 0)
  plugin.apply({ inject(names, callback) {
    assert.deepEqual([...names].sort(), ['sidebarRightTabs', 'slots'])
    callback({
      effect: fn => disposers.push(fn()),
      sidebarRightTabs: { register(def) { definition = def; return () => { definition = null } } },
      slots: {
        inject(name, fn) { assert.equal(name, slot); return fn() },
        register({ name, key }, body) {
          assert.equal(name, slot)
          assert.equal(key, manifest.name)
          component = body
          return () => { component = null }
        },
      },
    })
  } })
  function tab(sessionId) {
    const controller = new AbortController()
    const tab = { id: 'same-tab-id', signal: controller.signal, visible: true }
    function render() {
      active = tab
      const page = component({ useTabInfo: () => ({ tab }), sessionId })
      assert.equal(page.props.key, JSON.stringify([sessionId, tab.id]))
      return page.tag(page.props)
    }
    function nodes(tree) {
      return tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : []
    }
    const all = tag => nodes(render()).filter(node => node.tag === tag)
    const field = () => all('textarea')[0]?.props
    const edit = value => field().onChange({ target: { value } })
    function button(label) {
      const target = all('button').find(node => node.children[0] === label)
      assert.ok(target, 'missing button: ' + label)
      assert.equal(target.props.type, 'button')
      return target.props
    }
    function click(label) {
      const b = button(label)
      assert.equal(b.disabled, false)
      b.onClick()
    }
    return { render, all, field, edit, button, click, hide: hidden => { tab.visible = !hidden },
      close: () => controller.abort() }
  }
  return { tab, definition: () => definition, body: () => component,
    unload: () => disposers.reverse().forEach(drop => drop()) }
}

test('opt-in bundle registers only a disposable sidebar page; host is inert', () => {
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.match(read(manifest.dsh.bundle.patch), /- insert:\s+- id: tobkiri-human-mock\s+name: dsh-tobkiri-human-mock\s*$/)
  host.apply(new Proxy({}, { get() { assert.fail('host service access') } }))
  const plugin = mount('ja-JP')
  const def = plugin.definition()
  assert.equal(def.id, manifest.name)
  assert.equal(def.kind, 'tobkiri-human-mock')
  assert.equal(def.guide[0].title(), '手動の模擬会話')
  assert.equal(def.keepMounted, true)
  assert.equal(def.patterns, undefined)
  assert.equal(typeof plugin.body(), 'function')
  plugin.unload()
  assert.equal(plugin.definition(), null)
  assert.equal(plugin.body(), null)
})

test('scripted inputs alternate; command and markup are text, not actions or evidence', () => {
  const t = mount().tab('ordinary-session-id')
  const lines = ['/start example', 'A\nB', 'Approve?', '<img src="https://example.invalid/">']
  for (const [index, text] of lines.entries()) {
    const reply = index % 2 === 1
    assert.equal(t.field()['aria-label'], reply ? 'Mock reply · human' : 'Test user')
    t.edit(text)
    t.click(reply ? 'Add mock reply' : 'Add user message')
    assert.equal(t.field().value, '')
  }
  assert.equal(t.all('img').length + t.all('a').length + t.all('form').length, 0)
  t.edit('private draft')
  t.click('End & discard draft')
  assert.equal(t.field(), undefined)
  t.click('View local JSON')
  assert.equal(t.field().readOnly, true)
  const json = t.field().value
  assert.doesNotMatch(json, /ordinary-session-id|private draft/)
  assert.deepEqual(JSON.parse(json), {
    format: 'tobkiri-human-mock/1', simulation: true, eligibleForEvaluation: false, unanswered: false,
    entries: lines.map((text, index) => ({
      number: index + 1, source: index % 2 ? 'human-as-model' : 'test-user', block: { type: 'text', text },
    })),
  })
  t.click('Hide JSON')
  assert.equal(t.field(), undefined)
  t.click('Clear & start over')
  assert.equal(t.field()['aria-label'], 'Test user')
  assert.equal(t.all('strong').length, 1) // header only
})

test('same tab id under two session lifetimes has independent history and drafts', () => {
  const p = mount(), a = p.tab('a'), b = p.tab('b')
  a.edit('a only')
  a.click('Add user message')
  a.edit('pending human reply')
  a.hide(true)
  assert.equal(a.render(), null)
  assert.equal(b.field().value, '')
  b.edit('b only')
  b.click('Add user message')
  b.click('End rehearsal')
  b.click('View local JSON')
  assert.equal(JSON.parse(b.field().value).unanswered, true)
  assert.doesNotMatch(b.field().value, /a only|pending human reply/)
  a.hide(false)
  assert.equal(a.field().value, 'pending human reply')
  a.close()
  assert.equal(a.render(), null)
  assert.equal(p.tab('a').field().value, '')
})

test('invalid, duplicate, stale or aborted actions never switch to live chat', () => {
  const t = mount().tab('s')
  let stopped = 0
  t.field().onKeyDown({ key: 'Enter', stopPropagation: () => stopped++ })
  assert.equal(stopped, 1)
  for (const text of ['  \n', 'x'.repeat(8193)]) {
    t.edit(text)
    const add = t.button('Add user message')
    assert.equal(add.disabled, true)
    add.onClick()
    assert.equal(t.field().value, text)
    assert.equal(t.field()['aria-label'], 'Test user')
  }
  t.edit('first')
  const duplicate = t.button('Add user message').onClick
  duplicate()
  t.edit('reply')
  duplicate()
  assert.equal(t.field().value, 'reply')
  const stale = t.button('Add mock reply').onClick
  t.click('End & discard draft')
  stale()
  t.click('View local JSON')
  assert.equal(JSON.parse(t.field().value).entries.length, 1)
  t.close()
  stale()
  assert.equal(t.render(), null)
})

test('at the pair limit the transcript is still reviewable but no more turns run', () => {
  const t = mount().tab('s')
  for (let i = 0; i < 64; i++) {
    t.edit('question')
    t.click('Add user message')
    t.edit('answer')
    t.click('Add mock reply')
  }
  assert.equal(t.field(), undefined)
  t.click('View local JSON')
  assert.equal(JSON.parse(t.field().value).entries.length, 128)
})
