// Boot a test profile and a synthetic adapter. No web server, credentials,
// production providers, Agent, tool service, or existing profile is used.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot, initProfile, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import Settings from '@deepseek-ai/dsh-settings'
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import z from '@deepseek-ai/schemastery'
import { models, namespace, path, provider, root } from '../src/contract.js'

export const change = ['changes', ['「必ず」を裏付ける条件を示してください。'], '実機での確認は別途必要です。']
export const clear = ['no_findings', [], '事実関係は未検証です。']
export function* chunks(result) {
  const text = JSON.stringify(result)
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

export function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'draft-review-')))
  const dir = join(home, 'profiles', 'test')
  const bundle = join(dir, 'node_modules', 'tiny-base')
  initProfile(dir, ['tiny-base', namespace])
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'fixture' }))
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({
    name: 'tiny-base', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  const plugins = ['config-editor', 'settings', 'agent-default-model', 'llm-deepseek']
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([
    { insert: plugins.map(id => ({ id, name: 'cordis:' + id })) },
  ]))
  symlinkSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'node_modules', namespace), 'junction')
  const config = join(dir, 'cordis.yml')
  writeFileSync(config, '[]\n')
  const profile = { name: 'test', dir, startedBundles: ['tiny-base', namespace],
    patchPath: join(dir, 'cordis.patch.yml'), installAnchor: join(home, 'package.json'),
    cwd: home, home, overlayPaths: [] }
  const state = { calls: [], result: change, profile, cleanup: () => rmSync(home, { recursive: true, force: true }) }
  class FakeAdapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: 'fixture' } }
    async *stream(options) {
      state.calls.push(options)
      state.started?.resolve()
      if (state.pause) await state.pause
      if (state.error) throw Error('private fixture diagnostic')
      yield* chunks(state.result)
    }
  }

  state.start = async () => {
    const ctx = await boot('test', config, readProfilePatches('test', profile), ctx => {
      ctx.provide('profileContext', profile)
      ctx.provide('appReady', { onReady: fn => { fn(); return () => {} } })
      ctx.provide('connection.authentication', {})
      new HostConnectionService(ctx, [])
      new LlmRuntime(ctx)
      ctx.llm.registerAdapter([provider], new FakeAdapter())
      ctx.llm.registerConfigurableProviders([
        { provider, displayName: 'fixture', settingsNs: 'llm-deepseek', settingsPath: [] },
      ])
      ctx.provide('deepseekAuth', { routeKind: p => p === provider ? 'api-key' : undefined })
      Object.assign(ctx.loader.builtins, {
        'config-editor': ConfigEditor, settings: Settings,
        'agent-default-model': { Config: z.object({
          provider: z.string().default(provider).volatile(), model: z.string().default(models[1]).volatile(),
        }), apply() {} },
        'llm-deepseek': { Config: z.object({
          baseURL: z.string().default(root).volatile(),
          models: z.array(z.object({ id: z.string() })).default(models.map(id => ({ id }))).volatile(),
        }), apply() {} },
      })
    })
    const handler = ctx.connection.createSharedFetchHandler('/api')
    const request = async (data, kind = 'owner', token = 'draft-v1') => {
      const req = new Request('https://fixture.invalid' + path, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-tobkiri-review': token },
        body: JSON.stringify(data),
      })
      return handler.fetch(req, { principal: { kind } })
    }
    const status = async () => (await request({ op: 'status' })).json()
    const update = (ns, patch, revision) => ctx.settings.update(ns, patch, revision)
    return { ctx, request, status, update, stop: () => ctx.fiber.dispose() }
  }
  return state
}
