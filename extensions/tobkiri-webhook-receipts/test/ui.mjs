// Offline browser: official module loader + SlotCore, in-memory wire frames.
// No HTTP listener, account login, user profile, adapters or external requests.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'esbuild-wasm'
import { catalog, fixture, sessions, spaces } from './fixture.mjs'

const base = join(process.env.DSH_SOURCE, 'packages', 'client')
const entry = file => JSON.stringify(join(base, file))
const code = await build({
  stdin: { resolveDir: process.cwd(), contents: [
    'import React from "react"; import {createRoot} from "react-dom/client";',
    'import {SlotCore} from ' + entry('ui-slots/src/client/index.ts'),
    'import {ClientModuleSystem} from ' + entry('modules/src/client/system.ts'),
    'import {parseDshClient,parseBootManifest} from ' + entry('modules/src/client/manifest.ts'),
    'window.runtime = {React,createRoot,SlotCore,ClientModuleSystem,parseDshClient,parseBootManifest}',
  ].join('\n') },
  define: { 'process.env.NODE_ENV': '"production"' },
  platform: 'browser', bundle: true, write: false, format: 'iife',
})
const manifest = JSON.parse(readFileSync('package.json'))
const bundle = readFileSync('lib/client.js', 'utf8')
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM,
  args: ['--disable-background-networking', '--disable-component-update'] })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', offline: true,
    viewport: { width: 380, height: 820 }, locale: 'ja-JP' })
  const failures = []
  page.on('pageerror', e => failures.push(e.message))
  await page.route('**/*', route => { failures.push('network'); return route.abort() })
  page.setDefaultTimeout(3500)
  await page.setContent(`<html lang="ja"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline'">
    <style>html,body,#app{height:100%;margin:0;color:#192625;font:14px sans-serif}</style><div id="app"></div></html>`)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  const start = await page.evaluate(async ({ manifest, bundle, frames, catalog, spaces }) => {
    const { ClientModuleSystem, SlotCore, parseBootManifest, parseDshClient, React, createRoot } = window.runtime
    const id = manifest.name, rev = 'fixture', url = '/local-fixture/client.js'
    const boot = parseBootManifest({ rev, entries: [{ id, rev, url, ...parseDshClient(id, manifest.dsh.client) }],
      batches: [{ rev, url, phase: 'application', entries: [id] }] })
    window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const system = new ClientModuleSystem({ manifest: boot, registrationTarget: window.__ModuleLoader__,
      bootstrapModule: { id: 'bootstrap', exports: {} }, staticModules: [{ id: 'react', factory: () => React }],
      loadBundle: async () => {
        const script = document.createElement('script')
        script.textContent = bundle
        document.head.appendChild(script)
      },
    })
    const plugin = await system.import(id + '/client')
    const slots = new SlotCore()
    slots.register({ name: 'root', children: {
      main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
    } }, () => null)
    const store = data => ({ data, getSnapshot() { return this.data }, subscribe() { return () => {} } })
    const listeners = new Set()
    window.reset = () => [...listeners].forEach(fn => fn())
    window.reads = []
    function mount(owner, isLoopback) {
      window.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner }
      plugin.apply({ inject: (_, apply) => apply({
        connection: { isLoopback }, slots: { inject: (_, f) => f(), register: slots.register.bind(slots) },
        sessions: { list: store(catalog) }, workspaces: { list: store(spaces) },
        remoteAccess: { whenAccess: (_, f) => [...f()] },
        uiSession: { whenAccess: (_, action, enter) => {
          if (action !== 'session/follow') throw Error('unexpected grant')
          enter()
          return () => {}
        } },
        on: (_, fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        remote: { session: { async *follow({ address, activate }) {
          if (activate !== false) throw Error('activation')
          window.reads.push(address.sessionId)
          yield frames[catalog.ids.indexOf(address.sessionId)]
          throw Error('not a passive snapshot')
        } } },
      }) })
    }
    mount(false, true)
    mount(true, false)
    if (slots.entriesOfSlot('main').length) throw Error('unauthorized mount')
    mount(true, true)
    const panel = slots.entriesOfSlot('main').find(e => e.options.key === id)
    createRoot(document.getElementById('app')).render(React.createElement(panel.component, panel.inject()))
    return { react: React.version, label: slots.entriesOfSlot('sidebar.panellist')[0].options.label() }
  }, { manifest, bundle, frames: [fixture(), fixture(1, 'error'), fixture(2, 'aborted'), fixture(3), fixture(4)], catalog, spaces })
  assert.equal(start.label, 'Webhook 受信記録')
  const picks = page.getByRole('checkbox')
  const button = name => page.getByRole('button', { name })
  await picks.first().waitFor()
  assert.equal(await button('選んだ記録を照合').isDisabled(), true)
  for (let i = 0; i < 4; ++i) await picks.nth(i).check()
  assert.ok(await picks.nth(4).isDisabled())
  await picks.nth(3).uncheck()
  assert.deepEqual(await page.evaluate(() => window.reads), [])
  await button('選んだ記録を照合').click()
  await page.getByText('ターン正常終了', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.reads), sessions.slice(0, 3))
  for (const title of ['ターン失敗', 'ターン取消', '識別子が重複']) assert.ok((await page.locator('body').innerText()).includes(title))
  assert.doesNotMatch(await page.locator('body').innerText(), /private-|opaque-/)
  assert.ok(await page.evaluate(() => document.querySelector('section').scrollWidth <= innerWidth))
  if (process.env.RECEIPT_SCREEN) await page.screenshot({ path: process.env.RECEIPT_SCREEN })
  await button('選択と結果を消す').click()
  assert.equal(await page.getByRole('listitem').count(), 0)
  await picks.nth(0).check()
  await button('選んだ記録を照合').click()
  await page.getByText('ターン正常終了', { exact: true }).waitFor()
  await page.evaluate(() => window.reset())
  await page.getByText(/再読み込みしてください/).waitFor()
  assert.equal(await page.getByRole('listitem').count(), 0)
  assert.deepEqual(failures, [])
  console.log('PASS offline Chromium', browser.version(), 'React', start.react,
    'official module loader + two slots; guest/remote skipped; 4-row limit; click-only; reset clears; network 0')
} finally {
  await browser.close()
}
