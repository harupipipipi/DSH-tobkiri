// All gateway traffic in tests ends in an in-process Response. No transport,
// credential lookup, model inventory, generation query or billed call.
import { stream, streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { registerGatewayReview } from '../index.js'

export const model = 'example/synthetic'
export const router = 'synthetic-or'
export const vercel = 'synthetic-vc'
export const bases = {
  [router]: 'https://openrouter.ai/api/v1',
  [vercel]: 'https://ai-gateway.vercel.sh/v1',
}
export const specs = [
  { provider: router, model, gateway: 'openrouter', upstreams: [
    { slug: 'first', reported: 'First' }, { slug: 'second/variant/us', reported: 'Second' },
  ] },
  { provider: vercel, model, gateway: 'vercel-ai-gateway', upstreams: [
    { slug: 'first', reported: 'first' }, { slug: 'second', reported: 'second' },
  ] },
]

export function fixture() {
  const profiles = new Map()
  for (const { provider } of specs) {
    const item = {
      provider, id: model, api: 'openai-completions', name: 'Synthetic model', baseUrl: bases[provider],
      input: ['text'], reasoning: false, maxTokens: 8192, contextWindow: 131072,
      compat: {}, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }
    const sibling = { ...item, id: 'example/other', name: 'Unsupported' }
    const piProvider = {
      id: provider, name: provider, getModels: () => [item, sibling],
      auth: { apiKey: { name: 'offline', resolve: async () => ({ auth: {}, source: 'synthetic' }) } },
      stream, streamSimple,
    }
    profiles.set(provider, {
      provider, piProvider, displayName: provider, modelErrors: new Map(), configuredMaxTokens: new Map(),
      streamIdleTimeoutMs: 4000, retryPolicy: { mode: 'normal', maxRetries: 0 },
    })
  }
  const options = {
    profiles: () => profiles,
    resolveApiKey: async () => 'INERT TEST SENTINEL',
    auth: { credentials: { read: async () => undefined, list: async () => [] },
      authContext: { env: async () => undefined, fileExists: async () => false } },
  }
  return { profiles, options }
}

export function offline(observe) {
  return async (input, init) => {
    const gateway = Object.keys(bases).find(key => String(input) === bases[key] + '/chat/completions')
    if (!gateway) throw Error('Unexpected test destination')
    const { provider, providerOptions, model: id } = JSON.parse(init.body)
    const frames = await observe({ gateway, provider, providerOptions, id, redirect: init.redirect })
    if (frames instanceof Response) return frames
    const body = frames.map((metadata, index) => {
      const frame = { id: 'fake', object: 'chat.completion.chunk', created: 1, model: id,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Offline reply' },
          finish_reason: index === frames.length - 1 ? 'stop' : null }], ...metadata }
      return 'data: ' + JSON.stringify(frame) + '\n\n'
    }).join('')
    return new Response(body + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
}
export const install = (ctx, data = fixture()) => registerGatewayReview(ctx, data.options, specs)
