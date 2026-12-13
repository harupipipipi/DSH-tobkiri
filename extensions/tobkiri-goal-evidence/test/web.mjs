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
import { createHash } from 'node:crypto'

const { DSH_MODULES, CHROMIUM, SCREENSHOTS } = process.env
assert(DSH_MODULES, 'Point DSH_MODULES at the trusted node_modules containing @deepseek-ai/dsh 0.3.0-rc.1')
const dsh = name => join(DSH_MODULES, '@deepseek-ai', name)
assert.equal(JSON.parse(readFileSync(join(dsh('dsh'), 'package.json'))).version, '0.3.0-rc.1')
const load = name => import(pathToFileURL(join(dsh(name), 'lib/index.js')))
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'evidence-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
const one = '会話A・設計'
const two = '会話B・検証'
async function seed() {
  const { initProfile } = await load('dsh-app-boot')
  const fixture = 'goal-evidence-test-only'
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg.name, fixture])
  const node = join(profile, 'node_modules', fixture)
  mkdirSync(node, { recursive: true })
  writeFileSync(join(node, 'package.json'), JSON.stringify({ name: fixture, type: 'module', version: '0.1.0',
    main: './index.js', dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(node, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: fixture, name: fixture }] }]))
  copyFileSync('test/turn-fixture.mjs', join(node, 'index.js'))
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
  await seedSession('evidence-alpha', work, one)
  await seedSession('evidence-beta', work, two)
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
        { type: 'goal/change', data: { kind: 'goal/change', operation: 'create', version: 1,
          goal: { id: 'goal-' + id, revision: 1, phase: 'active', objective: '冊子には目次と図版が必要です', maxGoalRounds: 7 },
          createdAt, updatedAt: createdAt, roundsStarted: 0 } },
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
    EVIDENCE_TEST: 'isolated', GUARD_LOG: guard, LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + resolve('test/local-only.mjs') }
  child = spawn(process.execPath, [join(dsh('dsh'), 'lib/bin.js'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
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


async function fixture(action) {
  const response = once(child, 'message', { signal: AbortSignal.timeout(5000) })
  child.send({ action })
  const [state] = await response
  assert.equal(state.ok, true)
  assert.equal(state.phase, 'active')
  assert.equal(state.turn, 2)
  assert.equal(state.revision, action === 'revise' ? 2 : 1)
}

const panel = p => p.getByRole('region', { name: 'Goal の検証' })
const button = (where, name) => where.getByRole('button', { name, exact: true })
const label = (p, name) => panel(p).getByLabel(name, { exact: true })
const sha = text => createHash('sha256').update(text).digest('hex')
async function snap(p, file) {
  if (SCREENSHOTS) await panel(p).screenshot({ path: join(SCREENSHOTS, file + '.png') })
}
async function press(p, name, status = 200) {
  const answer = p.waitForResponse(response => response.url() === base.origin + '/tobkiri/goal-evidence')
  await button(panel(p), name).click()
  const response = await answer
  const result = await response.json()
  assert.equal(response.status(), status, result.error)
  return result
}
async function open(p, id) {
  const workspace = p.locator('[data-row-key^="workspace:"]').first()
  await workspace.waitFor()
  const row = p.locator('[data-row-key="session:' + id + '"]')
  for (let n = 0; n < 6 && !await row.isVisible(); n++) {
    if (await workspace.getAttribute('aria-expanded') !== 'true') await workspace.click()
    await wait(250)
  }
  await row.click()
  await p.getByText((id === 'evidence-alpha' ? one : two) + 'の合成回答です。').first().waitFor()
  const expand = button(p, '右サイドバーを開く')
  const guide = p.getByRole('button', { name: /Goal の検証.*条件と成果物の版を照合/ })
  await expand.or(guide).or(panel(p)).first().waitFor()
  if (await expand.isVisible()) await expand.click()
  await guide.or(panel(p)).first().waitFor()
  if (await guide.isVisible()) await guide.click()
  await panel(p).getByText('冊子には目次と図版が必要です').waitFor()
  return press(p, 'この Goal で検証を開く')
}
async function trial(p, input, status) {
  await label(p, '検証対象の JSON').fill(input)
  await panel(p).getByText('現版 SHA-256：' + sha(input), { exact: true }).waitFor()
  const book = await press(p, 'この版を検証')
  const evidence = book.entries[0].trials.at(-1)
  await panel(p).locator('output[data-status="' + status + '"]').waitFor()
  assert.equal(evidence.status, status)
  assert.equal(evidence.artifactHash, sha(input))
  assert.equal(evidence.invocation, 'ok')
  assert.equal(evidence.tool, 'tobkiri_goal_check_json')
  assert.equal(evidence.turn, 2)
  assert.equal(evidence.open, true)
  assert(evidence.callId && evidence.proof)
  return evidence
}

try {
  await seed()
  await start()
  await bootBrowser()
  const page = await view()
  const first = await open(page, 'evidence-alpha')
  assert.equal(first.entries.length, 0)
  await fixture('begin')
  await panel(page).getByText('Goal · 版 1 · ターン 2').waitFor()
  await press(page, 'この Goal で検証を開く')
  await label(page, '条件 ID').fill('pages')
  await label(page, '達成条件').fill('目次に3章あること')
  await label(page, '確認方法').selectOption('array-count')
  await label(page, '直下の項目名').fill('chapters')
  await label(page, '期待値').fill('3')
  const prepared = await press(page, '条件を登録して試運転')
  const { pilot } = prepared.entries[0]
  assert.equal(pilot.status, 'pass', pilot.observation.reason)
  assert.equal(pilot.goalId, 'goal-evidence-alpha')
  assert.equal(pilot.revision, 1)
  assert.equal(pilot.round, 0)
  assert.equal(pilot.turn, 2)
  assert.equal(pilot.open, true)
  assert.equal(pilot.observation.positive, 'pass')
  assert.equal(pilot.observation.negative, 'fail')
  await panel(page).locator('output[data-status="not-run"]').waitFor()
  await snap(page, 'pilot')
  console.log('PASS projected Goal v1, official native tool pilot (good + bad controls), artifact still untested')

  const ok = await trial(page, '{"chapters":["旧1","旧2","旧3"]}', 'pass')
  await label(page, '検証対象の JSON').fill('')
  await panel(page).locator('output[data-status="unknown"]').waitFor()
  assert(await button(panel(page), 'この版を検証').isDisabled())
  const failed = await trial(page, '{"chapters":["新1","新2"]}', 'fail')
  assert.equal(failed.observation.count, 2)
  await snap(page, 'failed')
  const unknown = await trial(page, '{"chapters":', 'unknown')
  assert.equal(unknown.observation.reason, 'unreadable')
  const fixed = await trial(page, '{"chapters":["新1","新2","新3"]}', 'pass')
  assert.equal(fixed.observation.count, 3)
  assert(await button(panel(page), 'この版を検証').isDisabled())
  const runs = [pilot, ok, failed, unknown, fixed]
  for (const field of ['callId', 'attemptId', 'artifactHash', 'proof']) assert.equal(new Set(runs.map(r => r[field])).size, 5)
  assert.equal(new Set(runs.map(r => r.planHash)).size, 1)
  await snap(page, 'fixed')
  console.log('PASS one synthetic open turn: old passed, no hash unknown, new failed despite successful tool, malformed unknown, repaired passed; budget reached')

  await button(panel(page), '条件を追加').click()
  await label(page, '条件 ID').fill('design')
  await label(page, '達成条件').fill('実画面で余白を確認する')
  await label(page, '確認方法').selectOption('human')
  await press(page, '確認条件を登録')
  await label(page, '確認メモ').fill('画面の操作確認が必要')
  const recorded = await press(page, '確認メモを記録')
  const manual = recorded.entries[1].trials[0]
  assert.equal(manual.status, 'unknown')
  assert.equal(manual.callId, null)
  assert.equal(manual.artifactHash, fixed.artifactHash)
  await fixture('end')
  const second = await open(page, 'evidence-beta')
  assert.equal(second.entries.length, 0)
  const restored = await open(page, 'evidence-alpha')
  assert.deepEqual(restored.entries, recorded.entries)
  assert.equal(await label(page, '検証対象の JSON').inputValue(), '')
  await panel(page).locator('output[data-status="unknown"]').waitFor()
  await fixture('revise')
  await panel(page).getByText('図版を再確認する').waitFor()
  assert.equal((await press(page, 'この Goal で検証を開く')).entries.length, 0)
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS manual check never auto-passes; second Goal isolated, receipts restored without text then invalidated by Goal edit; no external attempts')

} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
