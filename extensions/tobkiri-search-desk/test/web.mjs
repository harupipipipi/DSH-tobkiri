// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { zstdDecompressSync } from 'node:zlib'
import { readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'



const { DSH_MODULES, CHROMIUM, SCREENSHOTS } = process.env
assert(DSH_MODULES, 'Point DSH_MODULES at the trusted node_modules containing @deepseek-ai/dsh 0.3.0-rc.1')
const dsh = name => join(DSH_MODULES, '@deepseek-ai', name)
assert.equal(JSON.parse(readFileSync(join(dsh('dsh'), 'package.json'))).version, '0.3.0-rc.1')
const load = name => import(pathToFileURL(join(dsh(name), 'lib/index.js')))
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'desk-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
async function seed() {
  const { initProfile } = await load('dsh-app-boot')
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg.name])
  for (const file of ['package.json', ...pkg.files]) {
    const target = join(profile, 'node_modules', pkg.name, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
  mkdirSync(work, { recursive: true })
  // One empty, local test workspace; no prompt, registered account, or provider.
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const { SESSION_FORMAT_VERSION } = await load('dsh-session')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root: join(state, 'sessions'), compression: 'zstd' })
    const writer = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: 'desk-demo-blank', cwd: work,
      createdAt: Date.now() - 1000, isSeeded: false,
    })
    try { await writer.flush() } finally { await writer.close() }
  } finally { await ctx.fiber.dispose() }
}

let child, browser, errors = 0, outside = 0
let base, originURL
async function start() {
  const env = { HOME: root, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
    GUARD_LOG: guard, LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + resolve('test/local-only.mjs') }
  child = spawn(process.execPath, [join(dsh('dsh'), 'lib/bin.js'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] })
  // The startup URL is ephemeral and may carry an auth token. Do not print CLI output.
  let log = '', url
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', chunk => { log += chunk })
  for (let n = 0; n < 300 && child.exitCode === null; n++) {
    url = log.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/[^\s\x1b]+/)?.[0]
    if (url) break
    await wait(100)
  }
  assert(url, 'Official local Web CLI did not start')
  base = new URL(url)
  originURL = url
  console.log('DSH running on loopback, ephemeral port ' + base.port)
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await Promise.race([exit, wait(2000)])
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exit }
  }
}
async function bootBrowser() {
  browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] })
}
async function view() {
  const page = await browser.newPage({ locale: 'ja-JP', acceptDownloads: true, serviceWorkers: 'block',
    viewport: { width: 1430, height: 920 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', () => { errors++ })
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === base.origin) return route.continue()
    outside++
    return route.abort()
  })
  await page.routeWebSocket('**/*', ws => {
    const dest = new URL(ws.url())
    if (dest.host === base.host && dest.protocol === 'ws:') ws.connectToServer()
    else { outside++; ws.close() }
  })
  // Only this disposable browser intercepts window.open; no external tabs or destinations.
  let transmitted = false
  const inspect = value => {
    if (String(value).includes('DeskMarker')) transmitted = true
  }
  page.on('request', request => { inspect(request.url()); inspect(request.postData()) })
  page.on('websocket', socket => socket.on('framesent', event => inspect(event.payload)))
  await page.addInitScript(() => {
    window.deskProof = { opens: [], saved: 0, host: 0, fail: false }
    for (const [target, name] of [[window, 'fetch'], [WebSocket.prototype, 'send'],
      [XMLHttpRequest.prototype, 'send'], [Navigator.prototype, 'sendBeacon']]) {
      const original = target[name]
      target[name] = function (...args) {
        window.deskProof.host++
        return original.apply(this, args)
      }
    }
    window.open = (...args) => {
      if (window.deskProof.fail) throw new Error('fixture')
      window.deskProof.opens.push(args)
      return null
    }
    for (const [prototype, method] of [[Storage.prototype, 'setItem'], [History.prototype, 'pushState'],
      [History.prototype, 'replaceState'], [IDBObjectStore.prototype, 'put'], [IDBObjectStore.prototype, 'add']]) {
      const original = prototype[method]
      prototype[method] = function (...args) {
        try { if (JSON.stringify(args).includes('DeskMarker')) window.deskProof.saved++ } catch {}
        return original.apply(this, args)
      }
    }
  })
  await page.goto(originURL, { waitUntil: 'domcontentloaded' })
  return { page, sent: () => transmitted }
}

const button = (where, name) => where.getByRole('button', { name, exact: true })
const logs = () => !existsSync(join(state, 'sessions')) ? [] : readdirSync(join(state, 'sessions'), { recursive: true, withFileTypes: true })
  .filter(f => f.isFile() && f.name.endsWith('.jsonl.zstd')).map(f => join(f.parentPath, f.name))
