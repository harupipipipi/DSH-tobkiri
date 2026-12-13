import { randomUUID } from 'node:crypto'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'

const maxWave = 44 + 32000 * 30
const maxTranscript = 128 * 1024
const post = Object.freeze({ method: 'POST', redirect: 'error', retries: 0 })

// Internal tags only. Never rethrow a failure supplied by a transport or
// propagate its message, body, request, headers or exception chain to DSH.
class Fault {
  constructor(code, outcome) { this.code = code; this.outcome = outcome }
}
export function refuse(code) { throw new Fault(code, 'not-sent') }
const unknown = () => { throw new Fault('service-error', 'unknown') }

export function recording(audio, input) {
  try {
    if (!(audio instanceof Uint8Array) || audio.byteLength > maxWave) throw Error()
    const bytes = Buffer.from(audio)
    const seconds = validateWave(bytes, 30)
    if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
        bytes.toString('latin1', 36, 40) !== 'data' || (input && seconds < 0.1)) throw Error()
    return { bytes, seconds }
  } catch {
    if (input) refuse('invalid-audio')
    unknown()
  }
}

// Offline bytes rather than a live upload stream. The only variable string
// field is a previously checked language; the filename never comes from disk.
export function scribe(audio, language) {
  const boundary = 'speech-' + randomUUID()
  const fields = { model_id: 'scribe_v2', ...(language === 'auto' ? {} : { language_code: language }) }
  const parts = Object.entries(fields).map(([name, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
  const file = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`
  return {
    ...post, url: 'https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false',
    auth: { header: 'xi-api-key', prefix: '' },
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: Buffer.concat([Buffer.from(parts.join('') + file), audio, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    maxResponseBytes: maxTranscript,
  }
}

export function aura(text, voice) {
  return {
    ...post, url: 'https://api.deepgram.com/v1/speak?model=' + voice +
      '&encoding=linear16&container=wav&sample_rate=16000&mip_opt_out=true',
    auth: { header: 'Authorization', prefix: 'Token ' },
    headers: { 'Content-Type': 'application/json' },
    body: Buffer.from(JSON.stringify({ text })), maxResponseBytes: maxWave,
  }
}

async function bytes(response, limit, signal) {
  const length = response.headers.get('content-length')
  if (length !== null && (!/^\d{1,8}$/.test(length) || Number(length) > limit)) unknown()
  const reader = response.body.getReader()
  const chunks = []
  let n = 0
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if (!(value instanceof Uint8Array) || (n += value.byteLength) > limit || chunks.length >= 1024) unknown()
      chunks.push(Buffer.from(value))
    }
    signal.throwIfAborted()
    if (!n || (length !== null && Number(length) !== n)) unknown()
    return Buffer.concat(chunks, n)
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

function json(data) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
}

async function failure(response, stt, signal) {
  const status = response.status
  let code
  if (status === 429) code = 'rate-limited'
  else if (status === 402) code = 'quota-exceeded'
  else if (status === 400 || status === 401 || status === 403 || status === 422) {
    // These statuses are shared by quota, permission and invalid-key errors.
    let detail
    try {
      const error = json(await bytes(response, 8192, signal))
      detail = stt ? error?.detail?.status : error?.err_code
    } catch { /* Unclassified provider error; do not copy the body. */ }
    if (stt && detail === 'quota_exceeded') code = 'quota-exceeded'
    else if (detail === (stt ? 'invalid_api_key' : 'INVALID_AUTH')) code = 'api-key-invalid'
    else if (status === 422) code = stt ? 'invalid-audio' : 'text-rejected'
    else code = 'service-unavailable'
  }
  if (!code) unknown()
  throw new Fault(code, 'refused')
}

async function receive(exchange, wire, stt, signal) {
  const { url, maxResponseBytes } = wire
  const response = await exchange(wire, signal)
  if (!(response instanceof Response)) unknown()
  try {
    signal.throwIfAborted()
    if (response.redirected || (response.url && response.url !== url)) unknown()
    if (response.status !== 200) await failure(response, stt, signal)
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (mime !== (stt ? 'application/json' : 'audio/wav')) unknown()
    const data = await bytes(response, maxResponseBytes, signal)
    if (!stt) return new Uint8Array(recording(data, false).bytes.subarray(44))
    const result = json(data)
    if (typeof result?.text !== 'string' || result.transcripts != null || result.error != null || result.webhook_id != null ||
        !result.text.isWellFormed() || result.text.length > 4096) unknown()
    return result.text
  } finally {
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
  }
}

// Local interruption does not establish whether an external operation stopped.
// Abort also reaches a pending body read; a late response cannot publish data.
export async function attempt(ErrorType, stt, signal, build) {
  const timer = AbortSignal.timeout(15000)
  const guard = AbortSignal.any([signal, timer])
  let abort
  try {
    guard.throwIfAborted()
    const { exchange, wire } = build()
    guard.throwIfAborted()
    const stopped = new Promise((_, reject) => {
      abort = () => reject(new Error('interrupted'))
      guard.addEventListener('abort', abort, { once: true })
    })
    const value = await Promise.race([stopped, receive(exchange, wire, stt, guard)])
    guard.throwIfAborted()
    return value
  } catch (error) {
    const failure = signal.aborted ? new Fault('service-unavailable', 'cancelled-locally') :
      timer.aborted ? new Fault('timeout', 'unknown') :
        error instanceof Fault ? error : new Fault('service-error', 'unknown')
    const safe = new ErrorType(failure.code, 'Speech: ' + failure.outcome + ' (' + failure.code + ')')
    safe.outcome = failure.outcome
    throw safe
  } finally {
    if (abort) guard.removeEventListener('abort', abort)
  }
}
