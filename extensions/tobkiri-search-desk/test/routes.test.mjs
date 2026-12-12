import assert from 'node:assert/strict'
import test from 'node:test'
import { classify, plan, choices } from '../src/routes.js'
import { prepare, act, ID } from '../src/actions.js'

test('local suggestion explains all four routes, explicit alternatives never ship a URL as text', () => {
  for (const [text, kind] of [
    ['https://github.com/deepseek-ai/deepseek-harness', 'url'], ['月面の写真', 'web'],
    ['月の満ち欠けはなぜ起きる？', 'ai'], ['今日の東京の天気は？', 'sources'], ['latest news?', 'sources'],
  ]) {
    const item = classify(text)
    assert.equal(item.kind, kind)
    assert(item.reason)
    for (const route of Object.keys(choices)) {
      const permitted = (kind === 'url') === (route === 'url')
      assert.equal(Boolean(plan(text, route, 'google')), permitted)
    }
  }
  assert.equal(classify('').kind, 'empty')
  assert.equal(plan('', 'web', 'google'), undefined)
  assert.equal(plan('海', 'fallback', 'google'), undefined)
  assert.deepEqual(plan(' HTTPS://EXAMPLE.COM ', 'url'), { route: 'url', host: 'example.com', href: 'https://example.com/' })
})

test('refuse unsafe URL forms before every route and never retain rejected content in a decision', () => {
  const invalid = [
    'javascript:alert(1)', 'file:///home', 'about:blank', '//example.com', 'http://example.com',
    'https://someone:demo@example.com', 'https://user@example.com', 'https://@example.com',
    'https://@example.com@github.com', 'https://%40example.com', 'https://example.com:443/',
    'https://example.com./', 'https://github.com.intranet', 'https://example.com/x?key=v',
    'https://example.com/%2F', 'https://example.com/a#fragment', 'https://example.com/a/../b',
    'https://example.com//example.com', 'https://example.com\\a', 'https://example.com/login',
    'https://example.com/share/id', 'https://localtest.me', 'https://example.local',
    'https://127.0.0.1', 'https://[::1]', 'https://2130706433', 'https://0x7f000001', 'https://127.1',
    'https://tauri.localhost', 'https://unknown.invalid', 'https://ｅxample.com', 'https：／／example.com',
    'localhost', 'intranet.local', 'open https://example.com', 'demo.test', 'demo。test',
    'foo：bar', '127.0.0.1', '127.1', '0x7f000001', 'foo\u200bbar', 'foo\u202ebar', 'a\nb', 'a'.repeat(241),
  ]
  for (const raw of invalid) {
    const item = classify(raw)
    assert.equal(item.kind, 'blocked', raw)
    assert.deepEqual(Object.keys(item).sort(), ['clear', 'kind', 'reason'])
    for (const route of Object.keys(choices)) assert.equal(plan(raw, route, 'google'), undefined)
  }
})

test('credential indicators clear rather than becoming queries or model drafts', () => {
  for (const raw of ['Bearer demo', 'api_key: demo', 'token=demo', 'sk-demo-not-valid', 'ghp_synthetic',
    'passcode demo', 'dummy@example.com', 'user＠host', 'トークン：仮', 'abcdef12345678xyz9',
    'sessionid:demo', 'xoxb-test', 'abc123456789', 'abc\u0000def', '秘密鍵 合成', 'auth demo']) {
    assert.equal(classify(raw).clear, true, raw)
    assert.equal(plan(raw, 'web', 'google'), undefined)
    assert.equal(plan(raw, 'ai'), undefined)
  }
})

test('no automatic search destination; one exact registered page and one encoded query only', () => {
  const text = '朝 + 宇宙？'
  for (const id of ['', undefined, 'https://example.com', 'other']) assert.equal(plan(text, 'web', id), undefined)
  const item = plan(text, 'web', 'google')
  const url = new URL(item.href)
  assert.equal(item.host, 'www.google.com')
  assert.equal(url.origin + url.pathname, 'https://www.google.com/search')
  assert.deepEqual(Array.from(url.searchParams), [['q', text]])
  assert(!item.prompt)
})

