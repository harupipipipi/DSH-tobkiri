// Test-only provider, not part of the published package. Requests leave neither
// the process nor the synthetic conversation. Do not use an existing profile.
import { stream, streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { registerOneShot } from '../index.js'

export const provider = 'test-reasoning'
export const model = 'example-model'
export const destination = 'https://fixture.invalid/v1'
export const declaration = { provider, model, field: 'thinking_token_budget', min: 500, max: 32000, step: 500 }

export function fixture() {
  const selected = {
    provider, id: model, api: 'openai-completions', name: 'Example route', baseUrl: destination,
    input: ['text'], reasoning: true, maxTokens: 65536, contextWindow: 131072,
    compat: { thinkingTokenBudgetField: 'thinking_token_budget', supportsReasoningEffort: true },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  const named = { ...selected, id: 'named-only', name: 'Named only', compat: {} }
  const source = {
    id: provider, name: 'Synthetic reasoning', getModels: () => [selected, named],
    auth: { apiKey: { name: 'offline', resolve: async () => ({ auth: {}, source: 'synthetic' }) } }, stream, streamSimple,
  }
  const profile = {
    provider, piProvider: source, displayName: source.name, modelErrors: new Map(),
    configuredMaxTokens: new Map(), streamIdleTimeoutMs: 3000,
    reasoning: 'medium', thinkingBudgets: { medium: 4000, high: 5000 },
    retryPolicy: { mode: 'normal', maxRetries: 0 },
  }
  const routes = new Map([[provider, profile]])
  const options = {
    profiles: () => routes,
    resolveApiKey: async () => 'INERT TEST SENTINEL',
    auth: { credentials: { read: async () => undefined, list: async () => [] },
      authContext: { env: async () => undefined, fileExists: async () => false } },
  }
  return { routes, profile, selected, options, source, declaration: { ...declaration, revision: 'offline-v1' } }
}

export function transport(observe) {
  return async (input, init) => {
    if (String(input) !== destination + '/chat/completions') throw Error('Unexpected synthetic target')
    const request = JSON.parse(init.body)
    const result = await observe(request)
    if (result instanceof Response) return result
    const data = { id: 'fake', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Offline reply' }, finish_reason: 'stop' }] }
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
}
export function install(ctx, setup = fixture()) {
  return registerOneShot(ctx, setup.options, setup.declaration)
}
