// Test-only implementation of both sides. The "wire" is inert: no credentials,
// network, actual inference or pricing. Never included in the package.
import { appendFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { installSpeedReview } from '../index.js'

export const inject = ['llm', 'commands']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Disposable fixture only')
  const provider = 'synthetic-direct'
  const policy = {
    revision: Symbol(), validUntil: Date.now() + 600_000, input: 4096, reference: 128,
    output: 256, tools: true, budgetMicroUSD: 1500,
    routes: ['steady', 'breeze'].map(model => ({
      provider, model, available: true, direct: true, allowed: true,
      tools: true, text: true, noReasoning: true, context: 131072, maxOutput: 256,
      inputNanoUSD: 100, outputNanoUSD: 1000,
    })),
  }
  let n = 0
  class Fixture extends LlmAdapter {
    async listModels() { return Promise.all(policy.routes.map(r => this.resolveModel(provider, r.model))) }
    async resolveModel(provider, id) {
      return { provider, id, name: id === 'steady' ? 'Steady' : 'Breeze',
        defaultMaxTokens: 256, context: { contextWindow: 131072 } }
    }
    async *stream({ model, sessionId, signal }) {
      signal?.throwIfAborted()
      appendFileSync(process.env.STUB_TRACE, model + '\n')
      const text = 'Offline ' + model + ' ' + (++n)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      await wait(model === 'steady' ? 160 : 20)
      yield { type: 'text-delta', index: 0, text }
      await wait(model === 'steady' ? 240 : 30)
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 3000, outputTokens: 120 } }
      attest({ sessionId, signal }, { revision: policy.revision, provider, model, kind: 'live-direct-text',
        attempts: 1, cached: false, replayed: false })
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter([provider], new Fixture())
  const attest = installSpeedReview(ctx, () => policy)
}
