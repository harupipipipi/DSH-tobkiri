// Offline browser: official module loader + SlotCore, manually specified synthetic sites only.
// No HTTP listener, account login, user profile, adapters or external requests.
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'esbuild-wasm'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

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
const dir = mkdtempSync(join(tmpdir(), 'target-check-'))
try {
  const page = await browser.newPage({ serviceWorkers: 'block', offline: true,
    viewport: { width: 380, height: 820 }, locale: 'ja-JP' })
  const failures = []
  page.on('pageerror', e => failures.push(e.message))
  await page.route('**/*', route => {
    if (route.request().url() === pathToFileURL(html).href) return route.continue()
    failures.push('unexpected request')
    return route.abort()
  })
  page.setDefaultTimeout(3500)
  const html = join(dir, 'empty.html')
  writeFileSync(html, `<html lang="ja"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline'">
    <style>html,body,#app{height:100%;margin:0;color:#192625;font:14px sans-serif}</style><div id="app"></div></html>`)
  await page.goto(pathToFileURL(html).href)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  const start = await page.evaluate(async ({ manifest, bundle }) => {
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
    const listeners = new Set()
    window.reset = () => [...listeners].forEach(fn => fn())
    function mount(owner, isLoopback) {
      window.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner }
      plugin.apply({ inject: (_, apply) => apply({
        connection: { isLoopback }, slots: { inject: (_, f) => f(), register: slots.register.bind(slots) },
        on: (_, fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      }) })
    }
    mount(false, true)
    mount(true, false)
    if (slots.entriesOfSlot('main').length) throw Error('unauthorized mount')
    mount(true, true)
    const panel = slots.entriesOfSlot('main').find(e => e.options.key === id)
    createRoot(document.getElementById('app')).render(React.createElement(panel.component, panel.inject()))
    return { react: React.version, label: slots.entriesOfSlot('sidebar.panellist')[0].options.label() }
  }, { manifest, bundle })
  assert.equal(start.label, 'ブラウザーの対象比較')
  const button = name => page.getByRole('button', { name })
  const inspect = button('入力した条件を比較')
  const text = () => page.locator('section').innerText()
  const base = page.getByLabel(/基準にしたいオリジン/)
  const sites = page.getByLabel(/利用候補/)
  const select = (label, value) => page.getByLabel(label).selectOption(value)
  const fits = () => page.evaluate(() => [...document.querySelectorAll('section, label, li, input, textarea')]
    .every(node => node.scrollWidth <= node.clientWidth + 1))
  await inspect.waitFor()
  assert.match(await text(), /実際の接続や停止はできません/)
  assert.equal(await base.inputValue(), '')
  assert.equal(await sites.inputValue(), '')
  assert.deepEqual(await page.locator('select').evaluateAll(all => all.map(item => item.value)), ['', '', '', ''])
  await inspect.click()
  await page.getByRole('alert').waitFor()
  const ref = 'https://docs.example.invalid'
  await select(/比較する方式/, 'devtools')
  await select(/ログインの希望/, 'clean')
  await select(/想定する端末/, 'local')
  await select(/必要な止め方/, 'pause')
  await base.fill(ref + '\n' + 'other.invalid')
  assert.equal(await base.inputValue(), '')
  await base.fill(ref)
  await sites.fill([ref + ':443', ref + ':8443', 'https://sub.docs.example.invalid', 'https://other.invalid'].join('\n'))
  assert.equal(await page.getByRole('listitem').count(), 0)
  await inspect.click()
  await page.getByText('範囲外の候補を外してください').waitFor()
  for (const phrase of ['範囲外 3 行', '子ドメインは別', '別のホスト', 'ポートが異なる', '新規隔離と比較', '自動再接続']) {
    assert.ok((await text()).includes(phrase), phrase)
  }
  assert.equal(await fits(), true)
  await page.setViewportSize({ width: 1040, height: 1370 })
  assert.equal(await fits(), true)
  if (process.env.TARGETS_SCREEN) await page.screenshot({ path: process.env.TARGETS_SCREEN })
  await button('範囲外の行を入力欄から外す').click()
  assert.equal(await sites.inputValue(), ref + ':443')
  assert.equal(await base.inputValue(), ref)
  assert.equal(await page.getByRole('listitem').count(), 0)
  await inspect.click()
  assert.match(await text(), /方式または条件を見直し/)
  await select(/比較する方式/, 'isolated')
  await select(/必要な止め方/, 'close')
  await inspect.click()
  assert.match(await text(), /実効範囲は未確認/)
  assert.match(await text(), /ターン終了だけではありません/)
  await select(/比較する方式/, 'stagehand')
  await select(/ログインの希望/, 'existing')
  await select(/必要な止め方/, 'cancel')
  await inspect.click()
  assert.match(await text(), /取消待ちの間も処理や推論/)
  await select(/比較する方式/, 'app')
  await select(/必要な止め方/, 'revoke')
  await inspect.click()
  assert.match(await text(), /記憶したアプリの許可/)
  await sites.fill(ref + '/private?hidden=fixture')
  assert.equal(await sites.inputValue(), '')
  assert.equal(await page.getByRole('listitem').count(), 0)
  assert.doesNotMatch(await text(), /private|hidden|接続済み|接続可能|許可済み/)
  await button('入力と結果を消す').click()
  assert.equal(await base.inputValue(), '')
  assert.equal(await sites.inputValue(), '')
  assert.equal(await page.locator('section a, section img, section iframe, form').count(), 0)
  await base.fill(ref)
  await page.evaluate(() => window.reset())
  await page.getByText(/再読み込みしてください/).waitFor()
  assert.equal(await page.locator('select, textarea, input, li').count(), 0)
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
  assert.deepEqual(failures, [])
  console.log('PASS disposable offline Chromium', browser.version(), 'React', start.react,
    'official module + two slots; guest/remote skipped; origin comparison and narrowing; mismatch, stop types, clear/reset; 380/1040px; network 0')
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
