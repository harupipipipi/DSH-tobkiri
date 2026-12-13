// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { record } from '../src/record.js'
import { example, phases } from '../src/example.js'

const { DSH_MODULES, CHROMIUM, SCREENSHOTS } = process.env
assert(DSH_MODULES, 'Point DSH_MODULES at the trusted node_modules containing @deepseek-ai/dsh 0.3.0-rc.1')
const dsh = name => join(DSH_MODULES, '@deepseek-ai', name)
assert.equal(JSON.parse(readFileSync(join(dsh('dsh'), 'package.json'))).version, '0.3.0-rc.1')
const load = name => import(pathToFileURL(join(dsh(name), 'lib/index.js')))
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'surface-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
const one = '会話A・設計'
const two = '会話B・検証'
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
  await seedSession('surface-alpha', work, one)
  await seedSession('surface-beta', work, two)
}

async function seedSession(id, cwd, title) {
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const { SESSION_FORMAT_VERSION } = await load('dsh-session')
  const { createUserMessage, createAssistantMessage } = await load('dsh-llm')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root: join(state, 'sessions'), compression: 'zstd' })
    const createdAt = Date.now() - 1000
    const writer = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id, cwd, createdAt, isSeeded: false,
    })
    try {
      const turn = 1, step = 1
      const body = [{ type: 'text', text: title + 'の合成回答です。' }]
      const events = [
        { type: 'turn/start', data: { turn } },
        { type: 'user/message', surfaceOp: 'append',
          data: createUserMessage({ content: [{ type: 'text', text: title }], source: { kind: 'user' } }) },
        { type: 'step/start', data: { turn, step } },
        { type: 'assistant/message', surfaceOp: 'append', data: { turn, step,
          message: createAssistantMessage({ content: body, source: { provider: 'fixture', model: 'fixture' } }),
          stream: [
            { type: 'chunk', time: createdAt + 3, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
            { type: 'text-chunks', time0: createdAt + 3, index: 0, dt: [], texts: [body[0].text] },
            { type: 'chunk', time: createdAt + 4, chunk: { type: 'block-end', index: 0, block: body[0] } },
            { type: 'chunk', time: createdAt + 4, chunk: { type: 'finish', reason: { kind: 'stop' } } },
          ] } },
        { type: 'step/end', data: { turn, step } },
        { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } },
        { type: 'session/title', data: { title, source: { kind: 'user' }, messageSeqs: [] } },
      ]
      await writer.append(events.map((event, seq) => ({ ...event, seq, time: createdAt + seq })))
      await writer.flush()
    } finally {
      await writer.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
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
  await page.goto(originURL, { waitUntil: 'domcontentloaded' })
  return page
}


const button = (where, name) => where.getByRole('button', { name, exact: true })
const region = (where, name) => where.getByRole('region', { name, exact: true })
const panel = page => region(page, 'UI 定義のプレビュー')
const widget = page => region(panel(page), '表示 1')
const selected = w => w.locator('button[aria-pressed=true]').getAttribute('value')
const dot = w => w.locator('.tbs-dot')
const motion = w => dot(w).evaluate(node => node.getAnimations().length)
async function waitFor(check, message) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await wait(50)
  }
  assert.fail(message)
}
async function snap(page, file) {
  if (SCREENSHOTS) await panel(page).screenshot({ path: join(SCREENSHOTS, file + '.png') })
}
async function open(page, id) {
  const workspace = page.locator('[data-row-key^="workspace:"]').first()
  await workspace.waitFor()
  const row = page.locator('[data-row-key="session:' + id + '"]')
  for (let attempt = 0; attempt < 6 && !await row.isVisible(); attempt++) {
    if (await workspace.getAttribute('aria-expanded') !== 'true') await workspace.click()
    await wait(250)
  }
  await row.click()
  await page.getByText((id === 'surface-alpha' ? one : two) + 'の合成回答です。').first().waitFor()
  const expand = button(page, '右サイドバーを開く')
  const guide = page.getByRole('button', { name: /UI 定義.*データだけの表示を確認/ })
  await expand.or(guide).or(panel(page)).first().waitFor()
  if (await expand.isVisible()) await expand.click()
  await guide.or(panel(page)).first().waitFor()
  if (await guide.isVisible()) await guide.click()
  await widget(page).waitFor()
}

