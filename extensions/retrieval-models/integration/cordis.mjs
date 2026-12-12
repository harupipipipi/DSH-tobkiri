import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../index.js'

test('Cordis injects the service and tears down pending requests on unload', async t => {
  const ctx = new Context()
  const options = { apiKey: 'fixture-only' }
  const job = { provider: 'cohere', task: 'rerank', model: 'rerank-v5.0-fast', query: '港', documents: ['船'] }
  let seen, service
  const network = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    if (!seen) {
      seen = signal
      return Response.json({ results: [{ index: 0, relevance_score: 0.9 }] })
    }
    seen = signal
    return new Promise(() => {})
  })
  const provider = ctx.plugin(plugin)
  const consumer = ctx.plugin({
    name: 'test-consumer', inject: ['tobkiriRetrievalModels'],
    apply(c) { service = c.tobkiriRetrievalModels },
  })
  await setImmediate()
  assert.equal(service.models.length, 2)
  assert.equal(network.mock.callCount(), 0)
  const answer = await service.run(job, options)
  assert.deepEqual(answer.results, [{ rank: 1, index: 0, document: '船', score: 0.9 }])
  const pending = assert.rejects(service.run(job, options), { code: 'CLOSED' })
  await provider.dispose()
  await pending
  assert.equal(seen.aborted, true)
  assert.equal(ctx.get('tobkiriRetrievalModels'), undefined)
  await assert.rejects(service.run(job, options), { code: 'CLOSED' })
  assert.equal(network.mock.callCount(), 2)
  await consumer.dispose()
})
