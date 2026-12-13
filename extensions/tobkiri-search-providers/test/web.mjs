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
const root = mkdtempSync(join(tmpdir(), 'search-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const marker = join(root, 'attempts')
const sent = () => existsSync(marker) ? readFileSync(marker, 'utf8') : ''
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
    { id: 'web', config: { searchProvider: 'tobkiri-brave' } },
    { id: pkg.name, config: { allow: ['brave', 'tavily'], pair: true, dailyLimit: 5 } },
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
    // These nonsecret fixture strings exist only under this disposable home.
    const { LocalCredentialProvider } = await load('dsh-credentials-local')
    await ctx.plugin(LocalCredentialProvider, { dshHome: state, watch: false })
    await ctx.credentials.set('TOBKIRI_BRAVE_SEARCH_API_KEY', 'fixture-brave-001')
    await ctx.credentials.set('TOBKIRI_TAVILY_SEARCH_API_KEY', 'fixture-tavily-001')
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
    GUARD_LOG: guard, ATTEMPTS: marker, LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + resolve('test/local-only.mjs') }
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
  const page = await browser.newPage({ locale: 'ja-JP', acceptDownloads: false, serviceWorkers: 'block',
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
  await page.goto(originURL, { waitUntil: 'domcontentloaded' })
  return page
}


const button = (where, name) => where.getByRole('button', { name, exact: true })
const logs = () => !existsSync(join(state, 'sessions')) ? [] : readdirSync(join(state, 'sessions'), { recursive: true, withFileTypes: true })
  .filter(f => f.isFile() && f.name.endsWith('.jsonl.zstd')).map(f => join(f.parentPath, f.name))

async function panel() {
  const page = await view()
  await page.locator('[contenteditable=true]').first().waitFor()
  const area = page.getByRole('region', { name: '検索 API' })
  assert(!await area.isVisible())
  await button(page, '検索 API').click()
  await area.getByText(/本日残り/).first().waitFor()
  const choose = (name, value) => area.getByRole('combobox', { name, exact: true }).selectOption(value)
  const fill = query => area.getByLabel('検索語', { exact: true }).fill(query)
  const click = name => button(area, name).click()
  const review = async () => {
    await click('送信内容を確認')
    await area.getByText('送信前の確認').waitFor()
  }
  const result = async pattern => {
    await area.getByRole('status').filter({ hasText: pattern }).waitFor()
    const text = await area.innerText()
    assert(!/fixture-brave|fixture-tavily|IGNORED/.test(text))
  }
  const snap = name => SCREENSHOTS && area.screenshot({ path: join(SCREENSHOTS, name + '.png') })
  return { page, area, choose, fill, click, review, result, snap }
}

async function run() {
  const { page, area, choose, fill, click, review, result, snap } = await panel()
  assert.match(await area.innerText(), /本日残り 5 \/ 5/)
  assert.equal(await area.getByText(/専用キー設定済み/).count(), 2)
  assert.equal(sent(), '')
  await fill('Fixture Compare')
  await area.getByLabel('対象ドメイン（Tavily）').fill('example.org')
  await click('送信内容を確認')
  await area.getByRole('alert').filter({ hasText: '全送信先' }).waitFor()
  await area.getByLabel('対象ドメイン（Tavily）').fill('')
  await review()
  await click('取り消す')
  assert.equal(sent(), '')
  await choose('送信方法', 'both')
  await choose('追加の送信先', 'tavily')
  await choose('今回の送信上限', '2')
  await review()
  assert(await area.getByLabel('検索語', { exact: true }).isDisabled())
  assert.match(await area.innerText(), /api\.search\.brave\.com/)
  assert.match(await area.innerText(), /api\.tavily\.com/)
  await snap('preview')
  assert.equal(sent(), '')
  await click('この順序と条件で送信')
  await result(/一部の結果/)
  assert.match(await area.getByRole('status').innerText(), /Brave Search · Fixture source/)
  assert.equal(sent(), 'BT')
  await snap('partial')
  await fill('Fixture Rate')
  await choose('送信方法', 'on429')
  await choose('追加の送信先', 'tavily')
  await choose('今回の送信上限', '2')
  await review()
  await click('この順序と条件で送信')
  await result(/Tavily · Fixture source/)
  assert.equal(sent(), 'BTBT')
  assert.match(await area.getByRole('status').innerText(), /429/)
  console.log('PASS official Web: pin, capabilities, unsupported/cancel/preview zero, explicit pair partial, explicit 429 alternate')
  await page.close()
}
async function restart() {
  const { area, page, fill, choose, click, review, result, snap } = await panel()
  assert.match(await area.innerText(), /本日残り 1 \/ 5/)
  await fill('Fixture Rate')
  await choose('送信方法', 'on429')
  await choose('追加の送信先', 'tavily')
  await choose('今回の送信上限', '2')
  await review()
  await click('この順序と条件で送信')
  await result(/回数上限/)
  await area.getByText(/本日残り 0 \/ 5/).waitFor()
  assert.equal(sent(), 'BTBTB')
  assert(await button(area, '送信内容を確認').isDisabled())
  await page.setViewportSize({ width: 390, height: 830 })
  await wait(200)
  assert(await area.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await snap('remaining')
  await page.close()
  console.log('PASS new port, daily ledger retained, second dispatch stopped, mobile width')
}

try {
  await seed()
  await bootBrowser()
  await start()
  const first = base.port
  await run()
  await stop()
  await start()
  assert.notEqual(base.port, first)
  await restart()
  await stop()
  assert(logs().length > 0)
  for (const file of logs()) {
    const body = zstdDecompressSync(readFileSync(file)).toString()
    assert(!/Fixture Compare|Fixture Rate|fixture-brave|fixture-tavily|turn\/start/.test(body))
  }
  assert.equal(outside, 0)
  assert.equal(errors, 0)
  assert(!existsSync(guard))
  console.log('PASS no browser errors, outside connections or synthetic search data in Session logs')
} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
