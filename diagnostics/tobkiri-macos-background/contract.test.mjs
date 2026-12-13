// Characterization tests, not an input provider or a safety attestation.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const { DSH_MODULES, DSH_SOURCE } = process.env
assert.ok(DSH_MODULES && DSH_SOURCE, 'Set DSH_MODULES and DSH_SOURCE as described in README.md')
const pkg = join(DSH_MODULES, '@deepseek-ai/dsh-cua')
const mac = join(DSH_SOURCE, 'packages/experimental/cua-macos')
function pinned(base, name, sha) {
  const bytes = readFileSync(join(base, name))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'Review upstream changes: ' + name)
  return bytes.toString('utf8')
}

assert.equal(JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version, '0.3.0-rc.1')
pinned(pkg, 'lib/protocol.js', '1e074ea52583bac6dc3d2ed6e1dc52198b134f9da9e0240ceaf648831db15bb1')
pinned(pkg, 'lib/api.js', '42b1168c94ca7d68d5f35cb304b55816c34a0650267369c953d15afcb9bcd59b')
const { Request, StateResult, ActionResult } = await import(pathToFileURL(join(pkg, 'lib/protocol.js')))
const { createCuaApi } = await import(pathToFileURL(join(pkg, 'lib/api.js')))

const appHandle = 'synthetic'
const windows = ['101', '202'].map(windowId => ({
  windowId, appName: 'Fixture', title: 'Untitled', bounds: { x: 0, y: 0, width: 500, height: 300 },
  isOnScreen: true, onCurrentSpace: true,
}))
const observation = (windowId, snapshotId, focusedWindowId = windowId) =>
  StateResult.parse({ appHandle, windowId, snapshotId, focusedWindowId, windows,
    truncated: false, tree: '1: AXButton "OK"' })

// No native client. The only dispatcher returns an allowlist of in-memory read results.
async function fixture(...states) {
  const reads = []
  const api = createCuaApi(async ({ method, params }) => {
    switch (method) {
      case 'getCapabilities': return {
        platform: 'macos', keyboard: ['app'], systemInput: false, appLevelAccessibility: true,
        permissions: { accessibility: true, screenRecording: false }, sessionLocked: null,
        coordinateSpace: 'screenshot-pixels', browser: false,
        methods: ['getCapabilities', 'getApp', 'getState', 'listActions'],
      }
      case 'getApp': return { appHandle, name: 'Fixture', running: true }
      case 'getState': {
        assert.equal(params.appHandle, appHandle)
        assert.ok(windows.some(w => w.windowId === params.windowId))
        assert.ok(states.length, 'unexpected read or automatic retry')
        return states.shift()
      }
      case 'listActions':
        reads.push(params)
        return []
      default: assert.fail('not a fixture read: ' + method)
    }
  })
  const app = await api.getApp('Fixture')
  return { a: await app.getWindow('101'), b: await app.getWindow('202'), reads }
}

