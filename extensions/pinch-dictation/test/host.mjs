// In-process registrations from the published runtime. No authenticated
// browser or physical device is used; only the HTTP adapters are synthetic.
import './loopback.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { mock } from 'node:test'
import { pathToFileURL } from 'node:url'
import { apply } from '../index.js'

const from = createRequire(resolve(process.env.DSH_RUNTIME, 'node_modules/@deepseek-ai/dsh/package.json'))
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)))
const { Context } = await load('cordis')
const { HostConnectionService } = await load('dsh-client-connection')
const { default: SpeechToText } = await load('dsh-experimental-speech-to-text')
const ctx = new Context()
ctx.provide('connection.authentication', {})
new HostConnectionService(ctx, [])
const A = ctx.connection.createPeer({ principal: { kind: 'owner' } })
const B = ctx.connection.createPeer({ principal: { kind: 'owner' } })
const visitor = { ...B, principal: { kind: 'test-viewer' } }
const info = { id: 'sensevoice-local', name: 'SenseVoiceSmall (INT8)', languages: ['auto', 'ja'], location: 'host-local' }
let preferred = info.id
new SpeechToText(ctx, { defaultProvider: { get: () => preferred }, language: { get: () => 'ja' }, autoOrder: [] })
let previous = 0, replacement = 0, last
const register = first => ctx.speechToText.register({ info,
  preparation: {
    snapshot: () => ({ phase: 'ready', steps: ['check', 'verify'].map(kind => ({ kind, status: 'complete' })) }),
    subscribe: () => () => {},
    prepare() { assert.fail('no preparation') },
    async cancel() { assert.fail('no cancellation of Host setup') },
  },
  async transcribe({ audio }, signal) {
    signal.throwIfAborted()
    if (first) previous++
    else replacement++
    last = audio
    return { text: 'fixture', audioSeconds: 1, inferenceSeconds: 0 }
  },
})
let unregister = register(true)
const rotate = async () => {
  const removed = unregister()
  unregister = register(false)
  await removed
}

const wav = Buffer.alloc(32044, 1)
wav.write('RIFF', 0); wav.write('WAVEfmt ', 8); wav.write('data', 36)
for (const [at, value] of [[4, 32036], [16, 16], [24, 16000], [28, 32000], [40, 32000]])
  wav.writeUInt32LE(value, at)
for (const [at, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.writeUInt16LE(value, at)

const routes = new Map(), effects = []
const origin = 'http://127.0.0.1:18181'
const scope = {
  connection: ctx.connection, speechToText: ctx.speechToText,
  speechController: { catalog: () => ({ ...ctx.speechToText.snapshot(), maxDurationSeconds: 3, maxAudioBytes: 99000 }) },
  webServer: { host: '127.0.0.1', getOrigin: () => origin,
    register(route) {
      assert.equal(route.auth, 'required')
      assert.equal(route.kind, 'exact')
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
  inject(_, fn) { fn(scope) }, effect(fn) { effects.push(fn()) },
}
apply(scope)
const path = '/tobkiri-pinch-dictation/v1/'
async function send(op, key, { ticket, peer = A, host = '127.0.0.1', extra, during, body = wav } = {}) {
  let reads = 0
  const request = Readable.from((async function * () {
    reads++
    if (during) await during()
    yield body
  })())
  Object.assign(request, {
    method: 'POST', url: path + op, complete: true,
    headers: { host: new URL(origin).host, origin, 'sec-fetch-site': 'same-origin',
      'x-pinch-recording': key, ...(ticket ? { 'x-pinch-ticket': ticket } : {}),
      ...(op === 'transcribe' ? { 'content-length': String(body.length), 'content-type': 'audio/wav' } : {}), ...extra },
    socket: { remoteAddress: host, localAddress: '127.0.0.1' },
  })
  const response = new EventEmitter()
  let status, result
  response.writeHead = code => { status = code; return response }
  response.end = body => { result = JSON.parse(body) }
  await routes.get(request.url).handler(request, response, peer)
  return { status, result, reads }
}
async function grant(peer = A) {
  const key = randomUUID()
  const { status, result, reads } = await send('arm', key, { peer })
  assert.equal(status, 200)
  assert.equal(reads, 0)
  assert.deepEqual(Object.keys(result).sort(), ['language', 'seconds', 'ticket'])
  return { key, ticket: result.ticket }
}
async function refuse(op, key, options = {}, reads = 0) {
  const count = previous + replacement
  const result = await send(op, key, options)
  assert.equal(result.status, 403)
  assert.equal(Object.keys(result.result).length, 0)
  assert.equal(result.reads, reads)
  assert.equal(previous + replacement, count)
}

try {
  for (const invalid of [{ peer: visitor }, { host: 'not-local' }, { extra: { origin: 'https://example.invalid' } },
    { extra: { 'sec-fetch-site': 'cross-site' } }, { extra: { 'x-forwarded-host': 'proxy' } }]) {
    await refuse('arm', randomUUID(), invalid)
  }
  scope.connection = { allowsRemoteAuthorities: true }
  await refuse('arm', randomUUID())
  scope.connection = ctx.connection
  preferred = 'auto'
  await refuse('arm', randomUUID())
  preferred = info.id
  const first = await grant()
  await refuse('arm', first.key)
  await refuse('transcribe', first.key, { ...first, peer: B })
  await refuse('check', first.key, first)
  await refuse('transcribe', randomUUID(), first)
  await refuse('transcribe', first.key, { ticket: randomUUID() })
  assert.equal(previous + replacement, 0)
  const both = await Promise.all([send('transcribe', first.key, first), send('transcribe', first.key, first)])
  assert.deepEqual(both.map(r => [r.status, r.reads]), [[200, 1], [403, 0]])
  assert.deepEqual(both[0].result, { text: 'fixture' })
  assert.equal(previous, 1)
  assert.ok(last.every(byte => byte === 0))
  await refuse('transcribe', first.key, first)
  console.log('PASS: actual DSH owner Peers and speech registry; wrong Peer, purpose, token or recording: 0 reads; concurrent use: 1 call; replay: 0')

  const invalid = await grant()
  await refuse('transcribe', invalid.key, { ...invalid, body: Buffer.alloc(32044) }, 1)
  await refuse('transcribe', invalid.key, invalid)
  const changed = await grant()
  preferred = 'auto'
  await refuse('transcribe', changed.key, changed)
  preferred = info.id
  const dropped = await grant()
  await send('drop', dropped.key)
  await refuse('transcribe', dropped.key, dropped)
  const expired = await grant()
  const past = performance.now() + 80000
  const time = mock.method(performance, 'now', () => past)
  try { await refuse('transcribe', expired.key, expired) } finally { time.mock.restore() }
  const revoked = await grant(B)
  await B.dispose()
  await refuse('transcribe', revoked.key, revoked)
  console.log('PASS: malformed WAV, selection change, cancellation, expiry and Peer disposal: 0 further calls')

  const stale = await grant()
  await rotate()
  await refuse('transcribe', stale.key, stale)
  const late = await grant()
  await refuse('transcribe', late.key, { ...late, during: rotate }, 1)
  assert.deepEqual([previous, replacement], [1, 0])
  console.log('PASS: same id and identical info object before body / during upload: 0 calls to replacement')
} finally {
  for (const dispose of effects.reverse()) dispose()
  await unregister()
  await ctx.fiber.dispose()
}
