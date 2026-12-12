// Boot the published Web composition with a synthetic HOME, no listener,
// one recording-only adapter, and no credentials inherited from the caller.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const prefix = process.env.DSH_RUNTIME
assert.ok(prefix, 'Set DSH_RUNTIME to an isolated npm prefix with @deepseek-ai/dsh@0.3.0-rc.1')
const modules = resolve(prefix, 'node_modules')
const plugin = 'pair-recorder'
const home = process.cwd()
assert.equal(home, process.env.DSH_HOME)
assert.ok(home.startsWith(join(tmpdir(), 'dsh-pair-')))
const project = join(home, 'pair-test')
mkdirSync(project)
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
const { LlmAdapter, createUserMessage } = await load('llm')
const dir = join(home, 'profiles', 'web')
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'tobkiri-reply-pair']
const config = join(dir, 'cordis.yml')
symlinkSync(modules, join(home, 'node_modules'), 'junction')
initProfile(dir, bundles)
mkdirSync(join(dir, 'node_modules'), { recursive: true })
symlinkSync(process.argv[2], join(dir, 'node_modules', 'tobkiri-reply-pair'), 'junction')
writeFileSync(config, '[]\n')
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

overlay.push({
  insert: [{
    id: 'preset-reply-pair-fixture', name: '@deepseek-ai/dsh-agent-preset',
    config: { id: plugin, plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona',
      config: { prefix: 'This is a synthetic test only.', complete: true, includeRuntimeContext: false } }] },
  }],
})
let calls = 0
class Recorder extends LlmAdapter {
  async resolveModel(provider, model) { return { provider, id: model, name: 'Synthetic model' } }
  async * stream(options) {
    assert.equal(options.tools?.length ?? 0, 0)
    calls++
    const text = '合成回答 ' + calls
    yield {type:'block-start', index:0, blockType:'text'}
    yield {type:'text-delta', index:0, text}
    yield {type:'block-end', index:0, block:{type:'text',text}}
    yield {type:'usage',usage:{inputTokens:1,outputTokens:1}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
}
async function start() {
  const profile = loadProfile('dsh', 'web', installAnchor, home, { userLayer: false })
  const resolution = await createRuntimeResolution({ installAnchor, profile })
  const patches = [...profile.layers.flatMap(layer => layer.patches), ...overlay]
  const ctx = await boot('reply-pair-fixture', config, patches, async context => {
    context.provide('profileContext', { name: 'web', dir, patchPath: profile.patchPath, installAnchor,
      cwd: home, home, startedBundles: bundles, overlayPaths: [], telemetryDisabledEnv: 'true' })
    await context.plugin(PluginPackages, { resolution })
    context.provide('connection.authentication', {})
    new HostConnectionService(context, [])
  })
  ctx.llm.registerAdapter([provider], new Recorder())
  return ctx
}

const ctx = await start()
try {
  const space = await ctx.workspaceRegistry.create(project, 'Synthetic fixture')
  const elsewhere = join(home, 'pair-second')
  mkdirSync(elsewhere)
  const second = await ctx.workspaceRegistry.create(elsewhere, 'Second space')
  const fixtures = {}
  for (const key of ['alpha', 'beta', 'incomplete']) {
    const { sessionId } = await ctx.sessionController.create({ workspaceId: key === 'beta' ? second.id : space.id, agentPreset: plugin })
    const agent = ctx.agents.get(sessionId)
    const ids = []
    for (let i = 0; i < (key === 'alpha' ? 2 : 1); i++) {
      if (key === 'incomplete') {
        // A legal direct Agent input, not an RPC. No browser acceptance id.
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '入力IDがありません' }] }))
        await agent.whenIdle()
        assert.equal(await ctx.sessions.flush(agent.session), true)
        continue
      }
      const requestId = randomUUID()
      // Deliberately ignore the first receipt. Do not send a replacement.
      await ctx.sessionController.prompt({ sessionId, requestId, mode: 'queue', clientTimeZone: 'UTC',
        content: [{ type: 'text', text: '合成テスト、同じ文章です。' }] }, AbortSignal.timeout(8000))
      await agent.whenIdle()
      assert.equal(await ctx.sessions.flush(agent.session), true)
      const events = agent.session.snapshotEvents(0)
      const admitted = events.filter(e => e.type === 'user/message' && e.data.source.rpcId === requestId)
      assert.equal(admitted.length, 1)
      ids.push(admitted[0].data.id)
    }
    await ctx.sessionController.rename({ sessionId, title: key === 'alpha' ? '確認用 A' : key === 'beta' ? '確認用 B' : '確認用 C' })
    assert.equal(await ctx.sessions.flush(agent.session), true)
    await ctx.sessionProjectionCache.write(agent.session)
    fixtures[key] = { sessionId, ids }
  }
  assert.equal(calls, 4)
  writeFileSync(join(home, 'fixture.json'), JSON.stringify(fixtures), { flag: 'wx' })
  console.log('PASS: SessionController → AgentLoop → JSONL, 3 RPC admissions + 1 non-RPC / 4 recorded calls, no listener or tools')
} finally { await ctx.fiber.dispose() }

// The Web test reopens those logs without a model adapter.
writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([
  ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm'].map(id => ({ id, disabled: true })),
  { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
  { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  { id: 'session-persistence-jsonl', config: { root: join(home, 'sessions'), compression: 'none' } },
]))