const desk = page => page.getByRole('region', { name: '検索ホーム' })
const snap = (region, name) => SCREENSHOTS && region.screenshot({ path: join(SCREENSHOTS, name + '.png') })
async function paste(field, value) {
  await field.evaluate((node, text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, value)
}
async function exercise(sourceRequest) {
  const { page, sent } = await view()
  const launch = button(page, '検索ホーム')
  await launch.waitFor()
  await page.locator('[contenteditable=true]').first().waitFor()
  assert(logs().length, 'Expected the stock blank Web composer')
  const before = logs()
  const area = desk(page)
  assert(!await area.isVisible(), 'optional panel must not replace startup')
  const original = page.url()
  const opens = () => page.evaluate(() => window.deskProof.opens)
  await launch.click()
  const field = area.getByLabel('調べたいことや URL')
  await field.waitFor()
  const choose = area.getByRole('combobox')
  const result = area.getByRole('alert')
  const change = text => field.fill(text)
  const inspect = button(area, '行き先を確認')
  if (!sourceRequest) {
    await field.evaluate(node => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File(['DeskMarker'], 'demo.txt', { type: 'text/plain' }))
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    })
    await result.filter({ hasText: '添付やドロップ' }).waitFor()
    await button(area, '入力し直す').click()
    for (const value of ['https://DeskMarker:demo@github.com/', 'javascript:DeskMarker',
      'https://localhost/DeskMarker', 'https://github.com/?token=DeskMarker', 'Bearer DeskMarker']) {
      await paste(field, value)
      await result.waitFor()
      assert.equal(await field.inputValue(), '')
      assert(!/DeskMarker/.test(await area.evaluate(n => n.innerHTML)))
      assert.equal(await area.locator('a, form, select, [aria-pressed=true]').count(), 0)
      await button(area, '入力し直す').click()
    }
    await wait(300)
    const counter = () => page.evaluate(() => window.deskProof.host)
    const quiet = await counter()
    await paste(field, 'DeskMarker 夜の星')
    await choose.waitFor()
    assert.equal(await choose.inputValue(), '')
    assert(await inspect.isDisabled())
    await field.press('Enter')
    await wait(100)
    assert.equal(await counter(), quiet, 'network call during paste or Enter')
    await choose.selectOption('google')
    await inspect.click()
    await area.getByText('www.google.com', { exact: true }).waitFor()
    assert.equal(await area.locator('a').count(), 0)
    await button(area, '取り消す').click()
    assert.equal(await choose.inputValue(), '')
    await choose.selectOption('google')
    await change('DeskMarker 新しい語句')
    assert.equal(await choose.inputValue(), '')
    await choose.selectOption('google')
    await inspect.click()
    await snap(area, 'before-search')
    assert.deepEqual(await opens(), [])
    assert.equal(await page.evaluate(() => window.deskProof.saved), 0)
    assert(!sent())
    assert.equal(page.url() === original, true)
    await button(area, 'Google に語句を送って開く').click()
    const first = await opens()
    assert.equal(first.length, 1)
    assert.deepEqual(first[0], ['https://www.google.com/search?q=DeskMarker+%E6%96%B0%E3%81%97%E3%81%84%E8%AA%9E%E5%8F%A5',
      '_blank', 'noopener,noreferrer'])
    await change('https://example.com/DeskMarker')
    assert(await button(area, 'AI下書き').isDisabled())
    await inspect.click()
    await area.getByText('example.com', { exact: true }).waitFor()
    await page.evaluate(() => { window.deskProof.fail = true })
    await button(area, '外部で開く').click()
    await result.filter({ hasText: 'ページを開けませんでした。' }).waitFor()
    assert.deepEqual(await opens(), first)
    await page.evaluate(() => { window.deskProof.fail = false })
    await inspect.click()
    await button(area, '外部で開く').click()
    assert.deepEqual((await opens()).at(-1), ['https://example.com/DeskMarker', '_blank', 'noopener,noreferrer'])
    await page.setViewportSize({ width: 390, height: 830 })
    await change('DeskMarker なぜ空は青い？')
    await wait(200)
    assert(await area.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    await snap(area, 'mobile')
    await page.setViewportSize({ width: 1430, height: 920 })
    console.log('PASS blocked paste, no automatic selection or leakage, explicit HTTPS previews, cancel, failure, UI width')
  }
  const query = sourceRequest ? 'DeskMarker 今日の天気は？' : 'DeskMarker なぜ空は青い？'
  await change(query)
  const suggested = sourceRequest ? '出典依頼の下書き' : 'AI下書き'
  assert.equal(await button(area, suggested).getAttribute('aria-pressed'), 'true')
  await button(area, 'Web検索').click()
  assert.equal(await choose.inputValue(), '')
  await button(area, suggested).click()
  await button(area, '下書きを確認').click()
  const draft = area.locator('.tsd-draft')
  await draft.waitFor()
  const exact = await draft.textContent()
  assert(exact.endsWith(query))
  assert.equal(exact.includes('出典と確認日'), sourceRequest)
  await snap(area, sourceRequest ? 'before-sources' : 'before-draft')
  assert.equal(await page.evaluate(() => window.deskProof.saved), 0)
  assert.equal(page.url() === original, true)
  assert(!sent())
  await button(area, '未送信の下書きを入れる').click()
  const editor = page.locator('[contenteditable=true]').filter({ hasText: query }).first()
  await editor.waitFor()
  assert((await editor.innerText()).includes(exact.split('\n')[0]))
  await launch.click()
  await change('DeskMarker どうして？')
  await button(area, '下書きを確認').click()
  await button(area, '未送信の下書きを入れる').click()
  await result.filter({ hasText: '上書きしていません' }).waitFor()
  assert.deepEqual(logs(), before)
  assert(!sent())
  await page.close()
  console.log('PASS ' + suggested + ': exact blank composer, stored draft not overwritten, no external request')
}

try {
  await seed()
  await bootBrowser()
  await start()
  await exercise(false)
  await exercise(true)
  await stop()
  for (const file of logs()) {
    const body = zstdDecompressSync(readFileSync(file)).toString()
    assert(!body.includes('"turn/start"') && !body.includes('DeskMarker'))
  }
  assert.equal(outside, 0)
  assert.equal(errors, 0)
  assert(!existsSync(guard))
  console.log('PASS no turn, no query in Session log, no recorded external attempt or browser error')

} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
