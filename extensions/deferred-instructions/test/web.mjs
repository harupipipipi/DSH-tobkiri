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
const project = 'checkpoint-test'
const pluginId = 'tobkiri-deferred-instructions'
const title = { alpha: '計画 A', beta: '原稿 B' }

async function seed(home) {
  const { Context } = await load('cordis')
  const { buildSessionHeader, SessionId } = await load('dsh-session')
  const { createUserMessage, createAssistantMessage } = await load('dsh-llm')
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
      const header = buildSessionHeader(SessionId('test-35-' + name), { cwd: join(home, project) })
      const data = await ctx.sessionData.create(header, {})
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      const detach = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Synthetic ' + name }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      if (name === 'alpha') {
        const card = { action: 'test-note', title: '用語の統一', brief: '確認が必要', details: { instruction: 'Synthetic ignored detail' } }
        const message = createAssistantMessage({ source: { provider: 'test', model: 'test' },
          content: [{ type: 'text', text: '提案\n\n```action-card\n' + JSON.stringify(card) + '\n```\n' }] })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('assistant/message', { turn: 1, step: 1, stream: [], message }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: 1 })
      }
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      session.append('session/title', { title: label, source: { kind: 'user' }, messageSeqs: [] })
      await ctx.sessionProjectionCache.write(session)
      await data.close()
      detach()
    }
  } finally { await ctx.fiber.dispose() }
}

const endpoint = 'api/tobkiri-checkpoint/queue'
const figure = async (page, name) => {
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, name + '.png'), animations: 'disabled' })
}
const call = (page, body, protocol = 'selection-2') => page.evaluate(async ({ endpoint, body, protocol }) => {
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tobkiri-checkpoint': protocol },
    body: JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() }
}, { endpoint, body, protocol })

async function open(page, name) {
  const pane = page.getByRole('region', { name: '保留した指示' })
  const editor = page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true })
  const button = label => pane.getByRole('button', { name: label, exact: true })
  await page.locator('[data-row-key="session:test-35-' + name + '"]').click()
  await editor.waitFor()
  const sidebar = page.getByRole('button', { name: '右サイドバーを開く', exact: true })
  if (await sidebar.isVisible()) await sidebar.click()
  if (!await pane.isVisible()) await page.getByText('保留した指示', { exact: true }).filter({ visible: true }).first().click()
  await pane.getByText('対象：この会話のみ · test-35-' + name).waitFor()
  await button('この会話の保留を表示').click()
  await button('新規メモ').waitFor()
  return { pane, editor, button, item: pane.locator('article') }
}

const note = '次の確認で、表記の違いを一緒に見直す。'
async function first(page) {
  const { pane, button, item } = await open(page, 'alpha')
  await button('候補カードを選ぶ').click()
  await button('この候補から記入').click()
  assert.equal(await pane.getByLabel('見出し').inputValue(), '用語の統一')
  assert.equal(await pane.getByLabel('保留する理由').inputValue(), '確認が必要')
  assert.equal(await pane.getByLabel('次に伝えたい内容').inputValue(), '')
  await pane.getByLabel('次に伝えたい内容').fill(note)
  await button('保留を保存').click()
  await item.filter({ hasText: note }).waitFor()
  await button('先送り').click()
  await item.filter({ hasText: '先送り · 内容 第1版' }).waitFor()
  await figure(page, 'deferred')
  const other = await open(page, 'beta')
  assert.equal(await other.item.count(), 0)
}
// Force the competing tab to persist and restore its own draft. Do not
// infer that it was saved just because its current editor displays text.
async function saveAndRestore(page, editor, value) {
  await editor.focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText(value)
  await editor.filter({ hasText: value }).waitFor()
  await page.waitForFunction(expected => {
    const draft = JSON.parse(localStorage.getItem('dsh.conversation.test-35-alpha') || 'null')?.draft
    return (typeof draft === 'string' ? draft : draft?.text) === expected
  }, value)
  await page.reload()
  const restored = await open(page, 'alpha')
  await restored.editor.filter({ hasText: value }).waitFor()
  return restored.editor
}

