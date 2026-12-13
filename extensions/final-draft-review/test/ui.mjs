// Browser requests are intercepted and dispatched in-process to our synthetic
// profile's real Connection. No HTTP listener, provider or account is opened.
import { readFileSync } from 'node:fs'
import { fixture } from './profile.js'
import { path, namespace } from '../src/contract.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'esbuild-wasm'
import { chromium } from 'playwright-core'

const { CHROMIUM, DSH_SOURCE, SCREENSHOTS } = process.env
assert.ok(DSH_SOURCE, 'Set DSH_SOURCE to a trusted official DSH checkout (bb6cdc38).')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const source = file => JSON.stringify(join(DSH_SOURCE, 'packages/client', file + '.ts'))
const runtime = await build({
  bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ClientModuleSystem } from ${source('modules/src/client/system')}
    import { parseDshClient, parseBootManifest } from ${source('modules/src/client/manifest')}
    import { SlotCore } from ${source('ui-slots/src/client/index')}
    Object.assign(window, { React, createRoot, ClientModuleSystem, parseDshClient, parseBootManifest, SlotCore })
    window.__ModuleLoader__ = { load: registration => window.bundle = registration }
  ` },
})
const f = fixture()
const browser = await chromium.launch({ executablePath: CHROMIUM })
let app
try {
  app = await f.start()
  const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 1040 } })
  page.setDefaultTimeout(4000)
  const errors = [], requests = []
  page.on('pageerror', e => errors.push(e.message))
  await page.exposeFunction('save', async (name, patch, rev) => {
    assert.equal(name, namespace)
    assert.deepEqual(Object.keys(patch).sort(), ['action', 'mode', 'reviewer'])
    await app.update(name, patch, rev)
    return { ok: true, value: { ns: name } }
  })
  const host = 'https://fixture.invalid'
  await page.route('**/*', async route => {
    const request = route.request()
    if (request.url() === host + '/') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="ja"><meta charset="utf-8"><style>body{margin:20px auto;max-width:760px;font:15px system-ui;color:#243245}</style><div id="root"></div></html>',
    })
    if (request.url() !== host + path || request.method() !== 'POST') {
      errors.push('unexpected request')
      return route.abort()
    }
    const data = request.postDataJSON()
    requests.push(data)
    const response = await app.request(data, 'owner', request.headers()['x-tobkiri-review'] ?? '')
    return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() })
  })
  await page.goto(host)
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: pkg.exports['./client'] })
  await page.evaluate(async pkg => {
    const id = pkg.name, rev = '110', url = '/client.js'
    const manifest = parseBootManifest({
      rev, entries: [{ id, rev, url, ...parseDshClient(id, pkg.dsh.client) }],
      batches: [{ rev, url, phase: 'application', entries: [id] }],
    })
    const target = window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const system = new ClientModuleSystem({
      manifest, registrationTarget: target, bootstrapModule: { id: 'bootstrap', exports: {} },
      staticModules: [{ id: 'react', factory: () => React }], loadBundle: async () => target.load(window.bundle),
    })
    const plugin = await system.import(id + '/client')
    if (plugin.inject.length !== 0) throw Error('blocks client startup')
    const slots = new SlotCore()
    slots.register({ name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } } }, () => null)
    const f = window.f = { writable: true }
    const scope = {
      remote: { settings: { update: window.save } },
      remoteAccess: { whenAccess(action, cb) {
        if (action !== 'settings/describe') throw Error(action)
        f.open = () => {
          const dispose = cb()
          const entry = slots.entriesOfSlot('settings.section').find(entry => entry.options.id === id)
          const root = createRoot(document.getElementById('root'))
          f.render = () => root.render(React.createElement(entry.component, {
            useRemoteAccess: action => action !== 'settings/update' || f.writable,
          }))
          f.close = () => { root.unmount(); dispose() }
          f.render()
        }
      } },
      slots: { inject: (_, cb) => cb(), register: slots.register.bind(slots) },
    }
    plugin.apply({ inject: (_, cb) => cb(scope) })
    if (slots.entriesOfSlot('settings.section').length) throw Error('access not granted')
    f.open()
  }, pkg)
  const btn = name => page.getByRole('button', { name, exact: true })
  const load = btn('このプロファイルの設定を開く')
  await load.waitFor()
  assert.equal(requests.length, 0)
  await load.click()
  await page.getByLabel('モード').selectOption('block')
  await page.getByLabel('対象操作').selectOption('both')
  await btn('設定を保存').click()
  await btn('送信内容を確認').waitFor()
  await page.evaluate(() => { f.close(); f.open() })
  await load.click()
  await page.getByLabel('今回の操作').selectOption('publish')
  await page.getByLabel('対象・宛先の呼称').fill('公開版の更新案内')
  await page.getByLabel('原稿本文').fill('新しい設定画面は、どの端末でも必ず動作します。')
  await btn('送信内容を確認').click()
  const submit = btn('1回だけレビューを依頼')
  await submit.waitFor()
  await page.getByText('プレビューです。原稿はまだモデルに送っていません。').waitFor()
  assert.equal(await submit.isDisabled(), true)
  assert.equal(f.calls.length, 0)
  assert.doesNotMatch(JSON.stringify(requests), /設定画面|更新案内/)
  await page.getByRole('checkbox').check()
  await submit.evaluate(button => button.click())
  assert.equal(f.calls.length, 0)
  assert.equal(await page.getByLabel('原稿本文').isDisabled(), true)
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'consent.png'), fullPage: true })
  await submit.click()
  const status = page.getByRole('status')
  await status.getByText('修正提案あり').waitFor()
  assert.equal(await btn('結果を閉じて原稿に戻る').count(), 1)
  assert.equal(f.calls.length, 1)
  assert.ok(f.calls[0].messages[0].content[0].text.includes('更新案内'))
  assert.match(await status.innerText(), /「必ず」を裏付ける/)
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'findings.png'), fullPage: true })
  await btn('指摘を確認する（要修正のまま）').click()
  await status.getByText('要修正。', { exact: false }).waitFor()
  await btn('原稿に戻る').click()
  await page.getByLabel('原稿本文').fill('合成データで確認しました。')
  assert.equal(await status.count(), 0)
  await btn('送信内容を確認').click()
  await submit.waitFor()
  assert.equal(await page.getByRole('checkbox').isChecked(), false)
  await btn('取り消して原稿に戻る').click()
  await page.evaluate(() => { f.writable = false; f.render() })
  await page.getByText('設定は読み取り専用です。').waitFor()
  assert.equal(await btn('設定を保存').count(), 0)
  assert.equal(f.calls.length, 1)
  assert.equal(requests.filter(x => x.op === 'review').length, 1)
  await page.evaluate(() => f.close())
  assert.deepEqual(errors, [])
  console.log('PASS: official Web module / settings slot + Host route / Loader / LLM, opt-in, review, human read, cancel; 1 synthetic call, 0 external requests')
} finally {
  await browser.close()
  await app?.stop()
  f.cleanup()
}
