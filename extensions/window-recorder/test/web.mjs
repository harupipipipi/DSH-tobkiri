// Run published DSH Web on loopback against newly seeded synthetic Sessions.
// The CLI, profile and user space of an existing installation are not used.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { synthetic } from './synthetic.mjs'

const { DSH_RUNTIME, CHROMIUM, SCREENSHOTS } = process.env
assert.ok(DSH_RUNTIME, 'Set DSH_RUNTIME to a trusted, isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1.')
const modules = resolve(DSH_RUNTIME, 'node_modules')
const runtime = join(modules, '@deepseek-ai/dsh')
const cli = join(runtime, 'lib/bin.js')
assert.equal(JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).version, '0.3.0-rc.1')
const from = createRequire(join(runtime, 'package.json'))
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)))
const project = 'capture-test'
const pluginId = 'tobkiri-window-recorder'
const title = { alpha: '合成の会話' }

async function seed(home) {
  const { Context } = await load('cordis')
  const { buildSessionHeader, SessionId } = await load('dsh-session')
  const { createUserMessage } = await load('dsh-llm')
  const { titleProjectionDefinition } = await load('dsh-session-title')
  const { initProfile } = await load('dsh-app-boot')
  const { z } = await import(pathToFileURL(from.resolve('zod')))
  await mkdir(join(home, project))
  await symlink(modules, join(home, 'node_modules'), 'junction')
  const dir = join(home, 'profiles', 'web')
  initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pluginId])
  await mkdir(join(dir, 'node_modules'), { recursive: true })
  await symlink(process.cwd(), join(dir, 'node_modules', pluginId), 'junction')
  await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([
    ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm'].map(id => ({id, disabled:true})),
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
  const ctx = new Context()
  try {
    await ctx.plugin((await load('dsh-storage')).default)
    await ctx.plugin(await load('dsh-storage-json'), { root: join(home, 'storages') })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin((await load('dsh-session-store')).default)
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(home, 'sessions'), compression: 'zstd' })
    await ctx.plugin((await load('dsh-session-data-persisted')).default)
    await ctx.plugin((await load('dsh-session-projection')).default)
    await ctx.sessionProjections.register(titleProjectionDefinition)
    const list = z.object({ blank: z.boolean(), lastPromptAt: z.number().nullable() })
    await ctx.sessionProjections.register({
      key: 'sessionListMetadata', stateSchema: list, stateVersion: 1,
      init: () => ({ blank: true, lastPromptAt: null }),
      apply: (s, e) => e.type === 'turn/start' ? { ...s, blank: false }
        : e.type === 'user/message' ? { ...s, lastPromptAt: e.time } : s,
      wire: { viewSchema: list, view: s => s },
    })
    await ctx.plugin((await load('dsh-session-projection-cache')).default, { writeEveryEvents: 50, writeIntervalMs: 60000 })
    for (const [name, label] of Object.entries(title)) {
      const header = buildSessionHeader(SessionId('test-102-' + name), { cwd: join(home, project) })
      const data = await ctx.sessionData.create(header, {})
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      const detach = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Synthetic ' + name }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      session.append('session/title', { title: label, source: { kind: 'user' }, messageSeqs: [] })
      await ctx.sessionProjectionCache.write(session)
      await data.close()
      detach()
    }
    await ctx.plugin((await load('dsh-workspace')).default)
    const space = await ctx.workspaceRegistry.create(join(home, project), 'Synthetic media fixture')
    for (const key of Object.keys(title)) await space.attachSession('test-102-' + key)
  } finally { await ctx.fiber.dispose() }
}

