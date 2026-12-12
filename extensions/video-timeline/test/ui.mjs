// Only synthetic pixels and in-memory file selections. No live DSH session.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild-wasm'
import { chromium } from 'playwright-core'

const { CHROMIUM, DSH_SOURCE, SCREENSHOTS } = process.env
assert.ok(DSH_SOURCE, 'Supply a trusted DSH checkout at bb6cdc38.')
const pkg = JSON.parse(readFileSync('package.json'))
const path = p => join(DSH_SOURCE, 'packages/client', p + '.ts')
const src = p => JSON.stringify(path(p))
const runtime = await build({
  bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  alias: { '@deepseek-ai/dsh-client-store': path('store/src/client/index') },
  nodePaths: [join(process.cwd(), 'node_modules')],
  stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ClientModuleSystem } from ${src('modules/src/client/system')}
    import { parseDshClient, parseBootManifest } from ${src('modules/src/client/manifest')}
    import { SlotCore } from ${src('ui-slots/src/client/index')}
    import { SidebarRightTabRegistry } from ${src('ui-sidebar-right/src/client/tab-registry')}
    Object.assign(window, { React, createRoot, ClientModuleSystem, parseDshClient, parseBootManifest, SlotCore, SidebarRightTabRegistry })
    window.__ModuleLoader__ = { load: registration => window.entry = registration }
  ` },
})

const browser = await chromium.launch({ executablePath: CHROMIUM })
try {
  const page = await browser.newPage({ viewport: { width: 440, height: 860 }, acceptDownloads: true })
  const failures = [], downloads = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => { failures.push(e.message); console.error(e) })
  page.on('download', d => downloads.push(d.suggestedFilename()))
  // A routed secure context for SubtleCrypto; all other requests fail closed.
  const origin = 'https://local-fixture.invalid/'
  await page.route('**/*', route => {
    if (route.request().url() === origin) return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><html lang="ja"><style>body{margin:0}main{height:100vh}</style><div id="root"></div></html>' })
    failures.push(route.request().url())
    return route.abort()
  })
  await page.goto(origin)
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: pkg.exports['./client'] })
  await page.evaluate(async pkg => {
    const id = pkg.name, rev = '61', url = '/client.js'
    const declaration = parseDshClient(id, pkg.dsh.client)
    const manifest = parseBootManifest({ rev, entries: [{ id, rev, url, ...declaration }],
      batches: [{ rev, url, phase: 'application', entries: [id] }] })
    const target = window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const loader = new ClientModuleSystem({ manifest, registrationTarget: target,
      bootstrapModule: { id: 'bootstrap', exports: {} }, staticModules: [{ id: 'react', factory: () => React }],
      loadBundle: async () => target.load(window.entry) })
    const plugin = await loader.import(id + '/client')
    const core = new SlotCore(), slot = 'sidebar.right.pane.tab'
    core.register({ name: 'root', children: { [slot]: { kind: 'keyed', scope: 'session' } } }, () => null)
    const drops = []
    const effect = fn => {
      let cleanup = fn()
      const drop = () => { cleanup?.(); cleanup = null }
      drops.push(drop)
      return drop
    }
    const tabs = new SidebarRightTabRegistry({ effect })
    tabs.register({ id: 'preview', kind: 'text', title: () => '既存プレビュー',
      patterns: ['dsh-resource://file/**'], priority: 'fallback' })
    const scope = { effect, sidebarRightTabs: tabs,
      slots: { inject: (_, cb) => cb(), register: core.register.bind(core) } }
    plugin.apply({ inject: (names, cb) => {
      if (names.sort().join(',') !== 'sidebarRightTabs,slots') throw Error('unexpected service')
      cb(scope)
    } })
    if (tabs.claim('dsh-resource://file/test/movie.webm').kind !== 'text') throw Error('preview stolen')
    const guide = tabs.guide()[0]
    if (!tabs.get(guide.kind).keepMounted || guide.providerId !== id) throw Error('invalid guide')
    const body = core.entriesOfSlot(slot).find(e => e.options.key === guide.providerId).component
    const root = createRoot(document.querySelector('#root'))
    const signals = [new AbortController(), new AbortController()]
    window.render = selected => root.render(React.createElement(React.Fragment, {}, ...[0, 1].map(n =>
      React.createElement('main', { key: n, hidden: n !== selected }, React.createElement(body, {
        sessionId: 'fixture-session-' + n,
        useTabInfo: () => ({ tab: { id: 'tab-1', signal: signals[n].signal, visible: selected === n } })
      })))))
    render(0)
    window.dispose = () => {
      signals.forEach(s => s.abort())
      root.unmount()
      drops.reverse().forEach(drop => drop())
      return [core.entriesOfSlot(slot).length, tabs.entries().length, localStorage.length]
    }
  }, pkg)
  const mediaBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const c = canvas.getContext('2d'), stream = canvas.captureStream(24)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
    const chunks = []
    recorder.ondataavailable = e => chunks.push(e.data)
    const stopped = new Promise(resolve => { recorder.onstop = resolve })
    recorder.start()
    const start = performance.now()
    while (performance.now() - start < 2300) {
      const ms = performance.now() - start
      c.fillStyle = ms < 830 ? '#b54526' : '#1757a5'
      c.fillRect(0, 0, 320, 180)
      c.fillStyle = 'white'
      c.fillRect(20 + ms / 10, 75, 25, 25)
      await new Promise(r => setTimeout(r, 45))
    }
    recorder.stop()
    await stopped
    stream.getTracks().forEach(track => track.stop())
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())]
  })
  const file = { name: 'private-name.webm', mimeType: 'video/webm', buffer: Buffer.from(mediaBytes) }
  const main = page.locator('main:not([hidden])')
  const button = name => main.getByRole('button', { name, exact: true })
  const pick = (name, file) => main.getByLabel(name, { exact: true }).setInputFiles(file)
  const at = ms => main.getByRole('spinbutton').fill(String(ms))
  const caption = main.getByRole('textbox', { name: 'この区間の字幕' })
  const save = async label => {
    const [download] = await Promise.all([page.waitForEvent('download'), button(label).click()])
    return readFileSync(await download.path(), 'utf8')
  }
  await pick('動画を選択', file)
  await main.locator('video').waitFor({ timeout: 15000 })
  await at(900)
  await button('ここで分割').click()
  await at(1750)
  await button('ここを終了に').click()
  await caption.fill('青い区間')
  await button('前へ').click()
  await at(1050)
  await button('ここを開始に').click()
  await caption.fill('赤い区間')
  await button('元に戻す').click()
  assert.equal(await caption.inputValue(), '')
  await caption.fill('赤い区間')
  await at(0)
  assert.equal(await caption.inputValue(), '青い区間')
  await button('再生').click()
  const frame = blue => page.waitForFunction(blue => {
    const video = document.querySelector('video')
    if (video.seeking || video.readyState < 2 || (blue ? video.currentTime < 1.1 : video.currentTime > .8)) return false
    const c = document.createElement('canvas').getContext('2d')
    c.drawImage(video, 0, 0)
    const [r, , b] = c.getImageData(4, 4, 1, 1).data
    return blue ? b > r + 50 : r > b + 50
  }, blue)
  await frame(true)
  await frame(false)
  await button('一時停止').click()
  assert.equal(await caption.inputValue(), '赤い区間')
  await page.evaluate(() => render(1))
  await button('動画を選択').waitFor()
  await page.evaluate(() => render(0))
  await caption.waitFor()
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'edit.png') })
  assert.deepEqual(downloads, [])
  const json = await save('編集JSONを保存')
  assert.doesNotMatch(json, /private-name|fixture-session|blob:|data:/)
  assert.deepEqual(JSON.parse(json).clips, [
    { inMs: 900, outMs: 1750, caption: '青い区間' }, { inMs: 200, outMs: 900, caption: '赤い区間' },
  ])
  const vtt = await save('字幕VTTを保存')
  assert.deepEqual(await page.evaluate(async text => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }))
    const track = document.createElement('track')
    const loaded = new Promise((resolve, reject) => { track.onload = resolve; track.onerror = reject })
    track.src = url
    document.querySelector('video').append(track)
    track.track.mode = 'hidden'
    await loaded
    const cues = [...track.track.cues].map(c => [c.startTime, c.endTime, c.text])
    track.remove()
    URL.revokeObjectURL(url)
    return cues
  }, vtt), [[0, .85, '青い区間'], [.85, 1.55, '赤い区間']])
  assert.equal(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:00.850\n青い区間\n\n00:00:00.850 --> 00:00:01.550\n赤い区間\n\n')
  await button('閉じる').click()
  await button('破棄して閉じる').click()
  await pick('編集JSONを開く', { name: 'saved.json', mimeType: 'application/json', buffer: Buffer.from(json) })
  await button('元の動画を接続').waitFor()
  assert.ok(await button('再生').isDisabled())
  assert.equal(await main.locator('video').count(), 0)
  await pick('元の動画を接続', { ...file, buffer: Buffer.concat([file.buffer, Buffer.from([0])]) })
  await main.getByRole('alert').waitFor({ timeout: 15000 })
  assert.ok(await button('再生').isDisabled())
  await page.setViewportSize({ width: 360, height: 660 })
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'missing.png') })
  await pick('元の動画を接続', file)
  await main.locator('video').waitFor({ timeout: 15000 })
  assert.ok(await main.locator('.tv-editor').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.equal(await save('字幕VTTを保存'), vtt)
  assert.equal(await save('編集JSONを保存'), json)
  assert.deepEqual(await page.evaluate(() => dispose()), [0, 0, 0])
  assert.deepEqual(failures, [])
  console.log('Official loader and tab registry, synthetic WebM, playback, split, trim, order, JSON reopen/relink, VTT, no external requests: PASS')
} finally { await browser.close() }
