// Synthetic profile only. No transport, authentication or external service.
import { appendFileSync } from 'node:fs'
import exercises from '../exercises.json' with { type: 'json' }
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { installPromptFit } from '../index.js'

export const inject = ['llm', 'commands']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Disposable fixture only')
  const provider = 'synthetic-fit'
  const generation = Symbol()
  const columns = { prefer: { 'format.columns': 60, 'format.strict': 25, 'check.bounds': 30 } }
  const entries = [
    { id: 'grid-test', version: '1.0', approved: true, traits: columns, name: 'Grid model' },
    { id: 'step-test', version: '2.1', approved: true, name: 'Step model',
      traits: { prefer: ['format.steps'], avoid: { 'format.strict': 25 } } },
    { id: 'alternate', version: '1.1', approved: true, traits: columns, name: 'Alternate model' },
    { id: 'mismatch', version: '1.2', approved: true, traits: columns, name: 'Mismatch model' },
  ]
  const expires = Date.now() + 600_000
  const catalog = (_, p, requested) => ({
    generation, expires, provider, requested,
    traits: { prefer: { 'instruction.explicit': 15 } },
    models: entries.filter(e => e.id === requested || (requested === 'alternate' && e.id === 'step-test')),
  })
  let n = 0
  class LocalTest extends LlmAdapter {
    async listModels() { return Promise.all(entries.map(r => this.resolveModel(provider, r.id))) }
    async resolveModel(provider, id) {
      return { provider, id, name: entries.find(m => m.id === id).name, context: { contextWindow: 131072 } }
    }
    async *stream({ model, sessionId, signal, messages }) {
      signal.throwIfAborted()
      // The fixture checks that the ordinary system opener survives, and
      // neither command records nor shadow decisions get dispatched.
      const wire = JSON.stringify(messages)
      const cards = [...Object.values(exercises.layout), ...Object.values(exercises.check)]
      if (!wire.includes('Synthetic protected baseline') || !wire.includes('DeepSeek Harness') ||
          cards.some(text => wire.includes(text)) || /promptfit|仮選定|照合結果|テスト指示|PRIVATE_CARD/.test(wire)) {
        throw Error('Ordinary request must remain unchanged')
      }
      appendFileSync(process.env.STUB_TRACE, model + '\n')
      const actual = entries.find(m => m.id === (model === 'alternate' ? 'step-test' : model))
      const text = 'Offline ' + model + ' ' + (++n)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      observe({ sessionId, signal }, { generation, provider, model: actual.id,
        version: model === 'mismatch' ? '99.7' : actual.version, attempts: 1, kind: 'verified-response' })
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter([provider], new LocalTest())
  const observe = installPromptFit(ctx, catalog)
}
