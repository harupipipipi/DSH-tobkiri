import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeReply, decodeRequest, encodeReply, encodeRequest, input, limits, target, tool, version } from '../src/protocol.mjs'
import { quote } from '../src/worker.mjs'
import { attach } from '../src/adapter.mjs'

const id = crypto.randomUUID()
const args = { inputTokens: 1000, outputTokens: 200, inputRate: 3000, outputRate: 12000 }
const encode = text => new TextEncoder().encode(text)
const text = bytes => new TextDecoder().decode(bytes)
const fresh = () => Date.now() + limits.workMs
const signal = new AbortController().signal

test('off by default, no binding lookup; exact opt-in only', () => {
  assert.equal(attach(undefined, undefined), undefined)
  const ok = { enabled: true, target, tool, version }
  for (const config of [true, null, {}, ok, { ...ok, target: 'alternate' }, { enabled: true, target, version, allow: [] },
    { enabled: true, target, version, allow: [tool, 'other'] }, { enabled: true, target, version: 2, allow: [tool] },
    { enabled: true, target, version, allow: [tool], endpoint: 'other' }]) {
    assert.throws(() => attach(undefined, undefined, config), /Invalid fixed Worker/)
  }
})
test('same closed operation on both sides, no unexpected fields or non-integers', () => {
  for (const extra of ['endpoint', 'arguments', 'code', 'headers', 'authorization', 'config', 'host', 'redirect', 'worker', 'operation']) {
    assert.throws(() => input({ ...args, [extra]: 'unused' }))
  }
  for (const bad of [-1, -0, true, NaN, 0.6, '30', [], null, {}, Infinity, Number.MAX_SAFE_INTEGER]) {
    for (const key of Object.keys(args)) assert.throws(() => input({ ...args, [key]: bad }))
  }
  assert.throws(() => input({ ...args, inputTokens: limits.tokens + 1 }))
  assert.throws(() => input({ ...args, outputRate: limits.rate + 1 }))
})
test('exact integer rounding over zero, fractional, normal, maximum and 500 generated cases', () => {
  let state = 19
  const next = n => (state = (state * 16807) % 2147483647) % (n + 1)
  for (const a of [args, { ...args, inputTokens: 0, outputTokens: 0 }, { ...args, inputTokens: 1, inputRate: 1, outputTokens: 0 },
    { inputTokens: limits.tokens, outputTokens: limits.tokens, inputRate: limits.rate, outputRate: limits.rate },
    ...Array.from({ length: 500 }, () => ({
      inputTokens: next(limits.tokens), outputTokens: next(limits.tokens), inputRate: next(limits.rate), outputRate: next(limits.rate),
    }))]) {
    const request = encodeRequest(id, fresh(), a)
    const reply = quote(request, signal)
    const expected = Number((BigInt(a.inputTokens) * BigInt(a.inputRate) + BigInt(a.outputTokens) * BigInt(a.outputRate) + 999n) / 1000n)
    assert.equal(decodeReply(reply, id, a), expected)
    assert.ok(request.length <= limits.request && reply.length <= limits.reply)
  }
})
test('wrong version / destination / operation / invalid encoding / duplicate keys / budget / expiry rejected by Worker', () => {
  const now = Date.now()
  const wire = text(encodeRequest(id, now + 500, args))
  for (const candidate of [wire.replace(target, 'elsewhere'), wire.replace(tool, 'other'), wire.replace('"version":1', '"version":2'),
    wire.replace('{"version"', '{"version":1,"version"'), wire + ' ', wire.replace('"inputRate":3000', '"inputRate":3000000')]) {
    assert.throws(() => decodeRequest(encode(candidate), now))
  }
  for (const bytes of [new Uint8Array(limits.request + 1), new Uint8Array([255]), encodeRequest(id, now, args),
    encodeRequest(id, now + limits.workMs + 1, args)]) assert.throws(() => decodeRequest(bytes, now))
  assert.throws(() => quote(encode(wire), AbortSignal.abort()))
})
test('closed reply, bounded bytes, exact arithmetic and generation match', () => {
  const ok = encodeReply(id, 5400)
  for (const bytes of [encodeReply(crypto.randomUUID(), 5400), encodeReply(id, 5401), encodeReply(id, 5399),
    new Uint8Array(limits.reply + 1), encode(text(ok).replace(target, 'alternate')), encode(text(ok).replace('{"version"', '{"other":1,"version"'))]) {
    assert.throws(() => decodeReply(bytes, id, args))
  }
})
