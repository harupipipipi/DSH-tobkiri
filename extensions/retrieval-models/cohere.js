import { Buffer } from 'node:buffer'

// Conservative local UTF-8 limits, not a token estimate. No implicit chunking.
const embed = Object.freeze({
  provider: 'cohere', task: 'embed', model: 'embed-v5.0-fast',
  maxItems: 96, maxTextBytes: 4096,
  inputTypes: Object.freeze(['search_document', 'search_query']),
  dimensions: Object.freeze([256, 512, 768, 1024, 1536, 2048]),
})
const rerank = Object.freeze({
  provider: 'cohere', task: 'rerank', model: 'rerank-v5.0-fast',
  maxItems: 96, maxTextBytes: 4096, maxQueryBytes: 2048,
})
export const models = Object.freeze([embed, rerank])

export class RetrievalError extends Error {
  constructor(code, status) {
    super('Retrieval: ' + code)
    this.name = 'RetrievalError'
    this.code = code
    this.status = status
  }
}

function text(value, maxBytes) {
  if (typeof value !== 'string') throw new RetrievalError('INVALID_INPUT')
  if (value.length > maxBytes || Buffer.byteLength(value) > maxBytes) throw new RetrievalError('LIMIT')
  if (!value.isWellFormed() || !value.trim()) throw new RetrievalError('INVALID_INPUT')
  return value
}

function batch(values, spec) {
  if (!Array.isArray(values) || !values.length) throw new RetrievalError('INVALID_INPUT')
  if (values.length > spec.maxItems) throw new RetrievalError('LIMIT')
  // Preserve the association even if the caller mutates the input during I/O.
  return Array.from(values, value => text(value, spec.maxTextBytes))
}

export function prepare(request) {
  if (request?.provider !== 'cohere') throw new RetrievalError('UNSUPPORTED_PROVIDER')
  const { task, model } = request
  if (task === 'embed') {
    if (model !== embed.model) throw new RetrievalError('UNSUPPORTED_MODEL')
    const { inputType, dimensions = 2048 } = request
    if (!embed.inputTypes.includes(inputType)) throw new RetrievalError('UNSUPPORTED_INPUT_TYPE')
    if (!embed.dimensions.includes(dimensions)) throw new RetrievalError('UNSUPPORTED_DIMENSIONS')
    const texts = batch(request.texts, embed)
    return {
      url: 'https://api.cohere.com/v2/embed',
      body: {
        model, input_type: inputType, embedding_types: ['float'],
        output_dimension: dimensions, truncate: 'NONE',
        inputs: texts.map(text => ({ content: [{ type: 'text', text }] })),
      },
      decode(data) {
        const vectors = data?.embeddings?.float
        if (!Array.isArray(vectors) || vectors.length !== texts.length) {
          throw new RetrievalError('INVALID_RESPONSE')
        }
        for (const vector of vectors) {
          if (!Array.isArray(vector) || vector.length !== dimensions) throw new RetrievalError('INVALID_RESPONSE')
          for (const value of vector) {
            if (!Number.isFinite(value)) throw new RetrievalError('INVALID_RESPONSE')
          }
        }
        return { task, model, dimensions, vectors }
      },
    }
  }

  if (task !== 'rerank') throw new RetrievalError('UNSUPPORTED_TASK')
  if (model !== rerank.model) throw new RetrievalError('UNSUPPORTED_MODEL')
  const query = text(request.query, rerank.maxQueryBytes)
  const documents = batch(request.documents, rerank)
  const { topN = documents.length } = request
  if (!Number.isInteger(topN) || topN < 1 || topN > documents.length) {
    throw new RetrievalError('INVALID_TOP_N')
  }
  return {
    url: 'https://api.cohere.com/v2/rerank',
    body: { model, query, documents, top_n: topN, max_tokens_per_doc: 4096 },
    decode(data) {
      if (!Array.isArray(data?.results) || data.results.length !== topN) {
        throw new RetrievalError('INVALID_RESPONSE')
      }
      const seen = new Set()
      const results = []
      let previous = 1
      for (const item of data.results) {
        const index = item?.index
        const score = item?.relevance_score
        if (!Number.isInteger(index) || index < 0 || index >= documents.length || seen.has(index)
          || !Number.isFinite(score) || score < 0 || score > previous) {
          throw new RetrievalError('INVALID_RESPONSE')
        }
        seen.add(index)
        previous = score
        results.push({ rank: results.length + 1, index, document: documents[index], score })
      }
      return { task, model, results }
    },
  }
}
