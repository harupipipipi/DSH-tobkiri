import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import STT, { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import TTS, { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import { auraId, registerSpeechAdapter, scribeId } from '../index.js'

const voice = 'aura-2-fujin-ja'
const signal = () => new AbortController().signal

// Structurally valid zero samples, not a microphone or a recording.
function silence(samples = 1600) {
  const a = Buffer.alloc(44 + 2 * samples)
  a.write('RIFF')
  a.writeUInt32LE(a.length - 8, 4)
  a.write('WAVEfmt ', 8)
  a.writeUInt32LE(16, 16)
  a.writeUInt16LE(1, 20)
  a.writeUInt16LE(1, 22)
  a.writeUInt32LE(16000, 24)
  a.writeUInt32LE(32000, 28)
  a.writeUInt16LE(2, 32)
  a.writeUInt16LE(16, 34)
  a.write('data', 36)
  a.writeUInt32LE(a.length - 44, 40)
  return a
}
const wav = (body = silence(), headers = {}) => new Response(body, { headers: { 'Content-Type': 'audio/wav', ...headers } })
const encoded = value => Response.json({ text: value })
const collect = stream => Array.fromAsync(stream)

async function setup(t, { stt = scribeId, language = 'ja', tts = auraId } = {}) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(STT, { defaultProvider: stt, language, autoOrder: [scribeId, 'local'] })
  await ctx.plugin(TTS, { defaultProvider: tts, voice: 'old-choice' })
  let fallback = 0
  ctx.speechToText.register({ info: { id: 'local', name: 'Alternative', location: 'host-local', languages: ['auto', 'de'] },
    transcribe() { fallback++; throw Error('unexpected alternative') } })
  ctx.textToSpeech.register({ info: { id: 'local', name: 'Alternative', location: 'host-local',
    voices: ['never'], audio: { encoding: 'pcm-s16le', sampleRate: 16000 }, maxCharacters: 10 },
    async *synthesize() { fallback++; throw Error('unexpected alternative') } })
  t.after(() => assert.equal(fallback, 0))
  const grants = [], wires = []
  async function mount(id, options = {}) {
    const control = new AbortController()
    const host = { id, signal: control.signal, take(meta) {
      grants.push(meta)
      if (!options.reply) return undefined
      const exchange = options.reply
      const dispatch = (wire, stop) => {
        wires.push({ id, wire, stop })
        return exchange(wire, stop)
      }
      if (options.reuse) return options.used ??= dispatch
      return dispatch
    } }
    const fiber = await ctx.plugin({
      name: 'fixture-' + id, inject: [id === scribeId ? 'speechToText' : 'textToSpeech'],
      apply: inner => registerSpeechAdapter(inner, { id, enabled: true }, host),
    })
    return { control, fiber }
  }
  const record = (audio = silence(), hint = language, stop = signal()) =>
    ctx.speechToText.transcribe(ctx.speechToText.resolve({ audio, language: hint, providerId: scribeId }), stop)
  const synth = (text = 'x', stop = signal()) =>
    ctx.textToSpeech.synthesize(ctx.textToSpeech.resolve({ text }), stop)
  return { ctx, record, synth, grants, wires, mount }
}

function classified(Type, code, outcome) {
  return err => {
    assert.ok(err instanceof Type)
    assert.equal(err.code, code)
    assert.equal(err.outcome, outcome)
    assert.equal(err.message, 'Speech: ' + outcome + ' (' + code + ')')
    assert.equal(err.cause, undefined)
    assert.doesNotMatch(JSON.stringify(err), /raw-failure|fixture-body|ignored\.invalid/)
    return true
  }
}

test('no defaults, no endpoint override, mismatched or withdrawn capabilities refuse registration', async t => {
  const { ctx, grants, wires } = await setup(t)
  const invalid = { id: scribeId, take() { throw Error() }, signal: signal() }
  registerSpeechAdapter(ctx)
  registerSpeechAdapter(ctx, { enabled: false, id: scribeId }, invalid)
  assert.throws(() => registerSpeechAdapter(ctx, { enabled: true, id: auraId }, invalid))
  assert.throws(() => registerSpeechAdapter(ctx, { enabled: true, id: scribeId, url: 'https://ignored.invalid' }, invalid))
  assert.throws(() => registerSpeechAdapter(ctx, { enabled: true, id: scribeId }, { ...invalid, signal: AbortSignal.abort() }))
  assert.deepEqual(ctx.speechToText.listProviders().map(p => p.id), ['local'])
  assert.deepEqual(ctx.textToSpeech.snapshot().providers.map(p => p.id), ['local'])
  assert.equal(grants.length + wires.length, 0)
})

for (const hint of ['ja', 'en', 'auto']) test('fixed multipart on an explicit saved provider: ' + hint, async t => {
  const f = await setup(t, { language: hint })
  await f.mount(scribeId, { reply: () => encoded('unit') })
  const catalog = f.ctx.speechToText.snapshot()
  const provider = catalog.providers.find(p => p.id === scribeId)
  assert.equal(provider.preparation.phase, 'ready')
  assert.deepEqual(provider.languages, ['auto', 'ja', 'en'])
  assert.equal(provider.location, 'cloud')
  assert.equal(f.wires.length, 0)
  const result = await f.record()
  assert.equal(result.text, 'unit')
  assert.equal(result.audioSeconds, 0.1)
  assert.ok(result.inferenceSeconds >= 0)
  assert.deepEqual(f.grants, [{ id: scribeId, audioSeconds: 0.1, language: hint }])
  assert.equal(f.wires.length, 1)
  const { wire } = f.wires[0]
  assert.equal(wire.url, 'https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false')
  assert.deepEqual(wire.auth, { header: 'xi-api-key', prefix: '' })
  assert.equal(wire.method, 'POST')
  assert.equal(wire.redirect, 'error')
  assert.equal(wire.retries, 0)
  assert.equal(wire.maxResponseBytes, 131072)
  assert.deepEqual(Object.keys(wire.headers), ['Content-Type'])
  // Native Request parsing is local; no fetch, no secret or file.
  const request = new Request(wire.url, { ...wire, headers: { ...wire.headers,
    [wire.auth.header]: wire.auth.prefix + 'synthetic-only' } })
  assert.equal(request.headers.get('xi-api-key'), 'synthetic-only')
  const parts = await request.formData()
  assert.deepEqual([...parts.keys()], hint === 'auto' ? ['model_id', 'file'] : ['model_id', 'language_code', 'file'])
  assert.equal(parts.get('language_code'), hint === 'auto' ? null : hint)
  assert.equal(parts.get('model_id'), 'scribe_v2')
  assert.equal(parts.get('file').type, 'audio/wav')
  assert.deepEqual(Buffer.from(await parts.get('file').arrayBuffer()), silence())
})

test('automatic selection, explicit override of another saved choice, and collapsed language cannot send', async t => {
  for (const selection of [{ stt: 'auto' }, { stt: 'local' }, { language: 'de' }]) {
    const f = await setup(t, selection)
    await f.mount(scribeId, { reply: () => encoded('not reached') })
    await assert.rejects(f.record(), classified(SpeechTranscriptionError, 'service-unavailable', 'not-sent'))
    assert.equal(f.grants.length + f.wires.length, 0)
  }
})

test('wav format, channel count, rate and inclusive 100 ms to 30 s bounds before authorization', async t => {
  const f = await setup(t)
  await f.mount(scribeId, { reply: () => encoded('') })
  const stereo = silence(); stereo.writeUInt16LE(2, 22)
  const rate = silence(); rate.writeUInt32LE(8000, 24)
  const malformed = silence(); malformed[0] |= 0x80
  for (const audio of [new Uint8Array(), stereo, rate, malformed, silence(1599), silence(480001), silence().subarray(0, 200)]) {
    await assert.rejects(f.record(audio), classified(SpeechTranscriptionError, 'invalid-audio', 'not-sent'))
  }
  assert.equal(f.grants.length, 0)
  assert.equal((await f.record(silence(480000))).audioSeconds, 30)
  assert.equal(f.wires.length, 1)
})

test('TTS request is lazy, pinned to one Japanese voice, and returns headerless PCM across arbitrary wire splits', async t => {
  const f = await setup(t)
  const bytes = silence()
  await f.mount(auraId, { reply: () => wav(new ReadableStream({ start(controller) {
    controller.enqueue(bytes.subarray(0, 15))
    controller.enqueue(bytes.subarray(15, 47))
    controller.enqueue(bytes.subarray(47))
    controller.close()
  } })) })
  const offered = f.ctx.textToSpeech.snapshot().providers.find(p => p.id === auraId)
  assert.deepEqual(offered.audio, { encoding: 'pcm-s16le', sampleRate: 16000 })
  assert.deepEqual(offered.voices, [voice])
  assert.equal(offered.voice, voice)
  assert.equal(offered.availability.phase, 'ready')
  const stream = f.synth('x')
  assert.equal(f.grants.length, 0)
  assert.deepEqual((await collect(stream)).map(x => Buffer.from(x)), [bytes.subarray(44)])
  assert.deepEqual(f.grants, [{ id: auraId, characters: 1, voice }])
  const { wire } = f.wires[0]
  assert.equal(wire.method, 'POST')
  assert.equal(wire.url, 'https://api.deepgram.com/v1/speak?model=aura-2-fujin-ja&encoding=linear16&container=wav&sample_rate=16000&mip_opt_out=true')
  assert.equal(wire.redirect, 'error')
  assert.equal(wire.retries, 0)
  assert.equal(wire.maxResponseBytes, 960044)
  assert.deepEqual(wire.headers, { 'Content-Type': 'application/json' })
  assert.deepEqual(wire.auth, { header: 'Authorization', prefix: 'Token ' })
  const request = new Request(wire.url, { ...wire, headers: { ...wire.headers,
    [wire.auth.header]: wire.auth.prefix + 'synthetic-only' } })
  assert.equal(request.headers.get('authorization'), 'Token synthetic-only')
  assert.deepEqual(await request.json(), { text: 'x' })
})

test('TTS never overrides configured provider or voice; unselected and hostile input have no grant', async t => {
  const f = await setup(t, { tts: 'local' })
  await f.mount(auraId, { reply: () => wav() })
  const service = f.ctx.textToSpeech
  assert.equal(service.resolve({ text: 'x', providerId: auraId }).provider.info.id, 'local')
  assert.throws(() => service.resolve({ text: 'x', voice }))
  const g = await setup(t)
  await g.mount(auraId, { reply: () => wav() })
  assert.throws(() => g.ctx.textToSpeech.resolve({ text: 'x', voice: 'other' }))
  assert.throws(() => g.synth('x'.repeat(161)))
  for (const text of ['  ', '\ud800', '\0']) {
    await assert.rejects(collect(g.synth(text)), classified(SpeechSynthesisError, 'text-rejected', 'not-sent'))
  }
  assert.equal(g.grants.length + f.grants.length, 0)
  assert.equal((await collect(g.synth('x'.repeat(160)))).length, 1)
})

test('no Host approval or an already spent callback refuses a request before disclosure', async t => {
  const f = await setup(t)
  await f.mount(scribeId)
  await assert.rejects(f.record(), classified(SpeechTranscriptionError, 'service-unavailable', 'not-sent'))
  await f.mount(auraId, { reuse: true, reply: () => wav() })
  await collect(f.synth())
  await assert.rejects(collect(f.synth()), classified(SpeechSynthesisError, 'service-unavailable', 'not-sent'))
  assert.equal(f.wires.length, 1)
})

for (const [id, status, payload, code] of [
  [scribeId, 401, { detail: { status: 'invalid_api_key' } }, 'api-key-invalid'],
  [scribeId, 401, { detail: { status: 'quota_exceeded' } }, 'quota-exceeded'],
  [scribeId, 422, {}, 'invalid-audio'],
  [auraId, 401, { err_code: 'INVALID_AUTH' }, 'api-key-invalid'],
  [auraId, 401, { err_code: 'INSUFFICIENT_PERMISSIONS' }, 'service-unavailable'],
  [auraId, 402, {}, 'quota-exceeded'],
  [auraId, 429, {}, 'rate-limited'],
]) test('classified without raw errors: ' + id + ' ' + status + ' ' + code, async t => {
  const f = await setup(t)
  await f.mount(id, { reply: () => Response.json({ ...payload, message: 'raw-failure' }, { status }) })
  const stt = id === scribeId
  await assert.rejects(stt ? f.record() : collect(f.synth()), classified(
    stt ? SpeechTranscriptionError : SpeechSynthesisError, code, 'refused'))
  assert.equal(f.wires.length, 1)
})

for (const id of [scribeId, auraId]) {
  const stt = id === scribeId
  const Type = stt ? SpeechTranscriptionError : SpeechSynthesisError
  const run = (f, s = signal()) => stt ? f.record(silence(), 'ja', s) : collect(f.synth('x', s))
  test(id + ' rejects redirect, truncation, service error and nonconforming output; no fallback or partial output', async t => {
    const f = await setup(t)
    const options = {}
    await f.mount(id, options)
    const errors = [
      () => Response.redirect('https://ignored.invalid/path'),
      () => new Response('raw-failure', { status: 503 }),
      () => { throw Error('raw-failure') },
      () => new Response('fixture-body'),
      ...stt ? [
        () => encoded('x'.repeat(4097)), () => encoded('x'.repeat(131073)),
        () => Response.json({ text: 'x', error: 'raw-failure' }), () => Response.json({ task: 'queued' }),
      ] : [
        () => wav(silence().subarray(0, 3201)), () => wav(silence(480001)), () => wav(Buffer.alloc(0)),
        () => wav(silence(), { 'Content-Length': '120' }), () => wav(silence(), { 'Content-Length': '960045' }),
      ],
    ]
    for (const fault of errors) {
      options.reply = fault
      await assert.rejects(run(f), classified(Type, 'service-error', 'unknown'))
    }
    assert.equal(f.wires.length, errors.length)
  })

  test(id + ' revocation aborts a pending body and unregisters the exact provider', async t => {
    const f = await setup(t)
    const reading = Promise.withResolvers()
    let stopped = false
    const { control } = await f.mount(id, { reply: () => new Response(new ReadableStream({
      pull() { reading.resolve() }, cancel() { stopped = true },
    }), { headers: { 'Content-Type': stt ? 'application/json' : 'audio/wav' } }) })
    const pending = run(f)
    await reading.promise
    await new Promise(resolve => setImmediate(resolve))
    control.abort()
    await assert.rejects(pending, classified(Type, 'service-unavailable', 'cancelled-locally'))
    assert.equal(f.wires[0].stop.aborted, true)
    assert.equal(stopped, true)
    const service = stt ? f.ctx.speechToText : f.ctx.textToSpeech
    assert.ok(!service.snapshot().providers.some(p => p.id === id))
    assert.equal(f.wires.length, 1)
  })

  test(id + ' withdrawal invalidates stale specs; a late reply is not re-emitted', async t => {
    const f = await setup(t)
    const late = Promise.withResolvers(), started = Promise.withResolvers()
    const { fiber } = await f.mount(id, { reply: () => { started.resolve(); return late.promise } })
    const service = stt ? f.ctx.speechToText : f.ctx.textToSpeech
    const spec = service.resolve(stt ? { audio: silence() } : { text: 'x' })
    const pending = run(f)
    await started.promise
    const rejected = assert.rejects(pending, classified(Type, 'service-unavailable', 'cancelled-locally'))
    await fiber.dispose()
    await rejected
    late.resolve(stt ? encoded('late') : wav())
    await f.mount(id, { reply: () => { throw Error('stale spec sent') } })
    if (stt) await assert.rejects(service.transcribe(spec, signal()), /no longer registered/)
    else assert.throws(() => service.synthesize(spec, signal()), /no longer registered/)
    assert.equal(f.wires.length, 1)
  })

  test(id + ' caller cancellation and local deadline do not report remote completion', async t => {
    const f = await setup(t)
    let stop = new AbortController()
    const options = { reply: () => { stop.abort(); return new Promise(() => {}) } }
    await f.mount(id, options)
    await assert.rejects(run(f, stop.signal), classified(Type, 'service-unavailable', 'cancelled-locally'))
    stop = new AbortController()
    let ms
    t.mock.method(AbortSignal, 'timeout', time => { ms = time; return stop.signal })
    await assert.rejects(run(f), classified(Type, 'timeout', 'unknown'))
    assert.equal(ms, 15000)
    assert.equal(f.wires.length, 2)
  })
}