async function restarted(page) {
  const { pane, button, editor, item } = await open(page, 'alpha')
  await item.filter({ hasText: '先送り · 内容 第1版' }).waitFor()
  await button('保留に戻す').click()
  await button('別作業のメモへ').click()
  await item.filter({ hasText: '別作業のメモ · 内容 第1版' }).waitFor()
  await button('保留に戻す').click()
  await button('編集').click()
  await pane.getByLabel('次に伝えたい内容').fill('キャンセルする文')
  await button('取り消す').click()
  await item.filter({ hasText: note }).waitFor()
  const sessionId = 'test-35-alpha'
  const list = { op: 'list', sessionId }
  const preview = pane.getByLabel('手動コピー用の本文')
  const select = button('再確認して本文を選択')
  assert.equal((await call(page, list, 'draft-1')).status, 409)
  await button('本文を確認').click()
  await preview.waitFor()
  await button('一覧に戻る').click()
  assert.equal((await editor.innerText()).trim(), '')
  await button('本文を確認').click()
  await preview.waitFor()
  const { data } = await call(page, list)
  const entry = data.entries[0]
  const changed = await call(page, { op: 'edit', sessionId, id: entry.id, version: data.version,
    stamp: data.generation, draft: { ...entry.draft, instruction: note + '（改訂）' } })
  assert.equal(changed.status, 200)
  await select.click()
  await pane.getByRole('status').filter({ hasText: '版・会話・候補が変わりました' }).waitFor()
  await preview.waitFor({ state: 'hidden' })
  assert.equal((await editor.innerText()).trim(), '')
  await button('一覧を更新').click()
  await item.filter({ hasText: '（改訂）' }).waitFor()

  // The original tab can still look empty after a peer has persisted text.
  // Both a pre-existing peer draft and an edit after review must survive.
  const peer = await page.context().newPage()
  peer.setDefaultTimeout(6500)
  await peer.goto(page.url())
  const other = await open(peer, 'alpha')
  const peerEditor = await saveAndRestore(peer, other.editor, '別タブで先に保存した文')
  await button('本文を確認').click()
  await preview.waitFor()
  const text = await preview.inputValue()
  assert.match(text, /カード .*・ターン 1/)
  assert.ok(text.endsWith(note + '（改訂）'))
  assert.ok(!text.includes('Synthetic ignored detail'))
  assert.equal(await preview.evaluate(field => field.readOnly), true)
  await figure(page, 'preview')
  const latest = '確認後に別タブで更新し、閉じた未送信の文'
  await saveAndRestore(peer, peerEditor, latest)
  await peer.close()
  await page.bringToFront()
  const before = (await call(page, list)).data
  const original = await editor.innerText()
  const [check] = await Promise.all([
    page.waitForRequest(req => req.url().endsWith(endpoint) && req.postDataJSON().op === 'select'),
    select.click(),
  ])
  await pane.getByRole('status').filter({ hasText: '本文を選択しました' }).waitFor()
  assert.equal(await preview.evaluate(field =>
    document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length), true)
  assert.equal(await editor.innerText(), original)
  assert.equal((await call(page, check.postDataJSON())).status, 200)
  for (const op of ['reserve', 'receipt']) {
    assert.equal((await call(page, { ...check.postDataJSON(), op })).status, 409)
  }
  assert.deepEqual((await call(page, list)).data, before)
  await figure(page, 'selected')
  await page.reload()
  const restored = await open(page, 'alpha')
  await restored.editor.filter({ hasText: latest }).waitFor()
  assert.equal((await restored.editor.innerText()).trim(), latest)
  await restored.item.filter({ hasText: '保留中 · 内容 第2版' }).waitFor()

  // A same-tab draft is also independent of the read-only selection.
  await restored.button('本文を確認').click()
  await restored.button('再確認して本文を選択').click()
  await restored.pane.getByRole('status').filter({ hasText: '本文を選択しました' }).waitFor()
  assert.equal((await restored.editor.innerText()).trim(), latest)
  await restored.button('一覧に戻る').click()
  await restored.button('却下').click()
  await restored.item.waitFor({ state: 'hidden' })
  await restored.button('新規メモ').click()
  await restored.pane.getByLabel('見出し').fill('本人のメモ')
  await restored.pane.getByLabel('保留する理由').fill('後で見る')
  await restored.pane.getByLabel('次に伝えたい内容').fill('見直し')
  await restored.button('保留を保存').click()
  await restored.button('却下').click()
  await restored.item.waitFor({ state: 'hidden' })
  assert.equal((await restored.editor.innerText()).trim(), latest)
}

const home = await mkdtemp(join(tmpdir(), 'dsh-queue-'))
let host, browser
async function launch(exercise) {
  const guard = new URL('loopback.mjs', import.meta.url).href
  host = spawn(process.execPath, [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: join(home, project), stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: home, DSH_HOME: home, PATH: process.env.PATH, NODE_OPTIONS: '--import=' + guard },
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
  console.log('PASS: DSH Web 0.3.0-rc.1, two synthetic sessions, Action Card, restart, stale edit, cancel, two-tab draft protection, read-only selection, retired actions')
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}

