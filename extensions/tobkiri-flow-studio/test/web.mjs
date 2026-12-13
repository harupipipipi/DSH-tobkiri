// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { zstdDecompressSync } from 'node:zlib'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const root = mkdtempSync(join(tmpdir(), 'flow-test-'))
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
const snap = (region, name) => SCREENSHOTS && region.screenshot({ path: join(SCREENSHOTS, name + '.png') })
async function panel(saved = false) {
  const page = await view()
  const area = page.getByRole('region', { name: 'Flow 編集' })
  await page.locator('[contenteditable=true]').first().waitFor()
  assert(!await area.isVisible())
  await button(page, 'Flow 編集').click()
  const click = name => button(area, name).click()
  const node = id => area.locator('[data-node="' + id + '"]')
  const save = button(area, '版を保存')
  const status = text => area.getByRole('status').filter({ hasText: text }).waitFor()
  const alert = text => area.getByRole('alert').filter({ hasText: text }).first().waitFor()
  const json = area.getByLabel('宣言 JSON', { exact: true })
  const definition = async () => JSON.parse(await json.inputValue())
  if (saved) {
    await area.locator('option[value="headline"]').waitFor({ state: 'attached' })
    await click('最新版を開く')
    await status('読み込みました')
  } else {
    await area.locator('fieldset:not(:disabled) button.tfs-save:enabled').waitFor()
  }
  await area.locator('summary').filter({ hasText: '宣言 JSON' }).click()
  return { page, area, click, node, save, status, alert, json, definition }
}

async function run() {
  const a = await panel()
  const { page, area, click, node, save, status, alert, json, definition } = a
  assert.equal(await area.locator('[data-node]').count(), 7)
  const original = await json.inputValue()
  const start = await definition()
  await json.fill('{')
  await alert('JSON の形式')
  assert(await save.isDisabled())
  assert.equal(await node('clean').count(), 1)
  const mismatch = structuredClone(start)
  mismatch.edges[0].from = 'measure'
  await json.fill(JSON.stringify(mismatch))
  await alert('入出力型が違います')
  assert(await save.isDisabled())
  assert.equal(await node('clean').count(), 1)
  await snap(area, 'invalid-type')
  await json.fill(original)
  await node('lead').click()
  await area.getByLabel('設定値').fill('Fixture A')
  assert(await save.isDisabled())
  assert(await node('combine').isDisabled())
  assert(await json.isDisabled())
  await click('設定を反映')
  await node('combine').click()
  await area.getByLabel('接続元 1').selectOption('suffix')
  await area.getByLabel('接続元 2').selectOption('clean')
  await area.getByLabel('区切り').selectOption('line')
  await click('設定を反映')
  const changed = await definition()
  assert.deepEqual(changed.nodes.map(n => n.id), start.nodes.map(n => n.id))
  assert.equal(changed.nodes[0].value, 'Fixture A')
  assert.equal(changed.nodes.find(n => n.id === 'combine').separator, 'line')
  assert.deepEqual(changed.edges.filter(e => e.to === 'combine').map(e => e.from), ['suffix', 'clean'])
  await node('clean').click()
  await area.getByLabel('接続元 1').selectOption('combine')
  await click('設定を反映')
  await alert('閉路')
  assert(await save.isDisabled())
  await click('入力を取り消す')
  assert.equal(await area.getByLabel('接続元 1').inputValue(), 'lead')
  assert(await save.isEnabled())
  assert.deepEqual(await definition(), changed)
  await node('lead').click()
  await node('clean').click()
  await snap(area, 'base')
  for (const [name, op, kind] of [['clean', 'before', 'lower'], ['clean', 'replace', 'upper'], ['adjust', 'remove']]) {
    await click('元の定義')
    await node(name).click()
    await area.locator('select[name=op]').selectOption(op)
    if (kind) await area.locator('select[name=kind]').selectOption(kind)
    await click('変更を追加')
    assert.equal(await button(area, '変更後').getAttribute('aria-pressed'), 'true')
  }
  const first = await definition()
  assert.deepEqual(first.changes.actions.map(a => [a.order, a.op]), [[10, 'before'], [20, 'replace'], [30, 'remove']])
  assert.equal(await node('adjust').count(), 0)
  assert.equal(await node(first.changes.actions[0].id).count(), 1)
  assert.match(await node('clean').innerText(), /大文字/)
  await save.click()
  await status('版 1 を保存')
  console.log('PASS syntax/type fail closed; IDs, edge order, setting, cycle refusal, three named changes, revision 1')

  const b = await panel(true)
  assert.deepEqual(await b.definition(), first)
  await b.click('元の定義')
  await b.node('lead').click()
  await b.click('設定を反映')
  await b.status('版 1 と同じ')
  assert(await b.save.isDisabled())
  const second = structuredClone(first)
  second.title = '見出しの長さ 2'
  await json.fill(JSON.stringify(second))
  await save.click()
  await status('版 2 を保存')
  await page.bringToFront()
  await snap(area, 'version-two')
  // A history read refreshes version labels without adopting another editor's save base.
  await b.area.getByLabel('設定値').fill('Fixture B')
  await b.area.locator('summary').filter({ hasText: '保存した版' }).click()
  await b.click('版 1 を見る')
  await b.area.locator('pre').waitFor()
  await b.status('入力中')
  await b.area.getByText('保存先は版 2', { exact: false }).waitFor()
  assert.match(await b.area.locator('.tfs-title').innerText(), /版 1/)
  assert.match(await b.area.locator('.tfs-history summary').innerText(), /履歴（2）/)
  assert.match(await b.area.locator('option[value="headline"]').textContent(), /版 2/)
  assert(await b.node('combine').isDisabled())
  assert(await b.save.isDisabled())
  assert.equal(await b.area.getByLabel('設定値').inputValue(), 'Fixture B')
  assert.deepEqual(await b.definition(), first)
  await b.click('入力を取り消す')
  await b.json.fill(JSON.stringify({ ...first, title: '別の編集' }))
  await b.save.click()
  await b.alert('保存版が更新')
  assert.equal((await b.definition()).title, '別の編集')
  await b.page.close()

  // Exercise server-side checks too, with the same local fixture and loaded revision.
  const refused = await page.evaluate(async text => {
    async function post(input) {
      const response = await fetch('/tobkiri/flow-studio', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      })
      return [response.status, await response.json()]
    }
    const [, { epoch }] = await post({ op: 'catalog' })
    const [, { digest }] = await post({ op: 'read', epoch, id: 'headline', revision: 2 })
    return post({ op: 'save', epoch, id: 'headline', digest, revision: 2, text })
  }, JSON.stringify(mismatch))
  assert.deepEqual(refused, [422, { error: 'type' }])
  await page.close()
  console.log('PASS concurrent stale writer and malformed same-version write both rejected')
  return { first, second }
}

