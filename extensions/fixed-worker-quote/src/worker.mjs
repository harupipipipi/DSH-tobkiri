import { decodeRequest, encodeReply, target, version } from './protocol.mjs'

// Reference fixed Worker operation, not an HTTP route. Nothing is exposed to
// the Internet. The only transport supplied here is an in-memory binding.
export function quote(bytes, signal) {
  signal.throwIfAborted()
  const { id, expires, args } = decodeRequest(bytes, Date.now())
  const raw = args.inputTokens * args.inputRate + args.outputTokens * args.outputRate
  const response = encodeReply(id, Math.ceil(raw / 1000))
  signal.throwIfAborted()
  if (Date.now() >= expires) throw Error('expired')
  return response
}

export function memoryWorker() {
  return Object.freeze({
    target, version,
    async post(bytes, { signal, redirect }) {
      if (redirect !== 'error') throw Error('redirect-policy')
      return { status: 200, redirected: false, body: quote(bytes, signal) }
    },
  })
}
