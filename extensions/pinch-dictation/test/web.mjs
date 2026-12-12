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
import { fakeDevices } from './fake-devices.mjs'

const { DSH_RUNTIME, CHROMIUM, SCREENSHOTS } = process.env
assert.ok(DSH_RUNTIME, 'Set DSH_RUNTIME to a trusted, isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1.')
const modules = resolve(DSH_RUNTIME, 'node_modules')
const runtime = join(modules, '@deepseek-ai/dsh')
const cli = join(runtime, 'lib/bin.js')
assert.equal(JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).version, '0.3.0-rc.1')
const from = createRequire(join(runtime, 'package.json'))
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)))
const project = 'pinch-test'
const pluginId = 'tobkiri-pinch-dictation'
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
  initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-experimental-voice-input-bundle', pluginId])
  await mkdir(join(dir, 'node_modules'), { recursive: true })
  await symlink(process.cwd(), join(dir, 'node_modules', pluginId), 'junction')
  await addProvider(dir)
  await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([
    ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm', 'speech-to-text-sensevoice', 'speech-to-text-deepseek'].map(id => ({id, disabled:true})),
    { id: 'api-speech-to-text', config: { maxDurationSeconds: 3 } },
    { id: 'speech-to-text', config: { defaultProvider: 'sensevoice-local', language: 'ja' } },
    { insert: [{ id: 'known-tone', name: 'known-tone' }] },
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
      const header = buildSessionHeader(SessionId('test-68-' + name), { cwd: join(home, project) })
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
    for (const key of Object.keys(title)) await space.attachSession('test-68-' + key)
  } finally { await ctx.fiber.dispose() }
}