async function compare(w, expected) {
  const [heading, status, choice, stop] = expected.parts
  await w.getByRole('heading', { name: heading.title }).waitFor()
  await w.getByText(heading.text, { exact: true }).waitFor()
  await w.getByText(phases[status.phase], { exact: true }).filter({ visible: true }).first().waitFor()
  const progress = w.getByRole('progressbar')
  assert.equal(await progress.getAttribute('value'), String(status.current))
  assert.equal(await progress.getAttribute('max'), String(status.total))
  const duration = Math.floor(status.elapsed / 60) + ':' + String(status.elapsed % 60).padStart(2, '0')
  await w.getByText('経過 ' + duration).waitFor()
  await w.getByText('詳細', { exact: true }).click()
  await w.getByText(status.detail, { exact: true }).waitFor()
  await w.getByText('詳細', { exact: true }).click()
  if (status.attention) {
    await w.getByText(status.attention.label, { exact: true }).waitFor()
    assert.equal(await w.locator('.tbs-note').getAttribute('data-tone'), status.attention.tone)
  } else await w.getByText('通常', { exact: true }).waitFor()
  const options = w.locator('button[aria-pressed]')
  assert.deepEqual(await options.evaluateAll(list => list.map(b => ({ id: b.value, label: b.textContent }))), choice.options)
  if (choice.options.length) {
    assert.equal(await selected(w), choice.selected)
    assert.equal(await options.first().isEnabled(), choice.enabled)
  }
  assert.equal(await button(w, '停止').isEnabled(), stop.enabled)
}

async function applyJson(w, json) {
  await w.getByText('JSON 定義を編集', { exact: true }).click()
  await w.getByLabel('JSON 定義', { exact: true }).fill(json)
  await button(w, 'この定義を表示').click()
}

