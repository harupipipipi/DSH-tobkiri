// Official DSH Web with synthetic JSONL histories and a disconnected
// client fixture. The normal approval composer remains the only decision UI.
import { chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, copyFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
if (process.argv.length !== 4) throw new Error('Usage: node test/web.mjs DSH_BIN CHROMIUM')
const cli = realpathSync(process.argv[2])
const executablePath = realpathSync(process.argv[3])
const resolvePlugin = createRequire(cli).resolve
const dsh = name => import(pathToFileURL(resolvePlugin('@deepseek-ai/' + name)))
const root = mkdtempSync(join(tmpdir(), 'tobkiri-review-test-'))
const home = join(root, 'home')
const state = join(home, '.dsh')
const profile = join(state, 'profiles/web')
const work = join(home, 'working')
const guard = join(root, 'blocked')

const other = join(home, 'other')
async function prepare() {
  const { initProfile } = await dsh('dsh-app-boot')
  const extension = 'dsh-tobkiri-one-shot-review'
  const fixture = 'dsh-review-fixture'
  for (const directory of [work, other]) mkdirSync(directory, { recursive: true })
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', extension, fixture])
  const stub = join(profile, 'node_modules', fixture)
  mkdirSync(stub, { recursive: true })
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), join(profile, 'node_modules', extension), 'dir')
  copyFileSync(fileURLToPath(new URL('./fixture.js', import.meta.url)), join(stub, 'client.js'))
  writeFileSync(join(stub, 'package.json'), JSON.stringify({
    name: fixture, type: 'module', version: '0.1.0', private: true, main: './index.js',
    exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
    dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' },
      client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-approval'] } },
  }))
  writeFileSync(join(stub, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: fixture, name: fixture }] }]))
  writeFileSync(join(stub, 'index.js'), 'export function apply() {}')
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
}


async function history() {
  const { Context } = await dsh('cordis')
  const { SESSION_FORMAT_VERSION } = await dsh('dsh-session')
  const Jsonl = await dsh('dsh-session-persistence-jsonl')
  const { createUserMessage, createMessage } = await dsh('dsh-llm')
  const ctx = new Context()
  try {
    await ctx.plugin(Jsonl, { root: join(state, 'sessions') })
    let start = Date.now() - 60000
    for (const id of ['other', 'a', 'b', 'home']) {
      const handle = await ctx.sessionPersistence.create({
        version: SESSION_FORMAT_VERSION, id: 'sample-' + id, createdAt: start,
        isSeeded: false, cwd: id === 'other' ? other : work, delegationDepth: 0,
      })
      const user = createUserMessage({
        content: [{ type: 'text', text: 'Example ' + id }], source: { kind: 'user' },
      })
      const answer = createMessage({
        role: 'assistant', content: [{ type: 'text', text: 'Synthetic response ' + id }],
        source: { kind: 'model', provider: 'offline', model: 'synthetic' },
      })
      await handle.append([
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'user/message', surfaceOp: 'append', data: user },
        { type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, stream: [], message: answer } },
        { type: 'step/end', data: { turn: 1, step: 1 } },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ].map((item, seq) => ({ ...item, seq, time: start + seq + 1 })))
      await handle.close()
      start += 100
    }
  } finally { await ctx.fiber.dispose() }
}

