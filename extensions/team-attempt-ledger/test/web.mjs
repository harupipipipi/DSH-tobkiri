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

const { DSH_RUNTIME, CHROMIUM, SCREENSHOTS } = process.env
assert.ok(DSH_RUNTIME, 'Set DSH_RUNTIME to a trusted, isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1.')
const modules = resolve(DSH_RUNTIME, 'node_modules')
const runtime = join(modules, '@deepseek-ai/dsh')
const cli = join(runtime, 'lib/bin.js')
assert.equal(JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).version, '0.3.0-rc.1')
const from = createRequire(join(runtime, 'package.json'))
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)))
const project = 'team-test'
const pluginId = 'tobkiri-team-attempt-ledger'
const title = { alpha: '計画 A', beta: '原稿 B' }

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
      const header = buildSessionHeader(SessionId('test-54-' + name), { cwd: join(home, project) })
      const data = await ctx.sessionData.create(header, {})
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      const detach = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Synthetic ' + name }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      session.append('team/mode', { enabled: true })
      for (const n of [1, 2]) {
        const task = { id: 'task-' + n, revision: 1, status: 'pending', subject: 'Synthetic',
          description: 'not in ledger', blockedBy: [], writeScopes: [] }
        session.append('team/task', { version: 2, teamId: header.id, task })
        session.append('team/task', { version: 2, teamId: header.id,
          task: { ...task, revision: 2, status: 'in_progress', ownerId: header.id, ownerName: 'lead' } })
      }
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      session.append('session/title', { title: label, source: { kind: 'user' }, messageSeqs: [] })
      await ctx.sessionProjectionCache.write(session)
      await data.close()
      detach()
    }
    await ctx.plugin((await load('dsh-workspace')).default)
    const space = await ctx.workspaceRegistry.create(join(home, project), 'Synthetic team fixture')
    for (const key of Object.keys(title)) await space.attachSession('test-54-' + key)
  } finally { await ctx.fiber.dispose() }
}


const endpoint = 'api/tobkiri-team-ledger/view'
const figure = async (page, name) => {
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, name + '.png'), animations: 'disabled' })
}
const call = (page, body) => page.evaluate(async ({ endpoint, body }) => {
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tobkiri-team-ledger': 'manual-1' },
    body: JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() }
}, { endpoint, body })

async function open(page, name) {
  const pane = page.getByRole('region', { name: 'Team 試行台帳' })
  const editor = page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true })
  const button = label => pane.getByRole('button', { name: label, exact: true })
  await page.locator('[data-row-key="session:test-54-' + name + '"]').click()
  await editor.waitFor()
  const sidebar = page.getByRole('button', { name: '右サイドバーを開く', exact: true })
  if (await sidebar.isVisible()) await sidebar.click()
  if (!await pane.isVisible()) await page.getByText('Team 試行台帳', { exact: true }).filter({ visible: true }).first().click()

  await pane.getByText('この会話：test-54-' + name).waitFor()
  await button('担当と台帳を表示').click()
  await button('最新を確認').waitFor()
  return { pane, button }
}
const sid = key => 'test-54-' + key
const list = async (page, key = 'alpha') => {
  const { status, data } = await call(page, { op: 'list', sessionId: sid(key) })
  assert.equal(status, 200)
  return data
}
const ask = (id, d, args) => ({ sessionId: sid(id), version: d.version, stamp: d.stamp, ...args })
const current = data => data.runs.at(-1)
let firstTeam, firstAssignment, firstAttempt, firstRun

async function first(page) {
  const { pane, button } = await open(page, 'alpha')
  let data = await list(page)
  assert.equal(data.teams.length, 0)
  assert.equal(data.tasks.length, 2)
  assert.equal(data.tasks[0].ownerId, sid('alpha'))
  assert(!JSON.stringify(data).includes('not in ledger'))
  await pane.getByLabel('定義名').fill('校正班')
  await pane.getByLabel('役割（半角カンマ区切り）').fill('執筆,校閲')
  await button('定義を保存').click()
  await pane.getByLabel('再利用する定義').waitFor()
  data = await list(page)
  firstTeam = data.teams[0]
  await pane.getByLabel('再利用する定義').selectOption(firstTeam.id)
  await button('この定義で記録を開始').click()
  await pane.getByLabel('公式タスク').selectOption('task-1')
  await pane.getByLabel('担当の役割').selectOption({ label: '校閲' })
  await button('割当と試行を記録').click()
  await button('受領を記録').click()
  await button('結果不明を記録').waitFor()
  await pane.getByText('試行 1 · 進行中（手動）').waitFor()
  data = await list(page)
  firstRun = current(data)
  firstAssignment = firstRun.assignments[0]
  firstAttempt = firstAssignment.attempts[0]
  await figure(page, 'progress')
  assert.equal(firstAttempt.phase, 'active')
  assert.equal(firstAssignment.role, '校閲')
  const other = await open(page, 'beta')
  const next = await list(page, 'beta')
  assert.deepEqual(next.runs, [])
  assert.equal(next.teams[0].hash, firstTeam.hash)
  assert.equal(next.tasks[0].ownerId, sid('beta'))
  await other.pane.getByLabel('再利用する定義').selectOption(firstTeam.id)
  await other.button('この定義で記録を開始').click()
  await other.pane.getByText('校正班 · 第2回').waitFor()
  await other.pane.getByLabel('公式タスク').selectOption('task-1')
  await other.pane.getByLabel('担当の役割').selectOption({ label: '執筆' })
  assert(await other.button('割当と試行を記録').isDisabled())
  const locked = await list(page, 'beta')
  const second = current(locked)
  assert.notEqual(second.id, firstRun.id)
  const blocked = await call(page, ask('beta', locked, { op: 'record', task: locked.tasks[0], role: '執筆', run: second.id }))
  assert.equal(blocked.data.error, 'limit')
  await figure(page, 'other-root')
}

