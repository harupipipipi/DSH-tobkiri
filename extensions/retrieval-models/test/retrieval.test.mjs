import assert from 'node:assert/strict'
import test from 'node:test'
import { createRetrievalModels, models, RetrievalError } from '../index.js'

const access = { apiKey: 'fixture-only' }
const embed = {
  provider: 'cohere', task: 'embed', model: 'embed-v5.0-fast',
  texts: ['港', '灯台'], inputType: 'search_document', dimensions: 256,
}
const rerank = {
  provider: 'cohere', task: 'rerank', model: 'rerank-v5.0-fast',
  query: '港', documents: ['灯台', '波止場', '灯台'], topN: 2,
}
const vector = (x, size = 256) => Array(size).fill(x)
const embedding = (...vectors) => ({ embeddings: { float: vectors } })
const result = (index, relevance_score) => ({ index, relevance_score })
const fails = (promise, code) => assert.rejects(promise, { name: 'RetrievalError', code })

test('native embed inputs, ordering, dimensions, no transmission of unrelated fields', async () => {
  let sent
  const expected = [vector(0.2), vector(-0.1)]
  const service = createRetrievalModels(async (url, options) => {
    sent = { url, ...options }
    return Response.json(embedding(...expected))
  })
  assert.equal(service.models, models)
  assert.throws(() => models[0].dimensions.push(99), TypeError)
  const output = await service.run({ ...embed, privateNote: 'not for the provider' }, access)
  assert.equal(sent.url, 'https://api.cohere.com/v2/embed')
  assert.equal(sent.method, 'POST')
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.credentials, 'omit')
  assert.equal(sent.cache, 'no-store')
  assert.deepEqual(sent.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-only' })
  assert.deepEqual(JSON.parse(sent.body), {
    model: embed.model, input_type: 'search_document', embedding_types: ['float'],
    output_dimension: 256, truncate: 'NONE',
    inputs: [{ content: [{ type: 'text', text: '港' }] }, { content: [{ type: 'text', text: '灯台' }] }],
  })
  assert.deepEqual(output, { task: 'embed', model: embed.model, dimensions: 256, vectors: expected })
})

test('native rerank, top_n, and a one-based rank tied to the original zero-based index', async () => {
  let sent
  const service = createRetrievalModels(async (url, { body }) => {
    sent = { url, body: JSON.parse(body) }
    return Response.json({ results: [result(2, 0.95), result(1, 0.21)] })
  })
  const documents = [...rerank.documents]
  const pending = service.run({ ...rerank, documents }, access)
  documents[2] = 'changed while fetching'
  const output = await pending
  assert.equal(sent.url, 'https://api.cohere.com/v2/rerank')
  assert.deepEqual(sent.body, {
    model: rerank.model, query: '港', documents: rerank.documents, top_n: 2, max_tokens_per_doc: 4096,
  })
  assert.deepEqual(output, {
    task: 'rerank', model: rerank.model,
    results: [
      { rank: 1, index: 2, document: '灯台', score: 0.95 },
      { rank: 2, index: 1, document: '波止場', score: 0.21 },
    ],
  })
})

test('exact byte and batch limits, query embeddings, default dimensions and topN, score ties', async () => {
  const sent = []
  const service = createRetrievalModels(async (_, { body }) => {
    const data = JSON.parse(body)
    sent.push(data)
    if (data.inputs) return Response.json(embedding(...data.inputs.map(() => vector(0, data.output_dimension))))
    return Response.json({ results: data.documents.map((_, index) => result(index, index ? 0 : 1)) })
  })
  const batch = Array(96).fill('🌊'.repeat(1024))
  const vectors = await service.run({ ...embed, texts: batch }, access)
  assert.equal(vectors.vectors.length, 96)
  await service.run({ ...embed, inputType: 'search_query', texts: ['港'], dimensions: undefined }, access)
  assert.equal(sent[1].input_type, 'search_query')
  assert.equal(sent[1].output_dimension, 2048)
  await service.run({ ...rerank, documents: batch, query: '🌊'.repeat(512), topN: undefined }, access)
  assert.equal(sent[2].top_n, 96)
})

