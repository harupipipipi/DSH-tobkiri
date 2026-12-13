// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { zstdDecompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'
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
const root = mkdtempSync(join(tmpdir(), 'schedule-evidence-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
const records = []
const taskId = 'demo-daily'
const scheduleFile = join(state, 'storages/schedule.json')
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
  await seedSession('demo-finished', [
    { kind: 'completed' }, { kind: 'aborted', reason: { kind: 'user' } },
    { kind: 'error', error: { message: 'test-failure-private', code: 'UNKNOWN' } },
  ])
  await seedSession('demo-interrupted', [null])
  add('demo-finished', 'no-acceptance-id')

  const record = {
    id: taskId, kind: 'every', title: '合成記録の確認', prompt: 'test-instruction-private',
    everySeconds: 3600, scheduledAt: '2026-10-06T19:00:00.000Z',
  }
  const { prompt, ...lastDelivery } = records.at(-1)
  const paused = {
    record, target: { kind: 'new' }, status: 'paused',
    involvedSessionIds: ['demo-finished', 'demo-interrupted'], lastDelivery,
    deliveryHistory: { records, earlierRecordsUnavailable: false, earlierRecordsPruned: true },
  }
  mkdirSync(dirname(scheduleFile), { recursive: true })
  writeFileSync(scheduleFile, JSON.stringify({
    unit: { name: 'schedule', version: 2 }, global: null, tables: { tasks: { [taskId]: paused } },
  }) + '\n')
}

function add(targetSessionId, messageId) {
  const start = Date.UTC(2026, 9, 6, 14 + records.length)
  records.push({ messageId, targetSessionId, prompt: 'test-snapshot-private',
    scheduledAt: new Date(start).toISOString(), deliveredAt: new Date(start + 400).toISOString() })
}

// Write only fixture JSONL and the paused Schedule domain, offline. Never call Schedule or an Agent.
async function seedSession(id, endings) {
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const { SESSION_FORMAT_VERSION } = await load('dsh-session')
  const { createMessage, createUserMessage, createAssistantMessage } = await load('dsh-llm')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root: join(state, 'sessions'), compression: 'zstd' })
    const createdAt = Date.UTC(2026, 9, 6, 13)
    const writer = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id, cwd: work, createdAt, isSeeded: false,
    })
    try {
      const entries = [{ type: 'model/selection', data: { provider: 'fixture', model: 'fixture' } }]
      for (const [index, reason] of endings.entries()) {
        const turn = index + 1, step = 1
        const message = createUserMessage({
          source: { kind: 'schedule' }, content: [{ type: 'text', text: 'test-input-private' }],
        })
        add(id, message.id)
        entries.push(
          { type: 'turn/start', data: { turn } },
          { type: 'step/start', data: { turn, step } },
        )
        if (index === 0) entries.push({ type: 'system/message', surfaceOp: 'append', data: { turn, step,
          message: createMessage({ role: 'system', source: { kind: 'system-prompt', sections: [] }, content: [] }) } })
        entries.push({ type: 'user/message', surfaceOp: 'append', data: message })
        if (!reason) break // intentionally open: the official cold reader must synthesize interrupted.
        if (reason.kind === 'completed') {
          const body = [{ type: 'text', text: 'test-answer-private' }]
          entries.push({ type: 'assistant/message', surfaceOp: 'append', data: { turn, step,
            message: createAssistantMessage({ content: body, source: { provider: 'fixture', model: 'fixture' } }),
            stream: [
              { type: 'chunk', time: createdAt + 3, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
              { type: 'text-chunks', time0: createdAt + 3, index: 0, dt: [], texts: [body[0].text] },
              { type: 'chunk', time: createdAt + 4, chunk: { type: 'block-end', index: 0, block: body[0] } },
              { type: 'chunk', time: createdAt + 4, chunk: { type: 'finish', reason: { kind: 'stop' } } },
            ] } })
        }
        entries.push({ type: 'step/end', data: { turn, step } }, { type: 'turn/end', data: { turn, reason } })
      }
      await writer.append(entries.map((event, seq) => ({ ...event, seq, time: createdAt + seq })))
      await writer.flush()
    } finally { await writer.close() }
  } finally { await ctx.fiber.dispose() }
}

function hashes(only) {
  const files = [scheduleFile, ...readdirSync(join(state, 'sessions'), { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort()]
  return Object.fromEntries(files.filter(path => !only || path in only).map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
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
async function check(round) {
  const page = await view()
  const open = button(page, '予定の配信履歴')
  await open.waitFor()
  // The stock Web shell initializes its own empty Session before the first panel is opened.
  for (let i = 0; i < 60 && countLogs() < 3; i++) await wait(100)
  assert(countLogs() >= 3)
  const before = hashes()
  await open.click()
  const panel = page.getByRole('region', { name: '予定の配信履歴' })
  await button(panel, '予定を選ぶ').click()
  await panel.getByRole('button', { name: /合成記録の確認/ }).click()
  await panel.getByText('保存上限により一部の記録が削除されています。').waitFor()
  assert.equal(await panel.getByText('ターン未照合').count(), 5)
  const outcomes = ['unconfirmed', 'interrupted', 'error', 'aborted', 'completed']
  for (const [i, expected] of outcomes.entries()) {
    const row = panel.getByRole('listitem').nth(i)
    await button(row, 'ターンを照合').click()
    await row.locator('[data-state="' + expected + '"]').waitFor()
    assert.equal(await row.locator('details').count(), i ? 1 : 0)
    assert.doesNotMatch(await panel.textContent(), /test-\w+-private/)
  }
  const failure = panel.getByRole('listitem').nth(2)
  await failure.getByText('会話とターン 3 の記録を開く').click()
  await failure.getByText('demo-finished').waitFor()
  await failure.getByText(records[2].messageId).waitFor()
  await button(failure, '再照合').click()
  await failure.locator('[data-state="error"]').waitFor()
  if (SCREENSHOTS) await panel.screenshot({ path: join(SCREENSHOTS, 'read-' + round + '.png') })
  await page.setViewportSize({ width: 390, height: 830 })
  await wait(300)
  assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await panel.locator('a, form, input, textarea').count(), 0)
  assert.deepEqual(Object.keys(hashes()), Object.keys(before))
  await page.close()
  console.log('PASS ' + round + ': receipt-only / crash / failure / cancel / completed + exact ID and passive recheck')
}

const countLogs = () => Object.keys(hashes()).filter(file => file.endsWith('.jsonl.zstd')).length
function verifyStorage(baseline) {
  assert.deepEqual(hashes(baseline), baseline)
  const logs = Object.keys(hashes()).filter(file => file.endsWith('.jsonl.zstd'))
  const turns = logs.flatMap(file => zstdDecompressSync(readFileSync(file)).toString().match(/"turn\/start"/g) ?? [])
  assert.equal(turns.length, 4, 'No new turns beyond the four seeded ones')
}

try {
  await seed()
  const baseline = hashes()
  assert(Object.keys(baseline).length >= 3)
  await bootBrowser()
  await start()
  await check('first')
  const old = base.port
  await stop()
  verifyStorage(baseline)
  await start()
  assert.notEqual(base.port, old)
  await check('restart')
  await stop()
  verifyStorage(baseline)
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS different port, unchanged fixture storage, no browser errors or external attempts recorded')

} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
