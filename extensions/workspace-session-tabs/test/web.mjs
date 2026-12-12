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
const project = 'tab-test'
const pluginId = 'tobkiri-workspace-session-tabs'
const title = { alpha: '計画 A', beta: '原稿 B', gamma: '調査 C' }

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
      const header = buildSessionHeader(SessionId('test-21-' + name), { cwd: join(home, project) })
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
  } finally { await ctx.fiber.dispose() }
}

async function exercise(page) {
  const bar = page.locator('.tst-bar')
  const row = name => page.locator('[data-row-key="session:test-21-' + name + '"]')
  const active = bar.locator('[role="tab"][aria-selected=true]')
  const current = text => active.filter({ hasText: text }).waitFor()
  const editor = page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]')
  const names = () => bar.locator('.tst-title').allTextContents()
  const close = name => bar.getByRole('button', { name: name + ' のタブを閉じる', exact: true })
  const reopen = bar.getByRole('button', { name: /閉じたタブを開き直す/ })
  const write = async text => {
    await editor.focus()
    await page.keyboard.insertText(text)
    await editor.filter({ hasText: text }).waitFor()
  }
  const checkDraft = async text => {
    await editor.filter({ hasText: text }).waitFor()
    assert.equal(await editor.innerText(), text)
  }
  const menu = async (name, command) => {
    await row(name).click({ button: 'right' })
    const button = page.getByRole('menuitem', { name: command, exact: true })
    await button.focus()
    await page.keyboard.press('Enter')
    await button.waitFor({ state: 'hidden' })
  }
  const blank = '新しいセッション'
  await current(blank)
  assert.equal(await close(blank).isDisabled(), true)
  await write('空白の下書き')
  for (const [name, draft] of [['alpha', '会話Aの下書き'], ['beta', '会話Bの下書き'], ['gamma', null]]) {
    await row(name).click()
    await current(title[name])
    if (draft) await write(draft)
  }
  assert.deepEqual(await names(), [blank, ...Object.values(title)])
  await close(title.beta).click()
  await current(title.gamma)
  await close(title.gamma).click()
  await current(title.alpha)
  await checkDraft('会話Aの下書き')
  await reopen.click()
  await current(title.gamma)
  await reopen.click()
  await current(title.beta)
  await checkDraft('会話Bの下書き')
  assert.deepEqual(await names(), [blank, ...Object.values(title)])
  await active.press('ArrowLeft')
  await current(title.alpha)
  await page.waitForFunction(() => document.activeElement?.matches('.tst-bar [role=tab][aria-selected=true]'))
  await page.keyboard.press('Delete')
  await current(title.beta)
  await checkDraft('会話Bの下書き')
  await active.press('r')
  await current(title.alpha)
  await checkDraft('会話Aの下書き')
  await active.press('n')
  await current(blank)
  await checkDraft('空白の下書き')
  await menu('beta', '名前を変更')
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('textbox')
  const updated = '確認用の原稿 B'
  await input.fill(updated)
  await input.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await row('beta').getByText(updated, { exact: true }).waitFor({ state: 'attached' })
  await menu('beta', '未読にする')
  await bar.getByRole('tab', { name: updated + '・未読', exact: true }).waitFor()
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'tabs.png') })
  await bar.getByRole('tab', { name: updated, exact: false }).click()
  await checkDraft('会話Bの下書き')
  await close(updated).click()
  await row('beta').waitFor()
  await reopen.click()
  await current(updated)
  await checkDraft('会話Bの下書き')
  await page.setViewportSize({ width: 412, height: 840 })
  await bar.waitFor()
  await page.waitForFunction(() => {
    const strip = document.querySelector('.tst-tabs')?.getBoundingClientRect()
    const selected = document.querySelector('.tst-item[data-active=true]')?.getBoundingClientRect()
    return strip?.width > 260 && selected?.left >= strip.left - 1 && selected?.right <= strip.right + 1
      && !!document.elementFromPoint(selected.left + 4, selected.top + 10)?.closest('.tst-item[data-active=true]')
  })
  await checkDraft('会話Bの下書き')
  const onboarding = page.getByRole('note', { name: '会話を始める前にモードを切り替えられます' })
  if (await onboarding.isVisible()) {
    await onboarding.getByRole('button', { name: '閉じる' }).evaluate(node => node.focus({ preventScroll: true }))
    await page.keyboard.press('Escape')
    await onboarding.waitFor({ state: 'hidden' })
  }
  assert.ok(await bar.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0))
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, 'tabs-narrow.png'), animations: 'disabled' })
}

const home = await mkdtemp(join(tmpdir(), 'dsh-tabs-'))
let host, browser
try {
  await seed(home)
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
  console.log('PASS: DSH Web 0.3.0-rc.1, 3 synthetic conversations + blank, LIFO, 3 drafts, keyboard, rename, unread and narrow layout')
} finally {
  await browser?.close()
  if (host && host.exitCode === null) {
    host.kill('SIGINT')
    for (let i = 0; i < 60 && host.exitCode === null && host.signalCode === null; i++) await delay(100)
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM')
  }
  await rm(home, { recursive: true, force: true })
}
