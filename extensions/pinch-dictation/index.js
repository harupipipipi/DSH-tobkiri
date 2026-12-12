import { randomUUID } from 'node:crypto'
import { validateWave } from './lib/wave.js'
import { providerId, selection } from './src/pinch.js'

const local = new Set(['127.0.0.1', '::1'])
const path = '/tobkiri-pinch-dictation/v1/'
const lifetime = 75000
const id = value => typeof value === 'string'
  && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(value)
function requireThat(condition) { if (!condition) throw Error('Not available') }

// The WebServer's authenticated handler supplies the actual Peer, not a
// user-supplied identity. Require a direct, same-origin loopback request.
function admission(scope, op, request, peer) {
  const h = request.headers
  const origin = scope.webServer.getOrigin()
  requireThat(peer?.principal.kind === 'owner' && peer.interactions === 'answer' && !peer.signal.aborted
    && scope.connection.allowsRemoteAuthorities === false && local.has(scope.webServer.host)
    && local.has(request.socket.remoteAddress) && local.has(request.socket.localAddress)
    && !request.socket.destroyed && request.method === 'POST' && request.url === path + op
    && h.host === new URL(origin).host && h.origin === origin && h['sec-fetch-site'] === 'same-origin'
    && !h.forwarded && !h['x-forwarded-for'] && !h['x-forwarded-host']
    && !h['content-encoding'] && !h['transfer-encoding'] && id(h['x-pinch-recording']))
  if (op !== 'transcribe') requireThat(!h['x-pinch-ticket'] && Number(h['content-length'] ?? 0) === 0)
}

// Official resolve() pins the provider itself, not its id or its public
// info record. No recording is passed while inspecting a registration.
function pin(scope, prior) {
  const policy = selection(scope.speechController.catalog())
  requireThat(policy)
  const spec = scope.speechToText.resolve({ providerId, language: policy.language, audio: new Uint8Array(0) })
  requireThat(spec.provider.info.id === providerId && spec.provider.info.location === 'host-local'
    && spec.language === policy.language && (!prior || (prior.provider === spec.provider
      && prior.policy.language === policy.language && prior.policy.seconds === policy.seconds)))
  return { provider: spec.provider, policy }
}

export const inject = ['connection']
export function apply(ctx) {
  ctx.inject(['webServer', 'speechController', 'speechToText'], scope => {
    const leases = new Map()
    function revoke(key) {
      const lease = leases.get(key)
      if (!lease) return
      leases.set(key, null) // tombstone until expiry, no token on a repeated arm
      lease.cancel.abort()
    }
    scope.effect(() => () => {
      for (const key of leases.keys()) revoke(key)
      leases.clear()
    })

    async function dispatch(op, request, response, peer) {
      admission(scope, op, request, peer)
      const key = request.headers['x-pinch-recording']
      if (op === 'arm') {
        requireThat(!leases.has(key) && leases.size < 128)
        const lease = { ...pin(scope), peer, ticket: randomUUID(), cancel: new AbortController(),
          expires: performance.now() + lifetime }
        leases.set(key, lease)
        peer.signal.addEventListener('abort', () => revoke(key), { once: true, signal: lease.cancel.signal })
        setTimeout(() => { revoke(key); leases.delete(key) }, lifetime).unref()
        return { ticket: lease.ticket, ...lease.policy }
      }
      const lease = leases.get(key)
      requireThat(lease && lease.peer === peer)
      if (op === 'drop') { revoke(key); return {} }
      function live() {
        admission(scope, op, request, peer)
        requireThat(leases.get(key) === lease && !lease.cancel.signal.aborted && performance.now() < lease.expires)
        pin(scope, lease)
      }
      if (op === 'check') {
        try { live(); return lease.policy } catch (error) { revoke(key); throw error }
      }
      const headers = request.headers
      requireThat(op === 'transcribe' && id(lease.ticket) && headers['x-pinch-ticket'] === lease.ticket)
      lease.ticket = undefined // spend before reading any bytes or yielding
      const lost = new AbortController()
      const onClose = () => lost.abort()
      response.once('close', onClose)
      const signal = AbortSignal.any([peer.signal, lease.cancel.signal, lost.signal, AbortSignal.timeout(30000)])
      const disconnect = () => { if (!request.complete) request.destroy() }
      signal.addEventListener('abort', disconnect, { once: true })
      let audio
      try {
        live()
        const size = Number(headers['content-length'])
        requireThat(headers['content-type'] === 'audio/wav' && Number.isSafeInteger(size)
          && size >= 8044 && size <= 44 + lease.policy.seconds * 32000)
        audio = Buffer.alloc(size)
        let used = 0
        for await (const chunk of request) {
          signal.throwIfAborted()
          requireThat(used + chunk.length <= size)
          audio.set(chunk, used)
          used += chunk.length
        }
        requireThat(used === size && request.complete)
        validateWave(audio, lease.policy.seconds)
        signal.throwIfAborted()
        // No await between final admission and DSH's own synchronous identity
        // check. DSH also aborts accepted work upon provider withdrawal.
        live()
        const result = await scope.speechToText.transcribe(
          { provider: lease.provider, language: lease.policy.language, audio }, signal)
        signal.throwIfAborted()
        live()
        requireThat(typeof result.text === 'string' && result.text.trim() && result.text.length <= 4000)
        return { text: result.text }
      } catch (error) {
        revoke(key)
        throw error
      } finally {
        audio?.fill(0)
        signal.removeEventListener('abort', disconnect)
        response.off('close', onClose)
      }
    }
    for (const op of ['arm', 'check', 'transcribe', 'drop']) {
      scope.effect(() => scope.webServer.register({
        kind: 'exact', path: path + op, auth: 'required',
        async handler(request, response, peer) {
          const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' }
          try {
            const data = await dispatch(op, request, response, peer)
            if (!response.destroyed && !peer.signal.aborted) response.writeHead(200, headers).end(JSON.stringify(data))
          } catch {
            if (!response.destroyed && !response.headersSent) response.writeHead(403, headers).end('{}')
          }
        },
      }))
    }
  })
}