test('unsupported, malformed, over-limit and unauthenticated requests fail before I/O', async () => {
  let calls = 0
  const service = createRetrievalModels(() => { calls++ })
  for (const [base, patch, code] of [
    [embed, { provider: 'other' }, 'UNSUPPORTED_PROVIDER'],
    [embed, { task: 'chat' }, 'UNSUPPORTED_TASK'],
    [embed, { model: rerank.model }, 'UNSUPPORTED_MODEL'],
    [rerank, { model: embed.model }, 'UNSUPPORTED_MODEL'],
    [embed, { dimensions: 4096 }, 'UNSUPPORTED_DIMENSIONS'],
    [embed, { inputType: 'image' }, 'UNSUPPORTED_INPUT_TYPE'],
    [embed, { texts: [] }, 'INVALID_INPUT'],
    [embed, { texts: Array(1) }, 'INVALID_INPUT'],
    [embed, { texts: ['\ud800'] }, 'INVALID_INPUT'],
    [embed, { texts: ['🌊'.repeat(1024) + 'x'] }, 'LIMIT'],
    [embed, { texts: Array(97).fill('x') }, 'LIMIT'],
    [rerank, { query: '   ' }, 'INVALID_INPUT'],
    [rerank, { documents: [null] }, 'INVALID_INPUT'],
    [rerank, { documents: ['x'.repeat(4097)] }, 'LIMIT'],
    [rerank, { documents: Array(97).fill('x') }, 'LIMIT'],
    [rerank, { query: '雪'.repeat(683) }, 'LIMIT'],
    [rerank, { topN: 0 }, 'INVALID_TOP_N'],
    [rerank, { topN: 1.5 }, 'INVALID_TOP_N'],
    [rerank, { topN: 4 }, 'INVALID_TOP_N'],
  ]) await fails(service.run({ ...base, ...patch }, access), code)
  for (const timeoutMs of [0, 1.2, 120001, Infinity]) {
    await fails(service.run(embed, { ...access, timeoutMs }), 'INVALID_TIMEOUT')
  }
  await fails(service.run(embed), 'AUTH')
  await fails(service.run(embed, { apiKey: 'bad\nheader' }), 'AUTH')
  assert.equal(calls, 0)
})

test('reject mismatched vector count, dimension, shape and non-finite values', async () => {
  for (const data of [
    {}, embedding(vector(0)), embedding(vector(0), vector(1, 255)),
    embedding(vector(0), null), embedding(vector(0), Array(256)),
    embedding(vector(0), vector(NaN)), embedding(vector('0'), vector(1)),
  ]) {
    const service = createRetrievalModels(async () => ({ ok: true, json: async () => data }))
    await fails(service.run(embed, access), 'INVALID_RESPONSE')
  }
})

test('reject missing, invalid, duplicate, out-of-order or excess ranking results', async () => {
  const first = result(0, 0.8)
  for (const results of [
    null, [first], [first, first], [first, null], [first, result(-1, 0.7)],
    [first, result(3, 0.7)], [first, result(1.5, 0.7)], [first, result(1, 0.9)],
    [first, result(1, -1)], [first, result(1, '0.1')], [result(2, 1.1), first],
    [first, result(1, 0.1), result(2, 0.05)],
  ]) {
    const service = createRetrievalModels(async () => Response.json({ results }))
    await fails(service.run(rerank, access), 'INVALID_RESPONSE')
  }
})

test('typed HTTP failures, no raw error data, redirects or retries', async () => {
  for (const [status, code] of [
    [401, 'AUTH'], [403, 'AUTH'], [498, 'AUTH'], [413, 'LIMIT'], [422, 'PROVIDER_REJECTED'],
    [429, 'RATE_LIMIT'], [499, 'CANCELLED'], [504, 'TIMEOUT'], [503, 'PROVIDER_ERROR'],
  ]) {
    let calls = 0
    const service = createRetrievalModels(async () => {
      calls++
      return new Response('fixture-only', { status })
    })
    await assert.rejects(service.run(rerank, access), error => {
      assert(error instanceof RetrievalError)
      assert.equal(error.status, status)
      assert.equal(error.code, code)
      assert(!String(error).includes('fixture-only') && !JSON.stringify(error).includes('fixture-only'))
      return true
    })
    assert.equal(calls, 1)
  }
  const broken = createRetrievalModels(async () => { throw new Error('fixture-only') })
  await assert.rejects(broken.run(embed, access), { code: 'NETWORK', message: 'Retrieval: NETWORK' })
  const badJson = createRetrievalModels(async () => new Response('fixture-only'))
  await fails(badJson.run(embed, access), 'INVALID_RESPONSE')
})

test('cancel before launch or in flight; do not echo the abort reason', async () => {
  const stop = new AbortController()
  let observed
  const service = createRetrievalModels((_, { signal }) => {
    observed = signal
    return new Promise(() => {})
  })
  await fails(service.run(embed, { ...access, signal: AbortSignal.abort() }), 'CANCELLED')
  assert.equal(observed, undefined)
  const request = service.run(rerank, { ...access, signal: stop.signal })
  stop.abort('fixture-only')
  await assert.rejects(request, { code: 'CANCELLED', message: 'Retrieval: CANCELLED' })
  assert.equal(observed.aborted, true)
})

test('timeout covers response parsing as well as connection; success clears deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const phase of ['connect', 'body', 'success']) {
    let observed
    const service = createRetrievalModels((_, { signal }) => {
      observed = signal
      if (phase === 'connect') return new Promise(() => {})
      if (phase === 'body') return { ok: true, json: () => new Promise(() => {}) }
      return Response.json(embedding(vector(0), vector(1)))
    })
    const pending = service.run(embed, { ...access, timeoutMs: 25 })
    if (phase === 'success') await pending
    await Promise.resolve()
    t.mock.timers.tick(24)
    assert.equal(observed.aborted, false)
    t.mock.timers.tick(1)
    if (phase !== 'success') await fails(pending, 'TIMEOUT')
    assert.equal(observed.aborted, phase !== 'success')
  }
})