try {
  await seed()
  await start()
  await bootBrowser()
  const page = await view()
  const json = readFileSync('sample.json', 'utf8')
  const trace = record(json, ['all', 'draft'])
  const [success, denied] = trace.attempts
  await open(page, 'surface-alpha')
  const w = widget(page)
  assert.equal(await w.locator('textarea').inputValue(), json)
  await compare(w, trace.initial)
  await waitFor(async () => await motion(w) === 1, 'no slow attention pulse')
  assert.equal(await dot(w).evaluate(n => getComputedStyle(n).animationDuration), '2.8s')
  await snap(page, 'start')
  console.log('PASS unchanged definition: display, progress, elapsed, details, all choice IDs, labels, stop read-only')
  await button(w, '全ページ').click()
  await w.getByText('選択を確認中…').waitFor()
  assert.equal(await selected(w), success.beforeReply.parts[2].selected)
  await w.getByText('選択結果 · all').click()
  const receipt = w.locator('pre')
  assert.deepEqual(JSON.parse(await receipt.innerText()), success.outcome)
  await snap(page, 'receipt')
  await w.getByText('選択結果 · all').click()
  await button(w, '未確定の下書き').click()
  assert.equal(await selected(w), denied.beforeReply.parts[2].selected)
  await w.getByRole('alert').getByText(/直前の値/).or(w.getByText(/直前の値/)).first().waitFor()
  assert.equal(await selected(w), denied.after.parts[2].selected)
  assert.deepEqual(JSON.parse(await receipt.textContent()), denied.after.result)
  assert.equal(await motion(w), 1)
  await snap(page, 'rollback')
  console.log('PASS recorder == Web selection receipt, optimistic frame, rejection and rollback; a single pulse')

  await button(panel(page), '比較を追加').click()
  const other = region(panel(page), '表示 2')
  assert.equal(await selected(other), 'cover')
  assert.equal(await selected(w), 'all')
  await button(panel(page), '比較を閉じる').click()
  await button(page, '右サイドバーを折りたたむ').click()
  await waitFor(async () => await page.locator('.tbs-dot').evaluateAll(ns => ns.every(n => !n.getAnimations().length)),
    'a hidden widget was animating')
  await button(page, '右サイドバーを開く').click()
  await waitFor(async () => await motion(w) === 1, 'visible widget did not resume')
  await open(page, 'surface-beta')
  assert.equal(await selected(w), 'cover')
  assert.equal(await w.locator('pre').count(), 0)
  await open(page, 'surface-alpha')
  assert.equal(await selected(w), 'all')
  console.log('PASS isolated widgets and Sessions; hidden tab stops the pulse')

  const phase = w.getByLabel('表示例')
  const oldDot = await dot(w).elementHandle()
  await applyJson(w, json)
  assert(await dot(w).evaluate((node, original) => node === original, oldDot))
  assert.equal(await motion(w), 1)
  await button(w, '全ページ').click()
  await w.getByText('選択を確認中…').waitFor()
  await phase.selectOption('disabled')
  await wait(520)
  assert.equal(await w.locator('pre').count(), 0)
  assert.equal(await selected(w), 'cover')
  assert(await button(w, '全ページ').isDisabled())
  assert(await dot(w).evaluate((node, original) => node === original, oldDot))
  await oldDot.dispose()
  console.log('PASS repeated input preserved the icon; disabling in flight canceled the previous selection')
  for (const key of ['waiting', 'done', 'loading', 'empty', 'disabled', 'failed']) {
    await phase.selectOption(key)
    await compare(w, record(json, [], example(key)).initial)
  }
  await waitFor(async () => await motion(w) === 1, 'no error pulse')
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await waitFor(async () => await motion(w) === 0, 'reduced motion ignored')
  await w.getByText('再確認が必要').waitFor()
  await snap(page, 'dark-static')
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  await phase.selectOption('loading')
  assert.equal(await motion(w), 0)
  for (const [key, reason] of [['removed', '登録が削除'], ['expired', '有効期限']]) {
    await phase.selectOption(key)
    await w.getByRole('alert').filter({ hasText: reason }).waitFor()
    assert.equal(await w.locator('button[aria-pressed]').count(), 0)
  }
  console.log('PASS wait/done/update/empty/disabled/error/removed/expiry, attention cleared, reduced motion static')

  await phase.selectOption('running')
  const altered = JSON.parse(json)
  altered.parts[0].title = '再確認する冊子'
  await applyJson(w, JSON.stringify(altered))
  await compare(w, record(JSON.stringify(altered)).initial)
  altered.parts[2].contract = 'range/2'
  await applyJson(w, JSON.stringify(altered))
  await w.getByRole('alert').filter({ hasText: '契約が一致しません' }).waitFor()
  assert.equal(await w.locator('button[aria-pressed]').count(), 0)
  await applyJson(w, json.replace('"display"', '"unhandled"'))
  await w.getByRole('alert').filter({ hasText: '未対応' }).waitFor()
  await applyJson(w, json.replace('冊子の確認', '<b>テキスト</b>'))
  await w.getByRole('alert').filter({ hasText: 'エラー' }).waitFor()
  assert.equal(await w.locator('b,svg,a,img,script').count(), 0)
  await applyJson(w, json)
  await page.setViewportSize({ width: 390, height: 820 })
  await w.getByRole('heading', { name: '冊子の確認' }).waitFor()
  await wait(500)
  assert(await panel(page).evaluate(n => n.scrollWidth <= n.clientWidth + 1))
  await snap(page, 'compact')
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS changed display, no contract fallback, unsupported vs error, mobile width, no external attempts')

} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
