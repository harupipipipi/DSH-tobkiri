import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import { attempt, aura, recording, refuse, scribe } from './wire.js'

export const scribeId = 'tobkiri-elevenlabs-scribe-v2'
export const auraId = 'tobkiri-deepgram-aura-2-fujin-ja'
const voice = 'aura-2-fujin-ja'
const languages = Object.freeze(['auto', 'ja', 'en'])
const maxCharacters = 160
const denied = () => refuse('service-unavailable')

function recognition(service, take) {
  return {
    info: Object.freeze({ id: scribeId, name: 'ElevenLabs Scribe v2 (enterprise)', location: 'cloud', languages }),
    async transcribe({ audio, language }, signal) {
      let audioSeconds
      const start = performance.now()
      const text = await attempt(SpeechTranscriptionError, true, signal, () => {
        // The public provider callback loses whether the caller chose auto.
        // Require the effective saved selection itself to be explicit.
        const selected = service.snapshot().selection
        if (selected.mode !== 'explicit' || selected.providerId !== scribeId ||
            selected.language !== language || !languages.includes(language)) denied()
        const data = recording(audio, true)
        audioSeconds = data.seconds
        return { wire: scribe(data.bytes, language), exchange: take({ language, audioSeconds }) }
      })
      return { text, audioSeconds, inferenceSeconds: (performance.now() - start) / 1000 }
    },
  }
}

function synthesis(service, take) {
  return {
    info: Object.freeze({ id: auraId, name: 'Deepgram Aura-2 Fujin (ja)', location: 'cloud',
      voices: Object.freeze([voice]), audio: Object.freeze({ encoding: 'pcm-s16le', sampleRate: 16000 }), maxCharacters }),
    async *synthesize(input, signal) {
      const pcm = await attempt(SpeechSynthesisError, false, signal, () => {
        // No per-request TTS provider override exists. Exactly one voice is
        // approved with this provider, even if a saved voice preference is stale.
        if (service.snapshot().selected !== auraId || input.voice !== voice) denied()
        const { text } = input
        if (typeof text !== 'string' || text.length > maxCharacters || !text.isWellFormed() ||
            !text.trim() || text.includes('\0')) refuse('text-rejected')
        return { wire: aura(text, voice), exchange: take({ voice, characters: text.length }) }
      })
      // Full validation precedes the first sample. Never emit WAV headers.
      yield pcm
    },
  }
}

/**
 * Called by a trusted Host plugin injecting only the selected speech service.
 * No defaults, credential access, endpoint configuration or built-in network.
 * Each call needs a fresh single-use transport lease issued by the owner.
 */
export function registerSpeechAdapter(ctx, config, host) {
  if (config?.enabled !== true) return
  const id = config.id
  if (![scribeId, auraId].includes(id) || Object.keys(config).some(k => !['enabled', 'id'].includes(k)) ||
      !host || host.id !== id || !(host.signal instanceof AbortSignal) || host.signal.aborted ||
      typeof host.take !== 'function') throw Error('Missing or invalid speech authorization')
  const { signal, take } = host
  const consumed = new WeakSet()
  function acquire(meta) {
    if (signal.aborted) denied()
    const exchange = take(Object.freeze({ id, ...meta }))
    if (signal.aborted || typeof exchange !== 'function' || consumed.has(exchange)) denied()
    consumed.add(exchange)
    return exchange
  }
  const stt = id === scribeId
  const service = stt ? ctx.speechToText : ctx.textToSpeech
  const provider = stt ? recognition(service, acquire) : synthesis(service, acquire)
  ctx.effect(() => {
    const withdraw = service.register(provider)
    let closing
    function remove() {
      closing ??= withdraw()
      return closing
    }
    signal.addEventListener('abort', remove, { once: true })
    if (signal.aborted) void remove()
    return async () => {
      signal.removeEventListener('abort', remove)
      await remove()
    }
  })
}
