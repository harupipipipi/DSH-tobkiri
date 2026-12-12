// Run published DSH Web on loopback against newly seeded synthetic Sessions.
// The CLI, profile and user space of an existing installation are not used.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const { DSH_RUNTIME, CHROMIUM, SCREENSHOTS } = process.env
assert.ok(DSH_RUNTIME, 'Set DSH_RUNTIME to a trusted, isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1.')
const modules = resolve(DSH_RUNTIME, 'node_modules')
const runtime = join(modules, '@deepseek-ai/dsh')
const cli = join(runtime, 'lib/bin.js')
assert.equal(JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).version, '0.3.0-rc.1')
const project = 'pair-test'
let fixtures
async function seed(home) {
  const script = fileURLToPath(new URL('seed.mjs', import.meta.url))
  const proc = spawnSync(process.execPath, [script, process.cwd()], {
    cwd: home, timeout: 45000, stdio: 'inherit',
    env: { HOME: home, DSH_HOME: home, DSH_RUNTIME: resolve(DSH_RUNTIME), PATH: process.env.PATH,
      DSH_TELEMETRY_DISABLED: 'true', TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
  assert.equal(proc.status, 0)
  fixtures = JSON.parse(await readFile(join(home, 'fixture.json'), 'utf8'))
}

const figure = async (page, name) => {
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, name + '.png'), animations: 'disabled' })
}
const actions = page => page.getByRole('button', { name: 'この入力への回答を照合' })
const badges = page => page.getByText(/^選択した入力への回答 · 第/)
const panel = page => page.getByRole('region', { name: '回答の照合' })
async function open(page, key) {
  const row = page.locator('[data-row-key="session:' + fixtures[key].sessionId + '"]')
  const group = page.locator('[data-row-key^="workspace:"]').filter({ hasText: key === 'beta' ? 'Second space' : 'Synthetic fixture' })
  await group.waitFor()
  // The group header can precede the separate Session-list baseline.
  // Never collapse an already expanded group while that list is arriving.
  for (let i = 0; i < 30 && !await row.isVisible(); i++) {
    if (await group.getAttribute('aria-expanded') === 'false') await group.click()
    await delay(100)
  }
  await row.click()
  await page.getByText(key === 'alpha' ? '合成回答 1' : key === 'beta' ? '合成回答 3' : '合成回答 4', { exact: true }).first().waitFor()
  await actions(page).first().waitFor()
}

const badge = (page, n) => page.getByText('選択した入力への回答 · 第' + n + 'ターン', { exact: true })
const dismiss = page => page.getByRole('button', { name: '照合を解除', exact: true })
const editor = page => page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true })

async function first(page, counts) {
  await open(page, 'alpha')
  assert.equal(await actions(page).count(), 2)
  await editor(page).fill('この未送信の文章は残す')
  await delay(760)
  const before = counts()
  assert.ok(before[0] > 0 && before[1] > 0)
  await actions(page).first().click()
  await badge(page, 1).waitFor()
  assert.equal(await badges(page).count(), 1)
  await figure(page, 'first')
  await actions(page).last().click()
  await badge(page, 2).waitFor()
  assert.equal(await badges(page).count(), 1)
  await figure(page, 'second')
  await dismiss(page).click()
  assert.equal(await badges(page).count(), 0)
  assert.ok((await editor(page).innerText()).includes('この未送信の文章は残す'))
  await delay(350)
  assert.deepEqual(counts(), before)
  console.log('PASS: selected two same-text inputs, matched distinct final messages, retained draft, 0 HTTP and 0 WebSocket sends')
  await actions(page).first().click()
  await badge(page, 1).waitFor()
  await page.getByText('軌跡', { exact: true }).first().click()
  await actions(page).first().waitFor({ state: 'detached' })
  await page.getByText('チャット', { exact: true }).first().click()
  await actions(page).first().waitFor()
  assert.equal(await panel(page).count(), 0)
  assert.equal(await badges(page).count(), 0)

  await actions(page).last().click()
  await badge(page, 2).waitFor()
  await open(page, 'beta')
  assert.equal(await panel(page).count(), 0)
  assert.equal(await badges(page).count(), 0)
  await actions(page).first().click()
  await badge(page, 1).waitFor()
  await figure(page, 'other-session')
  await open(page, 'alpha')
  assert.equal(await panel(page).count(), 0)
  assert.ok((await editor(page).innerText()).includes('この未送信の文章は残す'))
  await open(page, 'incomplete')
  await delay(650)
  const quiet = counts()
  await actions(page).first().click()
  await panel(page).getByText(/一対一で確認できません/).waitFor()
  assert.equal(await badges(page).count(), 0)
  await figure(page, 'unknown')
  await dismiss(page).click()
  assert.deepEqual(counts(), quiet)
  console.log('PASS: cleared across Chat and Workspace switches, no guess or request when missing acceptance id')
  await open(page, 'alpha')
  await actions(page).first().click()
  await badge(page, 1).waitFor()
  // Withdraw only the injected owner evidence of this synthetic browser.
  await page.evaluate(() => { globalThis.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner: false, grants: [] } })
  await panel(page).waitFor({ state: 'detached' })
  await actions(page).first().waitFor({ state: 'detached' })
  assert.equal(await panel(page).count(), 0)
  assert.equal(await badges(page).count(), 0)
  console.log('PASS: missing opening owner evidence clears and blocks a second observation')
}
async function restarted(page) {
  await open(page, 'alpha')
  assert.equal(await panel(page).count(), 0)
  assert.equal(await badges(page).count(), 0)
  await actions(page).last().click()
  await badge(page, 2).waitFor()
  assert.equal(await badges(page).count(), 1)
  await figure(page, 'restart')
  await panel(page).waitFor({ state: 'detached', timeout: 17000 })
  assert.equal(await badges(page).count(), 0)
  await actions(page).first().click()
  await badge(page, 1).waitFor()
  host.kill('SIGINT')
  await panel(page).waitFor({ state: 'detached', timeout: 4500 })
  assert.equal(await badges(page).count(), 0)
  console.log('PASS: no restored mark; expiry and loss of Host connection clear the pair')
}
const home = await mkdtemp(join(tmpdir(), 'dsh-pair-'))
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
  console.log('Chromium', browser.version())
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1400, height: 940 }, serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  let http = 0, frames = 0
  await context.routeWebSocket('**/*', ws => {
    if (!ws.url().startsWith(origin.replace('http:', 'ws:') + '/')) return ws.close()
    const server = ws.connectToServer()
    ws.onMessage(message => { frames++; server.send(message) })
  })
  context.on('request', () => { http++ })
  const counts = () => [http, frames]
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  await page.goto(entry).catch(() => assert.fail('The isolated Web page could not be opened'))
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
  await stop()
  await launch(restarted)
  console.log('PASS: DSH Web 0.3.0-rc.1 / isolated Chromium, Client only, no request on selection, separate workspaces, reset, restart')
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}

