// Real DSH CLI, Host attachment storage, persisted synthetic conversation,
// and browser. No provider, account, existing profile or external requests.
import { chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { build } from '../build.mjs'

if (process.argv.length !== 4) throw new Error('Usage: node test/web.mjs DSH_BIN CHROMIUM')
const cli = realpathSync(process.argv[2])
const executablePath = realpathSync(process.argv[3])
const resolvePlugin = createRequire(cli).resolve
const dsh = name => import(pathToFileURL(resolvePlugin('@deepseek-ai/' + name)))
const root = mkdtempSync(join(tmpdir(), 'tobkiri-image-test-'))
const home = join(root, 'home')
const state = join(home, '.dsh')
const profile = join(state, 'profiles/web')
const work = join(home, 'working')
const guard = join(root, 'blocked')
const patch = join(root, 'consent/consent.patch.yml')
async function prepare() {
  build(cli, join(root, 'consent'))
  assert.throws(() => build(cli, join(root, 'consent')), { code: 'EEXIST' })
  const { initProfile } = await dsh('dsh-app-boot')
  mkdirSync(work, { recursive: true })
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwLr6LFTEMpAQAJCFIkaZ3FMsAAAAASUVORK5CYII=', 'base64')
const marker = 'Illustrated synthetic history'
const markdown = [
  '![小鳥](https://media.example/one.png?illustration=1)',
  '![雲][sky]',
  '[![ロゴ](https://media.example/three.png)](https://links.example/about)',
  '![再掲](https://media.example/one.png?illustration=1)',
  '![保留](http://blocked.example/plain.png)',
  '![ローカル](./local.png) [通常リンク](https://links.example/manual)',
  '[sky]: https://media.example/two.png',
].join('\n\n')
async function history() {
  writeFileSync(join(work, 'local.png'), png)
  const { Context } = await dsh('cordis')
  const { SESSION_FORMAT_VERSION } = await dsh('dsh-session')
  const Jsonl = await dsh('dsh-session-persistence-jsonl')
  const { default: Attachment } = await dsh('dsh-attachment-local')
  const { createUserMessage, createMessage } = await dsh('dsh-llm')
  const ctx = new Context()
  try {
    await ctx.plugin(Jsonl, { root: join(state, 'sessions') })
    await ctx.plugin(Attachment, { dshHome: state })
    const attachment = await ctx.attachments.saveImage({ data: png, mediaType: 'image/png', name: 'kept.png' })
    const start = Date.now() - 60000
    const handle = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: 'sample-still-life', createdAt: start,
      isSeeded: false, cwd: work, delegationDepth: 0,
    })
    const user = createUserMessage({
      content: [{ type: 'text', text: marker }, { type: 'image', attachment }], source: { kind: 'user' },
    })
    const answer = createMessage({
      role: 'assistant', content: [{ type: 'text', text: markdown }],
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
  } finally { await ctx.fiber.dispose() }
}

let child, browser, errors = 0, outside = 0
async function start() {
  const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', GUARD_LOG: guard,
    LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + new URL('./loopback-only.mjs', import.meta.url).href }
  child = spawn(process.execPath, [cli, '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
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
  const observed = []
  let delayed
  await p.context().route('**/*', async route => {
    const dest = new URL(route.request().url())
    if (dest.origin === host.origin) return route.continue()
    if (dest.origin === 'https://media.example') {
      const request = route.request()
      const headers = await request.allHeaders()
      observed.push({ target: dest.pathname + dest.search, type: request.resourceType(),
        private: Boolean(headers.cookie || headers.authorization || headers.referer) })
      const send = () => route.fulfill({
        status: dest.pathname === '/two.png' && observed.filter(x => x.target === '/two.png').length === 1 ? 403 : 200,
        headers: { 'access-control-allow-origin': host.origin, 'content-type': 'image/png' },
        body: png,
      })
      if (dest.pathname === '/three.png') { delayed = send; return }
      return send()
    }
    outside++
    return route.abort()
  })
  await p.context().routeWebSocket('**/*', ws => {
    const dest = new URL(ws.url())
    if (dest.host === host.host && dest.protocol === 'ws:') ws.connectToServer()
    else { outside++; ws.close() }
  })
  await p.goto(url, { waitUntil: 'domcontentloaded' })
  const session = p.getByText('無題', { exact: true }).first()
  await session.click()
  const ready = p.locator('[data-tobkiri-image=held]')
  const card = text => p.locator('[data-tobkiri-image]').filter({ hasText: text })
  const action = (text, label) => card(text).getByRole('button', { name: label, exact: true })
  const load = text => action(text, 'この画像を読み込む')
  await load('小鳥').waitFor()
  assert.equal(await ready.count(), 4)
  assert.equal(await p.locator('[data-tobkiri-image=blocked]').count(), 1)
  assert.equal(await p.locator('[data-tobkiri-image] img').count(), 0)
  for (const alt of ['kept.png', 'ローカル']) {
    const image = p.getByAltText(alt, { exact: true })
    await image.scrollIntoViewIfNeeded()
    await p.waitForFunction(a => [...document.images].some(n => n.alt === a && n.complete && n.naturalWidth === 8), alt)
  }
  assert.equal(await p.locator('a [data-tobkiri-image]').count(), 0)
  assert.equal(await p.locator('a[href="https://links.example/about"]').count(), 1)
  assert.equal(await p.locator('a[href="https://links.example/manual"]').count(), 1)
  await action('小鳥', 'URLを確認').click()
  assert((await card('小鳥').innerText()).includes('https://media.example/one.png?illustration=1'))
  await action('小鳥', 'URLを隠す').click()
  await load('小鳥').evaluate(element => element.click())
  await wait(120)
  assert.equal(observed.length, 0)
  console.log('PASS: DSH restored history; 4 held, 1 blocked, 0 requests. Host attachment and workspace image decoded.')
  await load('小鳥').press('Enter')
  await action('小鳥', '非表示に戻す').waitFor()
  await p.waitForFunction(() => document.querySelector('[data-tobkiri-image=loaded] img')?.naturalWidth === 8)
  assert.equal(await card('再掲').locator('img').count(), 0)
  assert.deepEqual(observed, [{ target: '/one.png?illustration=1', type: 'fetch', private: false }])
  assert.equal(await ready.count(), 3)
  const loaded = await card('小鳥').locator('img').getAttribute('src')
  assert(loaded.startsWith('blob:'))
  await action('小鳥', '非表示に戻す').click()
  // A revoked in-memory image can no longer be reused after withdrawal.
  assert.equal(await p.evaluate(async src => {
    try { await fetch(src); return true } catch { return false }
  }, loaded), false)
  await load('小鳥').waitFor()
  assert.equal(await ready.count(), 4)
  console.log('PASS: only the selected URL loaded, no cookie/auth/referrer, equal URL stays held; undo.')
  await load('雲').click()
  await action('雲', '再試行').waitFor()
  await action('雲', '再試行').click()
  await action('雲', '非表示に戻す').waitFor()
  assert.equal(observed.length, 3)
  console.log('PASS: referenced image, error disclosure, one explicit retry.')
  await load('ロゴ').click()
  await action('ロゴ', '中止').waitFor()
  for (let i = 0; i < 40 && !delayed; i++) await wait(20)
  assert(delayed)
  await action('ロゴ', '中止').click()
  await delayed().catch(() => {})
  await wait(80)
  assert.equal(await card('ロゴ').locator('img').count(), 0)
  assert.equal(observed.length, 4)
  assert.equal(new URL(p.url()).origin, host.origin)
  console.log('PASS: cancel pending linked image; late fulfillment ignored and no link navigation.')
  await p.getByRole('button', { name: '新規セッション', exact: true }).first().click()
  await load('小鳥').waitFor({ state: 'hidden' })
  await p.getByText(/^(無題|Illustrated synthetic history)$/).first().click()
  await load('雲').waitFor()
  assert.equal(await ready.count(), 4)
  assert.equal(observed.length, 4)
  console.log('PASS: switch session and return; consent not shared across views.')
  await load('雲').click()
  await action('雲', '非表示に戻す').waitFor()
  assert.equal(observed.length, 5)
  await p.reload({ waitUntil: 'domcontentloaded' })
  const coldRow = p.getByText(/^(無題|Illustrated synthetic history)$/).first()
  await coldRow.waitFor()
  if (!await ready.count()) await coldRow.click()
  await load('雲').waitFor()
  assert.equal(await ready.count(), 4)
  assert.equal(observed.length, 5)
  assert.equal(outside + errors, 0)
  assert(!existsSync(guard))
  console.log('PASS: re-open history with no persisted consent and no automatic refetch.')
} catch (e) {
  process.exitCode = 1
  // Suppress launch URL and WebView details even in failure reports.
  console.error('DSH synthetic history test failed:', e.name, e.stack?.match(/web\.mjs:\d+/)?.[0] || '')
} finally {
  await browser?.close()
  await stop()
  if (outside || errors || existsSync(guard)) process.exitCode = 1
  console.log('Page errors:', errors, 'Blocked unexpected requests:', outside, 'Host loopback only:', !existsSync(guard))
  rmSync(root, { recursive: true, force: true })
}
