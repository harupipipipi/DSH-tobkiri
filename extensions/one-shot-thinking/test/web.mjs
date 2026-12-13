// DSH Web + anonymous throwaway profile. Only a disconnected synthetic
// receiver, no external model, user account or previous configuration.
import { chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
const root = mkdtempSync(join(tmpdir(), 'tobkiri-askonce-test-'))
const home = join(root, 'home')
const state = join(home, '.dsh')
const profile = join(state, 'profiles/web')
const work = join(home, 'working')
const guard = join(root, 'blocked')


const trace = join(root, 'count')
async function prepare() {
  const { initProfile } = await dsh('dsh-app-boot')
  const fixture = 'dsh-test-thinking'
  mkdirSync(work, { recursive: true })
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', fixture])
  const stub = join(profile, 'node_modules', fixture)
  mkdirSync(stub, { recursive: true })
  writeFileSync(join(stub, 'package.json'), JSON.stringify({
    name: fixture, type: 'module', version: '0.1.0', private: true, main: './index.js',
    dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(stub, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: fixture, name: fixture }] }]))
  writeFileSync(join(stub, 'index.js'), 'export { apply, inject } from ' + JSON.stringify(new URL('./host.mjs', import.meta.url).href))
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    { id: 'agent-default-model', config: { provider: 'test-reasoning', model: 'example-model', reasoningEffort: 'medium' } },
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
    const start = Date.now() - 60000
    const id = 'home'
    const handle = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: 'sample-' + id, createdAt: start,
      isSeeded: false, cwd: work, delegationDepth: 0,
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
  } finally { await ctx.fiber.dispose() }
}

let child, browser, errors = 0, outside = 0
async function start() {
  const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', GUARD_LOG: guard, STUB_TRACE: trace,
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

  await p.getByText('無題', { exact: true }).first().click()
  await p.getByText('Synthetic response home', { exact: true }).waitFor()
  await p.getByRole('button', { name: '閉じる', exact: true }).last().click()
  const input = p.locator('[contenteditable=true]').last()
  const ask = async args => {
    await input.click()
    await p.keyboard.type('/askonce', { delay: 35 })
    await p.getByText('選択中のモデルで単発問い合わせの可否を確認', { exact: true }).last().click()
    await p.keyboard.insertText(args)
    await p.keyboard.press('Enter')
  }
  await ask('1.5k -- Test prompt')
  await p.getByText(/未送信.*1500 トークン/).last().click()
  const preview = p.locator('pre').filter({ hasText: 'Test prompt' })
  await preview.waitFor()
  const view = await preview.innerText()
  assert(view.includes('Test prompt'))
  assert(view.includes('test-reasoning / example-model'))
  assert(view.includes('版 offline-v1') && view.includes('medium（送出：high）') && view.includes('出力枠：33030'))
  assert(view.includes('500〜32000、500 刻み') && view.includes('fixture.invalid'))
  const id = view.match(/askonce send (cmd-[a-z0-9-]+)/)?.[1]
  assert(id && !existsSync(trace))
  console.log('PASS: preview displays destination, revision, text, SDK effort high, ceiling 33030 and 1500; no request.')
  await ask('send ' + id)
  await p.getByText(/指定値を送信しました/).last().click()
  await p.locator('pre').filter({ hasText: 'Offline reply' }).waitFor()
  assert.equal(readFileSync(trace, 'utf8'), '1500\n')
  await ask('send ' + id)
  await p.getByText(/プレビューが無効です/).last().waitFor()
  await ask('32k -- ' + 'x'.repeat(140))
  await p.getByText(/500〜31500 トークンの範囲/).last().waitFor()
  assert.equal(readFileSync(trace, 'utf8'), '1500\n')
  console.log('PASS: duplicate confirmation ignored; 32k rejected for a longer prompt before a second confirmation.')
  await ask('32k -- Another prompt')
  await p.getByText(/未送信.*32000 トークン/).last().click()
  await p.locator('pre').filter({ hasText: 'Another prompt' }).waitFor()
  await ask('cancel')
  await p.getByText(/プレビューを破棄しました/).last().waitFor()
  assert.equal(readFileSync(trace, 'utf8'), '1500\n')
  console.log('PASS: explicit single send through DSH and pi-ai, no history, new 32k preview canceled.')
  await p.reload({ waitUntil: 'domcontentloaded' })
  await p.getByText(/^(無題|Example home)$/).first().click()
  await p.getByText(/指定値を送信しました/).last().click()
  const receipt = p.locator('pre').filter({ hasText: 'Offline reply' })
  await receipt.waitFor()
  const text = await receipt.innerText()
  assert(text.includes('1500 トークン') && text.includes('medium（送出：high）') && text.includes('出力枠：33030'))
  assert.equal(readFileSync(trace, 'utf8'), '1500\n')
  console.log('PASS: DSH command receipt retained after reload; no extra dispatch.')
  assert.equal(errors + outside, 0)
  assert(!existsSync(guard))
} catch (e) {
  process.exitCode = 1
  // Suppress launch URL and WebView details even in failure reports.
  console.error('DSH synthetic one-shot test failed:', e.name, e.stack?.match(/web\.mjs:\d+/)?.[0] || '')
} finally {
  await browser?.close()
  await stop()
  if (outside || errors || existsSync(guard)) process.exitCode = 1
  console.log('Page errors:', errors, 'Blocked unexpected requests:', outside, 'Host loopback only:', !existsSync(guard))
  rmSync(root, { recursive: true, force: true })
}
