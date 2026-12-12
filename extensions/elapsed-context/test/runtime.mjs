// Boot the published Web composition with a synthetic HOME, no listener,
// one recording-only adapter, and no credentials inherited from the caller.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const prefix = process.env.DSH_RUNTIME
assert.ok(prefix, 'Set DSH_RUNTIME to an isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1')
const modules = resolve(prefix, 'node_modules')
const plugin = 'tobkiri-elapsed-context'
const source = fileURLToPath(new URL('..', import.meta.url))
const script = fileURLToPath(import.meta.url)
if (process.argv[2] !== 'fixture') {
  const home = mkdtempSync(join(tmpdir(), 'tobkiri-time-'))
  try {
    for (const phase of ['create', 'resume', 'replay', 'conflict']) {
      const result = spawnSync(process.execPath, [script, 'fixture', phase], {
        cwd: home, timeout: 45000, stdio: 'inherit',
        env: { HOME: home, DSH_HOME: home, DSH_RUNTIME: resolve(prefix), PATH: process.env.PATH,
          DSH_TELEMETRY_DISABLED: 'true', TZ: 'America/New_York' },
      })
      assert.equal(result.status, 0)
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
} else {
  await run()
}

async function run() {
  const home = process.cwd()
  assert.equal(home, process.env.DSH_HOME)
  assert.ok(home.startsWith(join(tmpdir(), 'tobkiri-time-')))
  const phase = process.argv[3]
  const blocked = () => { throw Error('No network in this fixture') }
  net.Socket.prototype.connect = blocked
  net.Server.prototype.listen = blocked
  globalThis.fetch = blocked
  const installAnchor = join(modules, '@deepseek-ai/dsh/package.json')
  assert.equal(JSON.parse(readFileSync(installAnchor)).version, '0.3.0-rc.1')
  const from = createRequire(installAnchor)
  const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/dsh-' + name)))
  const { initProfile, loadProfile, createRuntimeResolution, boot, PluginPackages } = await load('app-boot')
  const { HostConnectionService } = await load('client-connection')
  const { LlmAdapter } = await load('llm')
  const dir = join(home, 'profiles', 'web')
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', plugin]
  const config = join(dir, 'cordis.yml')
  if (phase === 'create') {
    symlinkSync(modules, join(home, 'node_modules'), 'junction')
    initProfile(dir, bundles)
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    symlinkSync(source, join(dir, 'node_modules', plugin), 'junction')
    writeFileSync(config, '[]\n')
  }
  const provider = 'test-recording-only'
  const model = 'fake'
  const overlay = [
    ...['hmr', 'session-title-llm', 'web-startup', 'webserver', 'web-runtime', 'connection', 'authentication-token',
      'open-in-app', 'directory-picker', 'harness-dev-context', 'remote-connection',
      'llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai']
      .map(id => ({ id, disabled: true })),
    { id: 'agent-default-model', config: { provider, model } },
    { id: 'session-persistence-jsonl', config: { root: join(home, 'sessions'), compression: 'none' } },
  ]
  if (phase === 'conflict') overlay.push({
    insert: [{ id: 'additional-clock', name: '@deepseek-ai/dsh-time-context', config: { refreshIntervalMs: 86400000 } }],
  })
  let clock = Date.parse(phase === 'create' ? '2030-03-10T06:29:53Z' : '2030-03-10T07:30:00Z')
  if (phase === 'replay') clock = Date.parse('2030-03-11T10:30:22.123Z')
  let wait = 0
  let removeWake = false
  Date.now = () => clock
  const calls = []
  class Recorder extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: 'Synthetic model' } }
    async * stream(options) {
      assert.equal(options.provider, provider)
      assert.equal(options.model, model)
      const additions = options.messages.filter(message => message.source.kind === plugin)
      calls.push({
        gap: additions.map(message => message.content[0].text),
        normal: options.messages.filter(message => message.source.kind === 'time-context').length,
        tools: options.tools?.length ?? 0,
      })
      clock += 7000
      const text = 'Synthetic response'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  async function start() {
    const profile = loadProfile('dsh', 'web', installAnchor, home, { userLayer: false })
    const resolution = await createRuntimeResolution({ installAnchor, profile })
    const patches = [...profile.layers.flatMap(layer => layer.patches), ...overlay]
    const ctx = await boot('time-fixture', config, patches, async context => {
      context.provide('profileContext', { name: 'web', dir, patchPath: profile.patchPath, installAnchor,
        cwd: home, home, startedBundles: bundles, overlayPaths: [], telemetryDisabledEnv: 'true' })
      await context.plugin(PluginPackages, { resolution })
      context.provide('connection.authentication', {})
      new HostConnectionService(context, [])
    })
    ctx.llm.registerAdapter([provider], new Recorder())
    ctx.on('agent/pre-step', async (_event, next) => {
      clock += wait
      wait = 0
      const decision = await next()
      if (!removeWake) return decision
      removeWake = false
      return { ...decision, messages: [] }
    }, { prepend: true })
    return ctx
  }
  const ctx = await start()
  const idFile = join(home, 'synthetic-id')
  async function send(sessionId, requestId = randomUUID()) {
    await ctx.sessionController.prompt({
      sessionId, requestId, mode: 'queue', clientTimeZone: 'America/New_York',
      content: [{ type: 'text', text: 'Synthetic' }],
    }, new AbortController().signal)
    const agent = ctx.agents.get(sessionId)
    await agent.whenIdle()
    assert.equal(await ctx.sessions.flush(agent.session), true)
    const history = agent.session.snapshotEvents(0)
    assert.equal(history.filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind, 'completed')
    const users = history.filter(e => e.type === 'user/message' && e.data.source.kind === 'user')
    assert.ok(users.length > 0)
    for (const user of users) assert.deepEqual(user.data.content, [{ type: 'text', text: 'Synthetic' }])
    assert.equal(history.filter(e => e.type === 'user/message' && e.data.source.kind === plugin).length,
      calls.at(-1).gap.length)
    return calls.at(-1)
  }
  try {
    assert.equal(ctx.agentPresets.defaultId, 'standard')
    assert.deepEqual(await ctx.agentPresets.resolve(plugin), { id: plugin })
    if (phase === 'create') {
      const blank = await ctx.sessionController.create({ cwd: home })
      const { sessionId } = await ctx.sessionController.create({ cwd: home, sessionId: blank.sessionId, agentPreset: plugin })
      assert.equal(sessionId, blank.sessionId)
      assert.deepEqual(await send(sessionId), { gap: [], normal: 0, tools: 0 })
      assert.equal(clock, Date.parse('2030-03-10T06:30:00Z'))
      writeFileSync(idFile, sessionId) // No previous timestamp in this handoff.
      console.log('PASS: Web profile, explicit selection on a blank, first response, JSONL flush')
    } else if (phase === 'resume') {
      const sessionId = readFileSync(idFile, 'utf8')
      const request = randomUUID()
      const first = '<system-reminder>\nprevious_completed_at: 2030-03-10T06:30:00.000+00:00'
        + '\nuser_accepted_at: 2030-03-10T07:30:00.000+00:00\nelapsed_seconds: 3600\n</system-reminder>'
      assert.deepEqual(await send(sessionId, request), { gap: [first], normal: 0, tools: 0 })
      await send(sessionId, request)
      assert.equal(calls.length, 1)
      clock += 3599000
      wait = 7200000
      assert.deepEqual((await send(sessionId)).gap, [first]) // history, not another addition
      assert.equal(clock, Date.parse('2030-03-10T10:30:13Z'))
      clock += 86400123
      const second = '<system-reminder>\nprevious_completed_at: 2030-03-10T10:30:13.000+00:00'
        + '\nuser_accepted_at: 2030-03-11T10:30:13.123+00:00\nelapsed_seconds: 86400.123\n</system-reminder>'
      assert.deepEqual((await send(sessionId)).gap, [first, second])
      const other = await ctx.sessionController.create({ cwd: home })
      const regular = await send(other.sessionId)
      assert.deepEqual(regular.gap, [])
      assert.equal(regular.normal, 1)
      console.log('PASS: cold resume, DST 60:00, duplicate RPC, 59:59 + 2h wait, next day, default clock unchanged')
      const empty = await ctx.sessionController.create({ cwd: home, agentPreset: plugin })
      const before = calls.length
      removeWake = true
      await ctx.sessionController.prompt({
        sessionId: empty.sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: 'Synthetic removed wake' }],
      }, new AbortController().signal)
      const agent = ctx.agents.get(empty.sessionId)
      await agent.whenIdle()
      assert.equal(await ctx.sessions.flush(agent.session), true)
      const events = agent.session.snapshotEvents(0)
      assert.equal(events.filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind, 'completed')
      assert.ok(!events.some(e => e.type === 'step/start' || e.type === 'assistant/message'))
      assert.equal(calls.length, before)
      clock += 3600000
      assert.deepEqual((await send(empty.sessionId)).gap, [])
      console.log('PASS: zero-step completed turn is not a completed answer')
    } else if (phase === 'replay') {
      const sessionId = readFileSync(idFile, 'utf8')
      const restored = await send(sessionId)
      assert.equal(restored.gap.length, 2)
      assert.match(restored.gap[0], /elapsed_seconds: 3600\n/)
      assert.match(restored.gap[1], /elapsed_seconds: 86400\.123\n/)
      assert.equal(restored.normal, 0)
      console.log('PASS: committed snapshots survive a second process restart without reinsertion')
    } else {
      const { sessionId } = await ctx.sessionController.create({ cwd: home, agentPreset: plugin })
      assert.equal((await send(sessionId)).normal, 1)
      clock += 3600000
      const result = await send(sessionId)
      assert.equal(result.normal, 1)
      assert.deepEqual(result.gap, [])
      console.log('PASS: overlapping Host clock prevents an extra reading even when its refresh is suppressed')
    }
  } finally { await ctx.fiber.dispose() }
}