let child, browser, errors = 0, outside = 0
async function start() {
  const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', GUARD_LOG: guard,
    LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + new URL('./loopback-only.mjs', import.meta.url).href }
  child = spawn(process.execPath, [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
    { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  const add = b => { log = (log + b.toString()).slice(-8192) }
  child.stdout.on('data', add)
  child.stderr.on('data', add)
  for (let i = 0; i < 240; i++) {
    const url = log.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/[^\s\x1b]+/)?.[0]
    if (url) return url
    if (child.exitCode !== null) break
    await wait(90)
  }
  throw Error('Local web did not start')
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill('SIGTERM')
  await Promise.race([exit, wait(1800)])
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exit }
}
try {
  await prepare()
  await history()
  const url = await start()
  const host = new URL(url)
  browser = await chromium.launch({ executablePath, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
  ] })
  const p = await browser.newPage({ viewport: { width: 1280, height: 950 }, locale: 'ja-JP', serviceWorkers: 'block' })
  p.setDefaultTimeout(10000)
  p.on('pageerror', () => { errors++ })
  await p.context().route('**/*', async route => {
    const dest = new URL(route.request().url())
    if (dest.origin === host.origin) return route.continue()
    outside++
    return route.abort()
  })
  await p.context().routeWebSocket('**/*', ws => {
    const dest = new URL(ws.url())
    if (dest.host === host.host && dest.protocol === 'ws:') ws.connectToServer()
    else { outside++; ws.close() }
  })
  await p.goto(url, { waitUntil: 'domcontentloaded' })

  const button = (view, name) => view.getByRole('button', { name, exact: true })
  const opener = button(p, '承認待ち')
  const modal = p.getByRole('dialog', { name: '承認待ちの確認' })
  const a = modal.getByRole('article').filter({ hasText: 'Sample A' })
  const b = modal.getByRole('article').filter({ hasText: 'Sample B' })
  const next = view => button(view, '標準の確認画面へ')
  const choose = view => button(view, 'この要求を確認')
  const status = () => p.evaluate(() => window.testReview.read())
  await p.getByText('無題', { exact: true }).first().click()
  await opener.waitFor()
  await p.waitForFunction(() => Boolean(window.testReview))
  await opener.click()
  await modal.getByText('現在確認できる要求はありません。').waitFor()
  await p.evaluate(() => window.testReview.start())
  await a.getByText('架空の原稿を整理').waitFor()
  await b.getByText('架空の表を確認').waitFor()
  assert.equal(await modal.getByRole('article').count(), 2)
  assert.equal(await modal.getByText('別の範囲').count(), 0)
  assert.equal(await next(modal).count(), 0)
  assert.equal(await modal.getByText(/期限・内容の版/).count(), 2)
  console.log('PASS: two unselected items in the same workspace, unrelated request excluded.')

  await button(b, '保留').click()
  await choose(a).click()
  await next(a).waitFor()
  assert.equal(await next(b).count(), 0)
  await p.evaluate(() => window.testReview.replace())
  await a.getByText('差し替え後の原稿を整理').waitFor()
  await a.getByText(/提示が変わりました/).waitFor()
  assert.equal(await next(modal).count(), 0)
  await button(b, '保留を解除').waitFor()
  await choose(a).click()
  await p.evaluate(() => window.testReview.expire())
  await modal.getByText(/提示終了/).waitFor()
  assert.equal(await a.count(), 0)
  assert.equal(await next(modal).count(), 0)
  assert.deepEqual(await status(), { decisions: 0, withdrawn: 2 })
  console.log('PASS: replacement resets only the changed item; synthetic expiry removes it without a decision.')

  await p.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await opener.click()
  await button(b, '保留').waitFor()
  await p.evaluate(() => window.testReview.replace())
  await choose(a).waitFor()
  await choose(b).press('Enter')
  await next(b).click()
  await modal.waitFor({ state: 'hidden' })
  const standard = p.locator('[data-approval-key]').filter({ hasText: '架空の表を確認' })
  await standard.waitFor()
  await p.getByText('Synthetic response b', { exact: true }).waitFor()
  await button(standard, '1 回だけ許可').waitFor()
  await button(standard, '拒否').waitFor()
  await opener.click()
  await modal.waitFor()
  await choose(a).waitFor()
  await choose(b).waitFor()
  assert.equal(await next(modal).count(), 0)
  await p.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await standard.waitFor()
  assert.deepEqual(await status(), { decisions: 0, withdrawn: 2 })
  assert.equal(errors + outside, 0)
  assert(!existsSync(guard))
  console.log('PASS: selected conversation + original DSH approval card, Escape/hold/review sent no decisions.')
} catch (e) {
  process.exitCode = 1
  // Suppress launch URL and WebView details even in failure reports.
  console.error('DSH synthetic review test failed:', e.name, e.stack?.match(/web\.mjs:\d+/)?.[0] || '')
} finally {
  await browser?.close()
  await stop()
  if (outside || errors || existsSync(guard)) process.exitCode = 1
  console.log('Page errors:', errors, 'Blocked unexpected requests:', outside, 'Host loopback only:', !existsSync(guard))
  rmSync(root, { recursive: true, force: true })
}
