// Real DSH web module loader, slot registry and React. The Remote and owner
// access source are synthetic; this never connects to a DSH profile.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
    import { fixture } from './test/fixture.js'
    import { ClientModuleSystem } from ${source('modules/src/client/system')}
    import { parseDshClient, parseBootManifest } from ${source('modules/src/client/manifest')}
    import { SlotCore } from ${source('ui-slots/src/client/index')}
    Object.assign(window, { React, createRoot, fixture, ClientModuleSystem, parseDshClient, parseBootManifest, SlotCore })
    window.__ModuleLoader__ = { load: registration => window.bundle = registration }
  ` },
})
const dir = mkdtempSync(join(tmpdir(), 'preset-rule-preview-'))
const pageFile = join(dir, 'fixture.html')
writeFileSync(pageFile, '<!doctype html><html lang="ja"><meta charset="utf-8"><style>body{margin:24px auto;max-width:760px;font-family:system-ui;color:#243245}</style><div id="root"></div></html>')
const browser = await chromium.launch({ executablePath: CHROMIUM })
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 1030 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', r => { if (r.url() !== pathToFileURL(pageFile).href) errors.push('unexpected request') })
  await page.goto(pathToFileURL(pageFile).href)
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: pkg.exports['./client'] })
  await page.evaluate(async pkg => {
    const id = pkg.name, rev = '113', url = '/client.js'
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
    const f = window.f = fixture()
    const scope = {
      remote: f.remote,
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
    if (slots.entriesOfSlot('settings.section').length || f.calls.length) throw Error('access not granted')
    f.open()
  }, pkg)
  const btn = name => page.getByRole('button', { name, exact: true })
  const load = btn('このプロファイルのルールを開く')
  await load.waitFor()
  assert.equal(await page.evaluate(() => f.calls.length), 0)
  await load.click()
  await page.getByLabel('ルール名').fill('画面設計')
  await page.getByLabel('照合する文字列').fill('画面')
  await page.getByLabel('登録プリセット').selectOption('chat')
  await btn('保存して有効化').click()
  await btn('無効化').waitFor()
  await page.evaluate(() => { f.close(); f.open() })
  await load.click()
  await btn('無効化').waitFor()
  const input = page.getByLabel('サンプル入力', { exact: false })
  const check = btn('実行せずに確認')
  await input.fill('最初に開く画面を設計')
  await check.click()
  const result = page.getByRole('status')
  await result.getByText('推薦候補が 1 件あります').waitFor()
  assert.match(await result.innerText(), /fixture \/ demo-model/)
  assert.match(await result.innerText(), /web/)
  assert.match(await result.innerText(), /採用されたプリセットは未確認/)
  assert.doesNotMatch(await result.innerText(), /private|dummy|conditional|disabled/)
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'preset-preview.png'), fullPage: true })
  const chooser = page.getByLabel('登録プリセット')
  await chooser.selectOption('chat')
  await check.click()
  await result.getByText('推薦候補が 1 件あります').waitFor()
  await chooser.selectOption('')
  assert.equal(await result.count(), 0)
  await btn('編集').click()
  await page.getByLabel('照合する文字列').fill('検索')
  await btn('保存して有効化').click()
  await check.click()
  await result.getByText('一致する有効なルールはありません').waitFor()
  await input.fill('検索')
  await page.evaluate(() => { f.declaration += 'edited' })
  await check.click()
  await result.getByText('候補を利用できません').waitFor()
  await btn('無効化').click()
  await page.locator('summary').click()
  await page.getByText('無効 ·', { exact: false }).first().waitFor()
  assert.equal(await page.evaluate(() => f.writes.length), 3)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(f.calls)), /最初に開く画面を設計|forbidden/)
  await page.evaluate(() => { f.writable = false; f.render() })
  await page.getByText('読み取り専用です。保存や無効化はできません。').waitFor()
  assert.equal(await btn('保存して有効化').count(), 0)
  await page.evaluate(() => f.close())
  assert.deepEqual(errors, [])
  console.log('PASS: DSH client loader + settings slot, opt-in, save / remount / preview / edit / unavailable / disable / read-only; fixture Peer only')
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