async function restarted(page) {
  const { pane, button } = await open(page, 'alpha')
  await pane.getByText('試行 1 · 要確認：再起動・再接続').waitFor()
  let data = await list(page)
  assert.equal(current(data).id, firstRun.id)
  assert.equal(current(data).assignments[0].id, firstAssignment.id)
  assert.equal(current(data).assignments[0].attempts[0].id, firstAttempt.id)
  assert.equal(data.teams[0].occupied, 1)
  await figure(page, 'recovered')
  const result = { op: 'step', run: firstRun.id, assignment: firstAssignment.id, attempt: firstAttempt.id, event: 'reported' }
  assert.equal((await call(page, ask('alpha', data, result))).data.error, 'uncertain')
  await button('停止を確認して取消記録').click()
  await button('次の試行を記録').click()
  await button('受領を記録').waitFor()
  data = await list(page)
  const again = current(data).assignments[0]
  assert.equal(again.attempts[0].phase, 'cancelled')
  assert.notEqual(again.attempts[1].id, firstAttempt.id)
  assert.equal((await call(page, ask('alpha', data, result))).data.error, 'changed')
  await button('結果不明を記録').click()
  await pane.getByText('試行 2 · 要確認：連絡途絶').waitFor()
  await button('停止を確認して取消記録').click()
  await button('次の試行を記録').waitFor()
  const other = await open(page, 'beta')
  const before = await list(page, 'beta')
  assert.equal(before.teams[0].occupied, 0)
  const request = ask('beta', before, { op: 'record', task: before.tasks[0], role: '執筆', run: current(before).id })
  // The UI gets no reply from the competing clients; a manual refresh
  // is the only way it observes which attempt won.
  const pair = await Promise.all([call(page, request), call(page, request)])
  assert.deepEqual(pair.map(p => p.status).sort(), [200, 409])
  await other.button('最新を確認').click()
  // Drop only the response to a synthetic manual record after Host commit.
  // The form must not retry it, and manual refresh must recover the record.
  let commits = 0
  const lose = async route => {
    const command = route.request().postDataJSON()
    if (command.event !== 'failed') return route.fallback()
    const receipt = await route.fetch({ maxRedirects: 0 })
    assert.equal(receipt.status(), 200)
    commits++
    return route.abort()
  }
  await page.route('**/' + endpoint, lose)
  await other.button('失敗を記録').click()
  await other.pane.getByText(/再実行せず/).waitFor()
  assert(await other.button('失敗を記録').isDisabled())
  assert.equal(commits, 1)
  await page.unroute('**/' + endpoint, lose)
  await other.button('最新を確認').click()
  await other.pane.getByText('試行 1 · 失敗を確認').waitFor()
  const after = await list(page, 'beta')
  assert.equal(current(after).assignments.length, 1)
  assert.equal(current(after).assignments[0].attempts[0].phase, 'failed')
  assert.deepEqual(after.tasks, before.tasks)
  await figure(page, 'failed')
}

const home = await mkdtemp(join(tmpdir(), 'dsh-teams-'))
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
    '--disable-background-networking', '--disable-sync', '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] })
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1400, height: 940 }, serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', ws => ws.url().startsWith(origin.replace('http:', 'ws:') + '/') ? ws.connectToServer() : ws.close())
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
  await seed(home)
  await launch(first)
  await stop()
  await launch(restarted)
  console.log('PASS: DSH Web 0.3.0-rc.1, two synthetic sessions, same definition, distinct tasks and attempts, concurrency, restart, cancellation and lost response')
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}

