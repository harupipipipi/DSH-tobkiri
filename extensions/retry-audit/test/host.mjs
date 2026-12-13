// Disposable fixture, not part of the package. Neither provider has a transport.
import { appendFileSync } from 'node:fs'
import { LlmAdapter, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'

export const inject = ['llm']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Offline test only')
  let n = 0
  class Synthetic extends LlmAdapter {
    providerRetryPolicy() {
      // Deliberately small fixture policy; DSH's stock plugin owns all retries.
      return resolveRetryPolicy({ mode: 'normal', maxRetries: 1, retryableCodes: ['RATE_LIMIT'],
        backoff: { initialDelayMs: 5, maxDelayMs: 5, jitterRatio: 0 } }, 'fixture')
    }
    async listModels(provider) { return [await this.resolveModel(provider, 'exact')] }
    async resolveModel(provider, id) {
      return { provider, id, name: 'Synthetic', context: { contextWindow: 131072 } }
    }
    async *stream({ provider, model, signal }) {
      signal.throwIfAborted()
      appendFileSync(process.env.STUB_TRACE, provider + '/' + model + '\n')
      const i = ++n
      if (i === 1 || i === 3 || i === 4 || i === 5) {
        const text = i < 4 ? 'Offline ' + i : 'PRIVATE_OUTPUT'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 2 } }
        if (i < 4) {
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
      }
      if (i === 6 || i === 7) {
        // Only a typed start. There is no executable tool or complete call.
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      }
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'RATE_LIMIT', status: 429, message: 'Synthetic limit ' + i + ' PRIVATE_ERROR',
      } } }
    }
  }
  ctx.llm.registerAdapter(['synthetic-a', 'synthetic-b'], new Synthetic())
}
