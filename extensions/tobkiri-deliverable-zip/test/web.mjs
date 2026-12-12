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
import { unzipSync } from 'fflate'

const { DSH_MODULES, CHROMIUM, SCREENSHOTS } = process.env
assert(DSH_MODULES, 'Point DSH_MODULES at the trusted node_modules containing @deepseek-ai/dsh 0.3.0-rc.1')
const dsh = name => join(DSH_MODULES, '@deepseek-ai', name)
assert.equal(JSON.parse(readFileSync(join(dsh('dsh'), 'package.json'))).version, '0.3.0-rc.1')
const load = name => import(pathToFileURL(join(dsh(name), 'lib/index.js')))
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'zip-proof-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
const first = Buffer.from([0, 255, 8, 17, 19]), second = Buffer.from('合成出力\n')
const title = 'ZIP-17 合成テスト'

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
  const samples = [['A/demo.bin', first], ['B/demo.bin', second], ['left-out.txt', 'not selected']]
  const files = samples.map(([file, data]) => {
    const path = join(work, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
    return { path }
  })
  writeFileSync(join(work, 'not-presented.txt'), 'never a candidate')
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const { SESSION_FORMAT_VERSION } = await load('dsh-session')
  const { createUserMessage, createAssistantMessage } = await load('dsh-llm')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root: join(state, 'sessions'), compression: 'zstd' })
    const createdAt = Date.now() - 1000
    const writer = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: 'zip-proof', cwd: work, createdAt, isSeeded: false,
    })
    try {
      const turn = 1, step = 1
      const body = [{ type: 'text', text: '合成のファイルを提示しました。' }]
      const events = [
        { type: 'turn/start', data: { turn } },
        { type: 'user/message', surfaceOp: 'append',
          data: createUserMessage({ content: [{ type: 'text', text: title }], source: { kind: 'user' } }) },
        { type: 'step/start', data: { turn, step } },
        { type: 'deliverables/presented', data: { turn, callId: 'synthetic', files } },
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
try {
  await seed()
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
  const base = new URL(url)
  browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] })
  const page = await browser.newPage({ locale: 'ja-JP', acceptDownloads: true, serviceWorkers: 'block',
    viewport: { width: 1200, height: 920 } })
  page.setDefaultTimeout(8000)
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
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByText(/^(?:無題|ZIP-17 合成テスト)$/).first().click()
  const region = page.getByRole('region', { name: '提示ファイルのZIP' })
  const click = name => region.getByRole('button', { name, exact: true }).click()
  await region.waitFor()
  const notice = page.getByRole('note', { name: /会話を始める前にモード/ })
  if (await notice.isVisible()) await notice.getByRole('button').click()
  await click('ファイルを選んで ZIP 保存')
  assert.equal(await page.locator('[data-presented-file]').count(), 3)
  const choices = region.getByRole('checkbox')
  assert.equal(await choices.count(), 3)
  assert.equal(await region.locator('input:checked').count(), 0)
  await choices.nth(0).check()
  await choices.nth(1).check()
  await click('選択を確認')
  await region.getByText('ZIP の内容を確認').waitFor()
  const preview = await region.innerText()
  assert(preview.includes('demo (2).bin'))
  assert(!preview.includes('left-out') && !preview.includes(root))
  if (SCREENSHOTS) {
    if (await notice.isVisible()) await notice.getByRole('button').click()
    await region.screenshot({ path: join(SCREENSHOTS, 'web-panel.png'), animations: 'disabled' })
  }
  const [download] = await Promise.all([page.waitForEvent('download'), click('この内容で ZIP を保存')])
  assert.equal(download.suggestedFilename(), 'deliverables.zip')
  const raw = readFileSync(await download.path())
  const files = unzipSync(raw)
  assert.deepEqual(Object.keys(files), ['demo.bin', 'demo (2).bin'])
  assert.deepEqual(Buffer.from(files['demo.bin']), first)
  assert.deepEqual(Buffer.from(files['demo (2).bin']), second)
  if (SCREENSHOTS) writeFileSync(join(SCREENSHOTS, 'synthetic.zip'), raw)
  await region.getByText('ZIPのダウンロードを要求しました').waitFor()
  await click('閉じる')
  await page.getByRole('button', { name: /left-out\.txtをサイドバーでプレビュー/ }).click()
  await page.getByText('not selected', { exact: true }).first().waitFor()
  console.log('PASS existing single-file sidebar preview')
  await page.getByRole('button', { name: 'その他の操作', exact: true }).click()
  const [history] = await Promise.all([page.waitForEvent('download'),
    page.getByText('セッションログをダウンロード', { exact: true }).click()])
  const original = unzipSync(readFileSync(await history.path()))
  assert.equal(Object.keys(original).length, 1)
  assert.match(Object.keys(original)[0], /session(?:\.v[0-9]+)?\.jsonl$/)
  const jsonl = Buffer.from(Object.values(original)[0]).toString()
  assert(jsonl.includes('deliverables/presented') && jsonl.includes('left-out.txt'))
  assert(!jsonl.includes('not selected'))
  console.log('PASS existing Session ZIP: declaration, no presented file bytes')
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS DSH web 0.3.0-rc.1: 3 cards, 2 chosen, deduplicated names and exact bytes, no external traffic')
} catch (error) {
  console.error(error.name, error.message.replace(/https?:\/\/\S+/g, '<url>').replaceAll(root, '<tmp>').slice(0, 440))
  process.exitCode = 1
} finally {
  await browser?.close()
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await Promise.race([exit, wait(2000)])
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exit }
  }
  console.log('page errors:', errors, 'non-local attempts (Web/Host):', outside, Number(existsSync(guard)))
  rmSync(root, { recursive: true, force: true })
}
