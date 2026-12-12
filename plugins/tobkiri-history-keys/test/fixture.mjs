// Start the published Web app, never a user's existing DSH profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

async function seed(load, state, work) {
  const { Context } = await load('cordis')
  const { buildSessionHeader, SessionId } = await load('dsh-session')
  const { createUserMessage } = await load('dsh-llm')
  const { titleProjectionDefinition } = await load('dsh-session-title')
  const { z } = await load('zod')
  const ctx = new Context()
  try {
    await ctx.plugin((await load('dsh-storage')).default)
    await ctx.plugin(await load('dsh-storage-json'), { root: join(state, 'storages') })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin((await load('dsh-session-store')).default)
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(state, 'sessions'), compression: 'zstd' })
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
    for (const [id, title, cwd] of [
      ['alpha', '作例：星空', work], ['beta', '作例：朝日', work],
      ['gamma', '作例：星空', join(work, 'blue')], ['delta', '作例：港', join(work, 'blue', 'sea')],
      ['epsilon', '手紙', join(work, 'green')],
    ]) {
      await wait(10) // Give the Last updated order distinct timestamps.
      mkdirSync(cwd, { recursive: true })
      const header = buildSessionHeader(SessionId('fixture-41-' + id), { cwd })
      const data = await ctx.sessionData.create(header, {})
      const s = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      const leave = ctx.sessions.enter(s)
      ctx.sessions.announce(s)
      s.append('turn/start', { turn: 1 })
      s.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Synthetic message ' + id }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      s.append('session/title', { title, source: { kind: 'user' }, messageSeqs: [] })
      await ctx.sessionProjectionCache.write(s)
      await data.close()
      leave()
    }
  } finally { await ctx.fiber.dispose() }
}

export async function web(t) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.')
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules')
  const manifest = join(modules, '@deepseek-ai/dsh/package.json')
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, '0.3.0-rc.1')
  const from = createRequire(manifest)
  const load = name => import(pathToFileURL(from.resolve(name === 'zod' ? name : '@deepseek-ai/' + name)))
  const { initProfile } = await load('dsh-app-boot')
  const { chromium } = createRequire(import.meta.url)('playwright')
  const pkg = 'tobkiri-history-keys'
  const home = mkdtempSync(join(tmpdir(), 'dsh-history-keys-'))
  const work = join(home, 'working')
  const state = join(home, '.dsh')
  const profile = join(state, 'profiles/web')
  const blocked = join(home, 'network-attempts')
  let browser, child
  let outside = 0
  const errors = []
  t.after(async () => {
    await browser?.close()
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await Promise.race([exited, wait(3500, null, { ref: false })])
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await exited
      }
    }
    const attempted = existsSync(blocked)
    rmSync(home, { recursive: true, force: true })
    assert.equal(attempted || outside !== 0, false, 'Non-loopback request')
    assert.deepEqual(errors, [])
  })
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg])
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  symlinkSync(modules, join(home, 'node_modules'), 'junction')
  symlinkSync(resolve(import.meta.dirname, '..'), join(profile, 'node_modules', pkg), 'junction')
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]))
  await seed(load, state, work)
  child = spawn(process.execPath, [join(modules, '@deepseek-ai/dsh/lib/bin.js'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: work, stdio: ['ignore', 'pipe', 'ignore'],
    env: { HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
      GUARD_LOG: blocked, NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href },
  })
  let output = '', url
  child.stdout.on('data', chunk => { output += chunk })
  for (let i = 0; i < 260 && child.exitCode === null; i++) {
    url = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]+/)?.[0]
    if (url) break
    await wait(100)
  }
  assert.ok(url, 'The temporary local DSH Web host did not start')
  const { origin, host } = new URL(url)
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] })
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 990 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.name))
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    outside++
    return route.abort()
  })
  await page.routeWebSocket('**/*', ws => {
    const target = new URL(ws.url())
    if (target.host === host && target.protocol === 'ws:') ws.connectToServer()
    else { outside++; ws.close() }
  })
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => assert.fail('Failed to load local DSH'))
  return page
}