async function restart({ first, second }) {
  const { page, area, click, node, save, alert, json, definition } = await panel(true)
  assert.deepEqual(await definition(), second)
  assert.equal(await node('adjust').count(), 0)
  assert.equal(await node(second.changes.actions[0].id).count(), 1)
  await json.fill(JSON.stringify({ ...second, id: 'different' }))
  await alert('ID が違います')
  assert(await save.isDisabled())
  await click('最後に検証できた JSON に戻す')
  assert.deepEqual(await definition(), second)
  await area.locator('summary').filter({ hasText: '保存した版' }).click()
  await click('版 1 を見る')
  const archive = area.locator('pre')
  await archive.waitFor()
  assert.deepEqual(JSON.parse(await archive.innerText()), first)
  assert.deepEqual(await definition(), second)
  await page.setViewportSize({ width: 390, height: 830 })
  await wait(200)
  assert(await area.evaluate(n => n.scrollWidth <= n.clientWidth + 1))
  await snap(area, 'mobile')
  await page.close()
  console.log('PASS new port, stable IDs, exact definition and history, non-mutating old version, mobile width')
}

try {
  await seed()
  await bootBrowser()
  await start()
  const first = base.port
  const result = await run()
  await stop()
  await start()
  assert.notEqual(base.port, first)
  await restart(result)
  await stop()
  assert(logs().length > 0)
  for (const file of logs()) {
    const body = zstdDecompressSync(readFileSync(file)).toString()
    assert(!body.includes('"turn/start"') && !body.includes('tool-workflow/') && !body.includes('Fixture A'))
  }
  assert.equal(outside, 0)
  assert.equal(errors, 0)
  assert(!existsSync(guard))
  console.log('PASS no Session or Workflow execution records, external attempts or browser errors')
} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