test('window-scoped text: shared grammar is not a macOS capability (static Swift check)', () => {
  const schema = JSON.parse(pinned(mac, 'native/protocol.schema.json',
    '6de36d5f745aebcd660794575b47182a6906e06e7cfbc8caff0f5132b241b767'))
  const index = pinned(mac, 'src/index.ts',
    '09b65a413be3efbf501e84c15b1f51b00f1ae29679958f9d3c6571156ad306de')
  const admission = pinned(mac, 'native/Sources/CuaNative/RequestAdmission.swift',
    'a6be264877729e46674e0a41836830c12e26fe6b13cba42a6ebe81e3c2cfc8e5')
  const params = { appHandle, windowId: '101', text: '' } // schema data only; no dispatcher
  assert.equal(Request.safeParse({ method: 'typeText', params }).success, true)
  assert.equal(Request.safeParse({ method: 'typeText', params: { ...params, snapshotId: 'A1' } }).success, false)
  const grammar = schema.oneOf.find(row => row.properties.method.const === 'typeText').properties.params
  assert.deepEqual(Object.keys(grammar.properties).sort(), ['appHandle', 'text', 'windowId'])
  assert.deepEqual(grammar.required.slice().sort(), ['appHandle', 'text'])
  assert.match(index, /keyboard:\s*\['app'\]/)
  assert.match(admission, /usesAppKeyboard = \["typeText",.*\]\.contains\(request\.method\)\s+if usesAppKeyboard, values\["windowId"\] != nil \{\s+throw Self\.invalid/)
})

test('same app, identical tree: sibling read changes the snapshot paired with a read on A', async t => {
  const { a, b, reads } = await fixture(observation('101', 'A1'), observation('202', 'B1'), observation('101', 'A2'))
  const tree = await a.getAccessibilityTree()
  await a.listActions('1')
  assert.equal(await b.getAccessibilityTree(), tree)
  await a.listActions('1')
  assert.equal(await a.getAccessibilityTree(), tree)
  await a.listActions('1')
  const pairs = reads.map(({ windowId, snapshotId }) => [windowId, snapshotId])
  assert.deepEqual(pairs, [['101', 'A1'], ['101', 'B1'], ['101', 'A2']])
  t.diagnostic(JSON.stringify(pairs))
})

test('overlapping reads: an older completion can follow a newer observation on the same window', async t => {
  const old = Promise.withResolvers()
  const { a, reads } = await fixture(old.promise, observation('101', 'A2'), observation('101', 'A3'))
  const first = a.getAccessibilityTree()
  await a.getAccessibilityTree()
  await a.listActions('1')
  old.resolve(observation('101', 'A1'))
  await first
  await a.listActions('1')
  await a.getAccessibilityTree()
  await a.listActions('1')
  const ids = reads.map(row => row.snapshotId)
  assert.deepEqual(ids, ['A2', 'A1', 'A3'])
  t.diagnostic(JSON.stringify(ids))
})

test('foreign window or stale app handle reply: facade rejects and clears the previous observation', async () => {
  for (const wrong of [{ windowId: '202' }, { appHandle: 'another-generation' }]) {
    const { a, reads } = await fixture(observation('101', 'A1'), { ...observation('101', 'A2'), ...wrong })
    await a.getAccessibilityTree()
    await assert.rejects(a.getAccessibilityTree(), /another application or window/)
    await assert.rejects(a.listActions('1'), /Read getAccessibilityTree/)
    assert.deepEqual(reads, [])
  }
})

test('raw focus changes survive StateResult but a same-tree facade read does not expose them', async () => {
  const first = observation('101', 'A1')
  const second = observation('101', 'A2', '202')
  assert.notEqual(first.focusedWindowId, second.focusedWindowId)
  const { a } = await fixture(first, second)
  assert.equal(await a.getAccessibilityTree({ details: true }), await a.getAccessibilityTree({ details: true }))
})

test('no typed IME status; notices identify a window and a source, not composition', () => {
  const notices = pinned(mac, 'src/recent-activity.ts',
    'd59eeb4eba97afefafdd74a9d29cf455704a684d376acab54069268f3d7d3bc9')
  const fields = notices.match(/const Rows = z\.array\(z\.object\(\{([\s\S]+?)\}\)\.strict\(\)\)/)[1]
  assert.deepEqual([...fields.matchAll(/^\s*(\w+):/gm)].map(m => m[1]), ['appHandle', 'windowId', 'source'])
  assert.deepEqual(Object.keys(StateResult.shape).sort(), [
    'appHandle', 'focusedWindowId', 'hasUnreadableElements', 'snapshotId', 'tree', 'truncated', 'windowId', 'windows',
  ])
  // Synthetic annotation, not a field emitted by the provider.
  const raw = observation('101', 'A1')
  for (const hasMarkedText of [false, true]) assert.deepEqual(StateResult.parse({ ...raw, hasMarkedText }), raw)
})

test('dispatch does not imply an application effect or uninterrupted foreground ownership', () => {
  const worker = pinned(mac, 'native/Sources/CuaNative/AXWorker.swift',
    '18e7b92360c1be22d0e666655a2c5842e8aea8e5558aa2cd08a5c3b1d9b6660e')
  assert.match(worker, /static func change\(beforePID: Int32\?, beforeWindow: UInt32\?, afterPID: Int32\?, afterWindow: UInt32\?\)/)
  assert.deepEqual(Object.keys(ActionResult.shape).sort(), ['dispatched', 'foregroundChanged'])
  for (const sample of [{}, { foregroundChanged: null }, { foregroundChanged: false }, { foregroundChanged: true }]) {
    const result = { dispatched: true, ...sample }
    assert.deepEqual(ActionResult.parse(result), result)
  }
  assert.equal(ActionResult.safeParse({ foregroundChanged: false }).success, false)
  assert.deepEqual(ActionResult.parse({ dispatched: false }), { dispatched: false })
})
