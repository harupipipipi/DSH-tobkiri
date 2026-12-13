// Test only. In-memory provider with no network, credentials or tool calls.
import { appendFileSync } from 'node:fs'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

export const inject = ['llm']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Requires the disposable Web fixture')
  const models = ['alpha', 'beta', 'gamma']
  const provider = 'offline'
  class Synthetic extends LlmAdapter {
    async listModels() { return Promise.all(models.map(id => this.resolveModel(provider, id))) }
    async resolveModel(provider, id) {
      if (!models.includes(id)) throw Error('Unknown fixture')
      return { provider, id, name: id + ' model', context: { contextWindow: 131072 } }
    }
    async *stream({ model, signal }) {
      signal.throwIfAborted()
      appendFileSync(process.env.STUB_TRACE, model + '\n')
      const text = 'Reply ' + model
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter([provider], new Synthetic())
}
