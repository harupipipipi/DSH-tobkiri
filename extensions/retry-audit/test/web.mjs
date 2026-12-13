// DSH Web + anonymous throwaway profile. Only a disconnected synthetic
// receiver, no external model, user account or previous configuration.
import { chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { symlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
if (process.argv.length !== 4) throw Error('Usage: node test/web.mjs DSH_BIN CHROMIUM')
const cli = realpathSync(process.argv[2])
const executablePath = realpathSync(process.argv[3])
const resolvePlugin = createRequire(cli).resolve
const dsh = name => import(pathToFileURL(resolvePlugin('@deepseek-ai/' + name)))
const root = mkdtempSync(join(tmpdir(), 'tobkiri-retry-test-'))
const home = join(root, 'home')
const state = join(home, '.dsh')
const profile = join(state, 'profiles/web')
const work = join(home, 'working')
const guard = join(root, 'blocked')
const trace = join(root, 'count')
async function prepare() {
  const { initProfile } = await dsh('dsh-app-boot')
  const fixture = 'dsh-test-retry'
  const extension = 'dsh-tobkiri-retry-audit'
  mkdirSync(work, { recursive: true })
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', extension, fixture])
  const stub = join(profile, 'node_modules', fixture)
  mkdirSync(stub, { recursive: true })
  writeFileSync(join(stub, 'package.json'), JSON.stringify({
    name: fixture, type: 'module', version: '0.1.0', private: true, main: './index.js',
    dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(stub, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: fixture, name: fixture }] }]))
  writeFileSync(join(stub, 'index.js'), 'export { apply, inject } from ' + JSON.stringify(new URL('./host.mjs', import.meta.url).href))
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), join(profile, 'node_modules', extension), 'dir')
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    { id: 'agent-default-model', config: { provider: 'synthetic-a', model: 'exact' } },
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
      { type: 'system/message', surfaceOp: 'append',
        data: { turn: 1, step: 1, message: createMessage({
          role: 'system', content: [{ type: 'text', text: 'Synthetic protected baseline' }],
          source: { kind: 'system-prompt', reset: true, sections: [
            { name: 'test:baseline', state: 'active', order: -900, contentIndex: 0 },
          ] },
        }) } },
      { type: 'user/message', surfaceOp: 'append', data: user },
      { type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, stream: [], message: answer } },
      { type: 'step/end', data: { turn: 1, step: 1 } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ].map((item, seq) => ({ ...item, seq, time: start + seq + 1 })))
    await handle.close()
  } finally { await ctx.fiber.dispose() }
}

async function assertAudit() {
  const { Context } = await dsh('cordis')
  const Jsonl = await dsh('dsh-session-persistence-jsonl')
  const ctx = new Context()
  try {
    await ctx.plugin(Jsonl, { root: join(state, 'sessions') })
    const handle = await ctx.sessionPersistence.open('sample-home', 'read')
    const events = (await handle.read()).events
    await handle.close()
    const commands = events.filter(e => e.type === 'command/run' && e.data.name === 'retryaudit')
    assert(commands.length === 7 && commands.every(e => !Object.hasOwn(e.data, 'args')))
    const done = events.filter(e => e.type === 'command/done' && commands.some(c => c.data.commandId === e.data.commandId))
    assert.equal(commands.length, done.length)
    assert(!/PRIVATE_|Offline|Synthetic|synthetic-|exact/.test(JSON.stringify(done)))
    assert.equal(events.filter(e => e.type === 'llm/retry').length, 4)
    assert.equal(events.filter(e => e.type === 'llm/retry-started').length, 4)
    assert.equal(events.filter(e => e.type === 'tool/call').length, 0)
    assert.equal(events.filter(e => e.type === 'turn/start').length, 6)
    console.log('PASS: cold JSONL audit, 4 stock retries, no tool execution or diagnostic payload leakage.')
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
    await p.keyboard.type('/retryaudit', { delay: 35 })
    await p.getByText('直近の再試行と切替できない理由を確認', { exact: true }).last().click()
    if (args) await p.keyboard.insertText(args)
    await p.keyboard.press('Enter')
  }
  const check = async (arg, prefix) => {
    const current = p.getByText(prefix)
    const n = await current.count()
    await ask(arg)
    await current.nth(n).waitFor()
    return current.nth(n)
  }
  const turns = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n') : []
  const send = async n => {
    await input.click()
    await p.keyboard.insertText('Synthetic ' + n)
    await p.keyboard.press('Enter')
    if (n <= 3) await p.getByText('Offline ' + n, { exact: true }).waitFor()
    for (let i = 0; i < 100 && turns().length < n; i++) await wait(45)
    assert.equal(turns().length, n)
    await wait(250)
  }
  const inspect = async (...expected) => {
    const before = turns()
    const heading = await check('', /^代替不可：/)
    await heading.click()
    const detail = await p.locator('pre').filter({ hasText: 'DSH 上の要求先 A' }).last().innerText()
    for (const text of expected) assert(detail.includes(text))
    assert(!/PRIVATE_|Offline|Synthetic|synthetic-|exact/.test(detail))
    await heading.click()
    assert.deepEqual(turns(), before)
  }
  await check('', /^照合不可：/)
  await send(1)
  await inspect('対象のレート制限を確認できません', '予約 0、開始 0', '20 入力 / 2 出力')
  await send(3)
  await inspect('受理状況が不明', '試行結果 2 件', 'A2', '予約 1、開始 1、再試行上限 1', '完了')
  console.log('PASS: ordinary success + pre-output 429 recovered on A by stock retry; no B, no command calls.')
  await send(5)
  await inspect('429より前に出力関連の記録', '本文差分 +', '予約 1、開始 1')
  await send(7)
  await inspect('ツール要求の記録', 'ツール要求生成 +', 'ツール呼び出し記録：なし')
  await send(9)
  await inspect('受理状況が不明', '出力開始記録なし', '429 / RATE_LIMIT', '利用量不明')
  await check('PRIVATE_COMMAND_MARKER', /^引数・添付なし/)
  assert.deepEqual(turns(), Array(9).fill('synthetic-a/exact'))
  console.log('PASS: 429 after partial output, tool-start, and before output; 5 sends / 9 fixture calls / 0 on B.')
  await browser.close()
  browser = undefined
  await stop()
  await assertAudit()
  assert.equal(errors + outside, 0)
  assert(!existsSync(guard))
} catch (e) {
  process.exitCode = 1
  // Suppress launch URL and WebView details even in failure reports.
  console.error('DSH synthetic retry test failed:', e.name, e.stack?.match(/web\.mjs:\d+/)?.[0] || '')
} finally {
  await browser?.close()
  await stop()
  if (outside || errors || existsSync(guard)) process.exitCode = 1
  console.log('Page errors:', errors, 'Blocked unexpected requests:', outside, 'Host loopback only:', !existsSync(guard))
  rmSync(root, { recursive: true, force: true })
}
