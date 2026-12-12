// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
const root = mkdtempSync(join(tmpdir(), 'kanban-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')
const profile = join(state, 'profiles/web')
const other = join(root, 'other', 'work')
const alias = join(root, 'linked')
const one = '会話A・設計'
const two = '会話B・検証'
const three = '会話C・別のフォルダー'
async function seed() {
  const fixture = 'kanban-ipc-fixture'
  const { initProfile } = await load('dsh-app-boot')
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg.name, fixture])
  for (const file of ['package.json', ...pkg.files]) {
    const target = join(profile, 'node_modules', pkg.name, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
  const extra = join(profile, 'node_modules', fixture)
  mkdirSync(extra, { recursive: true })
  writeFileSync(join(extra, 'package.json'), JSON.stringify({ name: fixture, type: 'module', version: '0.1.0',
    main: './index.js', dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(extra, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: fixture, name: fixture }] }]))
  copyFileSync('test/host-fixture.mjs', join(extra, 'index.js'))
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
  mkdirSync(work, { recursive: true })
  mkdirSync(other, { recursive: true })
  symlinkSync(work, alias, 'junction')
  await seedSession('kanban-ui', work, one)
  await seedSession('kanban-peer', alias, two)
  await seedSession('kanban-other', other, three)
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
    KANBAN_FIXTURE: 'synthetic', GUARD_LOG: guard, LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + resolve('test/local-only.mjs') }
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
  await page.goto(originURL, { waitUntil: 'domcontentloaded' })
  return page
}

let serial = 0
async function ipc(input) {
  const id = ++serial
  const reply = once(child, 'message', { signal: AbortSignal.timeout(8000) })
  child.send({ test: 'kanban', serial: id, input })
  const [result] = await reply
  assert.equal(result.serial, id)
  assert(!result.failed, result.failed)
  return result
}

const panel = p => p.getByRole('region', { name: 'ワークスペースKanban' })
const btn = (where, name) => where.getByRole('button', { name, exact: true })
const lane = (p, name) => panel(p).getByRole('region', { name, exact: true })
const card = (p, name) => panel(p).getByRole('article', { name, exact: true })
const label = (p, name) => panel(p).getByLabel(name, { exact: true })
const read = { op: 'read' }
const snap = async (p, file) => {
  if (SCREENSHOTS) await panel(p).screenshot({ path: join(SCREENSHOTS, file + '.png'), animations: 'disabled' })
}

async function response(p, operation, action, code = 200) {
  const answer = p.waitForResponse(r => r.url() === base.origin + '/tobkiri/workspace-kanban' &&
    r.request().postDataJSON()?.input.op === operation)
  await action()
  const actual = await answer
  const result = await actual.json()
  assert.equal(actual.status(), code, result.error)
  await panel(p).getByRole('status').waitFor({ state: 'hidden' })
  return result
}
async function open(p, id) {
  const { spaces } = await ipc('inspect')
  const expected = spaces.find(w => w.sessions.includes(id))
  assert(expected)
  const workspace = p.locator('[data-row-key="workspace:' + expected.id + '"]')
  await workspace.waitFor()
  const row = p.locator('[data-row-key="session:' + id + '"]')
  for (let attempt = 0; attempt < 6 && !await row.isVisible(); attempt++) {
    if (await workspace.getAttribute('aria-expanded') !== 'true') await workspace.click()
    await wait(280)
  }
  await row.click()
  const expand = btn(p, '右サイドバーを開く')
  const guide = p.getByRole('button', { name: /Kanban.*ワークスペースの共有ボード/ })
  await expand.or(guide).or(panel(p)).first().waitFor()
  if (await expand.isVisible()) await expand.click()
  await guide.or(panel(p)).first().waitFor()
  if (await guide.isVisible()) await guide.click()
  await panel(p).getByText(new RegExp('#' + expected.id.slice(0, 8))).waitFor()
  return expected.id
}

