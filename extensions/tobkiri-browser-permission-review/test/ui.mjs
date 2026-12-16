// Offline browser: official module loader + SlotCore, synthetic files only.
// No HTTP listener, account login, user profile, adapters or external requests.
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'esbuild-wasm'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const base = join(process.env.DSH_SOURCE, 'packages', 'client')
const entry = file => JSON.stringify(join(base, file))
const manifest = JSON.parse(readFileSync('package.json'))
const require = createRequire(import.meta.url)
let officialReact
try {
  for (const name of ['react', 'react-dom']) {
    assert.equal(require(name + '/package.json').version, manifest.devDependencies[name])
  }
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || !process.env.DSH_MODULES) throw error
  // The offline official prefix can supply the real browser React assets
  // when the dev React tarballs are not cached. No fake React renderer.
  const id = '@deepseek-ai/dsh-client-ui-react'
  const root = join(process.env.DSH_MODULES, id)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.3.0-rc.1')
  officialReact = {
    id, client: pkg.dsh.client,
    scripts: Object.fromEntries([
      'client.js', 'client.rolldown-runtime.js', 'client.react.js', 'client.react-jsx-runtime.js',
      'client.react-dom.js', 'client.react-dom-client.js', 'client.react-virtual.js',
    ].map(file => [file, readFileSync(join(root, 'lib', file), 'utf8')])),
  }
}
const code = await build({
  stdin: { resolveDir: process.cwd(), contents: [
    ...(officialReact ? [] : ['import React from "react"; import {createRoot} from "react-dom/client";']),
    'import {SlotCore} from ' + entry('ui-slots/src/client/index.ts'),
    'import {ClientModuleSystem} from ' + entry('modules/src/client/system.ts'),
    'import {parseDshClient,parseBootManifest} from ' + entry('modules/src/client/manifest.ts'),
    'window.runtime = {SlotCore,ClientModuleSystem,parseDshClient,parseBootManifest' +
      (officialReact ? '}' : ',React,createRoot}'),
  ].join('\n') },
  define: { 'process.env.NODE_ENV': '"production"' },
  platform: 'browser', bundle: true, write: false, format: 'iife',
})
const bundle = readFileSync('lib/client.js', 'utf8')
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM,
  args: ['--disable-background-networking', '--disable-component-update'] })