async function addProvider(dir) {
  // Only the isolated fixture has this registration. Production code does
  // not add a speech provider or replace Voice Input's microphone.
  const pkg = join(dir, 'node_modules', 'known-tone')
  await mkdir(pkg)
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'known-tone', version: '0.0.0',
    private: true, type: 'module', main: 'index.js' }))
  await writeFile(join(pkg, 'index.js'), `
    import assert from 'node:assert/strict'
    import { appendFileSync, existsSync } from 'node:fs'
    import { join } from 'node:path'
    import { tmpdir } from 'node:os'
    import { setTimeout as delay } from 'node:timers/promises'
    export const inject = ['speechToText', 'webServer']
    export function apply(ctx) {
      const home = process.env.DSH_HOME
      assert.ok(home.startsWith(join(tmpdir(), 'dsh-pinch-')) && home === process.env.HOME)
      const info = { id: 'sensevoice-local', name: 'SenseVoiceSmall (INT8)', location: 'host-local', languages: ['auto', 'ja'] }
      const make = () => ctx.speechToText.register({
        info,
        preparation: {
          snapshot: () => ({ phase: 'ready', steps: ['check', 'verify'].map(kind => ({ kind, status: 'complete' })) }),
          subscribe: () => () => {},
          prepare() { assert.fail('no preparation') },
          async cancel() { assert.fail('no cancellation of Host setup') },
        },
        async transcribe({ audio, language }, signal) {
          const wav = Buffer.from(audio)
          assert.equal(language, 'ja')
          assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
          assert.equal(wav.readUInt32LE(24), 16000)
          assert.equal(wav.readUInt16LE(22), 1)
          assert.equal(wav.readUInt16LE(34), 16)
          let peaks = 0
          for (let i = 44; i + 1 < wav.length; i += 2) if (Math.abs(wav.readInt16LE(i)) > 200) peaks++
          assert.ok(wav.length >= 8044 && wav.length <= 320044 && peaks > 500)
          appendFileSync(join(home, 'calls'), 'x')
          await delay(300)
          signal.throwIfAborted()
          return { text: '合成テストだけ', audioSeconds: (wav.length - 44) / 32000, inferenceSeconds: 0.3 }
        },
      })
      let remove = make(), rotated = false
      ctx.effect(() => () => remove())
      ctx.on('webserver/request', async (request, response, next) => {
        if (request.url === '/tobkiri-pinch-dictation/v1/transcribe' && !rotated && existsSync(join(home, 'rotate'))) {
          // Replace the actual provider between preflight and consumption,
          // retaining the very same public info object and visible fields.
          rotated = true
          const previous = remove()
          remove = make()
          await previous
          appendFileSync(join(home, 'rotated'), 'r')
        }
        await next()
      })
    }
  `)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const photo = async (page, name) => {
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, name + '.png'), animations: 'disabled' })
}
const stats = page => page.evaluate(() => window.mediaFixture.report())
const gap = (page, n) => page.evaluate(n => { window.mediaFixture.state.gap = n }, n)
const calls = () => readFile(join(home, 'calls'), 'utf8')
const draft = page => page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true })
const start = 'ピンチ録音（色印）', mic = 'マイクだけ許可する', camera = 'カメラを許可して待機'
const discard = '閉じて破棄', recognize = '端末内で文字起こし', insert = '草稿に挿入'
async function open(page) {
  await page.locator('[data-row-key="session:test-68-alpha"]').click()
  await draft(page).waitFor()
  await button(page, start).waitFor()
  assert.deepEqual((await stats(page)).requests, [])
}
async function activate(page) {
  await gap(page, 52)
  await button(page, start).click()
  assert.ok(await button(page, mic).isDisabled())
  await page.getByRole('dialog').getByRole('checkbox').check()
  await button(page, mic).click()
}
async function arm(page) {
  await activate(page)
  await button(page, camera).click()
  await page.getByText(/ゆっくりつまみ/).waitFor()
}
async function pinch(page) {
  for (const n of [42, 31, 23, 15]) { await gap(page, n); await delay(120) }
  await page.getByText(/録音中です/).waitFor()
}
async function finish(page) {
  await delay(620)
  for (const n of [24, 34, 43]) { await gap(page, n); await delay(100) }
  await button(page, recognize).waitFor()
}
const act = (page, name, arg) => page.evaluate(([name, arg]) => window.mediaFixture[name](arg), [name, arg])
const close = async page => {
  await button(page, discard).click()
  await button(page, start).waitFor()
}
async function expectRelease(page) {
  await page.waitForFunction(() => window.mediaFixture.report().live.length === 0)
  assert.deepEqual((await stats(page)).live, [])
  assert.equal((await stats(page)).stops, (await stats(page)).starts)
}
async function failed(page) {
  await page.getByRole('status').filter({ hasText: /破棄しました/ }).first().waitFor()
  assert.equal(await button(page, recognize).count(), 0)
  await expectRelease(page)
  await close(page)
}
async function late(page, target) {
  if (target === 'camera') await activate(page)
  if (target === 'recording') await arm(page)
  await page.evaluate(kind => {
    const f = window.mediaFixture.state
    f.wait = kind === 'camera' ? 'camera' : 'microphone'
    f.grant = undefined
  }, target)
  if (target === 'microphone') await activate(page)
  else if (target === 'camera') await button(page, camera).click()
  else for (const n of [42, 31, 23, 15]) { await gap(page, n); await delay(120) }
  await page.waitForFunction(() => !!window.mediaFixture.state.grant)
  await close(page)
  await page.evaluate(() => { window.mediaFixture.state.wait = ''; window.mediaFixture.state.grant() })
  await expectRelease(page)
}
async function first(page) {
  await open(page)
  await draft(page).fill('下書き：')
  await button(page, '録音を開始').waitFor()
  await photo(page, 'off')
  await arm(page)
  await pinch(page)
  await photo(page, 'recording')
  await finish(page)
  await expectRelease(page)
  for (const g of [27, 14, 45, 14, 45]) await gap(page, g)
  const reports = await stats(page)
  assert.deepEqual(reports.requests, ['microphone', 'camera', 'microphone'])
  assert.equal(reports.starts, 1)
  assert.equal(await calls(), '')
  await page.getByText(/ブラウザーから同じ端末の DSH Host/).waitFor()
  await photo(page, 'no-auto')
  await button(page, recognize).click()
  await button(page, insert).waitFor()
  assert.equal((await stats(page)).wipe, 1)
  assert.equal(await calls(), 'x')
  assert.equal(await draft(page).innerText(), '下書き：')
  await photo(page, 'review')
  await button(page, insert).click()
  await button(page, start).waitFor()
  const expected = '下書き：合成テストだけ'
  assert.equal(await draft(page).innerText(), expected)
  await photo(page, 'inserted')
  console.log('PASS: OFF initially; separate grants; 2-dot pinch, one real MediaRecorder start/stop; no automatic STT or send; guarded WAV and manual insertion')

  // Existing microphone remains a separate DSH control; cancel before STT.
  await button(page, '録音を開始').click()
  await button(page, '停止して文字起こし').waitFor()
  assert.equal(await button(page, start).isVisible(), false)
  await button(page, 'キャンセル').click()
  await button(page, start).waitFor()
  await expectRelease(page)
  await act(page, 'lose', 'microphone')
  await activate(page)
  await failed(page)
  await act(page, 'grant')
  await act(page, 'lose', 'camera')
  await activate(page)
  await button(page, camera).click()
  await failed(page)
  await act(page, 'grant')
  for (const target of ['microphone', 'camera', 'recording']) await late(page, target)
  console.log('PASS: original microphone; separate denials; delayed grants discarded at all three acquisitions')

  await arm(page)
  await pinch(page)
  await close(page)
  await expectRelease(page)
  await arm(page)
  await pinch(page)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await failed(page)
  for (const [name, value] of [['lose', 'microphone'], ['lose', 'camera'], ['disconnect', 'video'], ['disconnect', 'audio']]) {
    await arm(page)
    await pinch(page)
    await act(page, name, value)
    await failed(page)
    await act(page, 'grant')
  }
  await arm(page)
  await pinch(page)
  await gap(page, -1)
  await failed(page)
  await arm(page)
  await pinch(page)
  await page.getByText(/時間切れです/).waitFor()
  await failed(page)
  console.log('PASS: dismissed while active; grant revocation and ended for both devices; occlusion; real 3s recording limit')

  await arm(page)
  await pinch(page)
  await finish(page)
  await close(page)
  assert.equal((await stats(page)).wipe, 2)
  assert.equal(await calls(), 'x')
  await arm(page)
  await pinch(page)
  await finish(page)
  await button(page, recognize).click()
  for (let n = 0; n < 30 && (await calls()) === 'x'; n++) await delay(10)
  assert.equal(await calls(), 'xx')
  await close(page)
  await delay(400)
  await expectRelease(page)
  assert.equal((await stats(page)).wipe, 3)
  assert.equal(await draft(page).innerText(), expected)
  console.log('PASS: held WAV wiped on dismiss; late recognition ignored; no extra draft or send')

  await arm(page)
  await pinch(page)
  await finish(page)
  // Trigger a real same-id swap inside this isolated Host during the
  // transcription request, after the successful last status check.
  await writeFile(join(home, 'rotate'), 'once')
  const denied = page.waitForResponse(response => new URL(response.url()).pathname === '/tobkiri-pinch-dictation/v1/transcribe')
  await button(page, recognize).click()
  assert.equal((await denied).status(), 403)
  await failed(page)
  assert.equal((await stats(page)).wipe, 4)
  assert.equal(await readFile(join(home, 'rotated'), 'utf8'), 'r')
  assert.equal(await calls(), 'xx')
  console.log('PASS: same-id, same-info provider swapped after preflight. Host refused with zero further provider calls')

  await arm(page)
  await pinch(page)
  host.kill('SIGINT')
  await page.waitForFunction(() => !window.mediaFixture.report().live.length, undefined, { timeout: 1800 })
  await expectRelease(page)
  assert.equal(await calls(), 'xx')
  console.log('PASS: Host disconnect cut off synthetic AV')
}
async function restarted(page) {
  await open(page)
  await activate(page)
  await failed(page)
  assert.deepEqual((await stats(page)).requests, [])
  assert.equal(await calls(), 'xx')
  console.log('PASS: automatic provider choice refused before asking for devices')
}
const home = await mkdtemp(join(tmpdir(), 'dsh-pinch-'))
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
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio',
    '--disable-background-networking', '--disable-sync', '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] })
  console.log('Chromium', browser.version())
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1400, height: 940 }, serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', ws => ws.url().startsWith(origin.replace('http:', 'ws:') + '/') ? ws.connectToServer() : ws.close())
  await context.addInitScript(fakeDevices)
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  await page.goto(entry).catch(() => assert.fail('The isolated Web page could not be opened'))
  await exercise(page)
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
  await writeFile(join(home, 'calls'), '')
  await seed(home)
  await launch(first)
  await stop()
  const patch = join(home, 'profiles', 'web', 'cordis.patch.yml')
  const config = JSON.parse(await readFile(patch, 'utf8'))
  config.find(p => p.id === 'speech-to-text').config = { defaultProvider: 'auto', autoOrder: ['sensevoice-local'] }
  await writeFile(patch, JSON.stringify(config))
  await launch(restarted)
  console.log('PASS: DSH Web, synthetic AV, published Recording + official local STT boundary; no real devices')
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}