const send = (p, button, op, code) => response(p, op, () => btn(panel(p), button).click(), code)
async function grant(p) {
  await btn(panel(p), 'エージェントの許可').click()
  await send(p, '15 分間許可する', 'grant')
  await btn(panel(p), '許可を取り消す').waitFor()
}

const task = '公開前チェック'
const predecessor = '図版の確認'
const columnName = '配布済み'
const peerTitle = '検証を終えました'
const change = (board, input) => ({ ...input, boardId: board.id, version: board.version })
const reload = p => send(p, '再読み込み', 'read')
async function addCard(p, title, detailed = false) {
  await btn(lane(p, '未着手'), 'カードを追加').click()
  await label(p, 'カード名').fill(title)
  if (detailed) {
    await label(p, '優先度').selectOption('high')
    await label(p, '期日').fill('2028-02-29')
    await label(p, '参照する会話').selectOption('kanban-peer')
    await btn(panel(p), '項目を追加').click()
    await label(p, '項目 1').fill('縮小表示を確認する')
    await label(p, '完了 1').check()
    await panel(p).getByRole('checkbox', { name: /図版の確認/ }).first().check()
  }
  return (await send(p, 'カードを保存', 'add')).board
}

async function columnTest(p) {
  await btn(panel(p), '列を追加').click()
  await label(p, '列名').fill('公開済み')
  await label(p, 'この列のカードを完了とみなす').check()
  const added = await send(p, '列を保存', 'columnAdd')
  const id = added.board.columns.at(-1).id
  await btn(lane(p, '公開済み'), '列の設定').click()
  await label(p, '列名').fill(columnName)
  const renamed = await send(p, '列を保存', 'columnEdit')
  assert.equal(renamed.board.columns.at(-1).id, id)
  for (let index = 3; index >= 1; index--) {
    const moved = await response(p, 'columnMove', () => btn(lane(p, columnName), '左へ').click())
    assert.equal(moved.board.columns[index].id, id)
  }
  return id
}

