import { evidenceService } from './src/service.js'
import { Refusal } from './src/evidence.js'

const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

async function handle(ctx, service, req, res, peer) {
  const send = (code, body = {}) => {
    if (res.destroyed) return
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(body))
  }
  if (peer?.principal?.kind !== 'owner' || !peer.signal || peer.signal.aborted ||
    !local.has(req.socket.remoteAddress) || !req.headers.origin ||
    req.headers.origin !== ctx.webServer.getOrigin()) return send(403)
  if (req.method !== 'POST') return send(405)
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415)
  const cancelled = new AbortController()
  res.once('close', () => cancelled.abort())
  const signal = AbortSignal.any([peer.signal, cancelled.signal, AbortSignal.timeout(5000)])
  let request
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 40 * 1024) { req.resume(); return send(413) }
      chunks.push(chunk)
    }
    request = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch { return send(400) }
  try {
    const data = await service(request, signal)
    return send(200, data)
  } catch (error) {
    const reason = error instanceof Refusal ? error.message : 'UNVERIFIED'
    const status = { SESSION: 403, STALE: 409, BUSY: 409, CONFLICT: 409, UNVERIFIED: 503 }[reason]
    return send(status ?? 400, { error: reason })
  }
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['agents', 'goals', 'webServer', 'tools', 'workingDirectory', 'workspaceRegistry'], scope => {
    const service = evidenceService(scope)
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/goal-evidence', auth: 'required',
      handler: (req, res, peer) => handle(scope, service, req, res, peer),
    }), 'tobkiri-goal-evidence.route')
  })
}
