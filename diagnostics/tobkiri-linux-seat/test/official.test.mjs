// Closed object-facade contract. The fake dispatcher below is not a DSH tool,
// registered provider, OS consent grant or Linux desktop.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { diagnose } from '../lib/report.mjs'
import { evidence, matchesImage, withDummy } from '../lib/dummy.mjs'

const root = process.env.DSH_MODULES
const report = diagnose(process.platform, root)
for (const checks of Object.values(report.packageChecks)) assert.deepEqual(checks, ['pinned', 'pinned'])
const dir = join(root, '@deepseek-ai/dsh-cua/lib')
const apiFile = join(dir, 'api.js')
assert.equal(createHash('sha256').update(readFileSync(apiFile)).digest('hex'),
  '42b1168c94ca7d68d5f35cb304b55816c34a0650267369c953d15afcb9bcd59b')
const { createCuaApi } = await import(pathToFileURL(apiFile))
const { CuaAccess } = await import(pathToFileURL(join(dir, 'index.js')))

test('pinned CUA system permission parser requires darwin or windows, not a Linux seat', async () => {
  const observe = platform => CuaAccess.prototype.systemStatus.call({
    async control(method, params) {
      assert.equal(method, 'permissionStatus')
      assert.deepEqual(params, {})
      return { platform, helper: { pid: 1 }, parent: { pid: 1 }, accessibility: false,
        screenRecording: false, sessionLocked: null, captureAvailable: false, elevated: false }
    },
  })
  for (const platform of ['darwin', 'windows']) assert.equal((await observe(platform)).platform, platform)
  await assert.rejects(observe('linux'), { name: 'ZodError' })
  assert.equal(report.exclusiveSeat, 'provider-name-only')
  assert.equal(report.linuxSeat, 'not-established')
})

test('actual CUA object calls over fixed in-process frames; no app-wide, system, stale or unselected input', async () => {
  let oldWindow
  const trial = await withDummy('sdl-dummy', new AbortController().signal, async ({ target, request }) => {
    const selector = 'synthetic-pad'
    const appHandle = target.generation
    const windowId = String(target.window)
    let observed, receipt
    const images = new Map()
    const api = createCuaApi(async ({ method, params }) => {
      if (method === 'getCapabilities') return {
        platform: 'fixture', permissions: { accessibility: false, screenRecording: false },
        appLevelAccessibility: false, systemInput: false, keyboard: ['window'], sessionLocked: null,
        methods: ['getApp', 'listWindows', 'screenshot', 'click', 'typeText'],
        coordinateSpace: 'screenshot-pixels', browser: false,
      }
      if (method === 'getApp' && params.selector === selector) return { appHandle, name: selector, running: true }
      if (params.appHandle !== appHandle) throw Error('unselected-app')
      if (method === 'listWindows') return [{ windowId, appName: selector, title: 'Fixture',
        bounds: { x: 0, y: 0, width: 32, height: 16 }, isOnScreen: false, onCurrentSpace: null }]
      if (params.windowId !== windowId) throw Error('unselected-window')
      if (method === 'screenshot') {
        observed = await request(target, 'frame')
        const attachmentId = 'fixture-' + observed.revision
        images.set(attachmentId, observed)
        // Object binding shape only. No file, attachment service or model.
        return { attachmentId, path: 'memory:' + attachmentId, width: 32, height: 16 }
      }
      const click = method === 'click' && params.x === 8 && params.y === 8 &&
        params.mouseButton === 'left' && params.clickCount === 1 && Object.keys(params).length === 6
      const input = method === 'typeText' && params.text === 'OK' && Object.keys(params).length === 3
      if (!(click || input)) throw Error('not-a-fixture-action')
      receipt = await request(target, click ? 'click' : 'text', observed)
      observed = undefined
      return { dispatched: true }
    })
    await assert.rejects(api.getApp('other'), /unselected-app/)
    const app = await api.getApp(selector)
    await assert.rejects(app.typeText('OK'), /not supported/)
    const other = await app.getWindow('other')
    await assert.rejects(other.getScreenshot(), /unselected-window/)
    const [entry] = await app.getWindows()
    const surface = await app.getWindow(entry.windowId)
    oldWindow = surface
    const capture = async () => images.get((await surface.getScreenshot()).attachmentId)
    await assert.rejects(surface.click([8, 8]), /stale-observation/)
    const empty = await capture()
    assert.ok(matchesImage(empty, 'empty'))
    await assert.rejects(surface.click([8, 8], { useSystemInput: true }), /not accepted/)
    await assert.rejects(surface.click([9, 8]), /not-a-fixture-action/)
    assert.deepEqual(await surface.click([8, 8]), { dispatched: true })
    await assert.rejects(surface.typeText('OK'), /stale-observation/)
    const focus = await capture()
    assert.ok(evidence(empty, receipt, focus, 'focus').postconditionVerified)
    await assert.rejects(surface.typeText('different'), /not-a-fixture-action/)
    assert.deepEqual(await surface.typeText('OK'), { dispatched: true })
    const last = await capture()
    assert.ok(evidence(focus, receipt, last, 'OK').postconditionVerified)
    images.clear()
  })
  assert.equal(trial.fixtureReleased, true)
  await assert.rejects(oldWindow.getScreenshot(), /closed/)
})