try {
  await seed()
  await start()
  const initialPort = base.port
  await bootBrowser()
  let p = await view()
  const firstId = await open(p, 'kanban-ui')
  const custom = await columnTest(p)
  await addCard(p, predecessor)
  const before = (await ipc('inspect')).live
  const saved = await addCard(p, task, true)
  assert.deepEqual((await ipc('inspect')).live, before)
  assert(!before.includes('kanban-peer'))
  const [dep, planned] = saved.cards
  assert.deepEqual(planned.dependsOn, [dep.id])
  assert.equal(planned.sessionLink, 'kanban-peer')
  assert.equal(planned.priority, 'high')
  assert.equal(planned.due, '2028-02-29')
  assert.deepEqual(planned.checklist, [{ text: '縮小表示を確認する', done: true }])
  const moved = await response(p, 'move', () => card(p, task).getByLabel('移動先').selectOption(custom))
  assert(moved.board.cards[1].done)
  await snap(p, 'board')
  console.log('PASS UI column add/rename/reorder, two cards, custom done, metadata, link did not start peer')

  assert((await ipc('resume synthetic peer')).live)
  assert.equal((await ipc(read)).denied, 'KANBAN_DENIED')
  const q = await view()
  assert.equal(await open(q, 'kanban-peer'), firstId)
  await lane(q, columnName).getByRole('article', { name: task }).waitFor()
  const peerView = await reload(q)
  assert.deepEqual(peerView.board, moved.board)
  await grant(q)
  const readBack = await ipc(read)
  assert.deepEqual(readBack.board, moved.board)
  console.log('PASS separate sibling Session through symlink; real tools.execute refused until UI grant, then identical board')

  const invalid = change(moved.board, { op: 'move', cardId: planned.id, columnId: 'absent' })
  assert.equal((await ipc(invalid)).denied, 'KANBAN_COLUMN')
  const foreignLink = change(moved.board, { op: 'edit', cardId: planned.id, sessionLink: 'kanban-other' })
  assert.equal((await ipc(foreignLink)).denied, 'KANBAN_LINK')
  await btn(card(p, task), '編集').click()
  await label(p, 'カード名').fill('保存されない古い入力')
  const fromTool = change(moved.board, { op: 'edit', cardId: planned.id, title: peerTitle,
    blockedBy: [dep.id], blockReason: '最終確認待ち', sessionLink: 'kanban-ui' })
  const edited = (await ipc(fromTool)).board
  assert.deepEqual(edited.cards[1].dependsOn, [dep.id])
  assert.equal(edited.cards[1].sessionLink, 'kanban-ui')
  assert.deepEqual(edited.cards[1].checklist, planned.checklist)
  assert.equal((await ipc(fromTool)).denied, 'KANBAN_CONFLICT')
  await send(p, 'カードを保存', 'edit', 409)
  await panel(p).getByRole('alert').getByText(/先に更新/).or(panel(p).getByText(/先に更新/)).first().waitFor()
  assert.equal(await label(p, 'カード名').inputValue(), '保存されない古い入力')
  await snap(p, 'conflict')
  const latest = await send(p, '入力を破棄して最新版を表示', 'read')
  assert.deepEqual(latest.board, edited)
  await card(p, peerTitle).getByText(/最終確認待ち/).waitFor()
  await snap(p, 'linked')
  console.log('PASS invalid column/foreign link refused; tool edits and relink preserve dependencies; stale tool and stale UI refused')

  const r = await view()
  const otherId = await open(r, 'kanban-other')
  assert.notEqual(otherId, firstId)
  const isolated = await reload(r)
  assert.equal(isolated.workspace, latest.workspace)
  assert.notEqual(isolated.board.id, edited.id)
  assert.equal(isolated.board.cards.length, 0)
  assert(!isolated.members.includes('kanban-peer'))
  const isolatedTitle = '別ワークスペース専用'
  const otherBoard = await addCard(r, isolatedTitle)
  const guarded = change(otherBoard, { op: 'delete', cardId: otherBoard.cards[0].id })
  assert.equal((await ipc(guarded)).denied, 'KANBAN_WORKSPACE')
  assert.deepEqual((await ipc(read)).board, edited)
  await send(q, '許可を取り消す', 'revoke')
  assert.equal((await ipc(read)).denied, 'KANBAN_DENIED')
  await grant(q)
  assert.deepEqual((await ipc(read)).board, edited)
  console.log('PASS two same-title Workspaces have independent IDs and data; forged foreign board rejected; grant revoked')

  await browser.close()
  await stop()
  await start()
  assert.notEqual(initialPort, base.port)
  await bootBrowser()
  p = await view()
  assert.equal(await open(p, 'kanban-ui'), firstId)
  assert.deepEqual((await reload(p)).board, edited)
  await snap(p, 'restored')
  assert((await ipc('resume synthetic peer')).live)
  assert.equal((await ipc(read)).denied, 'KANBAN_DENIED')
  const s = await view()
  assert.equal(await open(s, 'kanban-other'), otherId)
  assert.deepEqual((await reload(s)).board, otherBoard)
  const t = await view()
  assert.equal(await open(t, 'kanban-peer'), firstId)
  await grant(t)
  assert.deepEqual((await ipc(read)).board, edited)
  assert((await ipc('downgrade synthetic peer')).changed)
  const attempt = change(edited, { op: 'edit', cardId: planned.id, title: '拒否されるべき操作' })
  assert.equal((await ipc(attempt)).denied, 'KANBAN_DENIED')
  assert.equal((await ipc(read)).denied, 'KANBAN_DENIED')
  assert.equal((await reload(t)).permission, null)
  assert.deepEqual((await reload(p)).board, edited)
  console.log('PASS changing the live synthetic peer to read-only revoked both tool read and write')
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS restart, both boards including order, IDs, done meaning and links restored; grants expired; no external attempts')

} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
