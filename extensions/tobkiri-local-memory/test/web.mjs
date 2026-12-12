// Opt-in end-to-end smoke. Requires an installed official DSH Web stack, NOT a user profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { DatabaseSync } from 'node:sqlite'

const { DSH_MODULES, CHROMIUM, SCREENSHOTS } = process.env
assert(DSH_MODULES, 'Point DSH_MODULES at the trusted node_modules containing @deepseek-ai/dsh 0.3.0-rc.1')
const dsh = name => join(DSH_MODULES, '@deepseek-ai', name)
assert.equal(JSON.parse(readFileSync(join(dsh('dsh'), 'package.json'))).version, '0.3.0-rc.1')
const load = name => import(pathToFileURL(join(dsh(name), 'lib/index.js')))
const pkg = JSON.parse(readFileSync('package.json'))
const root = mkdtempSync(join(tmpdir(), 'local-memory-test-'))
const state = join(root, '.dsh'), work = join(root, 'work'), guard = join(root, 'rejected')

const folder = profile => join(state, 'profiles', profile)
const database = profile => join(folder(profile), '.tobkiri-local-memory', 'memory.sqlite')
// Keyless, loopback-only stand-in. The official MCP client should discover its
// independent search tool but never invoke it or receive any local record.
const observed = []
let leaked = false
const mcp = createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end()
  let data = ''
  for await (const chunk of req) data += chunk
  if ([original, second, survivor, other, mine, theirs, external].some(text => data.includes(text))) leaked = true
  const { method, id } = JSON.parse(data)
  observed.push(method)
  if (id == null) return res.writeHead(202).end()
  const reply = { jsonrpc: '2.0', id }
  if (method === 'initialize') reply.result = {
    protocolVersion: '2025-11-25', serverInfo: { name: 'test-memory', version: '1.0.0' },
    capabilities: { tools: {} },
  }
  else if (method === 'tools/list') reply.result = { tools: [
    { name: 'search', description: 'Synthetic tool', inputSchema: { type: 'object' } },
  ] }
  else reply.error = { code: -32601, message: 'Unknown method' }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
})
async function seed(name) {
  const profile = folder(name)
  const { initProfile } = await load('dsh-app-boot')
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg.name])
  for (const file of ['package.json', ...pkg.files]) {
    const target = join(profile, 'node_modules', pkg.name, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    ...(name === 'web' ? [{ insert: [{ id: 'test-memory-mcp', name: '@deepseek-ai/dsh-mcp-client',
      config: { serverName: 'test_memory', transport: 'streamable-http',
        url: 'http://127.0.0.1:' + mcp.address().port + '/mcp', failOnStartupError: true } }] }] : []),
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
  mkdirSync(work, { recursive: true })
}
async function seedBlankSession() {
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const { SESSION_FORMAT_VERSION } = await load('dsh-session')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root: join(state, 'sessions'), compression: 'zstd' })
    const createdAt = Date.now() - 1000
    const writer = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: 'memory-fixture', cwd: work, createdAt, isSeeded: false,
    })
    try {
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
async function start(profile) {
  const env = { HOME: root, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
    GUARD_LOG: guard, LANG: 'en_US.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '--import=' + resolve('test/local-only.mjs') }
  child = spawn(process.execPath, [join(dsh('dsh'), 'lib/bin.js'),
    '--profile', profile, '--host', '127.0.0.1', '--port', '0', '--no-open'],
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
  const open = page.getByRole('button', { name: '右サイドバーを開く', exact: true })
  const guide = page.getByRole('button', { name: /ローカルメモリ.*自分で保存した記録を管理する/ })
  await open.or(guide).or(panel(page)).first().waitFor()
  if (await open.isVisible()) await open.click()
  await guide.or(panel(page)).first().waitFor()
  if (await guide.isVisible()) await guide.click()
  await panel(page).waitFor()
  return page
}

const panel = page => page.getByRole('region', { name: 'ローカルメモリ' })
const button = (page, name) => panel(page).getByRole('button', { name, exact: true })
const field = (page, name) => panel(page).getByRole('textbox', { name, exact: true })
const contains = (page, text) => panel(page).getByText(text, { exact: true }).first().waitFor()
const absent = async (page, text) => assert(!(await panel(page).innerText()).includes(text))
const snap = async (page, file) => {
  if (SCREENSHOTS) await panel(page).screenshot({ path: join(SCREENSHOTS, file + '.png'), animations: 'disabled' })
}

async function request(page, label, operation, status = 200) {
  const answered = page.waitForResponse(r => r.url() === base.origin + '/tobkiri/local-memory' &&
    r.request().postDataJSON()?.op === operation)
  await button(page, label).click()
  assert.equal((await answered).status(), status)
  await panel(page).getByText('処理中…', { exact: true }).waitFor({ state: 'hidden' })
}

const enable = 'このプロファイルで有効にする'
const body = page => field(page, '記録の本文')
async function createGroup(page, name) {
  await field(page, '新しいグループ名').fill(name)
  await request(page, '作成して開く', 'create')
  await contains(page, '0 / 0 件')
}
async function add(page, text) {
  await button(page, '記録を追加').click()
  await body(page).fill(text)
  await request(page, '保存', 'add')
  await contains(page, text)
}
async function search(page, query, count) {
  await field(page, 'グループ内を検索').fill(query)
  await request(page, '検索', 'search')
  await contains(page, count)
}
async function edit(page, next) {
  await button(page, '編集').click()
  await body(page).fill(next)
}
async function restart(profile) {
  await browser?.close()
  await stop()
  await start(profile)
  await bootBrowser()
  return view()
}

const group = '研究班'
const original = 'ＡＢＣ：青い紙を用意する'
const second = '予備の紙を残す'
const survivor = '予備の紙を１枚だけ残す'
const other = 'グループB限定の合成テキスト'
const external = '別プロファイルだけの記録'
const mine = '改訂：青い紙は２枚'
const theirs = '別の画面で更新済み'
try {
  mcp.listen(0, '127.0.0.1')
  await once(mcp, 'listening')
  await seed('web')
  await seedBlankSession()
  await seed('second')
  let p = await restart('web')
  assert(observed.includes('tools/list'), 'MCP client discovery must be active during this profile test')
  const firstPort = base.port
  await button(p, enable).waitFor()
  assert(!existsSync(database('web')))
  await snap(p, 'off')
  await request(p, enable, 'enable')
  await createGroup(p, group)
  await add(p, original)
  await add(p, second)
  await request(p, 'グループ一覧', 'status')
  await createGroup(p, '別グループ')
  await add(p, other)
  await request(p, 'グループ一覧', 'status')
  await request(p, group, 'search')
  await absent(p, other)
  await search(p, 'abc', '1 / 2 件')
  await contains(p, original)
  await absent(p, second)
  await snap(p, 'filtered')
  console.log('PASS initially OFF/no file; explicit enable and two groups; scoped width-insensitive search')

  await button(p, 'JSON 書き出し').click()
  await panel(p).getByText(/全 2 件/).waitFor()
  const download = p.waitForEvent('download')
  await request(p, 'JSON を保存', 'export')
  const result = await download
  assert.equal(result.suggestedFilename(), 'local-memory.json')
  const value = JSON.parse(readFileSync(await result.path()))
  assert.equal(value.format, 'tobkiri-local-memory/1')
  assert.equal(value.name, group)
  assert.deepEqual(value.records.map(r => r.text).sort(), [original, second].sort())
  for (const r of value.records) assert.deepEqual(Object.keys(r).sort(), ['text', 'updatedAt'])
  console.log('PASS explicit download includes the reviewed group, not the other group or private IDs')

  await edit(p, mine)
  const db = new DatabaseSync(database('web'))
  try {
    db.exec('BEGIN IMMEDIATE')
    await request(p, '保存', 'edit', 503)
    await panel(p).getByText(/処理結果を確認できません/).waitFor()
    assert.equal(await body(p).inputValue(), mine)
  } finally { db.exec('ROLLBACK'); db.close() }
  const q = await view()
  await request(q, group, 'search')
  await search(q, 'abc', '1 / 2 件')
  await edit(q, theirs)
  await request(q, '保存', 'edit')
  await request(p, '保存', 'edit', 409)
  await contains(p, theirs)
  assert.equal(await body(p).inputValue(), mine)
  await snap(p, 'conflict')
  await request(p, '自分の入力で更新', 'edit')
  await contains(p, mine)
  console.log('PASS SQLite lock 503 keeps input; second window edit 409, review and explicit update')

  await search(q, '改訂', '1 / 2 件')
  await edit(q, '削除後に反映しない')
  await search(p, '改訂', '1 / 2 件')
  await button(p, '削除').click()
  await button(p, 'キャンセル').click()
  await contains(p, mine)
  await button(p, '削除').click()
  await request(p, '削除を確定', 'delete')
  await search(p, '改訂', '0 / 1 件')
  await request(q, '保存', 'edit', 409)
  await absent(q, mine)
  await search(q, '反映', '0 / 1 件')
  await q.close()
  console.log('PASS cancel delete, confirmed deletion, stale edit cannot revive it, subsequent search empty')

  await request(p, '検索を解除', 'search')
  await edit(p, survivor)
  await request(p, '保存', 'edit')
  await contains(p, survivor)
  p = await restart('second')
  await button(p, enable).waitFor()
  assert(!existsSync(database('second')))
  await request(p, enable, 'enable')
  assert.equal(await button(p, group).count(), 0)
  await createGroup(p, group)
  await add(p, external)
  await absent(p, survivor)
  p = await restart('web')
  assert.notEqual(base.port, firstPort)
  await request(p, group, 'search')
  await contains(p, survivor)
  await absent(p, mine)
  await absent(p, other)
  await absent(p, external)
  await search(p, '改訂', '0 / 1 件')
  await request(p, 'グループ一覧', 'status')
  await request(p, '別グループ', 'search')
  await contains(p, other)
  await request(p, 'グループ一覧', 'status')
  await request(p, 'オフにする', 'disable')
  await button(p, enable).waitFor()
  console.log('PASS second profile same name independent, CLI/browser restarted on a new port; original edits and deletion preserved')

  p = await restart('web')
  await button(p, enable).waitFor()
  await absent(p, group)
  await request(p, enable, 'enable')
  await request(p, group, 'search')
  await contains(p, survivor)
  await absent(p, mine)
  await snap(p, 'reopened')
  assert(observed.filter(method => method === 'tools/list').length >= 3)
  assert(!observed.includes('tools/call'))
  assert(!leaked)
  console.log('PASS loopback MCP tool discovery on all three Web profile launches; no calls or record bodies')
  assert.equal(errors, 0)
  assert.equal(outside, 0)
  assert(!existsSync(guard))
  console.log('PASS OFF persists; re-enabling preserves the remaining record; no Web errors or non-local attempts')
} finally {
  await browser?.close()
  await stop()
  mcp.close()
  rmSync(root, { recursive: true, force: true })
}