const dir = mkdtempSync(join(tmpdir(), 'permission-review-'))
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
  const start = await page.evaluate(async ({ manifest, bundle, officialReact }) => {
    const { ClientModuleSystem, SlotCore, parseBootManifest, parseDshClient } = window.runtime
    let { React, createRoot } = window.runtime
    const id = manifest.name, rev = 'fixture', url = '/local-fixture/client.js'
    const entries = [{ id, rev, url, ...parseDshClient(id, manifest.dsh.client) }]
    const batches = [{ rev, url, phase: 'application', entries: [id] }]
    const vendorUrl = officialReact && '/local-fixture/??' + officialReact.id + '/client.js&rev=' + rev
    if (officialReact) {
      entries.unshift({ id: officialReact.id, rev, url: vendorUrl, ...parseDshClient(officialReact.id, officialReact.client) })
      batches.unshift({ rev, url: vendorUrl, phase: 'bootstrap', entries: [officialReact.id] })
    }
    const boot = parseBootManifest({ rev, entries, batches })
    window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const system = new ClientModuleSystem({ manifest: boot, registrationTarget: window.__ModuleLoader__,
      bootstrapModule: { id: 'bootstrap', exports: {} },
      staticModules: officialReact ? [] : [{ id: 'react', factory: () => React }],
      loadBundle: async requested => {
        let source
        if (requested === url) source = bundle
        else if (officialReact && requested === vendorUrl) source = officialReact.scripts['client.js']
        else if (officialReact && requested.startsWith('/local-fixture/' + officialReact.id + '/')) {
          const file = requested.split('?')[0].split('/').at(-1)
          source = Object.hasOwn(officialReact.scripts, file) ? officialReact.scripts[file] : undefined
        }
        if (typeof source !== 'string') throw Error('unexpected offline fixture bundle')
        const script = document.createElement('script')
        script.textContent = source
        document.head.appendChild(script)
      },
    })
    if (officialReact) {
      await system.import(officialReact.id + '/client')
      React = await system.import('react')
      ;({ createRoot } = await system.import('react-dom/client'))
    }
    const plugin = await system.import(id + '/client')
    const root = createRoot(document.getElementById('app'))
    let pageLifetime = 0
    const observable = start => {
      let snapshot = start
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe(update) { listeners.add(update); return () => listeners.delete(update) },
        publish(value) { snapshot = value; for (const update of listeners) update() },
      }
    }
    function fixture(initialReady = false) {
      const slots = new SlotCore()
      slots.register({ name: 'root', children: {
        main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
      } }, () => null)
      const events = new Set()
      const gen = observable(initialReady ? { id: 1 } : undefined)
      const state = observable(initialReady ? 'connected' : 'connecting')
      const emitReset = () => [...events].forEach(fn => fn())
      function mount(owner, isLoopback, hasLifecycle = true) {
        window.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner }
        plugin.apply({ inject: (_, apply) => apply({
          connection: { isLoopback, ...(hasLifecycle ? { generation: gen, state } : {}) },
          slots: { inject: (_, f) => f(), register: slots.register.bind(slots) },
          on: (event, fn) => {
            if (event !== 'connection/reset') throw Error('unexpected fixture subscription')
            events.add(fn)
            return () => events.delete(fn)
          },
        }) })
      }
      mount(false, true)
      mount(true, false)
      mount(true, true, false)
      if (slots.entriesOfSlot('main').length) throw Error('ineligible fixture mounted')
      mount(true, true)
      const panel = slots.entriesOfSlot('main').find(e => e.options.key === id)
      root.render(React.createElement(panel.component, { ...panel.inject(), key: ++pageLifetime }))
      const publishReady = number => { state.publish('connected'); gen.publish({ id: number }) }
      return {
        label: slots.entriesOfSlot('sidebar.panellist')[0].options.label(),
        // Published Client source reports connected, publishes the generation,
        // then the gateway emits reset, including on the first ready.
        publishReady,
        ready(number) { publishReady(number); emitReset() },
        disconnect() { gen.publish(undefined); state.publish('connecting') },
        emitReset,
        snapshot: () => ({ id: gen.getSnapshot()?.id, state: state.getSnapshot() }),
      }
    }
    let current = fixture()
    window.lifecycle = {
      publishReady: id => current.publishReady(id),
      ready: id => current.ready(id),
      disconnect: () => current.disconnect(),
      resetWithoutGenerationChange: () => current.emitReset(),
      snapshot: () => current.snapshot(),
      mountOnEstablishedPage: () => { current = fixture(true) },
    }
    window.reads = 0
    const slice = File.prototype.slice
    File.prototype.slice = function (...args) {
      ++window.reads
      const blob = slice.apply(this, args)
      if (!window.delay) return blob
      return { arrayBuffer: async () => {
        await new Promise(resolve => { window.release = resolve })
        return blob.arrayBuffer()
      } }
    }
    return { react: React.version, source: officialReact ? 'official stock assets' : 'pinned dev dependencies', label: current.label }
  }, { manifest, bundle, officialReact })
  assert.equal(start.label, '拡張の権限比較')
  const pick = page.getByLabel('候補版', { exact: true })
  const old = page.getByLabel('比較元（任意）')
  const button = name => page.getByRole('button', { name })
  const inspect = button('宣言を確認')
  const text = () => page.locator('section').innerText()
  const select = (input, fields) => {
    const buffer = Buffer.from(JSON.stringify({ name: '資料ビューア', version: '1.2', manifest_version: 3, ...fields }))
    return input.setInputFiles({ name: 'manifest.json', mimeType: 'application/json', buffer })
      .then(() => createHash('sha256').update(buffer).digest('hex'))
  }
  const fits = () => page.evaluate(() => [...document.querySelectorAll('section, article, li, code, label')]
    .every(node => node.scrollWidth <= node.clientWidth + 1))
  const inactive = page.getByText(/再読み込みしてください/)
  await inactive.waitFor()
  assert.equal(await page.locator('code, input').count(), 0)
  assert.equal(await page.evaluate(() => window.reads), 0)
  await page.evaluate(() => window.lifecycle.publishReady(1))
  await inactive.waitFor()
  assert.equal(await page.locator('code, input').count(), 0)
  await page.evaluate(() => window.lifecycle.resetWithoutGenerationChange())
  await pick.waitFor()
  assert.ok(await inspect.isDisabled())
  const a = await select(old, { optional_permissions: ['tabs'], host_permissions: ['https://alpha.invalid/*'] })
  assert.ok(await inspect.isDisabled())
  const b = await select(pick, { permissions: ['tabs', 'activeTab'], minimum_chrome_version: '126',
    host_permissions: ['https://*.alpha.invalid/hidden/*'], content_scripts: [
      { matches: ['https://alpha.invalid/view/*'], js: ['hidden.js'], all_frames: true } ],
    externally_connectable: { matches: ['https://hidden.invalid/*'] },
    description: '<img src="https://hidden.invalid/a"/>' })
  assert.equal(await page.evaluate(() => window.reads), 0)
  assert.equal(await pick.inputValue(), '')
  assert.ok(!(await inspect.isDisabled()))
  await inspect.click()
  await page.getByText(/版番号は同等/).waitFor()
  assert.equal(await page.evaluate(() => window.reads), 2)
  const snapshot = await text()
  for (const x of [a, b, '＋ 追加', '− 削除', '任意だった指定が必須に追加されました：tabs', 'https://*.alpha.invalid/*', '最小 Chrome 版：126',
    '一致する全フレーム', '外部接続元は未評価']) assert.ok(snapshot.includes(x), x)
  assert.doesNotMatch(snapshot, /hidden/)
  assert.equal(await page.locator('section a, section img, section iframe').count(), 0)
  assert.equal(await fits(), true)
  await page.setViewportSize({ width: 1040, height: 1180 })
  assert.equal(await fits(), true)
  if (process.env.REVIEW_SCREEN) await page.screenshot({ path: process.env.REVIEW_SCREEN })
  await select(pick, { manifest_version: 2 })
  assert.equal(await page.locator('code').count(), 0)
  await inspect.click()
  await page.getByRole('alert').waitFor()
  assert.match(await text(), /V3 以外/)
  assert.equal(await page.locator('code').count(), 0)
  await select(pick, { version: '1.3' })
  await page.evaluate(() => { window.delay = true })
  await inspect.click()
  await page.waitForFunction(() => !!window.release)
  await button('選択と結果を消す').click()
  await page.evaluate(() => { window.delay = false; window.release() })
  await page.waitForFunction(() => !document.querySelector('section code'))
  assert.ok(await inspect.isDisabled())
  const c = await select(pick, { version: '2' })
  await inspect.click()
  await page.getByText('候補版のみ').waitFor()
  assert.equal(await page.evaluate(() => window.reads), 5)
  assert.deepEqual(await page.locator('code').allTextContents(), [c])
  // An explicit reset on the already-connected generation also revokes;
  // the fixture deliberately does not change generation or state in this case.
  await select(pick, { version: '2.1' })
  await page.evaluate(() => { window.delay = true; window.release = undefined })
  await inspect.click()
  await page.waitForFunction(() => !!window.release)
  assert.deepEqual(await page.evaluate(() => window.lifecycle.snapshot()), { id: 1, state: 'connected' })
  await page.evaluate(() => window.lifecycle.resetWithoutGenerationChange())
  await inactive.waitFor()
  assert.deepEqual(await page.evaluate(() => window.lifecycle.snapshot()), { id: 1, state: 'connected' })
  await page.evaluate(() => { window.delay = false; window.release() })
  assert.equal(await page.locator('code, input').count(), 0)
  await page.evaluate(() => window.lifecycle.ready(2))
  await inactive.waitFor()
  assert.equal(await page.locator('code, input').count(), 0)

  // A fixture mounted on an already-established first connection must not
  // treat a later reset as its initial ready notification.
  await page.evaluate(() => window.lifecycle.mountOnEstablishedPage())
  await pick.waitFor()
  await page.evaluate(() => window.lifecycle.resetWithoutGenerationChange())
  await inactive.waitFor()
  assert.equal(await page.locator('code, input').count(), 0)

  // Loss of a current generation stops an in-flight read without any reset
  // callback, and a successor is never a fresh grant for this document.
  await page.evaluate(() => window.lifecycle.mountOnEstablishedPage())
  await pick.waitFor()
  await select(pick, { version: '2.2' })
  await page.evaluate(() => { window.delay = true; window.release = undefined })
  await inspect.click()
  await page.waitForFunction(() => !!window.release)
  await page.evaluate(() => window.lifecycle.disconnect())
  await inactive.waitFor()
  await page.evaluate(() => { window.lifecycle.ready(2); window.delay = false; window.release() })
  assert.equal(await page.locator('code, input').count(), 0)
  assert.equal(await page.evaluate(() => window.reads), 7)
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
  assert.deepEqual(failures, [])
  console.log('PASS disposable offline Chromium', browser.version(), 'React', start.react, start.source,
    'official module + 2 slots; ineligible fixtures skipped; first ready; explicit read; change, unsupported, late clear, same-generation reset and generation loss; 380/1040px; network 0')
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