const button = (page, name) => (name === open ? page : page.getByRole('dialog', { name: open })).getByRole('button', { name, exact: true })
const photo = async (page, name) => {
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, name + '.png'), animations: 'disabled' })
}
const act = (page, key, arg) => page.evaluate(([key, arg]) => window.fixture[key](arg), [key, arg])
const stats = page => act(page, 'report')
const status = (page, text) => page.getByRole('dialog', { name: 'ウィンドウ録画' }).getByRole('status').filter({ hasText: text }).waitFor()
const open = 'ウィンドウ録画', choose = '保存先を選ぶ', pick = 'ウィンドウを選ぶ', mic = 'マイクを許可・選択', tone = '合成トーン'
const start = '確認して録画開始', stopTake = '停止して確認', cancel = '取り消して破棄', save = '保存', close = '閉じる'
async function clear(page) {
  await page.waitForFunction(() => window.fixture.report().live.length === 0)
  const { starts, stops } = await stats(page)
  assert.equal(stops, starts)
}
async function folder(page, mode = '') {
  await act(page, 'reset', mode)
  await button(page, open).click()
  await button(page, choose).click()
}
async function windowPreview(page, mode = '') {
  await folder(page, mode)
  await button(page, pick).click()
  await button(page, start).waitFor()
}
async function microphone(page) {
  await button(page, mic).click()
  await button(page, tone).click()
}
async function record(page) {
  await button(page, start).click()
  await button(page, stopTake).waitFor()
}
async function review(page) {
  await delay(1220)
  await button(page, stopTake).click()
  await button(page, save).waitFor()
  await clear(page)
}
async function first(page, counts) {
  await page.locator('[data-row-key="session:test-102-alpha"]').click()
  await button(page, open).waitFor()
  assert.deepEqual((await stats(page)).requests, [])
  await delay(750)
  const before = counts()
  assert.ok(before[0] > 0 && before[1] > 0)
  await windowPreview(page)
  assert.deepEqual((await stats(page)).live, ['video'])
  await microphone(page)
  await status(page, /選んだ映像/)
  assert.deepEqual((await stats(page)).live, ['video', 'audio'])
  assert.equal((await stats(page)).starts, 0)
  await photo(page, 'manifest')
  await record(page)
  await photo(page, 'capture')
  await review(page)
  assert.deepEqual(await act(page, 'files'), [])
  await photo(page, 'review')
  await button(page, save).click()
  await status(page, /保存したファイル/)
  assert.equal((await stats(page)).writes, 1)
  const [result] = await act(page, 'files')
  assert.ok(result.size > 1000 && /^DSH-Capture-/.test(result.name) && result.file === 'recording.webm')
  await photo(page, 'saved')
  if (SCREENSHOTS) await writeFile(join(SCREENSHOTS, 'tone.webm'), Buffer.from(await act(page, 'bytes', result.name), 'base64'))
  await button(page, close).click()
  console.log('PASS: explicit folder, single-window and exact microphone selection, WebM review before any writes, read back and play')

  assert.deepEqual(counts(), before)
  console.log('PASS: 0 HTTP requests, 0 WebSocket sends during synthetic capture and save')
  await windowPreview(page)
  await record(page)
  await review(page)
  await button(page, save).click()
  await status(page, /保存したファイル/)
  const other = (await act(page, 'files')).find(row => row.name !== result.name)
  assert.ok(other.size > 1000)
  if (SCREENSHOTS) await writeFile(join(SCREENSHOTS, 'video.webm'), Buffer.from(await act(page, 'bytes', other.name), 'base64'))
  await button(page, close).click()
  assert.deepEqual((await stats(page)).requests.slice(4), ['directory', 'display'])
  console.log('PASS: no microphone request in video-only mode, distinct artifact directories')
  async function ended(text) {
    await status(page, text)
    await clear(page)
    await button(page, close).click()
  }
  await folder(page, 'folder-denied')
  await ended(/選択が取り消された/)
  for (const mode of ['display-denied', 'display-audio', 'monitor', 'browser', 'unknown']) {
    await folder(page, mode)
    if (!mode.startsWith('display')) await page.evaluate(m => { window.fixture.state.surface = m }, mode)
    await button(page, pick).click()
    await ended(/単一ウィンドウを確認できません/)
  }
  for (const mode of ['wrong', 'mic-denied']) {
    await windowPreview(page, mode)
    await button(page, mic).click()
    if (mode === 'wrong') await button(page, tone).click()
    await ended(/マイクの許可/)
  }
  for (const kind of ['display', 'grant', 'exact']) {
    await folder(page, 'late-' + kind)
    await button(page, pick).click()
    if (kind !== 'display') await button(page, mic).click()
    if (kind === 'exact') await button(page, tone).click()
    await page.waitForFunction(() => window.fixture.report().late)
    await button(page, kind === 'display' ? close : cancel).click()
    await act(page, 'release')
    await clear(page)
  }
  assert.equal((await stats(page)).starts, 2)
  console.log('PASS: non-window, unclear, extra display audio, wrong mic, denied or late grants: 0 recorder starts, 0 live tracks')
  for (const mode of ['cancel', 'revoke', 'unplug', 'video', 'audio', 'switch', 'folder-revoked']) {
    await windowPreview(page)
    await microphone(page)
    await record(page)
    if (mode === 'cancel') {
      await button(page, cancel).click()
      await clear(page)
      continue
    }
    if (mode === 'folder-revoked') await page.evaluate(() => { window.fixture.state.mode = 'folder-revoked' })
    else if (mode === 'switch') await page.evaluate(() => { window.fixture.state.surface = 'monitor' })
    else if (['video', 'audio'].includes(mode)) await act(page, 'end', mode)
    else await act(page, mode)
    await ended(/中断しました/)
  }
  await windowPreview(page, 'silent')
  await microphone(page)
  await record(page)
  await delay(1100)
  await button(page, stopTake).click()
  await ended(/音声を確認できません/)
  assert.equal((await stats(page)).writes, 2)
  console.log('PASS: destination permission revoked, audio lost/silent, device change, surface change, cancellation and ended tracks: 0 extra writes')
  for (const mode of ['quota', 'lost']) {
    await windowPreview(page, mode)
    await record(page)
    await review(page)
    await button(page, save).click()
    await status(page, mode === 'quota' ? /空き容量不足/ : /保存結果は不明/)
    await photo(page, mode)
    assert.equal(await button(page, save).count(), 0)
    await button(page, close).click()
  }
  assert.equal((await stats(page)).writes, 4)
  console.log('PASS: storage full and lost close receipt distinguished; no automatic retry')
  await windowPreview(page)
  await microphone(page)
  await record(page)
  host.kill('SIGINT')
  await clear(page)
  assert.equal((await stats(page)).writes, 4)
  console.log('PASS: Host disconnect releases synthetic AV before saving')
}

