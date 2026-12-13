// A closed, byte-bounded wire format. No caller-supplied destination, source
// strings, expression language, big integers, lists, or retry instructions.
export const tool = 'tobkiri_worker_quote_v1'
export const target = 'memory:token-quote'
export const version = 1
export const limits = Object.freeze({
  tokens: 2000000, rate: 1000000, request: 320, reply: 192,
  attempts: 8, dispatches: 4, approvalMs: 30000, workMs: 1000,
})

const fields = ['inputTokens', 'outputTokens', 'inputRate', 'outputRate']
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const count = (n, cap) => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0) && n <= cap
function requireThat(check) { if (!check) throw Error('quote-invalid') }

export function exact(record, keys) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const proto = Object.getPrototypeOf(record)
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(record).length === keys.length
    && keys.every(key => Object.hasOwn(record, key) && Object.hasOwn(Object.getOwnPropertyDescriptor(record, key), 'value'))
}
export function input(value) {
  requireThat(exact(value, fields))
  const { inputTokens, outputTokens, inputRate, outputRate } = value
  requireThat(count(inputTokens, limits.tokens) && count(outputTokens, limits.tokens)
    && count(inputRate, limits.rate) && count(outputRate, limits.rate))
  return Object.freeze({ inputTokens, outputTokens, inputRate, outputRate })
}

function encode(record, cap) {
  const data = encoder.encode(JSON.stringify(record))
  requireThat(data.byteLength <= cap)
  return data
}
function decode(data, cap) {
  requireThat(data instanceof Uint8Array && data.byteLength > 0 && data.byteLength <= cap)
  return JSON.parse(decoder.decode(data))
}
function same(data, canonical) {
  requireThat(data.length === canonical.length && data.every((octet, i) => octet === canonical[i]))
}
function requestId(id) {
  return typeof id === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(id)
}
export function encodeRequest(id, expires, args) {
  requireThat(requestId(id) && count(expires, Number.MAX_SAFE_INTEGER))
  return encode({ version, target, tool, id, expires, args: input(args) }, limits.request)
}
export function decodeRequest(data, now) {
  const { id, expires, args } = decode(data, limits.request)
  same(data, encodeRequest(id, expires, args))
  requireThat(expires > now && expires - now <= limits.workMs)
  return { id, expires, args: input(args) }
}

export function encodeReply(id, microUsd) {
  requireThat(requestId(id) && count(microUsd, 2 * limits.tokens * limits.rate / 1000))
  return encode({ version, target, tool, id, microUsd }, limits.reply)
}
export function decodeReply(data, id, args) {
  const { microUsd } = decode(data, limits.reply)
  same(data, encodeReply(id, microUsd))
  // Verify a returned quote's rounding interval without computing a result
  // on failure. The largest exact intermediate is 4e12 (< 2^53).
  const total = args.inputTokens * args.inputRate + args.outputTokens * args.outputRate
  requireThat((microUsd - 1) * 1000 < total && total <= microUsd * 1000)
  return microUsd
}
