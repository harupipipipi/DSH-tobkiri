import { models, prepare, RetrievalError } from './cohere.js'

export { models, RetrievalError }
export const name = 'tobkiri-retrieval-models'
export const provide = ['tobkiriRetrievalModels']

function httpError(status) {
  if ([401, 403, 498].includes(status)) return 'AUTH'
  if ([400, 404, 422].includes(status)) return 'PROVIDER_REJECTED'
  if ([408, 504].includes(status)) return 'TIMEOUT'
  if (status === 413) return 'LIMIT'
  if (status === 429) return 'RATE_LIMIT'
  if (status === 499) return 'CANCELLED'
  return 'PROVIDER_ERROR'
}

async function send(fetchImpl, { url, body, decode }, apiKey, signal) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'POST', signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify(body),
    })
  } catch {
    // Never relay a transport error, provider message or caller's abort reason.
    throw new RetrievalError('NETWORK')
  }
  if (!response.ok) {
    response.body?.cancel().catch(() => {})
    throw new RetrievalError(httpError(response.status), response.status)
  }
  let data
  try {
    data = await response.json()
  } catch {
    throw new RetrievalError('INVALID_RESPONSE')
  }
  return decode(data)
}

export function createRetrievalModels(fetchImpl = globalThis.fetch, lifetime) {
  return Object.freeze({
    models,
    async run(request, { apiKey, signal, timeoutMs = 30000 } = {}) {
      if (lifetime?.aborted) throw new RetrievalError('CLOSED')
      if (signal?.aborted) throw new RetrievalError('CANCELLED')
      const job = prepare(request)
      if (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey)) throw new RetrievalError('AUTH')
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
        throw new RetrievalError('INVALID_TIMEOUT')
      }
      const timeout = new AbortController()
      const active = AbortSignal.any([signal, lifetime, timeout.signal].filter(Boolean))
      const timer = setTimeout(() => timeout.abort(), timeoutMs)
      // Cover the whole request including the body, even for an uncooperative transport.
      const { promise, reject } = Promise.withResolvers()
      const abort = () => reject(new RetrievalError(
        lifetime?.aborted ? 'CLOSED' : timeout.signal.aborted ? 'TIMEOUT' : 'CANCELLED',
      ))
      active.addEventListener('abort', abort, { once: true })
      try {
        return await Promise.race([promise, send(fetchImpl, job, apiKey, active)])
      } finally {
        clearTimeout(timer)
        active.removeEventListener('abort', abort)
      }
    },
  })
}

export function apply(ctx) {
  const lifetime = new AbortController()
  ctx.provide('tobkiriRetrievalModels', createRetrievalModels(globalThis.fetch, lifetime.signal))
  ctx.effect(() => () => lifetime.abort())
}