function fixture() {
  const id = 'session-fixture-01'
  const calls = [], opened = []
  const row = { id, retainedBy: { mainView: 1 }, running: false, blank: true }
  const sessions = { phase: 'ready', ids: [id], byId: { [id]: row } }
  const spaces = { phase: 'ready', state: 'idle', archivedSessionIds: [] }
  const generation = { id: 'generation-1' }
  const granted = { allowed: true, accepts: true, outcome: 'applied' }
  const binding = { sessionId: id, ctx: { get(name) {
    assert.equal(name, 'conversation')
    return { input: {
      for: ctx => ({ canInsertReferences: () => ctx === binding.ctx && granted.accepts }),
      requestDraftInitialization(target, options) {
        assert.equal(target, binding)
        calls.push(options)
        return granted.outcome
      },
    } }
  } } }
  const scope = {
    connection: { isLoopback: true, generation: { getSnapshot: () => generation } },
    sessions: { binding: key => key === id ? binding : undefined,
      list: { getSnapshot: () => sessions }, subagentAddress: () => undefined },
    workspaces: { list: { getSnapshot: () => spaces } },
    uiSession: { whenAccess(key, action, run) {
      assert.equal(key, id)
      assert.equal(action, 'session/prompt')
      return granted.allowed ? run() : () => {}
    } },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: ID }) }, selectPanel: panel => opened.push(panel) },
  }
  return { scope, row, spaces, sessions, granted, calls, opened, binding }
}
const query = 'なぜ？'
const draft = f => prepare(f.scope, query, 'ai', '', 100)
const apply = (f, preview) => act(f.scope, preview, query, 'ai', '', 150, assert.fail)

test('browser confirmation is one-shot, short-lived and revalidates text, provider and route', () => {
  const f = fixture(), open = (...args) => f.opened.push(args)
  const check = () => prepare(f.scope, query, 'web', 'google', 100)
  const accept = (snapshot, text = query, route = 'web', site = 'google', now = 120) =>
    act(f.scope, snapshot, text, route, site, now, open)
  assert.equal(accept(check(), '変更'), 'stale')
  assert.equal(accept(check(), query, 'ai'), 'stale')
  assert.equal(accept(check(), query, 'web', ''), 'stale')
  assert.equal(accept(check(), query, 'web', 'google', 60100), 'stale')
  assert.deepEqual(f.opened, [])
  const intent = check()
  assert.equal(accept(intent), 'requested')
  assert.equal(accept(intent), 'stale')
  assert.deepEqual(f.opened, [[intent.detail.href, '_blank', 'noopener,noreferrer']])
  assert.deepEqual(f.calls, [])
})

test('only the chosen empty composer receives the previewed prompt; no submit or overwrite', () => {
  for (const mode of ['ai', 'sources']) {
    const f = fixture()
    const next = prepare(f.scope, query, mode, '', 60)
    assert.deepEqual(f.calls, [])
    assert.equal(act(f.scope, next, query, mode, '', 70, assert.fail), 'prepared')
    assert.deepEqual(f.calls, [{ prompt: next.detail.prompt, whenDraftExists: 'keep' }])
    assert.equal(next.detail.prompt.includes('出典と確認日'), mode === 'sources')
    assert.deepEqual(f.opened, [null])
    assert.equal(apply(f, next), 'stale')
  }
})

test('no writes after workspace/session/permission/connection/panel changes', () => {
  const changes = [
    f => { f.scope.connection.isLoopback = false },
    f => { f.scope.connection.generation.getSnapshot = () => ({ id: 'generation-2' }) },
    f => { f.scope.layout.panelInfo.getSnapshot = () => ({ activePanelId: null }) },
    f => { f.sessions.ids = [] },
    f => { f.row.retainedBy.mainView = 0 },
    f => { f.row.blank = false },
    f => { f.row.origin = 'subagent' },
    f => { f.row.running = true },
    f => { f.spaces.archivedSessionIds.push(f.row.id) },
    f => { f.spaces.state = 'error' },
    f => { f.scope.sessions.binding = () => ({ ...f.binding }) },
    f => { f.granted.allowed = false },
  ]
  for (const change of changes) {
    const f = fixture(), proof = draft(f)
    change(f)
    assert.equal(apply(f, proof), 'stale')
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.opened, [])
  }
})

test('preserve an existing draft, reject an unavailable composer, never fall back', () => {
  for (const outcome of ['preserved', 'blocked', 'unexpected']) {
    const f = fixture()
    f.granted.outcome = outcome
    assert.equal(apply(f, draft(f)), outcome === 'preserved' ? 'preserved' : 'blocked')
    assert.deepEqual(f.opened, [])
  }
  const denied = fixture()
  denied.granted.accepts = false
  assert.equal(apply(denied, draft(denied)), 'blocked')
  assert.deepEqual(denied.calls, [])
})
