import { store } from './src/store.js'
import { Invalid, parse } from './src/flow.js'

const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

async function handle(server, perform, req, res, peer) {
  function reply(code, body = {}) {
    if (res.destroyed) return
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(body))
  }
  if (peer?.principal?.kind !== 'owner' || !peer.signal || peer.signal.aborted ||
      !local.has(req.socket.remoteAddress) || !req.headers.origin ||
      req.headers.origin !== server.getOrigin()) return reply(403, { error: 'denied' })
  if (req.method !== 'POST') return reply(405)
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415)
  let input
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 36 * 1024) { req.resume(); return reply(413, { error: 'size' }) }
      chunks.push(chunk)
    }
    input = parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)), 36 * 1024)
  } catch { return reply(400, { error: 'syntax' }) }
  if (peer.signal.aborted || res.destroyed) return reply(403, { error: 'denied' })
  try {
    return reply(200, perform(input))
  } catch (error) {
    if (!(error instanceof Invalid)) return reply(503, { error: 'failed' })
    return reply(({ stale: 409, denied: 403, corrupt: 503 })[error.code] ?? 422, { error: error.code })
  }
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['webServer', 'profileContext'], scope => {
    const perform = store(scope.profileContext)
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/flow-studio', auth: 'required',
      handler: (req, res, peer) => handle(scope.webServer, perform, req, res, peer),
    }), 'tobkiri-flow-studio.route')
  })
}