const home = await mkdtemp(join(tmpdir(), 'dsh-window-recorder-'))
let host, browser
async function launch(exercise) {
  const guard = new URL('loopback.mjs', import.meta.url).href
  host = spawn(process.execPath, [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: join(home, project), stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: home, DSH_HOME: home, PATH: process.env.PATH, DSH_TELEMETRY_DISABLED: 'true', NODE_OPTIONS: '--import=' + guard },
  })
  let output = ''
  host.stdout.on('data', chunk => { output += chunk })
  host.stderr.resume()
  let entry
  for (let i = 0; i < 220; i++) {
    entry = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s]*/)?.[0]
    if (entry || host.exitCode !== null) break
    await delay(100)
  }
  assert.ok(entry, 'The isolated Web host did not start')
  const origin = new URL(entry).origin
  browser = await chromium.launch({ executablePath: CHROMIUM, args: [
    '--use-fake-device-for-media-stream', '--mute-audio',
    '--disable-background-networking', '--disable-sync', '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] })
  console.log('Chromium', browser.version())
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1400, height: 940 }, serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  let http = 0, frames = 0
  await context.routeWebSocket('**/*', ws => {
    if (!ws.url().startsWith(origin.replace('http:', 'ws:') + '/')) return ws.close()
    const server = ws.connectToServer()
    ws.onMessage(message => { frames++; server.send(message) })
  })
  context.on('request', request => { if (/^https?:/.test(request.url())) http++ })
  const counts = () => [http, frames]
  await context.addInitScript(synthetic)
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  await page.goto(entry).catch(() => assert.fail('The isolated Web page could not be opened'))
  await page.waitForFunction(() => !!window.fixture)
  await exercise(page, counts)
  assert.deepEqual(errors, [])
}
async function stop() {
  await browser?.close()
  if (host && host.exitCode === null) {
    host.kill('SIGINT')
    for (let i = 0; i < 60 && host.exitCode === null && host.signalCode === null; i++) await delay(100)
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM')
  }
}
try {
  await seed(home)
  await launch(first)
  console.log('PASS: official DSH Web; only synthetic media and disposable OPFS, no real devices or picker')
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}
