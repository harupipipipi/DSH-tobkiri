// Offline production-bundle smoke: real DSH module loader + SlotCore and real
// React. The scheduling Peer and Cordis lifecycle are fixtures, never a Host.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild-wasm'
import { chromium } from 'playwright-core'

const { CHROMIUM, DSH_SOURCE, SCREENSHOTS } = process.env
assert.ok(DSH_SOURCE, 'Set DSH_SOURCE to a trusted local DeepSeek Harness checkout (bb6cdc38).')
const pkg = JSON.parse(readFileSync('package.json'))
const path = p => JSON.stringify(join(DSH_SOURCE, 'packages/client', p + '.ts'))
const runtime = await build({
  bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ClientModuleSystem } from ${path('modules/src/client/system')}
    import { parseDshClient, parseBootManifest } from ${path('modules/src/client/manifest')}
    import { SlotCore } from ${path('ui-slots/src/client/index')}
    Object.assign(window, { React, createRoot, ClientModuleSystem, parseDshClient, parseBootManifest, SlotCore })
    window.__ModuleLoader__ = { load: registration => window.entry = registration }
  ` },
})

const browser = await chromium.launch({ executablePath: CHROMIUM })
try {
  const page = await browser.newPage({ timezoneId: 'America/New_York', viewport: { width: 1060, height: 720 } })
  page.setDefaultTimeout(3000)
  const errors = []
  await page.route('**/*', r => { errors.push(r.request().url()); return r.abort() })
  page.on('pageerror', e => { errors.push(e.message); console.error(e) })
  await page.clock.setFixedTime(new Date('2028-02-29T15:00:00Z'))
  await page.setContent('<!doctype html><html lang="ja"><style>body{margin:0}#root{height:100vh}</style><div id="root"></div></html>')
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: pkg.exports['./client'] })
  await page.evaluate(async pkg => {
    const id = pkg.name, rev = '60', url = '/client.js'
    const declaration = parseDshClient(id, pkg.dsh.client)
    const manifest = parseBootManifest({ rev, entries: [{ id, rev, url, ...declaration }],
      batches: [{ rev, url, phase: 'application', entries: [id] }] })
    const target = window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const loader = new ClientModuleSystem({ manifest, registrationTarget: target,
      bootstrapModule: { id: 'bootstrap', exports: {} }, staticModules: [{ id: 'react', factory: () => React }],
      loadBundle: async () => target.load(window.entry) })
    const plugin = await loader.import(id + '/client')
    const core = new SlotCore()
    core.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' } } }, () => null)
    core.register({ name: 'main', key: 'schedules' }, () => null)
    const rows = [{ id: 'fixture', status: 'active', kind: 'rrule', title: '市場の確認', prompt: '旧指示',
      rrule: 'DTSTART;TZID=America/New_York:20280229T130000\nRRULE:FREQ=DAILY', scheduledAt: '2028-02-29T18:00:00.000Z' }]
    const subscriptions = new Map()
    const on = (name, cb) => { subscriptions.set(name, cb); return () => subscriptions.delete(name) }
    const events = window.fixture = { rows, calls: [], reads: 0, access: false, emit: key => subscriptions.get(key)() }
    const scope = {
      slots: { inject: (_, cb) => cb(), register: core.register.bind(core), entries: core.entries.bind(core) },
      remoteAccess: { whenAccess(action, cb) {
        if (action !== 'schedule/catalog') throw Error(action)
        events.enable = () => { events.disposers = [...cb()] }
      } },
      remote: { $on: on, schedule: {
        catalog: async () => {
          events.reads++
          const answer = { ok: true, value: structuredClone(rows) }
          if (events.delay) { events.delay = false; await new Promise(resolve => { events.release = resolve }) }
          return answer
        },
        create: async request => {
          if (!events.access) throw Error('unapproved')
          events.calls.push(request)
          if (events.unknown) throw Error('transport unavailable')
          const task = { ...request, id: 'new', kind: 'at', status: 'active', scheduledAt: request.timing.at }
          rows.push(task)
          events.emit('schedule/changed')
          return { ok: true, value: task }
        },
      } }, on, layout: { selectPanel: name => { events.opened = name } },
    }
    plugin.apply({ inject: (_, cb) => cb(scope) })
    if (core.entries('main').length !== 1 || events.reads) throw Error('catalog read before access')
    events.enable()
    const panel = core.entriesOfSlot('main').find(e => e.options.key === id)
    if (core.entries('sidebar.panellist')[0].options.id !== id) throw Error('sidebar mismatch')
    const root = createRoot(document.querySelector('#root'))
    events.render = () => root.render(React.createElement(panel.component, {
      ...panel.inject(), useRemoteAccess: action => action === 'schedule/create' && events.access }))
    events.dispose = () => {
      root.unmount()
      events.disposers.reverse().forEach(fn => fn())
      return [subscriptions.size, core.entries('main').length, core.entries('sidebar.panellist').length]
    }
    events.render()
  }, pkg)

  const button = name => page.getByRole('button', { name, exact: true })
  const day = name => page.getByRole('gridcell', { name })
  const create = button('この日に予定を作成')
  const selected = day('2028年2月29日、今日、選択中、予定1件')
  await selected.waitFor()
  assert.equal(await create.count(), 0)
  await button('13:00 市場の確認').click()
  await page.getByText('旧指示', { exact: true }).waitFor()
  await page.evaluate(() => { fixture.delay = true; fixture.emit('schedule/changed')
    fixture.rows[0].prompt = '一覧で編集'; fixture.emit('schedule/changed'); fixture.release() })
  await page.getByText('一覧で編集', { exact: true }).waitFor()
  await button('予定一覧').click()
  assert.equal(await page.evaluate(() => fixture.opened), 'schedules')
  await page.evaluate(() => { fixture.access = true; fixture.render() })
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'month.png') })
  await selected.press('ArrowRight')
  await day('2028年3月1日、予定1件').waitFor()
  await page.keyboard.press('Enter')
  await day('2028年3月1日、選択中、予定1件').waitFor()
  assert.equal(await page.locator('[aria-current=date]').count(), 0)
  await button('前の月').click()
  await button('今日').click()
  await selected.waitFor()
  await button('次の月').click()
  await day('2028年3月12日、').click()
  await create.click()
  await page.getByLabel('予定名').fill('時差テスト')
  await page.getByLabel('実行する指示').fill('架空の指示')
  const time = page.getByLabel('時刻（America/New_York）')
  await time.fill('02:30')
  await page.getByRole('alert').waitFor()
  assert.ok(await button('内容を確認').isDisabled())
  await time.press('Escape')
  assert.equal(await create.evaluate(el => el === document.activeElement), true)
  for (let i = 0; i < 8; i++) await button('次の月').click()
  await day('2028年11月5日、').click()
  await page.setViewportSize({ width: 360, height: 640 })
  await create.click()
  await page.getByLabel('予定名').fill('重複時刻を選ぶ')
  await page.getByLabel('実行する指示').fill('テスト用メモ')
  await time.fill('01:30')
  assert.ok(await button('内容を確認').isDisabled())
  await page.getByRole('radio', { name: /2回目/ }).check()
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'mobile.png') })
  assert.ok(await page.locator('.tobkiri-month').evaluate(el => el.scrollWidth <= el.clientWidth))
  await button('内容を確認').click()
  assert.equal(await page.evaluate(() => fixture.calls.length), 0)
  await button('この内容で作成').click()
  await button('01:30 UTC-05:00 重複時刻を選ぶ').waitFor()
  assert.deepEqual(await page.evaluate(() => fixture.calls), [{
    title: '重複時刻を選ぶ', prompt: 'テスト用メモ', target: { kind: 'new_once' },
    timing: { kind: 'at', at: '2028-11-05T06:30:00.000Z' },
  }])
  await page.evaluate(() => { fixture.rows.length = 0; fixture.emit('connection/reset') })
  await day('2028年11月5日、選択中、予定なし').waitFor()
  // A lost response is not a rejected write. Do not offer a blind retry.
  await page.evaluate(() => { fixture.unknown = true })
  await create.click()
  await page.getByLabel('予定名').fill('通信途絶')
  await page.getByLabel('実行する指示').fill('架空の指示')
  await time.fill('12:00')
  await button('内容を確認').click()
  await button('この内容で作成').click()
  await page.getByText(/作成結果を確認できません/).waitFor()
  assert.equal(await button('この内容で作成').count(), 0)
  assert.equal(await page.evaluate(() => fixture.calls.length), 2)
  await page.evaluate(() => { fixture.access = false; fixture.render() })
  await page.getByText(/作成結果を確認できません/).waitFor({ state: 'hidden' })
  assert.equal(await create.count(), 0)
  assert.deepEqual(await page.evaluate(() => fixture.dispose()), [0, 1, 0])
  assert.deepEqual(errors, [])
  console.log('DSH ClientModuleSystem + SlotCore, edit/readback, keys, access, DST, confirmed fixture write, no blind retry, reset, offline: PASS')
} finally { await browser.close() }
